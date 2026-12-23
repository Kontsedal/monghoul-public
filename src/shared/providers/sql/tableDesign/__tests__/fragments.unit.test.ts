import { describe, expect, it } from 'bun:test';
import {
  FRAGMENT_MAX_CHARS,
  fragmentProblem,
  nameProblem
} from '@shared/providers/sql/tableDesign/fragments';

/** The raw fragment check and the name rules of the table dialogs. */

describe('fragmentProblem', () => {
  it('takes one piece of SQL, with the marks inside a string literal', () => {
    for (const engine of ['postgresql', 'sqlite', 'clickhouse'] as const) {
      for (const text of ["'a;b'", "'--x'", "'/* x */'", 'lower(name)', 'a[1]', "concat('(', x)"]) {
        expect({ engine, text, problem: fragmentProblem(text, engine) }).toEqual({
          engine,
          text,
          problem: null
        });
      }
    }
  });

  it('refuses a semicolon, a comment, an open quote and brackets that do not pair', () => {
    const cases: [string, string][] = [
      ['1; DROP TABLE t', 'Remove the semicolon.'],
      ['0 -- x', 'Remove the comment.'],
      ['0 /* x */', 'Remove the comment.'],
      ["'open", 'A quote or a comment is not closed.'],
      ['"open', 'A quote or a comment is not closed.'],
      ['(1', 'The brackets do not pair.'],
      ['1)', 'The brackets do not pair.'],
      ['(1]', 'The brackets do not pair.']
    ];
    for (const [text, problem] of cases) {
      expect({ text, problem: fragmentProblem(text, 'postgresql') }).toEqual({ text, problem });
    }
  });

  it('reads # as a comment on ClickHouse only', () => {
    expect(fragmentProblem('# x', 'clickhouse')).toBe('Remove the comment.');
    expect(fragmentProblem('a # b', 'postgresql')).toBeNull();
  });

  it('refuses a fragment over its cap', () => {
    expect(fragmentProblem('x'.repeat(FRAGMENT_MAX_CHARS + 1), 'sqlite')).toContain('at most');
  });
});

describe('nameProblem', () => {
  it('holds the rename rules, less the current name', () => {
    expect(nameProblem('postgresql', '')).toBe('Enter a name.');
    expect(nameProblem('sqlite', ' a')).toBe('A name cannot start or end with a space.');
    expect(nameProblem('clickhouse', 'a\0b')).toBe('A name cannot hold a NUL character.');
    expect(nameProblem('postgresql', 'a'.repeat(64))).toContain('63 bytes');
    expect(nameProblem('clickhouse', 'a'.repeat(64))).toBeNull();
    expect(nameProblem('sqlite', 'Sqlite_master')).toContain('sqlite_');
    expect(nameProblem('postgresql', 'sqlite_x')).toBeNull();
  });
});

describe('designCommandMatches', () => {
  it('compares the whole command, and the verb only on SQLite', async () => {
    const { designCommandMatches } = await import('@shared/providers/sql/tableDesign/tableDesign');
    expect(designCommandMatches('postgresql', 'CREATE INDEX', 'CREATE INDEX')).toBe(true);
    expect(designCommandMatches('postgresql', 'CREATE TABLE', 'CREATE INDEX')).toBe(false);
    expect(designCommandMatches('clickhouse', 'ALTER TABLE', 'ALTER TABLE MATERIALIZE INDEX')).toBe(
      false
    );
    expect(designCommandMatches('sqlite', 'CREATE', 'CREATE INDEX')).toBe(true);
    expect(designCommandMatches('sqlite', 'DROP', 'CREATE TABLE')).toBe(false);
  });
});
