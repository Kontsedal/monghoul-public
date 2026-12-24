import {
  mapIdentifier,
  nodeKey,
  parseNodeKey,
  rowsWhereSql,
  sqlLiteral
} from '@shared/providers/postgresql/postgresqlMapKey';
import { describe, expect, it } from 'vitest';

/**
 * A PostgreSQL map node's key and the SQL a reference opens: a key reads back to its relation, and
 * a value becomes an escape-string literal.
 */

describe('a node key', () => {
  it('reads back to the relation it was made from', () => {
    for (const [schema, name] of [
      ['sales', 'orders'],
      ['Reporting', 'Monthly Sales'],
      ['a.b', 'c.d'],
      ['say "hi"', '"'],
      ['_x9', 'ü']
    ] as const) {
      expect(parseNodeKey(nodeKey(schema, name))).toEqual({ schema, name });
    }
    expect(nodeKey('a.b', 'c')).toBe('"a.b".c');
    expect(mapIdentifier('say "hi"')).toBe('"say ""hi"""');
  });

  it('a text that is not a key is null', () => {
    for (const text of [
      '',
      'orders',
      'sales.',
      '.orders',
      'Sales.orders',
      'a.b.c',
      '"a.b',
      '"a"x.b',
      'a."b"c',
      'a."b'
    ]) {
      expect(parseNodeKey(text), text).toBeNull();
    }
  });
});

describe('the SQL a reference opens', () => {
  it('a value is an escape-string literal: a quote and a backslash doubled', () => {
    expect(sqlLiteral("it's")).toBe("E'it''s'");
    expect(sqlLiteral('a\\b')).toBe("E'a\\\\b'");
    expect(sqlLiteral('')).toBe("E''");
  });

  it('names the relation and every column quoted, in key order, with a limit', () => {
    expect(rowsWhereSql('"SC Map"."Order Lines"', ['customer', 'region'], ['7', 'e"u'], 100)).toBe(
      [
        'SELECT *',
        'FROM "SC Map"."Order Lines"',
        `WHERE "customer" = E'7'`,
        `  AND "region" = E'e"u'`,
        'LIMIT 100'
      ].join('\n')
    );
    expect(rowsWhereSql('sales.orders', ['id'], ['1'], 1)).toBe(
      ['SELECT *', 'FROM "sales"."orders"', `WHERE "id" = E'1'`, 'LIMIT 1'].join('\n')
    );
  });

  it('no SQL for a text that is not a key, no column, or a value count that differs', () => {
    expect(rowsWhereSql('orders', ['id'], ['1'], 1)).toBeNull();
    expect(rowsWhereSql('sales.orders', [], [], 1)).toBeNull();
    expect(rowsWhereSql('sales.orders', ['a', 'b'], ['1'], 1)).toBeNull();
  });
});
