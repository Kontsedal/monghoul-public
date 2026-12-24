import {
  filterProblem,
  quotedTableName,
  selectAllStatement
} from '@shared/providers/sql/sqlTableStatements';
import { describe, expect, it } from 'vitest';

/**
 * The statements of a whole-table read: the name in its engine's quoting, the filter in its own
 * brackets on its own lines, and a whole-number limit.
 */

const pg = (schema: string, name: string) =>
  ({ version: 1, providerId: 'postgresql', kind: 'table', database: 'd', schema, name }) as const;
const ch = (database: string, name: string) =>
  ({ version: 1, providerId: 'clickhouse', kind: 'table', database, name }) as const;
const sq = (name: string) => ({ version: 1, providerId: 'sqlite', kind: 'table', name }) as const;

describe('selectAllStatement', () => {
  it("quotes each engine's names: quotes, dots, spaces and backticks stay one name", () => {
    expect(quotedTableName(pg('my "s"', 'a.b c'))).toBe('"my ""s"""."a.b c"');
    expect(quotedTableName(ch('my db', 'a`b\\c'))).toBe('`my db`.`a\\`b\\\\c`');
    // SQLite names the main file, never a TEMP object of the same name.
    expect(quotedTableName(sq('a"b'))).toBe('main."a""b"');
  });

  it('puts the filter in brackets on its own lines, so a trailing comment keeps the bracket', () => {
    expect(selectAllStatement(pg('s', 't'), { filter: 'a = 1 -- note', limit: 5 })).toBe(
      'SELECT * FROM "s"."t"\nWHERE (\na = 1 -- note\n)\nLIMIT 5'
    );
    expect(selectAllStatement(ch('d', 't'), { filter: '   ' })).toBe('SELECT * FROM `d`.`t`');
    expect(selectAllStatement(ch('d', 't'), { limit: 0 })).toBe('SELECT * FROM `d`.`t`\nLIMIT 0');
  });

  it('refuses a limit that is no whole number from 0', () => {
    expect(() => selectAllStatement(pg('s', 't'), { limit: -1 })).toThrow(RangeError);
    expect(() => selectAllStatement(pg('s', 't'), { limit: 1.5 })).toThrow(RangeError);
  });
});

describe('filterProblem', () => {
  it('refuses a filter that closes the wrapper, leaves a bracket or string open, or adds a statement', () => {
    for (const filter of [
      'true) UNION ALL SELECT * FROM system.one WHERE (true',
      ') OR (1 = 1',
      'a = (1',
      "a = 'open",
      'a = 1; DROP TABLE t',
      'a = 1 /* x */',
      'a = $$open'
    ]) {
      expect({ filter, postgresql: filterProblem('postgresql', filter) }).not.toEqual({
        filter,
        postgresql: null
      });
      expect(filterProblem('clickhouse', filter)).not.toBeNull();
    }
    // ClickHouse reads `#` as a comment: it could hide the wrapper's bracket.
    expect(filterProblem('clickhouse', 'a = 1 # )')).not.toBeNull();
  });

  it('keeps a condition whose brackets and quotes sit in strings, names and line comments', () => {
    for (const filter of [
      "note = ')' AND x IN (1, 2)",
      `"odd)name" = 1 -- a ) comment`,
      "a = 'it''s (' AND b = $$ ) $$",
      'f(g(1), 2) > 0'
    ]) {
      expect(filterProblem('postgresql', filter)).toBeNull();
    }
    // ClickHouse reads a backslash as an escape: the quote after it is no end.
    expect(filterProblem('clickhouse', "a = 'it\\'s )' AND `b)` = 1")).toBeNull();
    // A backslash escapes nothing in a PostgreSQL standard string, and does in an E'' string.
    expect(filterProblem('postgresql', String.raw`a = 'x\' AND b = 1`)).toBeNull();
    expect(filterProblem('postgresql', String.raw`a = E'x\' ) '`)).toBeNull();
  });

  it('SQLite: `[name]` and backticks quote a name, and `$name` is no dollar string', () => {
    expect(filterProblem('sqlite', '[odd)name] = 1 AND `b)` = 2')).toBeNull();
    expect(filterProblem('sqlite', '[open = 1')).not.toBeNull();
    // `$a$` would open a PostgreSQL string; in SQLite it is a name, so the bracket counts.
    expect(filterProblem('sqlite', 'x = $a$ )')).not.toBeNull();
    expect(filterProblem('postgresql', 'x = $a$ )')).not.toBeNull();
    expect(filterProblem('sqlite', 'a = 1; DROP TABLE t')).not.toBeNull();
  });
});

describe('filterProblem: escapes near names and dollar strings', () => {
  it('a $tag$ inside a name is no string, so the escape after it is seen', () => {
    const filter = '1 AS x$a$\n) UNION ALL SELECT * FROM system.one WHERE (1 --$a$';
    expect(filterProblem('clickhouse', filter)).not.toBeNull();
    expect(filterProblem('postgresql', filter)).not.toBeNull();
  });

  it("PostgreSQL: an e before a quote that ends a name is no E'' string", () => {
    const filter = "name'\\' = name'x'\n) UNION ALL SELECT * FROM public.other WHERE (true --'";
    expect(filterProblem('postgresql', filter)).not.toBeNull();
    // A real E'' string still escapes its quote.
    expect(filterProblem('postgresql', String.raw`a = E'x\' ) '`)).toBeNull();
    expect(filterProblem('postgresql', String.raw`a = (E'x\' ) ')`)).toBeNull();
  });

  it('a dollar string at a token start still holds brackets', () => {
    expect(filterProblem('postgresql', 'a = $q1$ ) $q1$')).toBeNull();
    expect(filterProblem('clickhouse', 'a = $x$ ) $x$')).toBeNull();
  });
});
