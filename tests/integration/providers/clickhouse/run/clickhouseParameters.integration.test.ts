import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { SqlParameter } from '@shared/providers/sql/sqlRequest';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * ClickHouse's query parameters on the fixture: each value comes back as it was typed, through the
 * draft route, on both servers, for the reader and for a `readonly = 1` user, which sends no
 * setting but may send parameters. Read-only.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
let operations = 0;

let app: TestApp;
const profiles = new Map<string, string>();
beforeEach(async () => {
  app = await createTestApp(`ch-params-${Math.random().toString(36).slice(2, 8)}`);
  profiles.clear();
});
afterEach(() => app.cleanup());

type User = 'reader' | 'readonly';

async function profileOf(server: ChFixtureServer, user: User): Promise<string> {
  const key = `${server}:${user}`;
  const known = profiles.get(key);
  if (known) return known;
  const credentials = CH_FIXTURE_USERS[user];
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'clickhouse',
      name: `ch-params-${server}-${user}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host,
        port: CH_SERVERS[server].port,
        database: CH_FIXTURE_DATABASE,
        username: credentials.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: credentials.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  profiles.set(key, id);
  return id;
}

async function run(
  server: ChFixtureServer,
  user: User,
  text: string,
  values: Record<string, string | null>,
  explain = false
): Promise<SqlResult> {
  const parameters: SqlParameter[] = Object.entries(values).map(([name, value]) => ({
    name,
    typeOid: null,
    text: value
  }));
  const tab = await app.caller.providerTabs.create({
    connectionId: await profileOf(server, user),
    request: {
      version: 1,
      providerId: 'clickhouse',
      kind: 'sql',
      database: CH_FIXTURE_DATABASE,
      schema: null,
      text,
      parameters
    }
  });
  const answer = await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId: `ch-params-${crypto.randomUUID().slice(0, 8)}-${++operations}`,
    ...(explain ? { explain: true } : {})
  });
  return answer.result as SqlResult;
}

const first = (result: SqlResult): unknown => {
  const table = tabularOf(result);
  if (!table) throw new Error(JSON.stringify(result.error));
  return table.rows[0]?.[0];
};

/** A value of each type, and the text the server gives back. */
const MATRIX: Array<[type: string, value: string | null, back: string | null]> = [
  ['UInt64', '18446744073709551615', '18446744073709551615'],
  ['String', `a\\b\tc\nd'e"f 😀`, `a\\b\tc\nd'e"f 😀`],
  ['String', '', ''],
  ['Nullable(String)', null, null],
  ['LowCardinality(Nullable(String))', 'x', 'x'],
  ['FixedString(3)', 'a\tb', 'a\tb'],
  // The result shows an array in its JSON form; the escaped quote arrived as a quote.
  ['Array(String)', "['a','b\\'c']", `["a","b'c"]`],
  ['Decimal(10, 2)', '12.50', '12.50'],
  ['Bool', 'true', 'true'],
  ['UUID', '61f0c404-5cb3-11e7-907b-a6006ad3dba0', '61f0c404-5cb3-11e7-907b-a6006ad3dba0'],
  ["DateTime64(3, 'UTC')", '2026-10-26 10:00:00.123', '2026-10-26 10:00:00.123'],
  // The SQL aliases of String and an Enum read the escaped form too.
  ['VARCHAR(255)', 'C:\\new\\tx', 'C:\\new\\tx'],
  ['Nullable(TEXT)', '\\N', '\\N'],
  ['BINARY(2)', 'a\\', 'a\\'],
  ["Enum8('a' = 1, 'b\\\\c' = 2)", 'b\\c', 'b\\c'],
  ['String', '  x  ', '  x  ']
];

for (const server of CH_SERVER_NAMES) {
  for (const user of ['reader', 'readonly'] as const) {
    describe.skipIf(!up)(`query parameters on ClickHouse ${server} as ${user}`, () => {
      it('each value comes back as it was typed', async () => {
        for (const [type, value, back] of MATRIX) {
          const result = await run(server, user, `SELECT {v:${type}} AS v`, { v: value });
          // A `readonly = 1` user sends no output setting, so the server drops a decimal's
          // trailing zeros; the value itself bound as typed.
          const expected = user === 'readonly' && type.startsWith('Decimal') ? '12.5' : back;
          expect({ type, status: result.status, value: first(result) }).toEqual({
            type,
            status: 'success',
            value: expected
          });
        }
      });

      it('a value of 16 KiB, four of them, and one used twice', async () => {
        const big = 'x'.repeat(16 * 1024);
        const result = await run(
          server,
          user,
          'SELECT length({a:String}) + length({b:String}) + length({c:String}) + length({d:String}) AS n, {a:String} = {a:String} AS same',
          { a: big, b: big, c: big, d: big }
        );
        const table = tabularOf(result);
        // A comparison is a UInt8 in ClickHouse.
        expect(table?.rows[0]).toEqual([String(4 * 16 * 1024), '1']);
      });

      it('an Identifier names a table; Explain and its estimate send the values', async () => {
        expect(
          first(
            await run(server, user, 'SELECT count() > 0 FROM {t:Identifier}', { t: 'value_types' })
          )
        ).toBe('1');
        const explained = await run(
          server,
          user,
          'SELECT * FROM value_types WHERE id = {id:UInt32}',
          { id: '1' },
          true
        );
        expect(explained.status).toBe('success');
      });
    });
  }
}
