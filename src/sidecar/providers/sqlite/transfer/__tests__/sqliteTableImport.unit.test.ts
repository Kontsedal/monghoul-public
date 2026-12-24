import { describe, expect, it } from 'bun:test';
import {
  IMPORT_TABLE_GONE_TEXT,
  IMPORT_TABLE_ONLY_TEXT
} from '@shared/providers/sql/sqlTableImport';
import { sqliteClearReferencedText } from '@sidecar/providers/sqlite/host/sqliteHostEdits';
import type { SqliteTableFactsAnswer } from '@sidecar/providers/sqlite/host/sqliteHostProtocol';
import {
  SQLITE_GENERATED_COLUMN_TEXT,
  SQLITE_HIDDEN_COLUMN_TEXT,
  SQLITE_NO_KEY_UPSERT_TEXT,
  SQLITE_VIRTUAL_UPSERT_TEXT,
  type SqliteImportEngine,
  sqliteImportDescribed,
  sqliteImportReviewStatement,
  sqliteImportStatement,
  sqliteImportValue
} from '@sidecar/providers/sqlite/transfer/sqliteTableImport';

/**
 * The pure parts of SQLite's import writer: the columns of a table's facts, the INSERT and its
 * upsert, the review statement, and how a file value binds.
 */

const column = (
  name: string,
  over: Partial<SqliteTableFactsAnswer['columns'][number]> = {}
): SqliteTableFactsAnswer['columns'][number] => ({
  cid: 0,
  name,
  type: 'TEXT',
  notNull: false,
  hasDefault: false,
  pk: 0,
  hidden: 0,
  ...over
});

const facts = (over: Partial<SqliteTableFactsAnswer> = {}): SqliteTableFactsAnswer => ({
  type: 'table',
  withoutRowid: false,
  strict: false,
  columns: [column('id', { type: 'INTEGER', pk: 1 }), column('v', { notNull: true })],
  hash: 'a'.repeat(64),
  ...over
});

const ENGINE: SqliteImportEngine = {
  table: 'my "t"',
  factsHash: 'a'.repeat(64),
  types: { k: 'INTEGER', v: 'TEXT' },
  primaryKey: ['k']
};

describe('sqliteImportDescribed', () => {
  it('a rowid alias may stay out of the map; a NOT NULL column with no default may not', () => {
    const { table } = sqliteImportDescribed('t', facts());
    expect(table.columns).toEqual([
      { name: 'id', type: 'INTEGER', nullable: true, hasDefault: true, inKey: true, refusal: null },
      { name: 'v', type: 'TEXT', nullable: false, hasDefault: false, inKey: false, refusal: null }
    ]);
    expect(table.primaryKey).toEqual(['id']);
    expect(table.fingerprint).toBe('a'.repeat(64));
    expect(table.upsertDisabled).toBeUndefined();
  });

  it('a key with its own index is no rowid alias; a referenced table has no Clear', () => {
    const desc = sqliteImportDescribed('t', facts(), { referencedBy: [], keyIndex: true });
    expect(desc.table.columns[0]?.hasDefault).toBe(false);
    const referenced = sqliteImportDescribed('t', facts(), {
      referencedBy: ['a', 'b', 'c', 'd'],
      keyIndex: false
    });
    expect(referenced.table.clearDisabled).toBe(sqliteClearReferencedText(['a', 'b', 'c', 'd']));
    expect(referenced.table.clearDisabled).toContain('(a, b, c, ...)');
  });

  it('a WITHOUT ROWID key and a BIGINT key take no number from SQLite', () => {
    const without = sqliteImportDescribed('t', facts({ withoutRowid: true }));
    expect(without.table.columns[0]?.hasDefault).toBe(false);
    const big = sqliteImportDescribed(
      't',
      facts({ columns: [column('id', { type: 'BIGINT', pk: 1 })] })
    );
    expect(big.table.columns[0]?.hasDefault).toBe(false);
  });

  it('refuses a generated and a hidden column; no upsert with no key or on a virtual table', () => {
    const generated = sqliteImportDescribed(
      't',
      facts({ columns: [column('a'), column('b', { hidden: 2 }), column('c', { hidden: 3 })] })
    );
    expect(generated.table.columns.map((c) => c.refusal)).toEqual([
      null,
      SQLITE_GENERATED_COLUMN_TEXT,
      SQLITE_GENERATED_COLUMN_TEXT
    ]);
    expect(generated.table.upsertDisabled).toBe(SQLITE_NO_KEY_UPSERT_TEXT);
    const virtual = sqliteImportDescribed(
      't',
      facts({ type: 'virtual', columns: [column('a'), column('rank', { hidden: 1 })] })
    );
    expect(virtual.table.columns[1]?.refusal).toBe(SQLITE_HIDDEN_COLUMN_TEXT);
    expect(virtual.table.upsertDisabled).toBe(SQLITE_VIRTUAL_UPSERT_TEXT);
  });

  it('a table that is gone, a view and a shadow table are refused', () => {
    expect(() => sqliteImportDescribed('t', facts({ type: null }))).toThrow(IMPORT_TABLE_GONE_TEXT);
    expect(() => sqliteImportDescribed('t', facts({ type: 'view' }))).toThrow(
      IMPORT_TABLE_ONLY_TEXT
    );
    expect(() => sqliteImportDescribed('t', facts({ type: 'shadow' }))).toThrow(
      IMPORT_TABLE_ONLY_TEXT
    );
  });
});

describe('the import statements', () => {
  it('quotes the names in the main file; an upsert sets the mapped columns that are no key', () => {
    expect(sqliteImportStatement(ENGINE, ['k', 'v'], 'insert')).toBe(
      'INSERT INTO main."my ""t""" ("k", "v") VALUES (?, ?)'
    );
    expect(sqliteImportStatement(ENGINE, ['k', 'v'], 'upsert')).toBe(
      'INSERT INTO main."my ""t""" ("k", "v") VALUES (?, ?) ON CONFLICT ("k") DO UPDATE SET "v" = excluded."v"'
    );
    // With only the key mapped, the key sets itself, so an existing row still counts.
    expect(sqliteImportStatement(ENGINE, ['k'], 'upsert')).toBe(
      'INSERT INTO main."my ""t""" ("k") VALUES (?) ON CONFLICT ("k") DO UPDATE SET "k" = excluded."k"'
    );
  });

  it('the review plans one row of NULLs, or the DELETE of Clear table', () => {
    expect(sqliteImportReviewStatement(ENGINE, ['k', 'v'], 'insert')).toBe(
      'INSERT INTO main."my ""t""" ("k", "v") VALUES (NULL, NULL)'
    );
    expect(sqliteImportReviewStatement(ENGINE, ['k'], 'drop-insert')).toBe(
      'DELETE FROM main."my ""t"""'
    );
  });

  it('a value binds as text; a column with no type or ANY takes a plain number as a number', () => {
    expect(sqliteImportValue('INTEGER', '42')).toBe('42');
    expect(sqliteImportValue('', '42')).toBe(42);
    expect(sqliteImportValue('any', '1.5')).toBe(1.5);
    expect(sqliteImportValue('', '9223372036854775807')).toBe('9223372036854775807');
    expect(sqliteImportValue('', null)).toBeNull();
    expect(sqliteImportValue('TEXT', { json: '{"a":1}' })).toBe('{"a":1}');
    expect(sqliteImportValue('TEXT', { jsonString: 'x' })).toBe('x');
    // A BLOB column takes an exported BLOB as its bytes.
    expect(sqliteImportValue('BLOB', '\\x01FF')).toEqual({ hex: '01ff' });
    expect(sqliteImportValue('BLOB', { json: '{"kind":"bytes","hex":"00ab"}' })).toEqual({
      hex: '00ab'
    });
    expect(sqliteImportValue('BLOB', '\\x0')).toBe('\\x0');
    expect(sqliteImportValue('TEXT', '\\x01ff')).toBe('\\x01ff');
    // A column with no type or STRICT's ANY keeps bytes as bytes too.
    expect(sqliteImportValue('', '\\x01ff')).toEqual({ hex: '01ff' });
    expect(sqliteImportValue('ANY', { json: '{"kind":"bytes","hex":"aa"}' })).toEqual({
      hex: 'aa'
    });
    // A BOOL column takes true and false as 1 and 0.
    expect(sqliteImportValue('BOOLEAN', 'true')).toBe(1);
    expect(sqliteImportValue('boolean', 'F')).toBe(0);
    expect(sqliteImportValue('BOOLEAN', 'maybe')).toBe('maybe');
  });
});
