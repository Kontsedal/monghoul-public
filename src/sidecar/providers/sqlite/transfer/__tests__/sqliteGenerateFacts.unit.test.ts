import { describe, expect, it } from 'bun:test';
import type { SqliteObjectDescription } from '@shared/providers/sqlite/sqliteCatalog';
import {
  checkCountOf,
  sqliteMaximumExpression,
  sqliteValueTypeOf,
  uniqueKeysOf
} from '@sidecar/providers/sqlite/transfer/sqliteGenerateFacts';

/**
 * The pure parts of SQLite's generation facts: a declared type as the generator reads it, the
 * unique keys, the CHECK count and the maximum's expression.
 */

describe('sqliteValueTypeOf', () => {
  it("reads a declared type by SQLite's affinity rules", () => {
    expect(sqliteValueTypeOf('INTEGER')).toMatchObject({
      kind: 'integer',
      min: '-9223372036854775808'
    });
    expect(sqliteValueTypeOf('bigint')).toMatchObject({ kind: 'integer' });
    // INT wins over CHAR, as SQLite's first rule.
    expect(sqliteValueTypeOf('CHARINT').kind).toBe('integer');
    expect(sqliteValueTypeOf('VARCHAR(20)').kind).toBe('text');
    expect(sqliteValueTypeOf('REAL').kind).toBe('float');
    expect(sqliteValueTypeOf('DOUBLE PRECISION').kind).toBe('float');
    expect(sqliteValueTypeOf('BLOB').kind).toBe('unsupported');
    expect(sqliteValueTypeOf('').kind).toBe('text');
    expect(sqliteValueTypeOf('ANY').kind).toBe('text');
  });

  it('a BOOLEAN is an integer from 0 to 1; dates, times, JSON, UUID and decimals by name', () => {
    expect(sqliteValueTypeOf('BOOLEAN')).toEqual({
      kind: 'integer',
      text: 'BOOLEAN',
      min: '0',
      max: '1'
    });
    expect(sqliteValueTypeOf('DATE').kind).toBe('date');
    // Whole seconds, so the step and the text agree.
    expect(sqliteValueTypeOf('DATETIME')).toEqual({
      kind: 'timestamp',
      text: 'DATETIME',
      fraction: 0
    });
    expect(sqliteValueTypeOf('TIMESTAMP').kind).toBe('timestamp');
    expect(sqliteValueTypeOf('TIME').kind).toBe('time');
    expect(sqliteValueTypeOf('JSON').kind).toBe('json');
    expect(sqliteValueTypeOf('UUID').kind).toBe('uuid');
    expect(sqliteValueTypeOf('DECIMAL(10, 2)')).toEqual({
      kind: 'decimal',
      text: 'DECIMAL(10, 2)',
      precision: 10,
      scale: 2
    });
    expect(sqliteValueTypeOf('NUMERIC')).toEqual({ kind: 'decimal', text: 'NUMERIC' });
  });
});

describe('the keys, the CHECK count and the maximum', () => {
  const description = {
    sql: "CREATE TABLE t (a INT CHECK (a > 0), b TEXT, c TEXT, CONSTRAINT x CHECK (b <> 'check'))",
    tableFacts: {
      primaryKey: ['a'],
      indexes: [
        { name: 'pk', unique: true, origin: 'primary-key', partial: false, columns: [] },
        {
          name: 'u',
          unique: true,
          origin: 'unique',
          partial: false,
          columns: [{ name: 'b', descending: false, collation: 'BINARY' }]
        },
        {
          name: 'e',
          unique: true,
          origin: 'create',
          partial: false,
          columns: [{ name: null, descending: false, collation: 'BINARY' }]
        },
        {
          name: 'plain',
          unique: false,
          origin: 'create',
          partial: false,
          columns: [{ name: 'c', descending: false, collation: 'BINARY' }]
        }
      ]
    }
  } as unknown as SqliteObjectDescription;

  it('the primary key and each unique index of names; an expression index is left out', () => {
    expect(uniqueKeysOf(description)).toEqual([['a'], ['b']]);
  });

  it('counts the CHECK words, never a CHECK inside a string', () => {
    expect(checkCountOf(description.sql)).toBe(2);
    expect(checkCountOf(null)).toBe(0);
  });

  it("a maximum reads the values of the column's class only", () => {
    expect(sqliteMaximumExpression('n', { kind: 'integer', text: 'INTEGER' })).toBe(
      `max(CASE WHEN typeof("n") = 'integer' THEN "n" END)`
    );
    expect(sqliteMaximumExpression('t', { kind: 'text', text: 'TEXT' })).toBeNull();
  });
});
