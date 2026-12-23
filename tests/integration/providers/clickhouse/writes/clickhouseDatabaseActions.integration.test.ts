import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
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
 * A ClickHouse database's Drop and Rename through `providerActions`: an empty database drops, a
 * database that holds a table is refused at prepare, the connection's own database is refused for
 * both, and an Atomic database renames with its tables. A new name over the file-name limit is an
 * error, not unknown. The profile uses the admin user, because the fixture's writer may not drop a
 * database; the suite makes and drops its own databases, and the connection's own database is one
 * of its own. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('dbactions');
const DB = suite.name;
let operations = 0;
const nextId = () => `ch-db-${RUN}-${++operations}`;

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

const databaseOf = (database: string): ClickhouseLocator => ({
  version: 1,
  providerId: 'clickhouse',
  kind: 'database',
  database
});

describe.skipIf(!up)("a ClickHouse database's Drop and Rename", () => {
  // The connection's own database: a database of this suite, so no case touches the shared one.
  beforeAll(() => suite.create());
  afterAll(() => suite.drop());

  for (const server of CH_SERVER_NAMES) {
    describe(server, () => {
      let app: TestApp;
      const empty = `si07b_${RUN}_e`;
      const full = `si07b_${RUN}_f`;
      const renamed = `si07b_${RUN}_r`;

      beforeAll(async () => {
        await asAdmin(server, `CREATE DATABASE ${empty}`);
        await asAdmin(server, `CREATE DATABASE ${full}`);
        await asAdmin(server, `CREATE TABLE ${full}.t (id UInt64) ENGINE = MergeTree ORDER BY id`);
        await asAdmin(server, `CREATE DATABASE ${renamed}`);
        await asAdmin(server, `CREATE TABLE ${renamed}.t (id UInt64) ENGINE = Memory`);
        await asAdmin(server, `INSERT INTO ${renamed}.t VALUES (1)`);
      });
      afterAll(async () => {
        for (const name of [empty, full, renamed, `${renamed}_2`]) {
          await asAdmin(server, `DROP DATABASE IF EXISTS ${name} SYNC`);
        }
      });
      beforeEach(async () => {
        app = await createTestApp(`ch-db-${Math.random().toString(36).slice(2, 8)}`);
      });
      afterEach(() => app.cleanup());

      async function profile() {
        const login = CH_FIXTURE_USERS.admin;
        const { id } = await app.caller.providerProfiles.create({
          profile: {
            providerId: 'clickhouse',
            name: `ch-db-${Math.random().toString(36).slice(2, 8)}`,
            color: null,
            storeResultDocs: null,
            writeProtection: null,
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
              accessMode: 'read-write'
            },
            secrets: {
              password: { action: 'set', value: login.password, persist: true },
              sshPassword: { action: 'keep' }
            }
          }
        });
        return id;
      }

      it('an empty database drops with its token; one that holds a table is refused at prepare', async () => {
        const connectionId = await profile();
        const input = { connectionId, action: 'drop' as const, locator: databaseOf(empty) };
        const review = await app.caller.providerActions.prepare(input);
        expect(review).toMatchObject({
          text: `DROP DATABASE IF EXISTS \`${empty}\``,
          reasons: ['drop'],
          database: empty
        });
        const answer = await app.caller.providerActions.execute({
          ...input,
          operationId: nextId(),
          writeReviewToken: review.token
        });
        expect(answer).toMatchObject({ status: 'success' });
        expect(await asAdmin(server, `EXISTS DATABASE ${empty}`)).toBe('0');
        const refused = await rejection<TRPCError>(
          app.caller.providerActions.prepare({ ...input, locator: databaseOf(full) })
        );
        expect(refused.code).toBe('BAD_REQUEST');
        expect(refused.message).toBe(
          `Only an empty database can be dropped. ${full} holds 1 table, view or dictionary.`
        );
        expect(await asAdmin(server, `EXISTS DATABASE ${full}`)).toBe('1');
      });

      it("the connection's own database is refused for Drop and Rename", async () => {
        const connectionId = await profile();
        for (const action of ['drop', 'rename'] as const) {
          const refused = await rejection<TRPCError>(
            app.caller.providerActions.prepare({
              connectionId,
              action,
              locator: databaseOf(DB),
              ...(action === 'rename' ? { newName: `${DB}_2` } : {})
            })
          );
          expect(refused.code).toBe('BAD_REQUEST');
          expect(refused.message).toContain("is the connection's own database");
        }
      });

      it('an Atomic database renames with its tables', async () => {
        const connectionId = await profile();
        const input = {
          connectionId,
          action: 'rename' as const,
          locator: databaseOf(renamed),
          newName: `${renamed}_2`
        };
        const review = await app.caller.providerActions.prepare(input);
        expect(review.text).toBe(`RENAME DATABASE \`${renamed}\` TO \`${renamed}_2\``);
        const answer = await app.caller.providerActions.execute({
          ...input,
          operationId: nextId(),
          writeReviewToken: review.token
        });
        expect(answer).toMatchObject({ status: 'success' });
        expect(await asAdmin(server, `SELECT count() FROM ${renamed}_2.t`)).toBe('1');
        expect(await asAdmin(server, `EXISTS DATABASE ${renamed}`)).toBe('0');
      });

      it('a new name over the file-name limit is an error, and nothing changed', async () => {
        // An empty database: on 26.8 a database that holds a table fails first on its tables'
        // names (69), which was an error already.
        const lone = `si07b_${RUN}_l`;
        await asAdmin(server, `CREATE DATABASE ${lone}`);
        try {
          const connectionId = await profile();
          // 252 bytes and `.sql` pass the 255 bytes of a file name.
          const input = {
            connectionId,
            action: 'rename' as const,
            locator: databaseOf(lone),
            newName: 'n'.repeat(252)
          };
          const review = await app.caller.providerActions.prepare(input);
          const answer = await app.caller.providerActions.execute({
            ...input,
            operationId: nextId(),
            writeReviewToken: review.token
          });
          expect(answer.status).toBe('error');
          expect(answer.message ?? '').toContain('File name too long');
          expect(await asAdmin(server, `EXISTS DATABASE ${lone}`)).toBe('1');
        } finally {
          await asAdmin(server, `DROP DATABASE IF EXISTS ${lone}`);
        }
      });
    });
  }
});
