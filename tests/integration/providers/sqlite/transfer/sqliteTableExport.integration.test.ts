import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import { FILTER_SHAPE_TEXT, selectAllStatement } from '@shared/providers/sql/sqlTableStatements';
import type { SqliteCatalogObject } from '@shared/providers/sqlite/sqliteCatalog';
import type {
  SqlExportValue,
  SqlTableReadRequest
} from '@sidecar/providers/sql/transfer/sqlTableReader';
import { ReadTimeLimitError } from '@sidecar/providers/sql/transfer/sqlTableReader';
import { SqliteContexts, type SqliteTarget } from '@sidecar/providers/sqlite/host/sqliteContexts';
import { sqliteClearReferencedText } from '@sidecar/providers/sqlite/host/sqliteHostEdits';
import type {
  SqliteApplyAnswer,
  SqliteTableFactsAnswer
} from '@sidecar/providers/sqlite/host/sqliteHostProtocol';
import {
  SQLITE_FILTER_PARAMETER_TEXT,
  sqliteTableReader
} from '@sidecar/providers/sqlite/transfer/sqliteTableExport';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * SQLite's table reader for an export: whole values in batches through a host cursor, a BLOB as
 * bytes, a byte budget, a filter check, a draft's bound values, the table listing, and a slow read
 * that Stop and the deadline kill. Real host processes from the source entry.
 */

const ENTRY = resolve(REPO_ROOT, 'src/sidecar/index.ts');
let dir = '';
let file = '';
const pools: SqliteContexts[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-export-'));
  file = join(dir, 'export.db');
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, n INTEGER, b BLOB, s TEXT, r REAL)');
  db.run(
    "INSERT INTO t (n, b, s, r) VALUES (9007199254740993, x'00ff', 'a', 1.5), (2, NULL, 'b', NULL)"
  );
  // More rows than one batch, and a value longer than the 1 MiB a grid cell keeps.
  db.run('CREATE TABLE big (id INTEGER PRIMARY KEY, s TEXT)');
  db.run(
    "WITH RECURSIVE c(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM c WHERE i < 1199) INSERT INTO big (s) SELECT 'row ' || i FROM c"
  );
  db.run('CREATE TABLE wide (s TEXT)');
  // No prepared statement stays open: the file closes with the handle.
  db.run('INSERT INTO wide (s) VALUES (?)', ['x'.repeat(2 * 1024 * 1024)]);
  db.run('CREATE VIEW v AS SELECT id, s FROM t');
  db.run('CREATE INDEX t_n ON t (n)');
  db.close();
});
afterEach(async () => {
  for (const pool of pools.splice(0)) await pool.closeAll();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const target = (): SqliteTarget => ({
  connectionId: 'c1',
  revision: 1,
  config: {
    version: 1,
    path: file,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  },
  password: undefined,
  sshPassword: undefined
});

const objects: SqliteCatalogObject[] = [
  { kind: 'view', name: 'v' },
  { kind: 'table', name: 't' },
  { kind: 'index', name: 't_n' },
  { kind: 'table', name: 'big' }
].map(({ kind, name }) => ({
  kind: kind as SqliteCatalogObject['kind'],
  name,
  locator: { version: 1, providerId: 'sqlite', kind: kind as SqliteCatalogObject['kind'], name },
  metadata: {} as SqliteCatalogObject['metadata']
}));

function reader() {
  const pool = new SqliteContexts({ entry: () => ENTRY });
  pools.push(pool);
  return {
    pool,
    reader: sqliteTableReader({
      lease: (t, signal) => pool.lease(t, signal),
      targetOf: async () => target(),
      catalog: { listObjects: async () => objects }
    })
  };
}

const table = (name: string) =>
  ({ version: 1, providerId: 'sqlite', kind: 'table', name }) as const;

function request(text: string, overrides: Partial<SqlTableReadRequest> = {}): SqlTableReadRequest {
  return {
    connectionId: 'c1',
    text,
    queryId: 'q1',
    deadlineAt: Date.now() + 30_000,
    signal: new AbortController().signal,
    locator: table('t'),
    ...overrides
  } as SqlTableReadRequest;
}

function sink() {
  const got: { columns: SqlColumn[]; rows: SqlExportValue[][]; batches: number } = {
    columns: [],
    rows: [],
    batches: 0
  };
  return {
    got,
    sink: {
      columns: async (columns: readonly SqlColumn[]) => {
        got.columns = [...columns];
      },
      rows: async (rows: readonly (readonly SqlExportValue[])[]) => {
        got.batches += 1;
        for (const row of rows) got.rows.push([...row]);
      }
    }
  };
}

/** A read that runs until it is killed. */
const SLOW =
  'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c';

describe('sqliteTableReader', () => {
  it('reads whole values: an exact INTEGER, a BLOB as bytes, a REAL and NULL', async () => {
    const { got, sink: s } = sink();
    const read = await reader().reader.read(
      request(`${selectAllStatement(table('t'), {})} ORDER BY id`),
      s
    );
    expect(read).toEqual({ rowCount: 2, notices: [], bytesCells: 1 });
    expect(got.columns.map((column) => [column.name, column.category])).toEqual([
      ['id', 'integer'],
      ['n', 'integer'],
      ['b', 'binary'],
      ['s', 'text'],
      ['r', 'float']
    ]);
    expect(got.rows).toEqual([
      ['1', '9007199254740993', { kind: 'bytes', hex: '00ff', originalBytes: 2 }, 'a', '1.5'],
      ['2', '2', null, 'b', null]
    ]);
  });

  it('reads more rows than one batch, and a value past 1 MiB whole', async () => {
    const { reader: r } = reader();
    const many = sink();
    expect(await r.read(request(selectAllStatement(table('big'), {})), many.sink)).toMatchObject({
      rowCount: 1200
    });
    expect(many.got.batches).toBeGreaterThan(1);
    expect(many.got.rows.at(-1)).toEqual(['1200', 'row 1199']);
    const one = sink();
    await r.read(request(selectAllStatement(table('wide'), {})), one.sink);
    expect(String(one.got.rows[0]?.[0]).length).toBe(2 * 1024 * 1024);
  });

  it('stops before the row that passes the byte budget, and the host serves the next read', async () => {
    const { reader: r } = reader();
    const { got, sink: s } = sink();
    const read = await r.read(request(selectAllStatement(table('big'), {}), { maxBytes: 100 }), s);
    expect(read.stoppedAtBytes).toBe(true);
    expect(read.rowCount).toBe(got.rows.length);
    expect(got.rows.length).toBeGreaterThan(0);
    expect(got.rows.length).toBeLessThan(20);
    // The open cursor was closed, so the next read on the host answers.
    const next = sink();
    expect(await r.read(request('SELECT 1 AS one'), next.sink)).toMatchObject({ rowCount: 1 });
  });

  it("binds a draft's values by name", async () => {
    const { got, sink: s } = sink();
    await reader().reader.read(
      {
        connectionId: 'c1',
        text: 'SELECT s FROM t WHERE id = :id',
        queryId: 'q1',
        deadlineAt: Date.now() + 30_000,
        signal: new AbortController().signal,
        query: { database: 'main', schema: null, parameters: [{ name: ':id', text: '2' }] }
      } as SqlTableReadRequest,
      s
    );
    expect(got.rows).toEqual([['b']]);
  });

  it('keeps two columns of one name apart', async () => {
    const { got, sink: s } = sink();
    await reader().reader.read(request('SELECT 1 AS a, 2 AS a'), s);
    expect(got.columns.map((column) => column.name)).toEqual(['a', 'a']);
    expect(got.rows).toEqual([['1', '2']]);
  });

  it('refuses a filter that is two statements or binds a value', async () => {
    const { reader: r } = reader();
    expect(await r.filterProblem(table('t'), 'n > 1')).toBeNull();
    expect(await r.filterProblem(table('t'), "s = '[x'")).toBeNull();
    expect(await r.filterProblem(table('t'), 'n = :n')).toBe(SQLITE_FILTER_PARAMETER_TEXT);
    expect(await r.filterProblem(table('t'), 'n = ?')).toBe(SQLITE_FILTER_PARAMETER_TEXT);
    // The shared check refuses `;` first; the engine's check holds when the text still splits.
    expect(await r.filterProblem(table('t'), "s = 'a' ) ; SELECT (1")).toBe(FILTER_SHAPE_TEXT);
  });

  it('lists the tables and views in name order, at most the limit', async () => {
    const { reader: r } = reader();
    const listed = await r.listTables('c1', 'main', 10);
    expect(listed.map((entry) => entry.locator)).toEqual([
      table('big'),
      table('t'),
      { version: 1, providerId: 'sqlite', kind: 'view', name: 'v' }
    ]);
    expect(await r.listTables('c1', 'main', 1)).toHaveLength(1);
  });

  it('kills the host on Stop and rejects with the reason', async () => {
    const stop = new AbortController();
    const { sink: s } = sink();
    const pending = reader().reader.read(request(SLOW, { signal: stop.signal }), s);
    setTimeout(() => stop.abort(new Error('stopped')), 300);
    expect((await rejection(pending)).message).toBe('stopped');
  });

  it('ends at the deadline with ReadTimeLimitError', async () => {
    const { sink: s } = sink();
    expect(
      await rejection(reader().reader.read(request(SLOW, { deadlineAt: Date.now() + 400 }), s))
    ).toBeInstanceOf(ReadTimeLimitError);
  });
});

describe('importRows', () => {
  it('refuses Clear table when a foreign key names the table, inside the transaction', async () => {
    const own = join(dir, 'clear.db');
    const db = new Database(own, { create: true });
    db.run('CREATE TABLE customer (id INTEGER PRIMARY KEY)');
    db.run(
      'CREATE TABLE orders (id INTEGER PRIMARY KEY, c INTEGER REFERENCES customer ON DELETE CASCADE)'
    );
    db.run('INSERT INTO customer VALUES (1)');
    db.run('INSERT INTO orders VALUES (10, 1)');
    db.close();
    const pool = new SqliteContexts({ entry: () => ENTRY });
    pools.push(pool);
    const lease = await pool.lease({
      ...target(),
      config: { ...target().config, path: own, accessMode: 'read-write' }
    });
    try {
      const facts = await lease.host.request<SqliteTableFactsAnswer>({
        op: 'tableFacts',
        table: 'customer'
      });
      const answer = await lease.host.request<SqliteApplyAnswer>({
        op: 'importRows',
        table: 'customer',
        factsHash: facts.hash,
        clear: true,
        sql: 'INSERT INTO main."customer" ("id") VALUES (?)',
        rows: [[1]]
      });
      expect(answer).toEqual({
        outcome: 'failed',
        index: -1,
        code: 'CLEAR_REFERENCED',
        message: sqliteClearReferencedText(['orders'])
      });
    } finally {
      lease.release();
    }
    const after = new Database(own);
    expect(after.query('SELECT count(*) AS n FROM orders').get()).toEqual({ n: 1 });
    after.close();
  });
});
