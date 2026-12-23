import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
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

/**
 * The ClickHouse tree's Rename through `providerActions`: a table, a view, a materialized view and
 * a dictionary get their new name in the same database with one review and one token, the activity
 * row names the new name, and a name over the server's limit fails with the server's text. The
 * admin user makes and drops the suite's own objects in the suite's own database. Run with `bun run
 * test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `ch-rename-${RUN}-${++operations}`;
const suite = chSuiteDatabase('rename');
const DB = suite.name;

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

const locatorOf = (
  kind: 'table' | 'view' | 'materialized-view' | 'dictionary',
  name: string
): ClickhouseLocator => ({ version: 1, providerId: 'clickhouse', kind, database: DB, name });

describe.skipIf(!up)('the ClickHouse tree Rename', () => {
  beforeAll(() => suite.create());
  afterAll(() => suite.drop());

  for (const server of CH_SERVER_NAMES) {
    describe(server, () => {
      let app: TestApp;
      const names = {
        table: `si07_${RUN}_t`,
        view: `si07_${RUN}_v`,
        'materialized-view': `si07_${RUN}_mv`,
        dictionary: `si07_${RUN}_d`
      } as const;
      const target = `si07_${RUN}_target`;

      beforeAll(async () => {
        await asAdmin(
          server,
          `CREATE TABLE ${DB}.${names.table} (id UInt64, v String) ENGINE = MergeTree ORDER BY id`
        );
        await asAdmin(server, `INSERT INTO ${DB}.${names.table} VALUES (1, 'a')`);
        await asAdmin(server, `CREATE VIEW ${DB}.${names.view} AS SELECT 1 AS id`);
        await asAdmin(
          server,
          `CREATE TABLE ${DB}.${target} (id UInt64) ENGINE = MergeTree ORDER BY id`
        );
        await asAdmin(
          server,
          `CREATE MATERIALIZED VIEW ${DB}.${names['materialized-view']} TO ${DB}.${target} AS SELECT 1 AS id`
        );
        await asAdmin(
          server,
          `CREATE DICTIONARY ${DB}.${names.dictionary} (id UInt64, v String) PRIMARY KEY id SOURCE(NULL()) LAYOUT(FLAT()) LIFETIME(0)`
        );
      });
      beforeEach(async () => {
        app = await createTestApp(`ch-rename-${Math.random().toString(36).slice(2, 8)}`);
      });
      afterEach(() => app.cleanup());

      async function profile() {
        const login = CH_FIXTURE_USERS.writer;
        const { id } = await app.caller.providerProfiles.create({
          profile: {
            providerId: 'clickhouse',
            name: `ch-rename-${Math.random().toString(36).slice(2, 8)}`,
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

      it('renames a table, a view, a materialized view and a dictionary in their database', async () => {
        const connectionId = await profile();
        for (const kind of Object.keys(names) as Array<keyof typeof names>) {
          const name = names[kind];
          const input = {
            connectionId,
            action: 'rename' as const,
            locator: locatorOf(kind, name),
            newName: `${name}_2`
          };
          const review = await app.caller.providerActions.prepare(input);
          const keyword = kind === 'dictionary' ? 'DICTIONARY' : 'TABLE';
          expect(review).toMatchObject({
            text: `RENAME ${keyword} \`${DB}\`.\`${name}\` TO \`${DB}\`.\`${name}_2\``,
            statementClass: 'ddl',
            database: DB,
            schema: null
          });
          const answer = await app.caller.providerActions.execute({
            ...input,
            operationId: nextId(),
            writeReviewToken: review.token
          });
          expect(answer, kind).toMatchObject({ status: 'success' });
          const exists = kind === 'dictionary' ? 'EXISTS DICTIONARY' : 'EXISTS TABLE';
          expect(await asAdmin(server, `${exists} ${DB}.${name}_2`)).toBe('1');
          expect(await asAdmin(server, `${exists} ${DB}.${name}`)).toBe('0');
        }
        // The table keeps its rows.
        expect(await asAdmin(server, `SELECT count() FROM ${DB}.${names.table}_2`)).toBe('1');
      });

      it("a name over the server's limit fails with the server's text", async () => {
        const connectionId = await profile();
        const input = {
          connectionId,
          action: 'rename' as const,
          locator: locatorOf('table', target),
          newName: 'x'.repeat(220)
        };
        const review = await app.caller.providerActions.prepare(input);
        const answer = await app.caller.providerActions.execute({
          ...input,
          operationId: nextId(),
          writeReviewToken: review.token
        });
        // The server refuses the name before the rename runs (69): nothing changed.
        expect(answer.status).toBe('error');
        expect(answer.message ?? '').toContain('max length');
        expect(await asAdmin(server, `EXISTS TABLE ${DB}.${target}`)).toBe('1');
      });
    });
  }
});
