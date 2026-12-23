import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WriteStrategy } from '@shared/dataTransfer';
import {
  CLICKHOUSE_UPSERT_TEXT,
  IMPORT_READ_ONLY_TEXT,
  type SqlImportMapping
} from '@shared/providers/sql/sqlTableImport';
import {
  insertStatementOf,
  tsvBody
} from '@sidecar/providers/clickhouse/transfer/clickhouseImportStatements';
import {
  IMPORT_SETTINGS,
  IMPORT_TTL_TEXT
} from '@sidecar/providers/clickhouse/transfer/clickhouseTableImport';
import { activityRows } from '@tests/helpers/app/activityRows';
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
 * Import into Table on the ClickHouse fixture: every checked value type and text escape from a CSV
 * file and a JSON file, read back exact; 12,000 rows in three batches of 5,000; a bad value the
 * import refuses, so the batches before it stay and nothing of its batch is sent; a value only the
 * server refuses, which leaves the batch's outcome unknown; Clear table, then insert; NULL into a
 * non-Nullable column refused; a computed column refused; Upsert refused; a read-only profile
 * refused; a Memory and a Log table; a materialized view under the table does not change the count.
 * Also: an Array and a Map column are refused; a time at each end of its range reads back exact
 * and one past it is refused with its line; a float that overflows, a leading zero and an IPv6
 * zone are refused; the import's settings win over each input setting a server user's profile can
 * hold, and a settings constraint on one of them fails the batch with nothing written, not
 * unknown. The admin user makes and drops the suite's own database with its tables; the writer
 * user imports.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('tableimport');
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
  return text.replace(/\n$/, '');
}

const names = {
  types: `si08_${RUN}_types`,
  rows: `si08_${RUN}_rows`,
  computed: `si08_${RUN}_computed`,
  mem: `si08_${RUN}_mem`,
  log: `si08_${RUN}_log`,
  src: `si08_${RUN}_src`,
  mvt: `si08_${RUN}_mvt`,
  mv: `si08_${RUN}_mv`,
  edge: `si08_${RUN}_edge`,
  pinned: `si08_${RUN}_pinned`
} as const;

/** The suite's tables, made one after another: the view needs its source and its target. */
const TABLES = [
  `CREATE TABLE ${DB}.${names.types} (id UInt32, i8 Int8, u64 UInt64, f64 Float64,
    d Decimal(9, 2), flag Bool, s String, fs FixedString(4), day Date, at DateTime('UTC'),
    at64 DateTime64(3, 'UTC'), uid UUID, ip4 IPv4, e8 Enum8('red' = 1, 'green' = 2),
    lc LowCardinality(String), n Nullable(Int32), arr Array(Int64), m Map(String, UInt64))
    ENGINE = MergeTree ORDER BY id`,
  `CREATE TABLE ${DB}.${names.rows} (id UInt32, v String, m Map(String, UInt64),
    CONSTRAINT no_boom CHECK v != 'boom') ENGINE = MergeTree ORDER BY id`,
  `CREATE TABLE ${DB}.${names.edge} (id UInt32, at DateTime('UTC'), local DateTime,
    tokyo DateTime('Asia/Tokyo'), at64 DateTime64(3, 'UTC'), f32 Float32, f64 Float64, ip6 IPv6)
    ENGINE = MergeTree ORDER BY id`,
  `CREATE TABLE ${DB}.${names.pinned} (k UInt32, s Nullable(String), t String DEFAULT 'dflt',
    at DateTime('UTC'), e Enum8('2' = 1, '1' = 2)) ENGINE = MergeTree ORDER BY k`,
  `CREATE TABLE ${DB}.${names.computed} (id UInt32, label String DEFAULT 'none',
    day Date MATERIALIZED today(), calc String ALIAS concat('x', label)) ENGINE = MergeTree ORDER BY id`,
  `CREATE TABLE ${DB}.${names.mem} (id UInt32, s String) ENGINE = Memory`,
  `CREATE TABLE ${DB}.${names.log} (id UInt32, s String) ENGINE = Log`,
  `CREATE TABLE ${DB}.${names.src} (id UInt32, s String) ENGINE = MergeTree ORDER BY id`,
  `CREATE TABLE ${DB}.${names.mvt} (id UInt32, s String) ENGINE = MergeTree ORDER BY id`,
  `CREATE MATERIALIZED VIEW ${DB}.${names.mv} TO ${DB}.${names.mvt} AS SELECT id, s FROM ${DB}.${names.src}`
];

let app: TestApp;
let dir: string;

describe.skipIf(!up)('Import into Table on ClickHouse', () => {
  beforeAll(async () => {
    await suite.create();
    for (const server of CH_SERVER_NAMES) {
      for (const sql of TABLES) await asAdmin(server, sql);
    }
  });
  afterAll(() => suite.drop());
  beforeEach(async () => {
    app = await createTestApp(`ch-import-${Math.random().toString(36).slice(2, 8)}`);
    dir = mkdtempSync(join(tmpdir(), 'monghoul-ch-import-'));
  });
  afterEach(() => {
    app.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  async function profile(
    server: ChFixtureServer,
    accessMode: 'read-only' | 'read-write' = 'read-write',
    login: { user: string; password: string } = CH_FIXTURE_USERS.writer
  ) {
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'clickhouse',
        name: `ch-import-${Math.random().toString(36).slice(2, 8)}`,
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

  const table = (name: string) => ({
    version: 1 as const,
    providerId: 'clickhouse' as const,
    kind: 'table' as const,
    database: DB,
    name
  });

  async function settled(operationId: string) {
    for (let i = 0; i < 1200; i++) {
      const row = app.operationsModel.getAll().find((operation) => operation.id === operationId);
      if (row && row.status !== 'running') return row;
      await Bun.sleep(50);
    }
    throw new Error(`${operationId} did not settle`);
  }

  async function importFile(
    connectionId: string,
    name: string,
    file: string,
    options: {
      format: 'csv' | 'json';
      strategy?: WriteStrategy;
      operationId: string;
      mapping?: SqlImportMapping[];
    }
  ) {
    const grant = app.grant(file, 'read');
    const preview = await app.caller.sqlImport.preview({
      connectionId,
      locator: table(name),
      grant,
      format: options.format
    });
    const mapping = options.mapping ?? preview.suggested;
    const strategy = options.strategy ?? 'insert';
    const review = await app.caller.sqlImport.prepare({
      connectionId,
      locator: table(name),
      strategy,
      mapping
    });
    await app.caller.sqlImport.start({
      connectionId,
      locator: table(name),
      grant,
      operationId: options.operationId,
      format: options.format,
      strategy,
      mapping,
      fingerprint: preview.table.fingerprint,
      writeReviewToken: review.token
    });
    return settled(options.operationId);
  }

  const count = async (server: ChFixtureServer, name: string) =>
    Number(await asAdmin(server, `SELECT count() FROM ${DB}.${name}`));

  for (const server of CH_SERVER_NAMES) {
    it(`${server}: every checked type and text escape from CSV and JSON, read back exact`, async () => {
      const connectionId = await profile(server);
      const csv = join(dir, 'types.csv');
      writeFileSync(
        csv,
        'id,i8,u64,f64,d,flag,s,fs,day,at,at64,uid,ip4,e8,lc,n,arr,m\n' +
          '1,-128,18446744073709551615,1.5,12.50,true,"a,b ""q""\ttab\nline \\ back \\N",abcd,' +
          '2149-06-06,2026-10-25 14:30:00,2026-10-25 14:30:00.123,' +
          '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f,10.0.0.255,green,ünï,,"[1,2]","{\'a\':1}"\n'
      );
      const done = await importFile(connectionId, names.types, csv, {
        format: 'csv',
        operationId: `types-${server}-${RUN}`
      });
      expect(done.status).toBe('completed');
      // The server reads an Array or a Map field with its own quoted-text rules, so the map leaves
      // them out and they keep their default.
      const grant = app.grant(csv, 'read');
      const preview = await app.caller.sqlImport.preview({
        connectionId,
        locator: table(names.types),
        grant,
        format: 'csv'
      });
      expect(preview.table.columns.filter((c) => c.refusal !== null).map((c) => c.refusal)).toEqual(
        [
          'arr has the type Array, which the import cannot write exactly.',
          'm has the type Map, which the import cannot write exactly.'
        ]
      );
      expect(preview.suggested.map((m) => m.column)).not.toContain('arr');
      const json = join(dir, 'types.json');
      writeFileSync(
        json,
        '[{"id": 2, "i8": 127, "u64": 18446744073709551614, "f64": 2, "d": 0.10, "flag": false, ' +
          '"s": "", "fs": "ab", "day": "1970-01-01", "at": "2026-01-01 00:00:00", ' +
          '"at64": "2026-01-01 00:00:00", "uid": "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f", ' +
          '"ip4": "1.2.3.4", "e8": "red", "lc": "x", "n": 7, "arr": "[]", "m": "{}"}]'
      );
      expect(
        (
          await importFile(connectionId, names.types, json, {
            format: 'json',
            operationId: `types-json-${server}-${RUN}`
          })
        ).status
      ).toBe('completed');
      const text = await asAdmin(
        server,
        `SELECT * FROM ${DB}.${names.types} ORDER BY id FORMAT TabSeparated`
      );
      expect(text.split('\n')).toEqual([
        [
          '1',
          '-128',
          '18446744073709551615',
          '1.5',
          '12.5',
          'true',
          'a,b "q"\\ttab\\nline \\\\ back \\\\N',
          'abcd',
          '2149-06-06',
          '2026-10-25 14:30:00',
          '2026-10-25 14:30:00.123',
          '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
          '10.0.0.255',
          'green',
          'ünï',
          '\\N',
          '[]',
          '{}'
        ].join('\t'),
        [
          '2',
          '127',
          '18446744073709551614',
          '2',
          '0.1',
          'false',
          '',
          'ab\\0\\0',
          '1970-01-01',
          '2026-01-01 00:00:00',
          '2026-01-01 00:00:00.000',
          '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
          '1.2.3.4',
          'red',
          'x',
          '7',
          '[]',
          '{}'
        ].join('\t')
      ]);
      // One import row each, and no row for a batch.
      expect(
        await activityRows(app.operationLogsModel, {
          categories: ['transfer'],
          actions: ['import'],
          mode: 'all'
        })
      ).toHaveLength(2);
      expect(
        await activityRows(app.operationLogsModel, { categories: ['mutation'], mode: 'all' })
      ).toEqual([]);
    }, 60_000);

    it(`${server}: 12,000 rows in three batches; a refused value keeps the batches before it; a server refusal is unknown`, async () => {
      await asAdmin(server, `TRUNCATE TABLE ${DB}.${names.rows}`);
      const connectionId = await profile(server);
      const many = join(dir, 'many.csv');
      const line = (i: number) => `${i},v${i},{}`;
      writeFileSync(
        many,
        `id,v,m\n${Array.from({ length: 12_000 }, (_, i) => line(i + 1)).join('\n')}\n`
      );
      const done = await importFile(connectionId, names.rows, many, {
        format: 'csv',
        operationId: `many-${server}-${RUN}`
      });
      expect(done.status).toBe('completed');
      expect(await count(server, names.rows)).toBe(12_000);
      expect(
        await asAdmin(
          server,
          `SELECT count() FROM system.parts WHERE database = '${DB}' AND table = '${names.rows}' AND active`
        )
      ).not.toBe('0');

      // Line 7,001 is the 7,000th row, in the second batch: an id the import refuses.
      await asAdmin(server, `TRUNCATE TABLE ${DB}.${names.rows}`);
      const bad = join(dir, 'bad.csv');
      const lines = Array.from({ length: 8_000 }, (_, i) =>
        i === 6_999 ? '-5,bad,{}' : line(i + 1)
      );
      writeFileSync(bad, `id,v,m\n${lines.join('\n')}\n`);
      const refused = await importFile(connectionId, names.rows, bad, {
        format: 'csv',
        operationId: `bad-${server}-${RUN}`
      });
      expect(refused.status).toBe('failed');
      expect(refused.progressDescription).toContain('Stopped at line 7001 of bad.csv');
      expect(refused.progressDescription).toContain(
        '5,000 rows were imported before it, in 1 batch'
      );
      expect(await count(server, names.rows)).toBe(5_000);

      // A value only the server refuses (a CHECK constraint): the batch is unknown.
      await asAdmin(server, `TRUNCATE TABLE ${DB}.${names.rows}`);
      const server2 = join(dir, 'server.csv');
      writeFileSync(server2, 'id,v,m\n1,a,{}\n2,boom,{}\n');
      const unknown = await importFile(connectionId, names.rows, server2, {
        format: 'csv',
        operationId: `server-${server}-${RUN}`
      });
      // The stored text names no value: the toast has the server's text.
      expect(unknown.status).toBe('failed');
      expect(unknown.progressDescription).toContain('outcome unknown');
    }, 120_000);

    it(`${server}: Clear table, then insert; a refused first batch keeps the rows; NULL and computed columns`, async () => {
      await asAdmin(server, `TRUNCATE TABLE ${DB}.${names.mem}`);
      await asAdmin(server, `INSERT INTO ${DB}.${names.mem} VALUES (1, 'old')`);
      const connectionId = await profile(server);
      // A bad first row: nothing is sent, so the TRUNCATE never runs.
      const bad = join(dir, 'clear-bad.csv');
      writeFileSync(bad, 'id,s\nx,a\n');
      const kept = await importFile(connectionId, names.mem, bad, {
        format: 'csv',
        strategy: 'drop-insert',
        operationId: `clear-bad-${server}-${RUN}`
      });
      expect(kept.status).toBe('failed');
      expect(await asAdmin(server, `SELECT s FROM ${DB}.${names.mem}`)).toBe('old');
      const good = join(dir, 'clear.csv');
      writeFileSync(good, 'id,s\n2,new\n3,newer\n');
      const cleared = await importFile(connectionId, names.mem, good, {
        format: 'csv',
        strategy: 'drop-insert',
        operationId: `clear-${server}-${RUN}`
      });
      expect(cleared.status).toBe('completed');
      expect(await asAdmin(server, `SELECT s FROM ${DB}.${names.mem} ORDER BY id`)).toBe(
        'new\nnewer'
      );
      // A Log table takes rows too; an empty cell into a non-Nullable String is refused.
      const nulls = join(dir, 'null.csv');
      writeFileSync(nulls, 'id,s\n1,a\n2,\n');
      const nulled = await importFile(connectionId, names.log, nulls, {
        format: 'csv',
        operationId: `null-${server}-${RUN}`
      });
      expect(nulled.status).toBe('failed');
      expect(nulled.progressDescription).toContain('s is not Nullable, so it cannot be empty.');
      expect(await count(server, names.log)).toBe(0);
      // A MATERIALIZED and an ALIAS column take no value; a DEFAULT column may stay out.
      const grant = app.grant(good, 'read');
      const preview = await app.caller.sqlImport.preview({
        connectionId,
        locator: table(names.computed),
        grant,
        format: 'csv'
      });
      expect(preview.table.columns.map((c) => [c.name, c.refusal !== null])).toEqual([
        ['id', false],
        ['label', false],
        ['day', true],
        ['calc', true]
      ]);
      const computed = await rejection<TRPCError>(
        app.caller.sqlImport.prepare({
          connectionId,
          locator: table(names.computed),
          strategy: 'insert',
          mapping: [{ field: 'id', column: 'day' }]
        })
      );
      expect(computed.message).toBe('day is a MATERIALIZED column: the server computes it.');
    }, 60_000);

    it(`${server}: a time at each end of its range reads back exact; a value past it is refused with its line`, async () => {
      await asAdmin(server, `TRUNCATE TABLE ${DB}.${names.edge}`);
      const connectionId = await profile(server);
      const header = 'id,at,local,tokyo,at64,f32,f64,ip6\n';
      const good = join(dir, 'edge.csv');
      writeFileSync(
        good,
        header +
          '1,1970-01-01 00:00:00,1970-01-01 00:00:00,1970-01-01 09:00:00,1900-01-01 00:00:00.000,3.4028234e38,1e308,::1\n' +
          '2,2106-02-07 06:28:15,2106-02-07 06:28:15,2106-02-07 15:28:15,2299-12-31 23:59:59.999,-1e-38,5e-324,fe80::1\n'
      );
      const done = await importFile(connectionId, names.edge, good, {
        format: 'csv',
        operationId: `edge-${server}-${RUN}`
      });
      expect(done.status).toBe('completed');
      expect(
        await asAdmin(
          server,
          `SELECT id, toUnixTimestamp(at), toUnixTimestamp(local), toUnixTimestamp(tokyo), at64 FROM ${DB}.${names.edge} ORDER BY id FORMAT TabSeparated`
        )
      ).toBe(
        '1\t0\t0\t0\t1900-01-01 00:00:00.000\n2\t4294967295\t4294967295\t4294967295\t2299-12-31 23:59:59.999'
      );
      // Each value past its range, one file each: the line is named and nothing is sent.
      const ok = '1970-01-01 00:00:00';
      const row = (over: Partial<Record<string, string>>) =>
        [
          '3',
          over['at'] ?? ok,
          over['local'] ?? ok,
          over['tokyo'] ?? '1970-01-01 09:00:00',
          over['at64'] ?? '2000-01-01 00:00:00.000',
          over['f32'] ?? '1',
          over['f64'] ?? '1',
          over['ip6'] ?? '::1'
        ].join(',');
      const cases: [Partial<Record<string, string>>, string][] = [
        [{ at: '1969-12-31 23:59:59' }, 'at needs a time from 1970-01-01 00:00:00'],
        [{ at: '2106-02-07 06:28:16' }, 'at needs a time from 1970-01-01 00:00:00'],
        // The session's zone on the fixture is UTC.
        [{ local: '1969-12-31 23:59:59' }, 'local needs a time from 1970-01-01 00:00:00'],
        [{ tokyo: '1970-01-01 08:59:59' }, 'The server reads it in Asia/Tokyo.'],
        [{ at64: '1899-12-31 23:59:59.999' }, 'at64 needs a time from 1900-01-01 00:00:00'],
        [{ at64: '2300-01-01 00:00:00.000' }, 'at64 needs a time from 1900-01-01 00:00:00'],
        [{ f32: '1e40' }, 'f32 is too large for Float32.'],
        [{ f64: '1e400' }, 'f64 is too large for Float64.'],
        [{ f64: '1e-400' }, 'f64 is too small for Float64'],
        [{ ip6: 'fe80::1%eth0' }, 'ip6 needs an IPv6 address.']
      ];
      for (const [index, [over, text]] of cases.entries()) {
        const bad = join(dir, `edge-bad-${index}.csv`);
        writeFileSync(bad, `${header}${row(over)}\n`);
        const refused = await importFile(connectionId, names.edge, bad, {
          format: 'csv',
          operationId: `edge-bad-${index}-${server}-${RUN}`
        });
        expect({ index, status: refused.status }).toEqual({ index, status: 'failed' });
        expect(refused.progressDescription).toContain('Stopped at line 2 of');
        expect(refused.progressDescription).toContain(text);
      }
      const zero = join(dir, 'edge-zero.csv');
      writeFileSync(zero, `${header}${row({}).replace(/^3,/, '007,')}\n`);
      const leading = await importFile(connectionId, names.edge, zero, {
        format: 'csv',
        operationId: `edge-zero-${server}-${RUN}`
      });
      expect(leading.progressDescription).toContain(
        'id needs a whole number with no leading zero.'
      );
      expect(await count(server, names.edge)).toBe(2);
    }, 120_000);

    it(`${server}: the import's settings win over each input setting a server user's profile can hold`, async () => {
      // The profile's setting goes first in the URL and the import's after it, as the writer sends
      // them; the server takes the last. No profile of the fixture changes.
      const columns = [
        { name: 'k', type: 'UInt32', defaultKind: '', inKey: true },
        { name: 's', type: 'Nullable(String)', defaultKind: '', inKey: false },
        { name: 't', type: 'String', defaultKind: 'DEFAULT', inKey: false },
        { name: 'at', type: "DateTime('UTC')", defaultKind: '', inKey: false },
        { name: 'e', type: "Enum8('2' = 1, '1' = 2)", defaultKind: '', inKey: false }
      ];
      // A backslash (TabSeparatedRaw doubles it) and an enum label that is a number of the enum
      // (input_format_tsv_enum_as_number reads it as the number).
      const built = tsvBody(columns, [
        ['1', 'k\\b', 's', '2026-10-25 14:30:00', '1'],
        ['2', null, '', '2026-10-25 14:30:01', '2'],
        ['3', 'NULL', 't', '2026-10-25 14:30:02', '1']
      ]);
      if (!built.ok) throw new Error(built.message);
      const statement = insertStatementOf({ database: DB, name: names.pinned }, [
        'k',
        's',
        't',
        'at',
        'e'
      ]);
      const admin = CH_FIXTURE_USERS.admin;
      const hostile: [string, string][] = [
        ['input_format_allow_errors_ratio', '0.5'],
        ['input_format_tsv_skip_first_lines', '1'],
        ['format_tsv_null_representation', 'NULL'],
        ['input_format_tsv_empty_as_default', '1'],
        ['input_format_tsv_crlf_end_of_line', '1'],
        ['input_format_tsv_allow_variable_number_of_columns', '1'],
        ['input_format_tsv_detect_header', '1'],
        ['date_time_input_format', 'best_effort'],
        ['input_format_tsv_enum_as_number', '1'],
        // 26.3 has no input_format: the writer drops it there (on 115).
        ...(server === 'ch268'
          ? ([
              ['input_format', 'TabSeparatedRaw'],
              ['input_format', 'TabSeparatedWithNames']
            ] as [string, string][])
          : [])
      ];
      const send = (setting: string, value: string, body: Uint8Array) => {
        const url = new URL(`http://${host}:${CH_SERVERS[server].port}/`);
        url.searchParams.set('query', statement);
        url.searchParams.set(setting, value);
        url.searchParams.set('wait_end_of_query', '1');
        for (const [key, pinned] of Object.entries(IMPORT_SETTINGS)) {
          if (key === 'input_format' && server === 'ch263') continue;
          url.searchParams.set(key, String(pinned));
        }
        return fetch(url, {
          method: 'POST',
          headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
          body
        });
      };
      for (const [setting, value] of hostile) {
        await asAdmin(server, `TRUNCATE TABLE ${DB}.${names.pinned}`);
        const response = await send(setting, value, built.body);
        expect({ setting, status: response.status, body: await response.text() }).toEqual({
          setting,
          status: 200,
          body: ''
        });
        expect({
          setting,
          rows: await asAdmin(
            server,
            `SELECT k, s, t, at, e FROM ${DB}.${names.pinned} ORDER BY k FORMAT TabSeparated`
          )
        }).toEqual({
          setting,
          rows: '1\tk\\\\b\ts\t2026-10-25 14:30:00\t1\n2\t\\N\t\t2026-10-25 14:30:01\t2\n3\tNULL\tt\t2026-10-25 14:30:02\t1'
        });
      }
      // The basic date form refuses a text that best_effort would read.
      await asAdmin(server, `TRUNCATE TABLE ${DB}.${names.pinned}`);
      const iso = new TextEncoder().encode('4\tx\ty\t2026-10-25T14:30:00Z\t1\n');
      const refused = await send('date_time_input_format', 'best_effort', iso);
      await refused.text();
      expect(refused.status).not.toBe(200);
      expect(await asAdmin(server, `SELECT count() FROM ${DB}.${names.pinned}`)).toBe('0');
    }, 60_000);

    it(`${server}: Upsert and a read-only profile are refused; a view under the table does not change the count`, async () => {
      const connectionId = await profile(server);
      const upsert = await rejection<TRPCError>(
        app.caller.sqlImport.prepare({
          connectionId,
          locator: table(names.src),
          strategy: 'upsert',
          mapping: [{ field: 'id', column: 'id' }]
        })
      );
      expect(upsert.message).toBe(CLICKHOUSE_UPSERT_TEXT);
      const readOnly = await profile(server, 'read-only');
      const refused = await rejection<TRPCError>(
        app.caller.sqlImport.prepare({
          connectionId: readOnly,
          locator: table(names.src),
          strategy: 'insert',
          mapping: [{ field: 'id', column: 'id' }]
        })
      );
      expect(refused.message).toBe(IMPORT_READ_ONLY_TEXT);
      const file = join(dir, 'viewed.csv');
      writeFileSync(file, 'id,s\n1,a\n2,b\n3,c\n');
      const done = await importFile(connectionId, names.src, file, {
        format: 'csv',
        operationId: `viewed-${server}-${RUN}`
      });
      expect(done.status).toBe('completed');
      expect(done.progressDescription).toContain('3 rows');
      expect(await count(server, names.mvt)).toBe(3);
    }, 60_000);

    it(`${server}: a table with an expired TTL drops rows at the insert, and the toast says so`, async () => {
      const name = `ttl_${RUN}`;
      await asAdmin(
        server,
        `CREATE TABLE ${DB}.${name} (id UInt32, d DateTime) ENGINE = MergeTree ORDER BY id TTL d + INTERVAL 1 DAY`
      );
      const connectionId = await profile(server);
      const file = join(dir, 'ttl.csv');
      writeFileSync(file, 'id,d\n1,2001-01-01 00:00:00\n2,2099-01-01 00:00:00\n');
      const operationId = `ttl-${server}-${RUN}`;
      const done = await importFile(connectionId, name, file, { format: 'csv', operationId });
      expect(done.status).toBe('completed');
      // The server counts the dropped row as written; the table holds one.
      expect(await count(server, name)).toBe(1);
      const toast = (
        app.operationsModel as unknown as {
          operations: Map<string, { taskInfo: { onSuccess?: { payload: { message: string } }[] } }>;
        }
      ).operations.get(operationId)?.taskInfo.onSuccess?.[0]?.payload.message;
      expect(toast).toBe(`Imported 2 rows into ${name}. ${IMPORT_TTL_TEXT}`);
    }, 60_000);

    it(`${server}: a settings constraint on an import setting fails the batch, not unknown`, async () => {
      // A user of this run whose profile holds input_format_null_as_default as a constant: the
      // server refuses the import's 0 before it reads a row.
      const login = { user: `si08_${RUN}_const`, password: `si08-${RUN}-pw` };
      await asAdmin(
        server,
        `CREATE USER ${login.user} IDENTIFIED WITH plaintext_password BY '${login.password}' SETTINGS input_format_null_as_default = 1 CONST`
      );
      try {
        await asAdmin(server, `GRANT SELECT, INSERT ON ${DB}.* TO ${login.user}`);
        await asAdmin(server, `TRUNCATE TABLE ${DB}.${names.mem}`);
        const connectionId = await profile(server, 'read-write', login);
        const file = join(dir, 'constrained.csv');
        writeFileSync(file, 'id,s\n1,a\n2,b\n');
        const done = await importFile(connectionId, names.mem, file, {
          format: 'csv',
          operationId: `constrained-${server}-${RUN}`
        });
        expect(done.status).toBe('failed');
        expect(done.progressDescription).not.toContain('outcome unknown');
        expect(await count(server, names.mem)).toBe(0);
      } finally {
        await asAdmin(server, `DROP USER IF EXISTS ${login.user}`);
      }
    }, 60_000);
  }
});
