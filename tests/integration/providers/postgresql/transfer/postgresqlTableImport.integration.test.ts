import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WriteStrategy } from '@shared/dataTransfer';
import {
  IMPORT_READ_ONLY_TEXT,
  IMPORT_TABLE_CHANGED_TEXT,
  type SqlImportMapping
} from '@shared/providers/sql/sqlTableImport';
import { activityRows } from '@tests/helpers/app/activityRows';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * Import into Table on the fixture: every value type of the export test from a CSV and a JSON
 * file, read back as the server's exact text; 1,200 rows in three batches; upsert by the key;
 * Clear table, then insert, which keeps the old rows when its first batch fails; a value the server
 * refuses at line 700, so 500 rows stay; a unique violation named by its line; a read-only profile
 * refused before any token; and a table that changed between the review and the start. One
 * `transfer` `import` row and no batch row. The tables belong to the writer role in the schema
 * `ta_import`.
 */

const up = await postgresFixtureUp();
const WRITER = FIXTURE_ROLES.writer;
const SERVERS = ['pg15', 'pg18'] as const;
type Server = (typeof SERVERS)[number];

async function admin<T>(server: Server, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

const SETUP = `
DROP SCHEMA IF EXISTS ta_import CASCADE;
CREATE SCHEMA ta_import AUTHORIZATION ${WRITER.user};
SET ROLE ${WRITER.user};
CREATE TYPE ta_import.mood AS ENUM ('ok', 'sad');
CREATE TABLE ta_import.every (
  id integer PRIMARY KEY, ok boolean, small smallint, big bigint, price numeric, ratio float8,
  note text, uid uuid, day date, at timestamptz, span interval, doc json, docb jsonb, raw bytea,
  mood ta_import.mood, nums integer[], tags text[]
);
CREATE TABLE ta_import.items (id integer PRIMARY KEY, v text NOT NULL, made timestamptz DEFAULT now());
CREATE TABLE ta_import.codes (id integer PRIMARY KEY, code varchar(5), c char(3), b bit(3));
CREATE TABLE ta_import.parent (id integer);
CREATE TABLE ta_import.child () INHERITS (ta_import.parent);
RESET ROLE;
`;

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, (client) => client.query(SETUP));
});
afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) {
    await admin(server, (client) => client.query('DROP SCHEMA IF EXISTS ta_import CASCADE'));
  }
});

let app: TestApp;
let dir: string;
beforeEach(async () => {
  app = await createTestApp(`pg-import-${Math.random().toString(36).slice(2, 8)}`);
  dir = mkdtempSync(join(tmpdir(), 'monghoul-pg-import-'));
});
afterEach(() => {
  app.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

async function profile(server: Server, accessMode: 'read-only' | 'read-write' = 'read-write') {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `import-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS[server].port,
        database: FIXTURE_DATABASE,
        username: WRITER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode
      },
      secrets: {
        password: { action: 'set', value: WRITER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

const table = (name: string) => ({
  version: 1 as const,
  providerId: 'postgresql' as const,
  kind: 'table' as const,
  database: FIXTURE_DATABASE,
  schema: 'ta_import',
  name
});

async function settled(operationId: string) {
  for (let i = 0; i < 600; i++) {
    const row = app.operationsModel.getAll().find((operation) => operation.id === operationId);
    if (row && row.status !== 'running') return row;
    await Bun.sleep(50);
  }
  throw new Error(`${operationId} did not settle`);
}

/** The preview, the review and the start of one import; answers the settled operation. */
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

const textOf = (server: Server, sql: string) =>
  admin(server, async (client) => (await client.query(sql)).rows);

const EVERY_TEXT = `SELECT id, ok::text, small::text, big::text, price::text, ratio::text, note, uid::text,
  day::text, at::text, span::text, doc::text, docb::text, encode(raw, 'hex') AS raw, mood::text,
  nums::text, tags::text FROM ta_import.every ORDER BY id`;

describe.skipIf(!up)('Import into Table on PostgreSQL', () => {
  for (const server of SERVERS) {
    it(`${server}: every value type from CSV and from JSON, read back exact`, async () => {
      await admin(server, (client) => client.query('TRUNCATE ta_import.every'));
      const connectionId = await profile(server);
      const csv = join(dir, 'every.csv');
      writeFileSync(
        csv,
        'id,ok,small,big,price,ratio,note,uid,day,at,span,doc,docb,raw,mood,nums,tags\n' +
          '1,true,-7,9223372036854775807,12345678901234567890.123456789,NaN,"a,b ""c""\nd",' +
          'a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d,2026-10-25,2026-10-25 14:30:00+00,1 day 02:00:00,' +
          '"{""k"": [1, 2.50]}","{""k"": 1}",\\x0a1b,ok,"{1,2}","{x,""y z""}"\n' +
          '2,,,,,,,,,,,,,,,,\n'
      );
      const done = await importFile(connectionId, 'every', csv, {
        format: 'csv',
        operationId: `csv-${server}`
      });
      expect(done.status).toBe('completed');
      const rows = await textOf(server, EVERY_TEXT);
      expect(rows[0]).toEqual({
        id: 1,
        ok: 'true',
        small: '-7',
        big: '9223372036854775807',
        price: '12345678901234567890.123456789',
        ratio: 'NaN',
        note: 'a,b "c"\nd',
        uid: 'a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d',
        day: '2026-10-25',
        at: '2026-10-25 14:30:00+00',
        span: '1 day 02:00:00',
        doc: '{"k": [1, 2.50]}',
        docb: '{"k": 1}',
        raw: '0a1b',
        mood: 'ok',
        nums: '{1,2}',
        tags: '{x,"y z"}'
      });
      expect(rows[1]).toMatchObject({ id: 2, ok: null, big: null, note: null, doc: null });

      const json = join(dir, 'every.json');
      writeFileSync(
        json,
        '[{"id": 3, "big": 9223372036854775806, "price": 0.10, "docb": {"n": 9007199254740993}, "nums": "{3}"}]'
      );
      expect(
        (
          await importFile(connectionId, 'every', json, {
            format: 'json',
            operationId: `json-${server}`
          })
        ).status
      ).toBe('completed');
      const three = (await textOf(server, EVERY_TEXT)).find((row) => row.id === 3);
      expect(three).toMatchObject({
        big: '9223372036854775806',
        price: '0.10',
        docb: '{"n": 9007199254740993}',
        nums: '{3}'
      });
      // One import row each, and no row for a batch.
      const imports = await activityRows(app.operationLogsModel, {
        categories: ['transfer'],
        actions: ['import'],
        mode: 'all'
      });
      expect(imports).toHaveLength(2);
      expect(
        await activityRows(app.operationLogsModel, { categories: ['mutation'], mode: 'all' })
      ).toEqual([]);
    });

    it(`${server}: 1,200 rows in three batches; upsert by the key; a bad value at line 700 keeps 500`, async () => {
      await admin(server, (client) => client.query('TRUNCATE ta_import.items'));
      const connectionId = await profile(server);
      const many = join(dir, 'many.csv');
      writeFileSync(
        many,
        `id,v\n${Array.from({ length: 1200 }, (_, i) => `${i + 1},v${i + 1}`).join('\n')}\n`
      );
      const done = await importFile(connectionId, 'items', many, {
        format: 'csv',
        operationId: `many-${server}`
      });
      expect(done.status).toBe('completed');
      expect((await textOf(server, 'SELECT count(*)::int AS n FROM ta_import.items'))[0]).toEqual({
        n: 1200
      });

      const upsert = join(dir, 'upsert.csv');
      writeFileSync(upsert, 'id,v\n1,changed\n5000,new\n');
      expect(
        (
          await importFile(connectionId, 'items', upsert, {
            format: 'csv',
            strategy: 'upsert',
            operationId: `upsert-${server}`
          })
        ).status
      ).toBe('completed');
      expect(
        await textOf(server, 'SELECT id, v FROM ta_import.items WHERE id IN (1, 5000) ORDER BY id')
      ).toEqual([
        { id: 1, v: 'changed' },
        { id: 5000, v: 'new' }
      ]);

      // Line 700 is the 699th row: an integer out of range, which only the server refuses.
      await admin(server, (client) => client.query('TRUNCATE ta_import.items'));
      const bad = join(dir, 'bad.csv');
      const lines = Array.from({ length: 800 }, (_, i) =>
        i === 698 ? '99999999999,bad' : `${i + 1},v${i + 1}`
      );
      writeFileSync(bad, `id,v\n${lines.join('\n')}\n`);
      const failed = await importFile(connectionId, 'items', bad, {
        format: 'csv',
        operationId: `bad-${server}`
      });
      expect(failed.status).toBe('failed');
      expect(failed.progressDescription).toContain('Stopped at line 700 of bad.csv');
      expect(failed.progressDescription).toContain('500 rows were imported before it, in 1 batch');
      expect((await textOf(server, 'SELECT count(*)::int AS n FROM ta_import.items'))[0]).toEqual({
        n: 500
      });
    });

    it(`${server}: a repeated key names its line; Clear table, then insert keeps the rows when it fails`, async () => {
      await admin(server, (client) =>
        client.query(
          "TRUNCATE ta_import.items; INSERT INTO ta_import.items (id, v) VALUES (1, 'old')"
        )
      );
      const connectionId = await profile(server);
      const dup = join(dir, 'dup.csv');
      writeFileSync(dup, 'id,v\n2,a\n3,b\n1,c\n');
      const unique = await importFile(connectionId, 'items', dup, {
        format: 'csv',
        operationId: `dup-${server}`
      });
      expect(unique.status).toBe('failed');
      expect(unique.progressDescription).toContain('Stopped at line 4 of dup.csv');
      // The clear runs in the first batch's transaction: its failure keeps the old row.
      const clearBad = join(dir, 'clear-bad.csv');
      writeFileSync(clearBad, 'id,v\n7,x\n8,\n');
      const cleared = await importFile(connectionId, 'items', clearBad, {
        format: 'csv',
        strategy: 'drop-insert',
        operationId: `clear-bad-${server}`
      });
      expect(cleared.status).toBe('failed');
      expect(await textOf(server, 'SELECT id, v FROM ta_import.items ORDER BY id')).toEqual([
        { id: 1, v: 'old' }
      ]);
      const clearGood = join(dir, 'clear-good.csv');
      writeFileSync(clearGood, 'id,v\n7,x\n');
      expect(
        (
          await importFile(connectionId, 'items', clearGood, {
            format: 'csv',
            strategy: 'drop-insert',
            operationId: `clear-good-${server}`
          })
        ).status
      ).toBe('completed');
      expect(await textOf(server, 'SELECT id, v FROM ta_import.items ORDER BY id')).toEqual([
        { id: 7, v: 'x' }
      ]);
    });

    it(`${server}: a read-only profile is refused; a table that changed after the review is refused`, async () => {
      const readOnly = await profile(server, 'read-only');
      const mapping = [
        { field: 'id', column: 'id' },
        { field: 'v', column: 'v' }
      ];
      expect(
        (
          await rejection(
            app.caller.sqlImport.prepare({
              connectionId: readOnly,
              locator: table('items'),
              strategy: 'insert',
              mapping
            })
          )
        ).message
      ).toBe(IMPORT_READ_ONLY_TEXT);
      const connectionId = await profile(server);
      const file = join(dir, 'late.csv');
      writeFileSync(file, 'id,v\n90,a\n');
      const grant = app.grant(file, 'read');
      const preview = await app.caller.sqlImport.preview({
        connectionId,
        locator: table('items'),
        grant,
        format: 'csv'
      });
      const review = await app.caller.sqlImport.prepare({
        connectionId,
        locator: table('items'),
        strategy: 'insert',
        mapping
      });
      await admin(server, (client) =>
        client.query('ALTER TABLE ta_import.items ADD COLUMN late text')
      );
      try {
        const changed = await rejection(
          app.caller.sqlImport.start({
            connectionId,
            locator: table('items'),
            grant,
            operationId: `late-${server}`,
            format: 'csv',
            strategy: 'insert',
            mapping,
            fingerprint: preview.table.fingerprint,
            writeReviewToken: review.token
          })
        );
        expect(changed.message).toBe(IMPORT_TABLE_CHANGED_TEXT);
      } finally {
        await admin(server, (client) =>
          client.query('ALTER TABLE ta_import.items DROP COLUMN late')
        );
      }
    });

    it(`${server}: a value too long for its column stops the import at its line`, async () => {
      await admin(server, (client) => client.query('TRUNCATE ta_import.codes'));
      const connectionId = await profile(server);
      // A value that fits, then one that does not: an explicit cast would cut it with no error.
      for (const [column, fits, tooLong] of [
        ['code', 'ok', 'abcdefgh'],
        ['c', 'ok', 'abcd'],
        ['b', '101', '10101']
      ] as const) {
        const file = join(dir, `long-${column}.csv`);
        writeFileSync(file, `id,${column}\n1,${fits}\n2,${tooLong}\n`);
        const failed = await importFile(connectionId, 'codes', file, {
          format: 'csv',
          operationId: `long-${column}-${server}`
        });
        expect({ column, status: failed.status }).toEqual({ column, status: 'failed' });
        expect(failed.progressDescription).toContain(`Stopped at line 3 of long-${column}.csv`);
        // The batch rolled back: no cut value is in the table.
        expect((await textOf(server, 'SELECT count(*)::int AS n FROM ta_import.codes'))[0]).toEqual(
          {
            n: 0
          }
        );
      }
    });

    it(`${server}: Clear table, then insert clears the table's own rows, not a child's`, async () => {
      await admin(server, (client) =>
        client.query(
          'TRUNCATE ta_import.parent, ta_import.child; INSERT INTO ta_import.parent VALUES (1); INSERT INTO ta_import.child VALUES (2)'
        )
      );
      const connectionId = await profile(server);
      const file = join(dir, 'parent.csv');
      writeFileSync(file, 'id\n7\n');
      expect(
        (
          await importFile(connectionId, 'parent', file, {
            format: 'csv',
            strategy: 'drop-insert',
            operationId: `parent-${server}`
          })
        ).status
      ).toBe('completed');
      expect(await textOf(server, 'SELECT id FROM ONLY ta_import.parent ORDER BY id')).toEqual([
        { id: 7 }
      ]);
      expect(await textOf(server, 'SELECT id FROM ta_import.child ORDER BY id')).toEqual([
        { id: 2 }
      ]);
    });
  }
});
