import { describe, expect, it } from 'bun:test';
import {
  SQLITE_MIXED_PARAMETERS_TEXT,
  sqliteBindingOf,
  sqliteBoundValue,
  sqliteParametersOf
} from '@shared/providers/sqlite/sqliteParameters';

/**
 * SQLite's bound values: the names as written, a bare `?` numbered as SQLite numbers it, binding by
 * position or by name, and a value's bound form.
 */

const names = (text: string) => sqliteParametersOf(text).map((use) => use.name);

describe('sqliteParametersOf', () => {
  it('names each placeholder as written; a bare ? takes the number after the largest before it', () => {
    expect(names('SELECT ?, ?5, ?, :id, @id, $id')).toEqual([
      '?1',
      '?5',
      '?6',
      ':id',
      '@id',
      '$id'
    ]);
  });

  it('reads no placeholder in a string, a quoted name or a comment', () => {
    expect(names('SELECT \'?\', ":x" FROM t -- ?\nWHERE a = ?')).toEqual(['?1']);
    expect(names("SELECT 'open")).toEqual([]);
  });

  it('keeps the offsets of each use', () => {
    expect(sqliteParametersOf('SELECT :id')).toEqual([
      { name: ':id', type: null, start: 7, end: 10 }
    ]);
  });
});

describe('sqliteBoundValue', () => {
  it('binds a number in its plain form as a number, and any other text as TEXT', () => {
    expect(sqliteBoundValue('10')).toBe(10);
    expect(sqliteBoundValue('-2.5')).toBe(-2.5);
    expect(sqliteBoundValue('0')).toBe(0);
    expect(sqliteBoundValue('007')).toBe('007');
    expect(sqliteBoundValue('1e3')).toBe('1e3');
    expect(sqliteBoundValue('10 ')).toBe('10 ');
    expect(sqliteBoundValue('2.50')).toBe('2.50');
    // Past 2^53 a number would lose its digits.
    expect(sqliteBoundValue('9007199254740993')).toBe('9007199254740993');
    expect(sqliteBoundValue(null)).toBeNull();
  });
});

describe('sqliteBindingOf', () => {
  const value = (name: string, text: string | null) => ({ name, text });

  it('binds numbered places by position, with NULL in a place no placeholder names', () => {
    expect(
      sqliteBindingOf(sqliteParametersOf('SELECT ?, ?3'), [value('?1', 'a'), value('?3', '7')])
    ).toEqual({
      ok: true,
      params: ['a', null, 7]
    });
  });

  it('binds named placeholders by name, a value used twice once', () => {
    expect(
      sqliteBindingOf(sqliteParametersOf('SELECT :id, $n, :id'), [
        value(':id', '5'),
        value('$n', null)
      ])
    ).toEqual({ ok: true, params: { ':id': 5, $n: null } });
  });

  it('refuses a mix of named and numbered placeholders, and a value not entered', () => {
    expect(sqliteBindingOf(sqliteParametersOf('SELECT ?, :id'), [])).toEqual({
      ok: false,
      message: SQLITE_MIXED_PARAMETERS_TEXT
    });
    expect(sqliteBindingOf(sqliteParametersOf('SELECT :id'), [])).toEqual({
      ok: false,
      message: 'Enter a value for :id.'
    });
  });
});
