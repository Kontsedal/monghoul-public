import {
  filterColumnsOf,
  indexColumnsOf,
  joinFilterColumns,
  postgresqlName,
  sortKeyColumnsOf
} from '@shared/providers/plan/planFilterColumns.postgresql';
import { describe, expect, it } from 'vitest';

/**
 * The columns of a PostgreSQL condition: only simple `column op value` terms joined by AND give
 * columns, so an index statement never names a column the reader is not sure of.
 */

describe('filterColumnsOf', () => {
  it('reads an equality with a cast on the value, and a quoted identifier', () => {
    expect(filterColumnsOf("(status = 'paid'::text)")).toEqual({ equality: ['status'], range: [] });
    expect(filterColumnsOf('("Order Total" > 100)')).toEqual({
      equality: [],
      range: ['"Order Total"']
    });
    expect(filterColumnsOf("(\"it's\" = 'a''b'::text)")).toEqual({
      equality: ['"it\'s"'],
      range: []
    });
  });

  it('puts the equality columns first and keeps each column one time', () => {
    const columns = filterColumnsOf(
      "((total > '100'::numeric) AND (status = 'paid'::text) AND (total < '900'::numeric) AND (region = 4))"
    );
    expect(columns).toEqual({ equality: ['status', 'region'], range: ['total'] });
    expect(indexColumnsOf(columns!)).toEqual(['status', 'region', 'total']);
    // A column with an equality term is not a range column too.
    expect(filterColumnsOf('((a = 1) AND (a > 0))')).toEqual({ equality: ['a'], range: [] });
  });

  it('gives no columns for an OR, a function on a column, or a comparison of two columns', () => {
    expect(filterColumnsOf("((status = 'paid'::text) OR (total > 5))")).toBeNull();
    expect(filterColumnsOf("(lower(email) = 'a@b.c'::text)")).toBeNull();
    expect(filterColumnsOf('((created_at)::date = CURRENT_DATE)')).toBeNull();
    expect(filterColumnsOf('(total > credit)')).toBeNull();
    expect(filterColumnsOf("(name ~~ 'abc%'::text)")).toBeNull();
    expect(filterColumnsOf('(status <> 3)')).toBeNull();
    expect(filterColumnsOf('')).toBeNull();
  });

  it('reads ANY of an array, IS NULL, a parameter and a value on the left', () => {
    expect(filterColumnsOf("(status = ANY ('{paid,shipped}'::text[]))")).toEqual({
      equality: ['status'],
      range: []
    });
    expect(filterColumnsOf('((deleted_at IS NULL) AND (id > $1))')).toEqual({
      equality: ['deleted_at'],
      range: ['id']
    });
    expect(filterColumnsOf('(deleted_at IS NOT NULL)')).toBeNull();
    expect(filterColumnsOf('(5 < total)')).toEqual({ equality: [], range: ['total'] });
  });

  it('reads a varchar column cast to text, and a column qualified by the node alias', () => {
    expect(filterColumnsOf("((status)::text = 'paid'::text)")).toEqual({
      equality: ['status'],
      range: [],
      cast: ['status']
    });
    expect(filterColumnsOf("((o.status)::text = 'paid'::text)", 'o')).toEqual({
      equality: ['status'],
      range: [],
      cast: ['status']
    });
  });

  it('with the alias, a column of another relation is a value of the loop', () => {
    expect(filterColumnsOf('(a_id = a.id)', 'b2')).toEqual({ equality: ['a_id'], range: [] });
    // Without the alias the reader cannot tell the columns apart.
    expect(filterColumnsOf('(a_id = a.id)')).toBeNull();
    expect(filterColumnsOf('(b2.a_id = a.id)', 'b2')).toEqual({ equality: ['a_id'], range: [] });
    expect(filterColumnsOf('(a.x = 5)', 'b2')).toBeNull();
  });

  it('joins two conditions, the first one first', () => {
    expect(
      joinFilterColumns({ equality: ['a'], range: ['b'] }, { equality: ['b', 'c'], range: ['d'] })
    ).toEqual({ equality: ['a', 'b', 'c'], range: ['d'] });
  });
});

describe('sortKeyColumnsOf', () => {
  it('keeps plain columns with their order words, and gives none for an expression', () => {
    expect(sortKeyColumnsOf(['created_at DESC', 'o.id', 'x NULLS FIRST'])).toEqual([
      'created_at DESC',
      'id',
      'x NULLS FIRST'
    ]);
    expect(sortKeyColumnsOf(['((v % 10))'])).toBeNull();
    expect(sortKeyColumnsOf([])).toBeNull();
  });
});

describe('postgresqlName', () => {
  it('quotes a name only when PostgreSQL needs it', () => {
    expect(postgresqlName('orders')).toBe('orders');
    expect(postgresqlName('Orders')).toBe('"Orders"');
    expect(postgresqlName('order')).toBe('"order"');
    expect(postgresqlName('a"b')).toBe('"a""b"');
  });
});

describe('a column read through a ::text cast', () => {
  it("checks the qualifier inside the cast: another alias's column is a value", () => {
    expect(filterColumnsOf("((other.secret)::text = 'x'::text)", 'o')).toBeNull();
    expect(filterColumnsOf("((o.status)::text = 'x'::text)", 'o')).toEqual({
      equality: ['status'],
      range: [],
      cast: ['status']
    });
  });

  it('marks the cast column, so a finding says for which column type its index holds', () => {
    expect(filterColumnsOf("(((id)::text = '42'::text) AND (total > 5))")).toEqual({
      equality: ['id'],
      range: ['total'],
      cast: ['id']
    });
    expect(filterColumnsOf("(status = 'paid'::text)")).toEqual({ equality: ['status'], range: [] });
  });
});
