import { describe, expect, it } from 'bun:test';
import { SqlTreeActionRefusal } from '@shared/providers/sql/sqlTreeAction';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import {
  sqliteActionStatement,
  sqliteRenameProblem
} from '@shared/providers/sqlite/sqliteTreeAction';
import { sqliteActionTarget } from '@sidecar/providers/sqlite/run/sqliteSqlAdapter';

/**
 * The SQLite tree's write actions: Drop of every kind, Clear All Rows of a table as `DELETE FROM`,
 * a table's Rename; names quoted; SQLite's own names refused.
 */

const of = (kind: SqliteLocator['kind'], name: string): SqliteLocator => ({
  version: 1,
  providerId: 'sqlite',
  kind,
  name
});

describe('sqliteActionStatement', () => {
  it('builds each statement with the quoted name', () => {
    expect(sqliteActionStatement('drop', of('table', 'or"ders'))).toBe(
      'DROP TABLE IF EXISTS main."or""ders"'
    );
    expect(sqliteActionStatement('drop', of('view', 'v'))).toBe('DROP VIEW IF EXISTS main."v"');
    expect(sqliteActionStatement('drop', of('index', 'i'))).toBe('DROP INDEX IF EXISTS main."i"');
    expect(sqliteActionStatement('drop', of('trigger', 'tr'))).toBe(
      'DROP TRIGGER IF EXISTS main."tr"'
    );
    expect(sqliteActionStatement('truncate', of('table', 't'))).toBe('DELETE FROM main."t"');
    expect(sqliteActionStatement('rename', of('table', 't'), 'new name')).toBe(
      'ALTER TABLE main."t" RENAME TO "new name"'
    );
  });

  it('refuses a pair the tree does not offer, a bad new name and SQLite own objects', () => {
    const refused = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        return error instanceof SqlTreeActionRefusal ? error.message : 'other';
      }
      return null;
    };
    expect(refused(() => sqliteActionStatement('truncate', of('view', 'v')))).toBe(
      'Clear All Rows is for a table.'
    );
    expect(refused(() => sqliteActionStatement('rename', of('index', 'i'), 'j'))).toBe(
      'SQLite renames a table only.'
    );
    expect(refused(() => sqliteActionStatement('drop', of('table', 'sqlite_sequence')))).toBe(
      "sqlite_sequence is SQLite's own object."
    );
    expect(sqliteRenameProblem('t', 'SQLITE_x')).toBe(
      'A name cannot start with sqlite_: SQLite keeps those names.'
    );
    expect(sqliteRenameProblem('t', 't')).toBe('The new name is the current name.');
    expect(sqliteRenameProblem('t', ' t2')).toBe('A name cannot start or end with a space.');
    expect(sqliteRenameProblem('t', 't2')).toBeNull();
  });

  it("the adapter's target names main, no schema, and binds the action to the locator", () => {
    expect(sqliteActionTarget('drop', of('index', 'i'))).toEqual({
      text: 'DROP INDEX IF EXISTS main."i"',
      database: 'main',
      schema: null,
      subject: expect.stringMatching(/^drop:/),
      kind: 'index',
      shownName: 'i'
    });
    expect(() => sqliteActionTarget('drop', { providerId: 'clickhouse' })).toThrow(
      SqlTreeActionRefusal
    );
  });
});
