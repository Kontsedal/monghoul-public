import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { WriteStrategy } from '@shared/dataTransfer';
import {
  IMPORT_READ_ONLY_TEXT,
  IMPORT_TABLE_CHANGED_TEXT,
  IMPORT_TABLE_ONLY_TEXT,
  type SqlImportMapping
} from '@shared/providers/sql/sqlTableImport';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { sqliteClearReferencedText } from '@sidecar/providers/sqlite/host/sqliteHostEdits';
import {
  SQLITE_GENERATED_COLUMN_TEXT,
  SQLITE_NO_KEY_UPSERT_TEXT
} from '@sidecar/providers/sqlite/transfer/sqliteTableImport';
import { activityRows } from '@tests/helpers/app/activityRows';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Import into Table on a SQLite file, through the routes: CSV and JSON values as the columns'
 * affinity stores them, a 64-bit integer exact, a rowid alias left out of the map; 1,200 rows in
 * three batches; upsert by the key; Clear table, then insert; a row SQLite refuses rolls its batch
 * back and keeps the batches before it; a generated column and a view are refused; a table with no
 * key has no upsert; a read-only profile is refused; a table that changed after the preview is
 * refused. One `transfer` `import` row and no batch row. Export Table through the routes too, which
 * names the SQLite profile.
 */

let app: TestApp;
let dir = '';
let seed = '';
let file = '';
let count = 0;
type TrpcError = { code: string; message: string };

beforeAll(() => {
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-import-'));
  seed = join(dir, 'seed.db');
  const db = new Database(seed, { create: true });
  db.run(
    "CREATE TABLE items (id INTEGER PRIMARY KEY, v TEXT NOT NULL, n INTEGER, r REAL, loose, CHECK (v <> 'bad'))"
  );
  db.run('CREATE TABLE plain (a TEXT, b TEXT)');
  db.run(
    'CREATE TABLE gen (id INTEGER PRIMARY KEY, a INTEGER, twice INTEGER GENERATED ALWAYS AS (a * 2))'
  );
  db.run('CREATE VIEW recent AS SELECT * FROM items');
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-import-${Math.random().toString(36).slice(2, 8)}`);
  file = join(dir, `copy-${++count}.db`);
  copyFileSync(seed, file);
});
afterEach(() => app.cleanup());

async function profile(accessMode: 'read-only' | 'read-write' = 'read-write') {
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: `Import ${++count}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  return view.id;
}

const table = (name: string, kind: 'table' | 'view' = 'table') => ({
  version: 1 as const,
  providerId: 'sqlite' as const,
  kind,
  name
});

const rowsOf = (sql: string) => {
  const db = new Database(file, { safeIntegers: true });
  try {
    return db.query(sql).values() as unknown[][];
  } finally {
    db.close();
  }
};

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
  path: string,
  options: {
    format: 'csv' | 'json';
    strategy?: WriteStrategy;
    mapping?: SqlImportMapping[];
    beforeStart?: () => void;
  }
) {
  const grant = app.grant(path, 'read');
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
  options.beforeStart?.();
  const operationId = `import-${++count}`;
  await app.caller.sqlImport.start({
    connectionId,
    locator: table(name),
    grant,
    operationId,
    format: options.format,
    strategy,
    mapping,
    fingerprint: preview.table.fingerprint,
    writeReviewToken: review.token
  });
  return { preview, review, done: await settled(operationId) };
}

describe('Import into Table on SQLite', () => {
  it('CSV and JSON values by affinity, a 64-bit integer exact, the rowid alias left out', async () => {
    const connectionId = await profile();
    const csv = join(dir, `items-${count}.csv`);
    writeFileSync(csv, 'v,n,r,loose\n"a,b ""c""",9223372036854775807,1.5,42\nplain,,,text\n');
    const first = await importFile(connectionId, 'items', csv, { format: 'csv' });
    expect(first.done.status).toBe('completed');
    // The rowid alias takes a value from SQLite, so the map may leave it out.
    expect(first.preview.table.columns.find((column) => column.name === 'id')).toMatchObject({
      hasDefault: true,
      inKey: true
    });
    expect(
      rowsOf('SELECT id, v, n, typeof(n), r, loose, typeof(loose) FROM items ORDER BY id')
    ).toEqual([
      [1n, 'a,b "c"', 9223372036854775807n, 'integer', 1.5, 42n, 'integer'],
      [2n, 'plain', null, 'null', null, 'text', 'text']
    ]);
    const json = join(dir, `items-${count}.json`);
    writeFileSync(json, '[{"id": 10, "v": "j", "n": 9007199254740993, "loose": "7"}]');
    expect((await importFile(connectionId, 'items', json, { format: 'json' })).done.status).toBe(
      'completed'
    );
    expect(rowsOf('SELECT n, loose, typeof(loose) FROM items WHERE id = 10')).toEqual([
      [9007199254740993n, 7n, 'integer']
    ]);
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

  it('1,200 rows in three batches; upsert by the key; Clear table, then insert', async () => {
    const connectionId = await profile();
    const many = join(dir, `many-${count}.csv`);
    writeFileSync(
      many,
      `id,v\n${Array.from({ length: 1200 }, (_, i) => `${i + 1},v${i + 1}`).join('\n')}\n`
    );
    expect((await importFile(connectionId, 'items', many, { format: 'csv' })).done.status).toBe(
      'completed'
    );
    expect(rowsOf('SELECT count(*) FROM items')).toEqual([[1200n]]);
    const upsert = join(dir, `upsert-${count}.csv`);
    writeFileSync(upsert, 'id,v\n1,changed\n5000,new\n');
    const up = await importFile(connectionId, 'items', upsert, {
      format: 'csv',
      strategy: 'upsert'
    });
    expect(up.done.status).toBe('completed');
    expect(rowsOf('SELECT id, v FROM items WHERE id IN (1, 5000) ORDER BY id')).toEqual([
      [1n, 'changed'],
      [5000n, 'new']
    ]);
    expect(rowsOf('SELECT count(*) FROM items')).toEqual([[1201n]]);
    const clear = join(dir, `clear-${count}.csv`);
    writeFileSync(clear, 'v\nonly\n');
    const cleared = await importFile(connectionId, 'items', clear, {
      format: 'csv',
      strategy: 'drop-insert'
    });
    expect(cleared.done.status).toBe('completed');
    expect(rowsOf('SELECT v FROM items')).toEqual([['only']]);
  });

  it('a row SQLite refuses rolls its batch back; the batches before it stay', async () => {
    const connectionId = await profile();
    const bad = join(dir, `bad-${count}.csv`);
    const lines = Array.from({ length: 700 }, (_, i) => `${i + 1},${i === 649 ? 'bad' : 'ok'}`);
    writeFileSync(bad, `id,v\n${lines.join('\n')}\n`);
    const { done } = await importFile(connectionId, 'items', bad, { format: 'csv' });
    expect(done.status).toBe('failed');
    // The first batch of 500 committed; the second rolled back whole.
    expect(rowsOf('SELECT count(*) FROM items')).toEqual([[500n]]);
  });

  it('refuses a view, a generated column, an upsert with no key and a read-only profile', async () => {
    const connectionId = await profile();
    const csv = join(dir, `gen-${count}.csv`);
    writeFileSync(csv, 'a,twice\n1,2\n');
    const view = await rejection<TrpcError>(
      app.caller.sqlImport.preview({
        connectionId,
        locator: table('recent', 'view'),
        grant: app.grant(csv, 'read'),
        format: 'csv'
      })
    );
    expect(view.message).toBe(IMPORT_TABLE_ONLY_TEXT);
    const gen = await app.caller.sqlImport.preview({
      connectionId,
      locator: table('gen'),
      grant: app.grant(csv, 'read'),
      format: 'csv'
    });
    expect(gen.table.columns.find((column) => column.name === 'twice')?.refusal).toBe(
      SQLITE_GENERATED_COLUMN_TEXT
    );
    const plain = await app.caller.sqlImport.preview({
      connectionId,
      locator: table('plain'),
      grant: app.grant(csv, 'read'),
      format: 'csv'
    });
    expect(plain.table.upsertDisabled).toBe(SQLITE_NO_KEY_UPSERT_TEXT);
    const readOnly = await profile('read-only');
    const refused = await rejection<TrpcError>(
      app.caller.sqlImport.prepare({
        connectionId: readOnly,
        locator: table('items'),
        strategy: 'insert',
        mapping: [{ field: 'v', column: 'v' }]
      })
    );
    expect(refused.message).toBe(IMPORT_READ_ONLY_TEXT);
  });

  it('listTables and Export Table through the routes write the file', async () => {
    const connectionId = await profile();
    const db = new Database(file);
    db.run("INSERT INTO items (v, n) VALUES ('x', 9223372036854775807)");
    db.close();
    const listed = await app.caller.sqlExport.listTables({ connectionId, database: 'main' });
    expect(listed.tables.map((entry) => entry.name)).toEqual(['gen', 'items', 'plain', 'recent']);
    const out = join(dir, `items-${count}.csv`);
    const operationId = `export-${++count}`;
    await app.caller.sqlExport.exportTable({
      connectionId,
      locator: table('items'),
      grant: app.grant(out, 'write'),
      operationId,
      format: 'csv'
    });
    expect((await settled(operationId)).status).toBe('completed');
    // The CSV starts with a BOM by default.
    expect(readFileSync(out, 'utf8').replace(/^﻿/, '')).toBe(
      'id,v,n,r,loose\n1,x,9223372036854775807,,\n'
    );
  });

  it('a table that changed after the preview is refused, and nothing is written', async () => {
    const connectionId = await profile();
    const csv = join(dir, `changed-${count}.csv`);
    writeFileSync(csv, 'v\nx\n');
    const result = await rejection<TrpcError>(
      importFile(connectionId, 'items', csv, {
        format: 'csv',
        beforeStart: () => {
          const db = new Database(file);
          db.run('ALTER TABLE items ADD COLUMN extra TEXT');
          db.close();
        }
      })
    );
    expect(result.message).toBe(IMPORT_TABLE_CHANGED_TEXT);
    expect(rowsOf('SELECT count(*) FROM items')).toEqual([[0n]]);
  });
});

describe('Import into Table on SQLite: Clear table and value types', () => {
  /** Runs `sql` on the test's copy of the file before its profile opens it. */
  const prepare = (...sql: string[]) => {
    const db = new Database(file);
    for (const statement of sql) db.run(statement);
    db.close();
  };

  it('Clear table is off for a table another table references, and the host refuses it too', async () => {
    prepare(
      'CREATE TABLE customer (id INTEGER PRIMARY KEY, name TEXT)',
      'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer INTEGER REFERENCES customer (id) ON DELETE CASCADE)',
      "INSERT INTO customer VALUES (1, 'a'), (2, 'b')",
      'INSERT INTO orders VALUES (10, 1), (11, 2)'
    );
    const connectionId = await profile();
    const csv = join(dir, `customer-${count}.csv`);
    writeFileSync(csv, 'id,name\n1,a\n2,b\n');
    const preview = await app.caller.sqlImport.preview({
      connectionId,
      locator: table('customer'),
      grant: app.grant(csv, 'read'),
      format: 'csv'
    });
    expect(preview.table.clearDisabled).toBe(sqliteClearReferencedText(['orders']));
    const refused = await rejection<TrpcError>(
      app.caller.sqlImport.prepare({
        connectionId,
        locator: table('customer'),
        strategy: 'drop-insert',
        mapping: preview.suggested
      })
    );
    expect(refused.message).toBe(sqliteClearReferencedText(['orders']));
    expect(rowsOf('SELECT count(*) FROM orders')).toEqual([[2n]]);
    // With the child empty, the clear changes no other row, so Clear table is on.
    const db = new Database(file);
    db.run('DELETE FROM orders');
    db.close();
    const again = await app.caller.sqlImport.preview({
      connectionId,
      locator: table('customer'),
      grant: app.grant(csv, 'read'),
      format: 'csv'
    });
    expect(again.table.clearDisabled).toBeUndefined();
  });

  it('a BLOB takes its exported bytes back, and a BOOLEAN takes true as 1', async () => {
    prepare('CREATE TABLE things (id INTEGER PRIMARY KEY, b BLOB, ok BOOLEAN)');
    const connectionId = await profile();
    const csv = join(dir, `things-${count}.csv`);
    writeFileSync(csv, 'id,b,ok\n1,\\x01ff,true\n2,plain,false\n');
    expect((await importFile(connectionId, 'things', csv, { format: 'csv' })).done.status).toBe(
      'completed'
    );
    const json = join(dir, `things-${count}.json`);
    writeFileSync(
      json,
      '[{"id": 3, "b": {"kind": "bytes", "hex": "00AB", "originalBytes": 2}, "ok": true}]'
    );
    expect((await importFile(connectionId, 'things', json, { format: 'json' })).done.status).toBe(
      'completed'
    );
    expect(rowsOf('SELECT id, typeof(b), hex(b), ok FROM things ORDER BY id')).toEqual([
      [1n, 'blob', '01FF', 1n],
      [2n, 'text', '706C61696E', 0n],
      [3n, 'blob', '00AB', 1n]
    ]);
  });

  it('an INTEGER PRIMARY KEY DESC is no rowid alias, so the map must name it', async () => {
    prepare('CREATE TABLE d (id INTEGER PRIMARY KEY DESC, v TEXT)');
    const connectionId = await profile();
    const csv = join(dir, `d-${count}.csv`);
    writeFileSync(csv, 'v\nx\n');
    const preview = await app.caller.sqlImport.preview({
      connectionId,
      locator: table('d'),
      grant: app.grant(csv, 'read'),
      format: 'csv'
    });
    expect(preview.table.columns.find((column) => column.name === 'id')?.hasDefault).toBe(false);
  });

  it("SQLite's own tables take no import", async () => {
    prepare(
      'CREATE TABLE auto (id INTEGER PRIMARY KEY AUTOINCREMENT)',
      'INSERT INTO auto DEFAULT VALUES'
    );
    const connectionId = await profile();
    const csv = join(dir, `seq-${count}.csv`);
    writeFileSync(csv, 'name,seq\nauto,100\n');
    const refused = await rejection<TrpcError>(
      app.caller.sqlImport.preview({
        connectionId,
        locator: table('sqlite_sequence'),
        grant: app.grant(csv, 'read'),
        format: 'csv'
      })
    );
    expect(refused.message).toBe("Monghoul does not import into SQLite's own tables.");
  });

  it('a database export names the profile; a text that is not UTF-8 gets a notice', async () => {
    prepare('CREATE TABLE latin (s TEXT)', "INSERT INTO latin VALUES (CAST(x'41ff42' AS TEXT))");
    const connectionId = await profile();
    const out = mkdtempSync(join(dir, 'db-'));
    const operationId = `export-db-${++count}`;
    await app.caller.sqlExport.exportDatabase({
      connectionId,
      database: 'main',
      grant: app.grant(out, 'directory'),
      operationId,
      format: 'csv',
      tables: [{ schema: null, name: 'latin' }]
    });
    const done = await settled(operationId);
    expect(done.status).toBe('completed');
    // The profile's name, never `database main`.
    expect(done.title).toMatch(/^Export Import \d+$/);
    // The settled row keeps the toast it showed.
    const toast = JSON.stringify(
      app.operationsModel.operations.get(operationId)?.taskInfo.onSuccess
    );
    expect(toast).toContain('U+FFFD');
  });
});
