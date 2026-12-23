import { withoutRowLimit } from '@shared/providers/sql/sqlRowLimit';
import { describe, expect, it } from 'vitest';

/** Export's All rows takes out the statement's own row caps. */
describe('withoutRowLimit', () => {
  const pg = (text: string) => withoutRowLimit(text, 'postgresql').replace(/\s+/g, ' ').trim();
  const ch = (text: string) => withoutRowLimit(text, 'clickhouse').replace(/\s+/g, ' ').trim();

  it('takes out LIMIT, OFFSET and FETCH at depth 0, in any order', () => {
    expect(pg('SELECT * FROM t ORDER BY id LIMIT 10')).toBe('SELECT * FROM t ORDER BY id');
    expect(pg('SELECT * FROM t LIMIT 10 OFFSET 20')).toBe('SELECT * FROM t');
    expect(pg('SELECT * FROM t OFFSET 5 LIMIT ALL')).toBe('SELECT * FROM t');
    expect(pg('SELECT * FROM t ORDER BY a OFFSET 2 ROWS FETCH FIRST 3 ROWS WITH TIES')).toBe(
      'SELECT * FROM t ORDER BY a'
    );
    expect(pg('select * from t limit :n')).toBe('select * from t');
  });

  it('keeps a cap inside brackets, a string, a comment and what follows the cap', () => {
    expect(pg('WITH x AS (SELECT * FROM t LIMIT 5) SELECT * FROM x LIMIT 2')).toBe(
      'WITH x AS (SELECT * FROM t LIMIT 5) SELECT * FROM x'
    );
    expect(pg("SELECT 'LIMIT 1' AS s FROM t")).toBe("SELECT 'LIMIT 1' AS s FROM t");
    expect(pg('SELECT * FROM t -- LIMIT 3\n')).toBe('SELECT * FROM t -- LIMIT 3');
    expect(pg('SELECT * FROM t LIMIT 1 FOR SHARE')).toBe('SELECT * FROM t FOR SHARE');
    expect(pg('SELECT * FROM t LIMIT 1;')).toBe('SELECT * FROM t ;');
    expect(pg('SELECT * FROM t')).toBe('SELECT * FROM t');
  });

  it("keeps ClickHouse's LIMIT BY and its SETTINGS; takes LIMIT n, m and LIMIT n OFFSET m", () => {
    expect(ch('SELECT * FROM t LIMIT 2 BY user LIMIT 100')).toBe('SELECT * FROM t LIMIT 2 BY user');
    expect(ch('SELECT * FROM t LIMIT 10, 20 SETTINGS max_threads = 2')).toBe(
      'SELECT * FROM t SETTINGS max_threads = 2'
    );
    expect(ch('SELECT * FROM t LIMIT 10 OFFSET 5 FORMAT JSON')).toBe('SELECT * FROM t FORMAT JSON');
  });
});
