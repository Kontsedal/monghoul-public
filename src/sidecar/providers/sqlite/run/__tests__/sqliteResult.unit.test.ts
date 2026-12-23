import { describe, expect, it } from 'bun:test';
import { sqliteCell } from '@sidecar/providers/sqlite/host/sqliteValues';
import {
  SQLITE_VALUE_FORMAT,
  sqliteCategoryOf,
  sqliteColumnsOf,
  sqliteResultCell
} from '@sidecar/providers/sqlite/run/sqliteResult';

/**
 * The columns and cells of a SQLite read: the category by affinity, and each host cell as the
 * shared result cell.
 */

describe('sqliteCategoryOf', () => {
  it('follows the affinity rules in their order', () => {
    expect(sqliteCategoryOf('INTEGER')).toBe('integer');
    expect(sqliteCategoryOf('bigint unsigned')).toBe('integer');
    // INT comes first, so "POINT" is an integer by SQLite's own rule.
    expect(sqliteCategoryOf('FLOATING POINT')).toBe('integer');
    expect(sqliteCategoryOf('VARCHAR(20)')).toBe('text');
    expect(sqliteCategoryOf('BLOB')).toBe('binary');
    expect(sqliteCategoryOf(null)).toBe('other');
    expect(sqliteCategoryOf('DOUBLE PRECISION')).toBe('float');
    expect(sqliteCategoryOf('DATETIME')).toBe('other');
  });
});

describe('sqliteColumnsOf', () => {
  it('names each column c0, c1, ... with its declared type', () => {
    expect(
      sqliteColumnsOf([
        { name: 'id', declaredType: 'INTEGER' },
        { name: 'x', declaredType: null }
      ])
    ).toEqual([
      {
        id: 'c0',
        ordinal: 0,
        name: 'id',
        typeName: 'INTEGER',
        format: SQLITE_VALUE_FORMAT,
        category: 'integer'
      },
      {
        id: 'c1',
        ordinal: 1,
        name: 'x',
        typeName: '',
        format: SQLITE_VALUE_FORMAT,
        category: 'other'
      }
    ]);
  });
});

describe('sqliteResultCell', () => {
  it('keeps the exact text of a number, NULL as null, and a BLOB as bytes', () => {
    expect(sqliteResultCell(sqliteCell(9007199254740993n))).toBe('9007199254740993');
    expect(sqliteResultCell(sqliteCell(0.1))).toBe('0.1');
    expect(sqliteResultCell(sqliteCell(null))).toBeNull();
    expect(sqliteResultCell(sqliteCell(new Uint8Array([0, 255])))).toEqual({
      kind: 'bytes',
      hex: '00ff',
      originalBytes: 2
    });
  });

  it('a cut text is a truncated cell with the length of the whole value', () => {
    expect(sqliteResultCell(sqliteCell('héllo', 3))).toEqual({
      kind: 'truncated',
      prefix: 'hé',
      originalBytes: 6
    });
    expect(sqliteResultCell(sqliteCell('abc', 3))).toBe('abc');
  });
});
