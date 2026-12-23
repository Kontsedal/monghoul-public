import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import { SERVER_USER_READONLY_TEXT } from '@sidecar/providers/clickhouse/writes/clickhouseWrites';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  chFixtureHost,
  chSuiteDatabase,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import type { TRPCError } from '@trpc/server';

/**
 * The ClickHouse tree's Drop and Clear All Rows through `providerActions`: a read-only profile
 * refuses before any review, the review names the statement and its reason, the token runs the
 * action once, and Clear All Rows empties a MergeTree and a Memory table. The admin user makes and
 * drops the suite's own database with its tables. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('actions');
const DB = suite.name;
let operations = 0;
const nextId = () => `ch-action-${RUN}-${++operations}`;

async function asAdmin(server: ChFixtureServer, query: string): Promise<string> {
  const admin = CH_FIXTURE_USERS.admin;
  const response = await fetch(`http://${host}:${CH_SERVERS[server].port}/`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: query
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text);
  return text.trim();
}

const locatorOf = (name: string): ClickhouseLocator => ({
  version: 1,
  providerId: 'clickhouse',
  kind: 'table',
  database: DB,
  name
});

describe.skipIf(!up)('the ClickHouse tree actions', () => {
  beforeAll(() => suite.create());
  afterAll(() => suite.drop());

  for (const server of CH_SERVER_NAMES) {
    describe(server, () => {
      let app: TestApp;
      const merge = `si06_${RUN}_m`;
      const memory = `si06_${RUN}_mem`;
      const doomed = `si06_${RUN}_d`;

      beforeAll(async () => {
        await asAdmin(
          server,
          `CREATE TABLE ${DB}.${merge} (id UInt64) ENGINE = MergeTree ORDER BY id`
        );
        await asAdmin(server, `INSERT INTO ${DB}.${merge} VALUES (1), (2)`);
        await asAdmin(server, `CREATE TABLE ${DB}.${memory} (id UInt64) ENGINE = Memory`);
        await asAdmin(server, `INSERT INTO ${DB}.${memory} VALUES (1)`);
        await asAdmin(
          server,
          `CREATE TABLE ${DB}.${doomed} (id UInt64) ENGINE = MergeTree ORDER BY id`
        );
      });
      beforeEach(async () => {
        app = await createTestApp(`ch-actions-${Math.random().toString(36).slice(2, 8)}`);
      });
      afterEach(() => app.cleanup());

      async function profile(
        accessMode: 'read-write' | 'read-only' = 'read-write',
        writeProtection = false,
        login: { user: string; password: string } = CH_FIXTURE_USERS.writer
      ) {
        const { id } = await app.caller.providerProfiles.create({
          profile: {
            providerId: 'clickhouse',
            name: `ch-actions-${Math.random().toString(36).slice(2, 8)}`,
            color: null,
            storeResultDocs: null,
            writeProtection: writeProtection ? { enabled: true } : null,
            savePassword: true,
            config: {
              version: 1,
              host,
              port: CH_SERVERS[server].port,
              database: DB,
              username: login.user,
              tls: { mode: 'disable' },
              connectTimeoutMs: 5000,
              queryTimeoutMs: 30_000,
              resultCap: 1000,
              accessMode
            },
            secrets: {
              password: { action: 'set', value: login.password, persist: true },
              sshPassword: { action: 'keep' }
            }
          }
        });
        return id;
      }

      it('a read-only profile refuses before any review', async () => {
        const connectionId = await profile('read-only');
        const refused = await rejection<TRPCError>(
          app.caller.providerActions.prepare({
            connectionId,
            action: 'drop',
            locator: locatorOf(doomed)
          })
        );
        expect(refused.code).toBe('FORBIDDEN');
      });

      it('a server user with readonly 1 is refused at prepare, before the confirm', async () => {
        const connectionId = await profile('read-write', false, CH_FIXTURE_USERS.readonly);
        for (const action of ['drop', 'truncate'] as const) {
          const refused = await rejection<TRPCError>(
            app.caller.providerActions.prepare({ connectionId, action, locator: locatorOf(merge) })
          );
          expect(refused.code).toBe('BAD_REQUEST');
          expect(refused.message).toBe(SERVER_USER_READONLY_TEXT);
        }
        expect(await asAdmin(server, `SELECT count() FROM ${DB}.${merge}`)).toBe('2');
      });

      it('Drop runs once with its token; the review names the statement and its reason', async () => {
        const connectionId = await profile();
        const input = { connectionId, action: 'drop' as const, locator: locatorOf(doomed) };
        const review = await app.caller.providerActions.prepare(input);
        expect(review).toMatchObject({
          text: `DROP TABLE IF EXISTS \`${DB}\`.\`${doomed}\``,
          command: 'DROP TABLE',
          statementClass: 'ddl',
          reasons: ['drop'],
          database: DB,
          schema: null
        });
        const answer = await app.caller.providerActions.execute({
          ...input,
          operationId: nextId(),
          writeReviewToken: review.token
        });
        expect(answer).toMatchObject({ status: 'success' });
        expect(await asAdmin(server, `EXISTS TABLE ${DB}.${doomed}`)).toBe('0');
        // The token is spent: a second call asks for a new review.
        const again = await rejection<TRPCError>(
          app.caller.providerActions.execute({
            ...input,
            operationId: nextId(),
            writeReviewToken: review.token
          })
        );
        expect(again.code).toBe('BAD_REQUEST');
      });

      it('a protected profile asks; a token is bound to its action and its object', async () => {
        const connectionId = await profile('read-write', true);
        const review = await app.caller.providerActions.prepare({
          connectionId,
          action: 'drop',
          locator: locatorOf(merge)
        });
        expect(review.writeProtected).toBe(true);
        // The token of Drop does not clear the table, nor drop another table.
        for (const other of [
          { action: 'truncate' as const, locator: locatorOf(merge) },
          { action: 'drop' as const, locator: locatorOf(memory) }
        ]) {
          const fresh = await app.caller.providerActions.prepare({
            connectionId,
            action: 'drop',
            locator: locatorOf(merge)
          });
          const refused = await rejection<TRPCError>(
            app.caller.providerActions.execute({
              connectionId,
              ...other,
              operationId: nextId(),
              writeReviewToken: fresh.token
            })
          );
          expect(refused.code).toBe('BAD_REQUEST');
        }
        // Nothing ran: both tables are there.
        expect(await asAdmin(server, `EXISTS TABLE ${DB}.${merge}`)).toBe('1');
        expect(await asAdmin(server, `EXISTS TABLE ${DB}.${memory}`)).toBe('1');
      });

      it('Clear All Rows empties a MergeTree and a Memory table', async () => {
        const connectionId = await profile();
        for (const name of [merge, memory]) {
          const input = { connectionId, action: 'truncate' as const, locator: locatorOf(name) };
          const review = await app.caller.providerActions.prepare(input);
          expect(review.reasons).toEqual(['truncate']);
          const answer = await app.caller.providerActions.execute({
            ...input,
            operationId: nextId(),
            writeReviewToken: review.token
          });
          expect(answer).toMatchObject({ status: 'success' });
          expect(await asAdmin(server, `SELECT count() FROM ${DB}.${name}`)).toBe('0');
        }
      });
    });
  }
});
