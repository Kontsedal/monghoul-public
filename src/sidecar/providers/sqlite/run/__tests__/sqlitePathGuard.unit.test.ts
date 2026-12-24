import { describe, expect, it } from 'bun:test';
import {
  SCRUBBED_PATH,
  SQLITE_PATH_REFUSAL_TEXT,
  scrubSqlitePath,
  scrubSqliteResult,
  sqliteAssistantRefusal
} from '@sidecar/providers/sqlite/run/sqlitePathGuard';

/**
 * The SQLite file's path stays out of an assistant's reach: the refusal of a statement that reads
 * it, and the scrub of a text the engine wrote.
 */

describe('sqliteAssistantRefusal', () => {
  it('refuses database_list in a PRAGMA, a table function, a CTE and a subquery, in any case and quoted', () => {
    for (const text of [
      'PRAGMA database_list',
      'pragma main.DATABASE_LIST;',
      'SELECT file FROM pragma_database_list',
      'WITH d AS (SELECT * FROM "PRAGMA_DATABASE_LIST") SELECT * FROM d',
      'SELECT (SELECT file FROM [pragma_database_list] LIMIT 1)',
      'SELECT * FROM `pragma_database_list`()',
      // A PRAGMA's name may be a string or follow its schema.
      "PRAGMA 'database_list'",
      'PRAGMA "main"."DATABASE_LIST"'
    ]) {
      expect({ text, refusal: sqliteAssistantRefusal(text) }).toEqual({
        text,
        refusal: SQLITE_PATH_REFUSAL_TEXT
      });
    }
  });

  it('lets a name that only holds the word, a comment and other PRAGMAs run', () => {
    for (const text of [
      'SELECT my_database_list_x FROM t',
      // A table or a column named database_list is no PRAGMA.
      'SELECT database_list FROM database_list',
      "SELECT 1 WHERE note = 'database_list'",
      'SELECT 1 -- database_list',
      'PRAGMA table_info(orders)',
      'SELECT * FROM pragma_table_list'
    ]) {
      expect(sqliteAssistantRefusal(text)).toBeNull();
    }
  });
});

describe('scrubSqlitePath', () => {
  const path = 'C:\\Users\\me\\data\\shop.sqlite';

  it('replaces the path, its other slash form and its folder in no case, not the file name alone', () => {
    expect(scrubSqlitePath(`cannot open ${path}`, path)).toBe(`cannot open ${SCRUBBED_PATH}`);
    expect(scrubSqlitePath('cannot open c:/users/me/data/SHOP.sqlite', path)).toBe(
      `cannot open ${SCRUBBED_PATH}`
    );
    expect(scrubSqlitePath('in C:\\Users\\me\\data: busy', path)).toBe(`in ${SCRUBBED_PATH}: busy`);
    // The file's name is no secret: a new profile is named after it.
    expect(scrubSqlitePath('shop.sqlite is locked', path)).toBe('shop.sqlite is locked');
  });

  it('leaves a text with no path, and a text when the path is unknown', () => {
    expect(scrubSqlitePath('no such table: orders', path)).toBe('no such table: orders');
    expect(scrubSqlitePath(`cannot open ${path}`, null)).toBe(`cannot open ${path}`);
  });

  it('scrubs every text of a result: cells, column names and the error', () => {
    const result = {
      providerId: 'sqlite',
      payload: {
        columns: [{ id: 'c0', name: `file of ${path}` }],
        rows: [[path, 'main', 'C:/Users/me/data/other.db']]
      },
      error: { message: `cannot open ${path}` }
    };
    expect(scrubSqliteResult(result, path)).toEqual({
      providerId: 'sqlite',
      payload: {
        columns: [{ id: 'c0', name: `file of ${SCRUBBED_PATH}` }],
        rows: [[SCRUBBED_PATH, 'main', `${SCRUBBED_PATH}/other.db`]]
      },
      error: { message: `cannot open ${SCRUBBED_PATH}` }
    });
    expect(scrubSqliteResult(result, null)).toBe(result);
  });
});
