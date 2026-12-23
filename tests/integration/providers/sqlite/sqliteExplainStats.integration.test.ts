import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSqlitePlan, SQLITE_EXPLAIN_PREFIX } from '@shared/providers/sqlite/sqlitePlan';
import {
  neutralColumnSchemaOf,
  sqlResultSchemaOf
} from '@sidecar/providers/sql/run/sqlResultSchema';
import { SqliteContexts, type SqliteTarget } from '@sidecar/providers/sqlite/host/sqliteContexts';
import { SqliteReads } from '@sidecar/providers/sqlite/run/sqliteReads';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import z from 'zod';

/**
 * The table facts of a SQLite Explain: after `EXPLAIN QUERY PLAN` the read asks the file which
 * names of the plan are tables and reads their `sqlite_stat1` rows. A file that never ran ANALYZE
 * has no `sqlite_stat1`, which is no error. Real host processes from the source entry.
 */

const ENTRY = resolve(REPO_ROOT, 'src/sidecar/index.ts');
let dir = '';
const pools: SqliteContexts[] = [];

/** A file with orders and customers, analyzed or not. */
function fileOf(name: string, analyzed: boolean): string {
  const file = join(dir, name);
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, total REAL)');
  db.run('CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT)');
  db.run('CREATE INDEX orders_by_customer ON orders (customer_id)');
  const insert = db.prepare('INSERT INTO orders (customer_id, total) VALUES (?, ?)');
  for (let i = 0; i < 1200; i++) insert.run(i % 40, i * 1.5);
  // An open statement keeps the file open after close, and the folder then cannot be removed.
  insert.finalize();
  db.run("INSERT INTO customers (name) VALUES ('a'), ('b')");
  if (analyzed) db.run('ANALYZE');
  db.close();
  return file;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-explain-stats-'));
});
afterEach(async () => {
  for (const pool of pools.splice(0)) await pool.closeAll();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const target = (path: string): SqliteTarget => ({
  connectionId: `c-${path}`,
  revision: 1,
  config: { version: 1, path, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-only' },
  password: undefined,
  sshPassword: undefined
});

async function explain(path: string, statement: string, command = 'EXPLAIN') {
  const pool = new SqliteContexts({ entry: () => ENTRY });
  pools.push(pool);
  const reads = new SqliteReads({ lease: (t, signal) => pool.lease(t, signal) });
  return reads.run({
    operationId: 'op1',
    requestDigest: 'd1',
    target: target(path),
    text: `${SQLITE_EXPLAIN_PREFIX}${statement}`,
    command,
    resultLimit: 100,
    signal: new AbortController().signal
  });
}

const schema = sqlResultSchemaOf(z.literal('sqlite'), neutralColumnSchemaOf('sqlite-text'), {
  allowBytes: true
});

const JOIN =
  'SELECT * FROM orders JOIN customers ON customers.id = orders.customer_id WHERE orders.total > 5';

describe('the table facts of an Explain', () => {
  it('a file with no sqlite_stat1: the tables, no statistics, and no error', async () => {
    const result = await explain(fileOf('plain.db', false), JOIN);
    expect(result.status).toBe('success');
    expect(result.tableStats?.stat1).toBe(false);
    expect(result.tableStats?.tables).toHaveLength(2);
    expect(result.tableStats?.tables).toContainEqual({ name: 'orders', stats: [] });
    expect(result.tableStats?.tables).toContainEqual({ name: 'customers', stats: [] });
    expect(schema.safeParse(result).success).toBe(true);
    expect(readSqlitePlan(result)?.tableStats?.stat1).toBe(false);
  });

  it('an analyzed file: the stat1 rows of the plan tables, which start with the row count', async () => {
    const result = await explain(fileOf('analyzed.db', true), JOIN);
    const tables = result.tableStats?.tables ?? [];
    expect(result.tableStats?.stat1).toBe(true);
    const orders = tables.find((table) => table.name === 'orders');
    expect(orders?.stats).toContainEqual({ index: 'orders_by_customer', stat: '1200 30' });
    expect(schema.safeParse(result).success).toBe(true);
  });

  it('an alias is no table: the file has no facts of it', async () => {
    const result = await explain(
      fileOf('aliased.db', true),
      'SELECT * FROM orders o JOIN customers c ON c.id = o.customer_id'
    );
    expect(result.status).toBe('success');
    const names = (result.tableStats?.tables ?? []).map((table) => table.name);
    // SQLite 3.53 names an aliased table by its alias alone (`SCAN o`).
    expect(names).not.toContain('o');
    expect(names).not.toContain('c');
  });

  it('a read that is not an Explain gets no facts', async () => {
    const result = await explain(fileOf('select.db', false), 'SELECT 1', 'SELECT');
    expect(result.tableStats).toBeUndefined();
  });
});
