import { describe, expect, it } from 'bun:test';
import { sqliteLiteral, sqliteRowsWhereSql } from '@shared/providers/sqlite/sqliteQuote';
import { sqliteColumnSources } from '@sidecar/providers/sqlite/run/sqliteResultSource';

/**
 * A SQLite result's sources from the statement that ran, for its reference links: only a plain
 * read of one table names its columns; anything else names none, so a cell gets no link rather
 * than a wrong one.
 */

const cols = (...names: string[]) => names.map((name, i) => ({ id: `c${i}`, name }));

describe('the sources of a SQLite result', () => {
  it('names every column of a read of *, and the listed columns in order', () => {
    expect(
      sqliteColumnSources('SELECT * FROM "orders" LIMIT 100', cols('id', 'customer_id'))
    ).toEqual({
      c0: { collection: 'orders', column: 'id' },
      c1: { collection: 'orders', column: 'customer_id' }
    });
    expect(
      sqliteColumnSources(
        'select customer_id, id from main.orders where id in (select order_id from items);',
        cols('customer_id', 'id')
      )
    ).toEqual({
      c0: { collection: 'orders', column: 'customer_id' },
      c1: { collection: 'orders', column: 'id' }
    });
    // Browse of a table with no key reads the rowid first; the rowid links nothing on the map.
    expect(
      sqliteColumnSources('SELECT rowid, * FROM "logs" LIMIT 100', cols('rowid', 'at'))
    ).toEqual({
      c0: { collection: 'logs', column: 'rowid' },
      c1: { collection: 'logs', column: 'at' }
    });
  });

  it('names none for a join, a group, an alias, an expression or listed columns that differ', () => {
    for (const text of [
      'SELECT * FROM orders JOIN customers ON customers.id = orders.customer_id',
      'SELECT * FROM orders, customers',
      'SELECT customer_id FROM orders GROUP BY customer_id',
      'SELECT DISTINCT customer_id FROM orders',
      'SELECT customer_id AS id FROM orders',
      'SELECT customer_id + 0 FROM orders',
      'SELECT * FROM (SELECT * FROM orders)',
      'SELECT * FROM orders UNION SELECT * FROM orders',
      'WITH o AS (SELECT * FROM orders) SELECT * FROM o',
      'SELECT * FROM orders o'
    ]) {
      expect(sqliteColumnSources(text, cols('customer_id'))).toEqual({});
    }
    // The result's names must be the listed ones, in order.
    expect(sqliteColumnSources('SELECT id FROM orders', cols('customer_id'))).toEqual({});
    // A name that comes two times is left out.
    expect(sqliteColumnSources('SELECT * FROM orders', cols('id', 'id', 'note'))).toEqual({
      c2: { collection: 'orders', column: 'note' }
    });
  });
});

describe('the rows draft of a SQLite link', () => {
  it('quotes the names and the values, and refuses a NUL', () => {
    expect(sqliteRowsWhereSql('my "t"', ['id', 'k"2'], ['7', "it's"], 100)).toBe(
      [
        'SELECT *',
        'FROM "my ""t"""',
        `WHERE "id" = '7'`,
        `  AND "k""2" = 'it''s'`,
        'LIMIT 100'
      ].join('\n')
    );
    expect(sqliteLiteral('a\u0000b')).toBeNull();
    expect(sqliteRowsWhereSql('t', ['id'], ['a\u0000b'], 100)).toBeNull();
    expect(sqliteRowsWhereSql('t', ['id', 'x'], ['1'], 100)).toBeNull();
    expect(sqliteRowsWhereSql('t', [], [], 100)).toBeNull();
  });
});
