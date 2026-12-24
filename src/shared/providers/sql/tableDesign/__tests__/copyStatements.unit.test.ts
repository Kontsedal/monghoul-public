import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { type CopyColumn, copyStatement } from '@shared/providers/sql/tableDesign/copyStatements';

/**
 * Copy as SELECT, INSERT and UPDATE: each engine's quoting and parameters, the columns that take no
 * value left out, and an UPDATE with no key that cannot run.
 */

const COLUMNS: CopyColumn[] = [
  { name: 'id', type: 'bigint', writable: false, key: true },
  { name: 'status', type: 'text', writable: true, key: false },
  { name: 'total amount', type: 'numeric', writable: true, key: false }
];

describe('copyStatement', () => {
  it('writes PostgreSQL with $n parameters', () => {
    const table = {
      providerId: 'postgresql' as const,
      database: 'd',
      schema: 'sales',
      table: 'orders'
    };
    expect(copyStatement(table, COLUMNS, 'select')).toBe(
      'SELECT\n  "id",\n  "status",\n  "total amount"\nFROM "sales"."orders"'
    );
    expect(copyStatement(table, COLUMNS, 'insert')).toBe(
      'INSERT INTO "sales"."orders" (\n  "status",\n  "total amount"\n) VALUES (\n  $1,\n  $2\n)'
    );
    expect(copyStatement(table, COLUMNS, 'update')).toBe(
      'UPDATE "sales"."orders" SET\n  "status" = $1,\n  "total amount" = $2\nWHERE "id" = $3'
    );
  });

  it('writes ClickHouse with typed parameters and its ALTER UPDATE', () => {
    const table = { providerId: 'clickhouse' as const, database: 'events', table: 'hits' };
    expect(copyStatement(table, COLUMNS, 'insert')).toBe(
      'INSERT INTO `events`.`hits` (\n  `status`,\n  `total amount`\n) VALUES (\n  {status:text},\n  {p2:numeric}\n)'
    );
    expect(copyStatement(table, COLUMNS, 'update')).toBe(
      'ALTER TABLE `events`.`hits` UPDATE\n  `status` = {status:text},\n  `total amount` = {p2:numeric}\nWHERE `id` = {id:bigint}'
    );
  });

  it('writes SQLite with :name parameters, and the statements run', () => {
    const table = { providerId: 'sqlite' as const, table: 'orders' };
    const db = new Database(':memory:');
    db.run('CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT, "total amount" REAL)');
    const insert = copyStatement(table, COLUMNS, 'insert') ?? '';
    expect(insert).toContain(':status');
    expect(insert).toContain(':p2');
    db.query(insert).run({ ':status': 'new', ':p2': 3 });
    const update = copyStatement(table, COLUMNS, 'update') ?? '';
    db.query(update).run({ ':status': 'paid', ':p2': 4, ':id': 1 });
    expect(db.query(copyStatement(table, COLUMNS, 'select') ?? '').all()).toEqual([
      { id: 1, status: 'paid', 'total amount': 4 }
    ]);
  });

  it('writes an UPDATE with no key that cannot run, and nothing when no column fits', () => {
    const table = { providerId: 'sqlite' as const, table: 't' };
    const noKey = COLUMNS.map((column) => ({ ...column, key: false }));
    const update = copyStatement(table, noKey, 'update') ?? '';
    expect(update).toEndWith('WHERE /* the rows to change */');
    const db = new Database(':memory:');
    db.run('CREATE TABLE t (id INTEGER, status TEXT, "total amount" REAL)');
    expect(() => db.query(update)).toThrow();
    expect(copyStatement(table, [], 'select')).toBeNull();
    expect(copyStatement(table, [COLUMNS[0]!], 'insert')).toBeNull();
  });
});
