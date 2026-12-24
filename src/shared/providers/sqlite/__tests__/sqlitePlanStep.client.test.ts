import { sqlitePlanReadNames, sqliteStepOf } from '@shared/providers/sqlite/sqlitePlan';
import { describe, expect, it } from 'vitest';

/**
 * A SQLite plan step's text in fields. The lines are those SQLite 3.53 gave for a probe, and the
 * older forms with `TABLE` and `AS`. A line the reader does not know keeps its text and is
 * `other`.
 */

describe('sqliteStepOf', () => {
  it('reads a scan, a scan of an index, and the older form with TABLE and AS', () => {
    expect(sqliteStepOf('SCAN o')).toEqual({ kind: 'scan', text: 'SCAN o', table: 'o' });
    expect(sqliteStepOf('SCAN orders USING COVERING INDEX orders_cs')).toMatchObject({
      kind: 'scan',
      table: 'orders',
      index: 'orders_cs',
      covering: true
    });
    expect(sqliteStepOf('SCAN TABLE orders AS o USING INDEX by_day')).toMatchObject({
      kind: 'scan',
      table: 'orders',
      alias: 'o',
      index: 'by_day'
    });
    expect(sqliteStepOf('SCAN my table')).toMatchObject({ table: 'my table' });
    expect(sqliteStepOf('SCAN t VIRTUAL TABLE INDEX 0:')).toMatchObject({
      table: 't',
      virtualTable: true
    });
  });

  it('reads a search: its index, its constraint and the terms', () => {
    expect(
      sqliteStepOf('SEARCH orders USING INDEX orders_cs (customer_id=? AND status>?)')
    ).toEqual({
      kind: 'search',
      text: 'SEARCH orders USING INDEX orders_cs (customer_id=? AND status>?)',
      table: 'orders',
      index: 'orders_cs',
      constraint: 'customer_id=? AND status>?',
      terms: [
        { column: 'customer_id', op: '=' },
        { column: 'status', op: '>' }
      ]
    });
    expect(sqliteStepOf('SEARCH c USING INTEGER PRIMARY KEY (rowid=?)')).toMatchObject({
      table: 'c',
      primaryKey: true,
      terms: [{ column: 'rowid', op: '=' }]
    });
    expect(sqliteStepOf('SEARCH t USING PRIMARY KEY (a=?)')).toMatchObject({ primaryKey: true });
    expect(
      sqliteStepOf('SEARCH orders USING COVERING INDEX orders_by_day (placed_at>? AND placed_at<?)')
    ).toMatchObject({ covering: true, index: 'orders_by_day' });
  });

  it('reads an automatic index, partial or not, and a constraint that does not parse', () => {
    expect(sqliteStepOf('SEARCH b USING AUTOMATIC COVERING INDEX (total=?)')).toMatchObject({
      table: 'b',
      automatic: true,
      covering: true,
      terms: [{ column: 'total', op: '=' }]
    });
    const partial = sqliteStepOf('SEARCH t USING AUTOMATIC PARTIAL COVERING INDEX (x>?)');
    expect(partial).toMatchObject({ automatic: true, partial: true });
    expect(partial.index).toBeUndefined();
    const expression = sqliteStepOf('SEARCH t USING AUTOMATIC COVERING INDEX (lower(x)=?)');
    expect(expression).toMatchObject({ constraint: 'lower(x)=?' });
    expect(expression.terms).toBeUndefined();
    expect(sqliteStepOf('SEARCH t USING INDEX i (ANY(a) AND b=?)').terms).toBeUndefined();
  });

  it('reads the other steps', () => {
    expect(sqliteStepOf('USE TEMP B-TREE FOR ORDER BY')).toMatchObject({
      kind: 'temp-btree',
      purpose: 'ORDER BY'
    });
    expect(sqliteStepOf('USE TEMP B-TREE FOR LAST 2 TERMS OF ORDER BY').purpose).toBe(
      'LAST 2 TERMS OF ORDER BY'
    );
    expect(sqliteStepOf('CORRELATED SCALAR SUBQUERY 1')).toMatchObject({
      kind: 'subquery',
      subquery: { kind: 'scalar', correlated: true }
    });
    expect(sqliteStepOf('LIST SUBQUERY 1').subquery).toEqual({ kind: 'list', correlated: false });
    expect(sqliteStepOf('CO-ROUTINE x')).toMatchObject({ kind: 'co-routine', name: 'x' });
    expect(sqliteStepOf('MATERIALIZE r')).toMatchObject({ kind: 'materialize', name: 'r' });
    expect(sqliteStepOf('MERGE (UNION)')).toMatchObject({ kind: 'merge', name: 'UNION' });
    expect(sqliteStepOf('UNION ALL')).toMatchObject({ kind: 'compound', name: 'UNION ALL' });
    expect(sqliteStepOf('COMPOUND QUERY').kind).toBe('compound');
    expect(sqliteStepOf('BLOOM FILTER ON b (total=?)')).toMatchObject({
      kind: 'bloom-filter',
      table: 'b',
      terms: [{ column: 'total', op: '=' }]
    });
    expect(sqliteStepOf('MULTI-INDEX OR').kind).toBe('multi-index-or');
    expect(sqliteStepOf('SCAN CONSTANT ROW').kind).toBe('constant-row');
  });

  it('keeps a line it does not know as its text', () => {
    for (const text of ['CREATE BLOOM FILTER', 'RIGHT-JOIN customers', 'INDEX 1', '', '(((']) {
      expect(sqliteStepOf(text)).toEqual({ kind: 'other', text });
    }
  });
});

describe('sqlitePlanReadNames', () => {
  it('names each read one time, in the plan order', () => {
    expect(
      sqlitePlanReadNames([
        'SCAN o',
        'SEARCH c USING INTEGER PRIMARY KEY (rowid=?)',
        'USE TEMP B-TREE FOR ORDER BY',
        'SCAN o',
        'SCAN TABLE orders AS x'
      ])
    ).toEqual(['o', 'c', 'orders']);
  });
});
