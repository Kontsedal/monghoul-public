import {
  cellMatches,
  cellText,
  compareCells,
  compareDecimalText,
  headerLabels,
  heldRowsOf,
  isOversizedWindow,
  matchingRowIndexes,
  oversizedRowText,
  pagerOf,
  ROWS_PER_FETCH,
  rawText,
  sortedRowIndexes
} from '@renderer/features/sqlQuery/grid/providerGrid';
import {
  type SqlCell,
  type SqlColumn,
  type SqlResult,
  sqlValueBytes,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import { describe, expect, it } from 'vitest';

/**
 * The rules of a PostgreSQL result grid: exact number order with no JavaScript number, NULL last,
 * cut numbers after complete ones, duplicate names, the search, the rerun cap and the raw text.
 */

const column = (ordinal: number, name: string, category: SqlColumn['category']): SqlColumn => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeOid: 0,
  typeName: category,
  format: 'postgres-text',
  category
});

const cut = (prefix: string): SqlCell => ({ kind: 'truncated', prefix, originalBytes: 99 });

describe('compareDecimalText', () => {
  it('orders int8 and numeric texts exactly, past the safe JavaScript integer', () => {
    const sorted = [
      '9007199254740993',
      '9007199254740992',
      '-12.5',
      '0.10',
      '-0',
      '1234567890.123456789',
      '1234567890.12345678',
      '00042',
      'NaN',
      'Infinity',
      '-Infinity'
    ].sort(compareDecimalText);
    expect(sorted).toEqual([
      '-Infinity',
      '-12.5',
      '-0',
      '0.10',
      '00042',
      '1234567890.12345678',
      '1234567890.123456789',
      '9007199254740992',
      '9007199254740993',
      'Infinity',
      'NaN'
    ]);
    expect(compareDecimalText('1.50', '1.5')).toBe(0);
    expect(compareDecimalText('-2', '-10')).toBe(1);
  });
});

describe('compareCells', () => {
  it('puts NULL last in both directions', () => {
    expect(compareCells(null, '1', 'number', 'asc')).toBe(1);
    expect(compareCells(null, '1', 'number', 'desc')).toBe(1);
    expect(compareCells('1', null, 'text', 'desc')).toBe(-1);
    expect(compareCells(null, null, 'text', 'asc')).toBe(0);
  });

  it('puts a cut number after every complete one in both directions; text compares its prefix', () => {
    expect(compareCells(cut('999'), '1', 'number', 'asc')).toBe(1);
    expect(compareCells(cut('999'), '1', 'number', 'desc')).toBe(1);
    expect(compareCells(cut('b'), 'a', 'text', 'asc')).toBe(1);
    expect(compareCells(cut('a'), 'b', 'text', 'asc')).toBe(-1);
  });

  it('orders floats with -Infinity, the numbers, Infinity, then NaN', () => {
    const values = ['NaN', '1e308', '-Infinity', '2.5', 'Infinity'];
    expect([...values].sort((a, b) => compareCells(a, b, 'float', 'asc'))).toEqual([
      '-Infinity',
      '2.5',
      '1e308',
      'Infinity',
      'NaN'
    ]);
  });
});

describe('sortedRowIndexes and matchingRowIndexes', () => {
  const columns = [column(0, 'id', 'integer'), column(1, 'name', 'text')];
  const rows: SqlCell[][] = [
    ['10', 'b'],
    [null, 'a'],
    ['9', null],
    ['10', 'c']
  ];

  it('sorts by the column, stable for equal cells, with NULL last', () => {
    expect(sortedRowIndexes(rows, columns, { columnId: 'c0', direction: 'asc' })).toEqual([
      2, 0, 3, 1
    ]);
    expect(sortedRowIndexes(rows, columns, { columnId: 'c0', direction: 'desc' })).toEqual([
      0, 3, 2, 1
    ]);
    expect(sortedRowIndexes(rows, columns, null)).toEqual([0, 1, 2, 3]);
    expect(sortedRowIndexes(rows, columns, { columnId: 'c9', direction: 'asc' })).toEqual([
      0, 1, 2, 3
    ]);
  });

  it('finds text in any cell, case-insensitive; NULL matches nothing, not even `null`', () => {
    expect(matchingRowIndexes(rows, [0, 1, 2, 3], 'B')).toEqual([0]);
    expect(matchingRowIndexes(rows, [3, 2, 1, 0], '1')).toEqual([3, 0]);
    expect(matchingRowIndexes(rows, [0, 1, 2, 3], 'null')).toEqual([]);
    expect(matchingRowIndexes(rows, [3, 0], '  ')).toEqual([3, 0]);
    expect(matchingRowIndexes([[cut('long value')]], [0], 'long')).toEqual([0]);
  });
});

describe('the headers, the cells, the rerun and the raw text', () => {
  it('a repeated name keeps its ordinal', () => {
    expect(
      headerLabels([column(0, 'id', 'integer'), column(1, 'id', 'text'), column(2, 'x', 'text')])
    ).toEqual([
      { id: 'c0', name: 'id', type: 'integer', ordinal: 1 },
      { id: 'c1', name: 'id', type: 'text', ordinal: 2 },
      { id: 'c2', name: 'x', type: 'text', ordinal: null }
    ]);
  });

  it('cell text and bytes: exact text, a cut prefix with the server count, NULL', () => {
    const text = column(0, 'v', 'text');
    expect(cellText('é')).toBe('é');
    expect(sqlValueBytes(text, 'é')).toBe(2);
    expect(cellText(cut('ab'))).toBe('ab');
    expect(sqlValueBytes(text, cut('ab'))).toBe(99);
    expect(cellText(null)).toBeNull();
    expect(sqlValueBytes(text, null)).toBeNull();
  });

  const result = (patch: Partial<SqlResult>): SqlResult => ({
    version: 1,
    providerId: 'postgresql',
    operationId: 'op',
    requestDigest: 'd',
    status: 'success',
    executedAt: 'x',
    executionTimeMs: 1,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    payload: {
      kind: 'tabular',
      columns: [column(0, 'id', 'integer')],
      rows: [['9007199254740993'], [null]],
      completeness: {
        rowsComplete: false,
        valuesComplete: true,
        reason: 'row-limit',
        continuation: null,
        rerunRequired: false
      }
    },
    ...patch
  });

  it('the rows a Previous result holds: a later or a cut window names its range, a whole one none', () => {
    // Two rows, cut at the row limit: the first window of a longer read.
    expect(heldRowsOf(result({}))).toEqual({ start: 1, end: 2 });
    expect(heldRowsOf(result({ rowOffset: 2000 }))).toEqual({ start: 2001, end: 2002 });
    // The last window of a read: later, so it still says which rows.
    const last = result({ rowOffset: 2000 });
    tabularOf(last)!.completeness.reason = 'complete';
    expect(heldRowsOf(last)).toEqual({ start: 2001, end: 2002 });
    // A whole first window holds all its rows.
    const whole = result({});
    tabularOf(whole)!.completeness.reason = 'complete';
    expect(heldRowsOf(whole)).toBeNull();
  });

  it('the window of a read: its first row, the next one after its rows, and one window back', () => {
    expect(pagerOf(result({}))).toEqual({
      rowOffset: 0,
      rows: 2,
      hasPrevious: false,
      hasNext: true,
      nextOffset: 2,
      previousOffset: 0,
      previousLimit: 0
    });
    expect(pagerOf(result({ rowOffset: 3000 }))).toMatchObject({
      hasPrevious: true,
      nextOffset: 3002,
      previousOffset: 2000,
      previousLimit: 1000
    });
    // A window cut at the byte budget has more after it, from its last kept row.
    const cut = result({ rowOffset: 10 });
    tabularOf(cut)!.completeness.reason = 'byte-limit';
    expect(pagerOf(cut)).toMatchObject({ hasNext: true, nextOffset: 12 });
    // The last window, and a write, have no Next rows.
    const last = result({ rowOffset: 10 });
    tabularOf(last)!.completeness.reason = 'complete';
    expect(pagerOf(last)).toMatchObject({ hasNext: false, hasPrevious: true });
    expect(pagerOf(result({ statementClass: 'dml', writeOutcome: 'committed' }))).toBeNull();
    expect(ROWS_PER_FETCH).toEqual([1000, 5000, 10000]);
  });

  it('a window whose first row is over the size limit offers Next rows one row on', () => {
    const empty = (reason: 'byte-limit' | 'row-limit' | 'complete') => {
      const window = result({ rowOffset: 3000 });
      tabularOf(window)!.rows = [];
      tabularOf(window)!.completeness.reason = reason;
      return window;
    };
    expect(pagerOf(empty('byte-limit'))).toMatchObject({
      rows: 0,
      hasPrevious: true,
      hasNext: true,
      nextOffset: 3001
    });
    expect(isOversizedWindow(empty('byte-limit'))).toBe(true);
    expect(oversizedRowText(3001)).toBe(
      'Row 3,001 is over the 8 MiB result size limit, so this window cannot show it.'
    );
    // Any other window with no row has no Next rows, so a read never repeats itself.
    expect(pagerOf(empty('row-limit'))).toMatchObject({ hasNext: false, nextOffset: 3000 });
    expect(pagerOf(empty('complete'))).toMatchObject({ hasNext: false });
    expect(isOversizedWindow(empty('complete'))).toBe(false);
  });

  it('Previous rows reads only the rows before the window, at most one Rows per fetch', () => {
    // Row 3,001 with 10,000 per fetch: rows 1 to 3,000, never the window again.
    expect(pagerOf(result({ rowOffset: 3000, resultLimit: 10_000 }), 10_000)).toMatchObject({
      previousOffset: 0,
      previousLimit: 3000
    });
    // The tab's choice, not the shown window's size: a short window still reads back by it.
    expect(pagerOf(result({ rowOffset: 25_000, resultLimit: 3000 }), 10_000)).toMatchObject({
      previousOffset: 15_000,
      previousLimit: 10_000
    });
  });

  it('the raw text is the lossless columns, rows and completeness', () => {
    const raw = JSON.parse(rawText(result({})));
    expect(Object.keys(raw)).toEqual(['columns', 'rows', 'completeness']);
    expect(raw.rows).toEqual([['9007199254740993'], [null]]);
    expect(rawText(result({})).includes('"9007199254740993"')).toBe(true);
  });
});

describe('search case and numeric sort', () => {
  it('the search ignores case in the cell text too', () => {
    expect(matchingRowIndexes([['ABC'], ['x']], [0, 1], 'abc')).toEqual([0]);
  });

  it('a numeric column sorts by exact number, not by text', () => {
    const columns = [column(0, 'total', 'decimal')];
    const rows: SqlCell[][] = [['10.5'], ['9.25'], ['100']];
    expect(sortedRowIndexes(rows, columns, { columnId: 'c0', direction: 'asc' })).toEqual([
      1, 0, 2
    ]);
  });
});

describe('Find over drawn text', () => {
  it("matches a column's drawn text where it has one, and the cell's text elsewhere", () => {
    const rows: SqlCell[][] = [['2026-10-01 07:43:00', 'x']];
    const drawn = (ordinal: number) =>
      ordinal === 0 ? (text: string) => text.replace(' ', 'T') : null;
    expect(matchingRowIndexes(rows, [0], '01t07', drawn)).toEqual([0]);
    expect(matchingRowIndexes(rows, [0], '01 07', drawn)).toEqual([]);
    expect(matchingRowIndexes(rows, [0], '01 07')).toEqual([0]);
    expect(cellMatches('x', 'x', () => null)).toBe(true);
    expect(cellMatches(null, 'null', (text) => text)).toBe(false);
  });
});
