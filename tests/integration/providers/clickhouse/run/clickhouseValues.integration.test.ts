import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { type SqlCell, type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import {
  NESTED_BYTES_NOTICE,
  READONLY_VALUES_NOTICE
} from '@sidecar/providers/clickhouse/run/clickhouseReads';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  type ChFixtureUser,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Every ClickHouse value type through the route, on both fixture servers: the exact text of each
 * value of the fixture's `value_types` table, its column's category and zone, a cut value over 1
 * MiB, and what a user with `readonly = 1` gets. Read-only. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
let operations = 0;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-values-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function read(
  server: ChFixtureServer,
  user: ChFixtureUser,
  text: string
): Promise<SqlResult> {
  const credentials = CH_FIXTURE_USERS[user];
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'clickhouse',
      name: `ch-values-${++operations}`,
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
  const tab = await app.caller.providerTabs.create({
    connectionId: id,
    request: {
      version: 1,
      providerId: 'clickhouse',
      kind: 'sql',
      database: CH_FIXTURE_DATABASE,
      schema: null,
      text,
      parameters: []
    }
  });
  const answer = await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId: `ch-values-${crypto.randomUUID().slice(0, 8)}-${operations}`
  });
  return answer.result as SqlResult;
}

/** Each column: its type, category, and the three rows' exact texts (SQL NULL as null). */
const EXPECTED: Record<string, [string, string, SqlCell[]]> = {
  i64: ['Int64', 'integer', ['-64', '-9223372036854775808', '0']],
  i128: ['Int128', 'integer', ['-128', '-170141183460469231731687303715884105728', '0']],
  i256: [
    'Int256',
    'integer',
    ['-256', '-57896044618658097711785492504343953926634992332820282019728792003956564819968', '0']
  ],
  u64: ['UInt64', 'integer', ['64', '18446744073709551615', '0']],
  u256: [
    'UInt256',
    'integer',
    ['256', '115792089237316195423570985008687907853269984665640564039457584007913129639935', '0']
  ],
  f32: ['Float32', 'float', ['1.5', 'nan', '0']],
  f64: ['Float64', 'float', ['2.25', 'inf', '0']],
  bf16: ['BFloat16', 'float', ['3.5', '-inf', '0']],
  d9: ['Decimal(9, 2)', 'decimal', ['12.30', '-9999999.99', '0.00']],
  d76: [
    'Decimal(76, 20)',
    'decimal',
    [
      '3.14159265358979323846',
      '-12345678901234567890123456789012345678901234567890123456.12345678901234567890',
      '0.00000000000000000000'
    ]
  ],
  flag: ['Bool', 'boolean', ['true', 'false', 'false']],
  // Bytes that are not UTF-8 are a bytes cell, never the text \x...
  s: ['String', 'text', ['plain text', { kind: 'bytes', hex: 'ff00c328', originalBytes: 4 }, '']],
  fs: [
    'FixedString(4)',
    'text',
    ['abcd', { kind: 'bytes', hex: '00ff0102', originalBytes: 4 }, '\u0000\u0000\u0000\u0000']
  ],
  day: ['Date', 'date', ['2026-10-23', '2149-06-06', '1970-01-01']],
  day32: ['Date32', 'date', ['1900-01-01', '2299-12-31', '1970-01-01']],
  at: [
    "DateTime('UTC')",
    'timestamp',
    ['2026-10-23 12:00:00', '2106-02-07 06:28:15', '1970-01-01 00:00:00']
  ],
  at64: [
    "DateTime64(3, 'Asia/Tokyo')",
    'timestamp',
    ['2026-10-23 12:00:00.123', '1970-01-01 09:00:00.000', '1970-01-01 09:00:00.000']
  ],
  uid: [
    'UUID',
    'text',
    [
      '00000000-0000-0000-0000-000000000001',
      'ffffffff-ffff-ffff-ffff-ffffffffffff',
      '00000000-0000-0000-0000-000000000000'
    ]
  ],
  ip4: ['IPv4', 'text', ['192.0.2.1', '255.255.255.255', '0.0.0.0']],
  ip6: ['IPv6', 'text', ['2001:db8::1', '::', '::']],
  e8: ["Enum8('red' = 1, 'green' = 2)", 'text', ['red', 'green', 'red']],
  lc: ['LowCardinality(String)', 'text', ['low', '', 'low']],
  n: ['Nullable(Int32)', 'integer', ['7', '-1', null]],
  arr: ['Array(Int64)', 'json', ['[1,2,3]', '[-9223372036854775808,9223372036854775807]', '[]']],
  tup: [
    'Tuple(a Int32, b String)',
    'json',
    ['{"a":1,"b":"one"}', '{"a":-1,"b":""}', '{"a":0,"b":""}']
  ],
  m: ['Map(String, UInt64)', 'json', ['{"a":1,"b":2}', '{}', '{}']],
  'nested.k': ['Array(String)', 'json', ['["x"]', '["k1","k2"]', '[]']],
  doc: ['JSON', 'json', ['{"a":1,"b":{"c":[1,2]}}', '{"big":18446744073709551615,"s":"é"}', '{}']],
  dyn: ['Dynamic', 'json', ['42', '"dyn text"', null]],
  var: ['Variant(String, UInt64)', 'json', ['"text variant"', '18446744073709551615', null]],
  sagg: ['SimpleAggregateFunction(sum, UInt64)', 'other', ['10', '0', '0']]
};

for (const server of CH_SERVER_NAMES) {
  describe.skipIf(!up)(`ClickHouse values on ${server}`, () => {
    it('reads every value type with its exact text and category', async () => {
      const result = await read(server, 'reader', 'SELECT * FROM value_types ORDER BY id');
      expect(result.status).toBe('success');
      expect(result.notices).toBeUndefined();
      const table = tabularOf(result)!;
      const byName = new Map(table.columns.map((column) => [column.name, column]));
      for (const [name, [typeName, category, cells]] of Object.entries(EXPECTED)) {
        const column = byName.get(name);
        expect({ name, typeName: column?.typeName, category: column?.category as string }).toEqual({
          name,
          typeName,
          category
        });
        expect({ name, cells: table.rows.map((row) => row[column!.ordinal]) }).toEqual({
          name,
          cells
        });
      }
      expect(byName.get('at')?.timeZone).toBe('UTC');
      expect(byName.get('at64')?.timeZone).toBe('Asia/Tokyo');
      expect(byName.get('day')?.timeZone).toBeUndefined();
      // An aggregate state is the server's bytes, as a bytes cell.
      expect(table.rows[0]![byName.get('agg')!.ordinal]).toEqual({
        kind: 'bytes',
        hex: expect.stringMatching(/^(?:[0-9a-f]{2})+$/),
        originalBytes: expect.any(Number)
      });
    });

    it('keeps the text a\xff apart from the byte 0xff, and cuts long bytes', async () => {
      const result = await read(
        server,
        'reader',
        "SELECT 'a\\\\xff' AS t, unhex('ff') AS b, unhex(repeat('ff', 600000)) AS long"
      );
      expect(result.error).toBeUndefined();
      const [t, b, long] = tabularOf(result)!.rows[0]!;
      expect(t).toBe('a\\xff');
      expect(b).toEqual({ kind: 'bytes', hex: 'ff', originalBytes: 1 });
      // Over the value bound: the hex of its start, and the values are not complete.
      expect(long).toMatchObject({ kind: 'bytes', originalBytes: 600000 });
      expect((long as { hex: string }).hex.length).toBeLessThan(2 * 600000);
      expect(tabularOf(result)!.completeness).toMatchObject({ valuesComplete: false });
    });

    it('cuts a value over 1 MiB and says so', async () => {
      const result = await read(server, 'reader', "SELECT repeat('éé', 524288) AS big, 1 AS one");
      expect(result.error).toBeUndefined();
      const cell = tabularOf(result)!.rows[0]![0];
      expect(cell).toMatchObject({ kind: 'truncated', originalBytes: 2 * 1048576 });
      expect(tabularOf(result)!.completeness).toMatchObject({
        valuesComplete: false,
        reason: 'value-limit'
      });
    });

    it('tells a readonly = 1 user about a nested NaN too', async () => {
      const result = await read(server, 'readonly', 'SELECT [nan] AS a');
      expect(result.notices).toEqual([{ severity: 'NOTICE', message: READONLY_VALUES_NOTICE }]);
      expect(tabularOf(result)!.rows).toEqual([['[null]']]);
    });

    it('marks a nested value whose bytes are not UTF-8', async () => {
      const result = await read(server, 'reader', "SELECT [unhex('ff41')] AS a");
      expect(result.notices).toEqual([{ severity: 'NOTICE', message: NESTED_BYTES_NOTICE }]);
      expect(tabularOf(result)!.rows).toEqual([['["\uFFFDA"]']]);
    });

    it('tells a readonly = 1 user that NaN, infinity and trailing zeros were lost', async () => {
      const result = await read(server, 'readonly', 'SELECT f32, d9 FROM value_types ORDER BY id');
      expect(result.notices).toEqual([{ severity: 'NOTICE', message: READONLY_VALUES_NOTICE }]);
      expect(tabularOf(result)!.rows.map((row) => row[0])).toEqual(['1.5', null, '0']);
    });
  });
}
