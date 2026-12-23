import {
  functionEntries,
  functionKindAllowed,
  functionsNamed,
  functionsOf,
  parseFunctionLine
} from '@renderer/editor/sql/functions/sqlFunctions';
import { CLICKHOUSE_FUNCTION_LINES } from '@renderer/editor/sql/functions/sqlFunctionsClickhouse';
import { POSTGRESQL_FUNCTION_LINES } from '@renderer/editor/sql/functions/sqlFunctionsPostgresql';
import { describe, expect, it } from 'vitest';

/** The functions of the SQL editor's completion. */

const balanced = (text: string) => {
  let depth = 0;
  for (const ch of text) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (depth < 0) return false;
  }
  return depth === 0;
};

describe('the function data files', () => {
  for (const [dialect, lines] of [
    ['postgresql', POSTGRESQL_FUNCTION_LINES],
    ['clickhouse', CLICKHOUSE_FUNCTION_LINES]
  ] as const) {
    it(`${dialect}: every line parses, with balanced brackets and a doc; no line twice`, () => {
      const bad = lines.filter((line) => {
        const fn = parseFunctionLine(line);
        return !fn || !balanced(fn.args) || fn.doc.length === 0 || fn.result.length === 0;
      });
      expect(bad).toEqual([]);
      expect(new Set(lines).size).toBe(lines.length);
      expect(functionsOf(dialect).length).toBe(lines.length);
    });
  }

  it('PostgreSQL names are lower case: it folds an unquoted name', () => {
    expect(functionsOf('postgresql').filter((fn) => fn.name !== fn.name.toLowerCase())).toEqual([]);
  });
});

describe('parseFunctionLine', () => {
  it('reads the kind, the name, the parameters, the result and the doc', () => {
    expect(
      parseFunctionLine('substr(string text, start int [, count int]) -> text | Cuts a part')
    ).toEqual({
      name: 'substr',
      args: '(string text, start int [, count int])',
      result: 'text',
      doc: 'Cuts a part',
      kind: 'scalar'
    });
    expect(parseFunctionLine('agg:count(*) -> bigint | Counts the rows')?.kind).toBe('aggregate');
    expect(parseFunctionLine('kw:current_date -> date | Returns the date')).toMatchObject({
      name: 'current_date',
      args: '',
      kind: 'keyword-like'
    });
    expect(parseFunctionLine('no grammar here')).toBeNull();
    expect(parseFunctionLine('lower(text) -> text')).toBeNull();
  });
});

describe('functionKindAllowed', () => {
  it('places aggregates, window and table functions where SQL takes them', () => {
    expect(functionKindAllowed('aggregate', 'where', 'clickhouse')).toBe(false);
    expect(functionKindAllowed('aggregate', 'having', 'clickhouse')).toBe(true);
    expect(functionKindAllowed('aggregate', 'select-list', 'clickhouse')).toBe(true);
    expect(functionKindAllowed('window', 'select-list', 'clickhouse')).toBe(true);
    expect(functionKindAllowed('window', 'where', 'clickhouse')).toBe(false);
    expect(functionKindAllowed('table', 'from', 'clickhouse')).toBe(true);
    expect(functionKindAllowed('table', 'select-list', 'clickhouse')).toBe(false);
    expect(functionKindAllowed('scalar', 'from', 'clickhouse')).toBe(false);
    expect(functionKindAllowed('scalar', 'where', 'clickhouse')).toBe(true);
    expect(functionKindAllowed('aggregate', 'other', 'clickhouse')).toBe(true);
    // PostgreSQL's set-returning functions: the select list too.
    expect(functionKindAllowed('table', 'select-list', 'postgresql')).toBe(true);
    expect(functionKindAllowed('table', 'where', 'postgresql')).toBe(false);
  });
});

describe('functionEntries', () => {
  const insert = (dialect: 'postgresql' | 'clickhouse', name: string) =>
    functionEntries(dialect).find((entry) => entry.label === name)?.insertText;

  it('inserts brackets with the caret inside, none for a keyword-like word, OVER for a window', () => {
    expect(insert('postgresql', 'lower')).toBe('lower($0)');
    expect(insert('postgresql', 'now')).toBe('now()');
    expect(insert('postgresql', 'current_date')).toBe('current_date');
    expect(insert('postgresql', 'row_number')).toBe('row_number() OVER ($0)');
    expect(insert('clickhouse', 'uniqExact')).toBe('uniqExact($0)');
    // A parametric aggregate: the parameters, then the arguments.
    expect(insert('clickhouse', 'quantile')).toBe('quantile($1)($0)');
    // groupArray has a plain form too, so it inserts one pair.
    expect(insert('clickhouse', 'groupArray')).toBe('groupArray($0)');
  });

  it('one entry per name, the shortest signature in detail, every overload in doc', () => {
    const names = functionEntries('postgresql').map((entry) => entry.label);
    expect(new Set(names).size).toBe(names.length);
    const lower = functionEntries('postgresql').find((entry) => entry.label === 'lower');
    expect(lower).toMatchObject({ kind: 'function', snippet: true });
    expect(lower?.detail).toMatch(/^lower\(.*\) -> /);
    expect(functionsNamed('postgresql', 'LOWER').length).toBeGreaterThan(0);
    expect(functionsNamed('clickhouse', 'uniqexact')).toEqual([]);
  });
});
