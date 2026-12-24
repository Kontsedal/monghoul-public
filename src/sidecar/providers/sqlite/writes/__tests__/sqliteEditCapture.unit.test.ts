import { describe, expect, it } from 'bun:test';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import type {
  SqliteTableColumn,
  SqliteTableFactsAnswer
} from '@sidecar/providers/sqlite/host/sqliteHostProtocol';
import { keyValueOf, sqliteEditFacts } from '@sidecar/providers/sqlite/writes/sqliteEditCapture';
import { sqliteEditableSelect } from '@sidecar/providers/sqlite/writes/sqliteEditShape';

/**
 * The SQLite grid's edit capture: the shape of a read of one table, the mapping of its result
 * columns to the table by name, the key (the primary key, or `rowid` for a table with none), and
 * the key cells that can name a row.
 */

describe('sqliteEditableSelect', () => {
  it('takes a SELECT of plain names or * from one table, with WHERE, ORDER BY and LIMIT', () => {
    expect(sqliteEditableSelect('SELECT * FROM "orders" LIMIT 100')).toEqual({
      table: 'orders',
      columns: '*'
    });
    expect(
      sqliteEditableSelect(
        'SELECT id, "note" FROM main.orders WHERE status = \'new\' ORDER BY id DESC LIMIT 5;'
      )
    ).toEqual({ table: 'orders', columns: ['id', 'note'] });
    // Browse of a table with no key reads its rowid first.
    expect(sqliteEditableSelect('SELECT rowid, * FROM t')).toEqual({ table: 't', columns: '*' });
    expect(sqliteEditableSelect('SELECT rowid, a FROM t WHERE a IN (SELECT a FROM u)')).toEqual({
      table: 't',
      columns: ['rowid', 'a']
    });
  });

  it('refuses a join, a list of tables, GROUP BY, DISTINCT, a set operation, an alias or an expression', () => {
    for (const sql of [
      'SELECT * FROM a JOIN b ON a.id = b.id',
      'SELECT * FROM a, b',
      'SELECT a FROM t GROUP BY a',
      'SELECT DISTINCT a FROM t',
      'SELECT a FROM t UNION SELECT a FROM u',
      'SELECT a AS b FROM t',
      'SELECT a + 1 FROM t',
      'SELECT count(*) FROM t',
      'SELECT * FROM (SELECT * FROM t)',
      'WITH x AS (SELECT 1) SELECT * FROM x',
      'SELECT * FROM t INDEXED BY i'
    ]) {
      expect([sql, sqliteEditableSelect(sql)]).toEqual([sql, null]);
    }
  });
});

const column = (
  cid: number,
  name: string,
  over: Partial<SqliteTableColumn> = {}
): SqliteTableColumn => ({
  cid,
  name,
  type: 'TEXT',
  notNull: false,
  hasDefault: false,
  pk: 0,
  hidden: 0,
  ...over
});

const table = (
  columns: SqliteTableColumn[],
  over: Partial<SqliteTableFactsAnswer> = {}
): SqliteTableFactsAnswer => ({
  type: 'table',
  withoutRowid: false,
  strict: false,
  columns,
  hash: 'f'.repeat(64),
  ...over
});

const results = (...names: string[]) => ({
  answer: names.map((name) => ({ name, declaredType: null })),
  result: names.map(
    (name, ordinal): SqlColumn => ({
      id: `c${ordinal}`,
      ordinal,
      name,
      typeName: '',
      format: 'sqlite-text',
      category: 'text'
    })
  )
});

describe('sqliteEditFacts', () => {
  const orders = table([
    column(0, 'id', { type: 'INTEGER', pk: 1 }),
    column(1, 'status', { notNull: true }),
    column(2, 'total', { type: 'REAL', hasDefault: true }),
    column(3, 'cents', { type: 'INTEGER', hidden: 3 }),
    column(4, 'receipt', { type: 'BLOB' })
  ]);

  it('maps each result column by name, with the key and the columns that cannot change', () => {
    const { answer, result } = results('ID', 'status', 'total', 'cents', 'receipt');
    const facts = sqliteEditFacts(orders, { table: 'orders', columns: '*' }, answer, result);
    if (!facts.ok) throw new Error(facts.refusal);
    expect(facts.key).toEqual({ kind: 'columns', names: ['id'] });
    expect(facts.keyAt).toEqual([0]);
    expect(facts.columns.map((each) => [each.name, each.refusal])).toEqual([
      ['id', 'key'],
      ['status', null],
      ['total', null],
      ['cents', 'generated'],
      ['receipt', 'type']
    ]);
    // Add row: the rowid alias gets the next rowid; a NOT NULL with no default needs a value.
    expect(facts.insert.fields.map((field) => [field.name, field.required])).toEqual([
      ['id', false],
      ['status', true],
      ['total', false],
      ['receipt', false]
    ]);
  });

  it('a table with no primary key is found by its rowid, when the read selects it', () => {
    const logs = table([column(0, 'line')]);
    const withRowid = results('rowid', 'line');
    const found = sqliteEditFacts(
      logs,
      { table: 'logs', columns: ['rowid', 'line'] },
      withRowid.answer,
      withRowid.result
    );
    expect(found.ok && found.key).toEqual({ kind: 'rowid' });
    expect(found.ok && found.columns[0]).toMatchObject({ name: 'rowid', refusal: 'key' });
    const plain = results('line');
    expect(
      sqliteEditFacts(logs, { table: 'logs', columns: '*' }, plain.answer, plain.result)
    ).toEqual({ ok: false, refusal: 'no-key' });
  });

  it('refuses a missing key column, an unknown column, a view and SQLite own table', () => {
    const noKey = results('status');
    expect(
      sqliteEditFacts(orders, { table: 'orders', columns: ['status'] }, noKey.answer, noKey.result)
    ).toEqual({ ok: false, refusal: 'key-columns' });
    const unknown = results('id', 'nope');
    expect(
      sqliteEditFacts(
        orders,
        { table: 'orders', columns: ['id', 'nope'] },
        unknown.answer,
        unknown.result
      )
    ).toEqual({ ok: false, refusal: 'columns' });
    const one = results('id');
    expect(
      sqliteEditFacts(
        { ...orders, type: 'view' },
        { table: 'v', columns: '*' },
        one.answer,
        one.result
      )
    ).toEqual({ ok: false, refusal: 'relation-kind' });
    expect(
      sqliteEditFacts(orders, { table: 'sqlite_stat1', columns: '*' }, one.answer, one.result)
    ).toEqual({ ok: false, refusal: 'relation-kind' });
  });

  it('a NULL or cut key cell names no row; a whole one keeps its storage class', () => {
    expect(keyValueOf({ kind: 'null' })).toBeNull();
    expect(keyValueOf({ kind: 'text', text: 'ab', cut: true, bytes: 900 })).toBeNull();
    expect(keyValueOf({ kind: 'blob', hex: '00', bytes: 900, cut: true })).toBeNull();
    expect(keyValueOf({ kind: 'integer', text: '9007199254740993' })).toEqual({
      kind: 'integer',
      text: '9007199254740993'
    });
    expect(keyValueOf({ kind: 'blob', hex: 'beef', bytes: 2 })).toEqual({
      kind: 'blob',
      hex: 'beef'
    });
  });
});
