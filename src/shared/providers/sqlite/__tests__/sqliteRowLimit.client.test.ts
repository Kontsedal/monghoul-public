import { withoutSqliteRowLimit } from '@shared/providers/sqlite/sqliteRowLimit';
import { describe, expect, it } from 'vitest';

/** Export's All rows of a SQLite draft takes out the statement's own row caps. */
describe('withoutSqliteRowLimit', () => {
  const cut = (text: string) => withoutSqliteRowLimit(text).replace(/\s+/g, ' ').trim();

  it('takes out LIMIT with its OFFSET or its second number, at depth 0', () => {
    expect(cut('SELECT * FROM t ORDER BY id LIMIT 10')).toBe('SELECT * FROM t ORDER BY id');
    expect(cut('SELECT * FROM t LIMIT 10 OFFSET 20')).toBe('SELECT * FROM t');
    expect(cut('SELECT * FROM t LIMIT 20, 10')).toBe('SELECT * FROM t');
    expect(cut('SELECT * FROM t LIMIT (SELECT n FROM c) OFFSET ?1')).toBe('SELECT * FROM t');
    expect(cut('SELECT * FROM t LIMIT 5;')).toBe('SELECT * FROM t ;');
  });

  it('keeps a cap inside brackets, and reads names and strings as SQLite does', () => {
    expect(cut('SELECT * FROM (SELECT * FROM t LIMIT 3) LIMIT 1')).toBe(
      'SELECT * FROM (SELECT * FROM t LIMIT 3)'
    );
    expect(cut('WITH c AS (SELECT 1 LIMIT 1) SELECT * FROM c')).toBe(
      'WITH c AS (SELECT 1 LIMIT 1) SELECT * FROM c'
    );
    expect(cut("SELECT [limit], 'LIMIT 1', `x)` FROM t -- LIMIT 2")).toBe(
      "SELECT [limit], 'LIMIT 1', `x)` FROM t -- LIMIT 2"
    );
  });

  it('leaves a text SQLite cannot read as it is', () => {
    expect(withoutSqliteRowLimit("SELECT 'open LIMIT 1")).toBe("SELECT 'open LIMIT 1");
  });
});
