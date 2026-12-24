/**
 * The values a string may hold, from the column it is compared with. A
 * string after `col =`, `<>`, `!=` or `==`, inside `col IN ('a', ...)`, in `SET col = ...`, or at a
 * position of `INSERT INTO t (cols) VALUES (...)` names its column; the column's enum labels are
 * the values. A CTE's or a subquery's column gives the labels of the column its body reads.
 * Pure, and no list is better than a wrong one: a cast, a function call,
 * `LIKE`, `||`, a dollar-quoted body, a column two relations share, a PostgreSQL table named past
 * its alias, or a relation the scope cannot place gives none.
 */

import {
  keywordOf,
  lexSql,
  type SqlDialect,
  type SqlToken,
  tokenAt
} from '@shared/providers/sql/sqlTokens';
import type { SqlColumnFacts, SqlCompletionSource, SqlRelationRef } from './sqlCompletion';
import { relationColumns } from './sqlOutputs';
import { analyzeScope, type SqlScope } from './sqlScope';

/** A string the caret is in, and the column the string is compared with. */
export interface SqlValueContext {
  /** The names before the column, from the left (`o`, or `sales`, `orders`); empty for none. */
  qualifier: string[];
  column: string;
  /** UTF-16 offsets of the string's inside: after its opening quote, to its closing quote. */
  innerStart: number;
  innerEnd: number;
  /** The string reads backslash escapes: PostgreSQL's `E'...'`, every ClickHouse string. */
  escaped: boolean;
}

const COMPARE = new Set(['=', '<>', '!=', '==']);

const isName = (token: SqlToken | undefined): token is SqlToken =>
  token !== undefined && (token.kind === 'word' || token.kind === 'quoted') && !token.open;
const isSymbol = (token: SqlToken | undefined, text: string) =>
  token?.kind === 'symbol' && token.text === text;

/** A name's value: an unquoted PostgreSQL word folds to lower case. */
const nameOf = (token: SqlToken, dialect: SqlDialect) =>
  token.kind === 'word' && dialect === 'postgresql' ? token.value.toLowerCase() : token.value;

/** Words that end an expression: never the column of a comparison. */
const NOT_A_COLUMN = new Set([
  'AND',
  'OR',
  'NOT',
  'WHERE',
  'ON',
  'SET',
  'WHEN',
  'THEN',
  'ELSE',
  'CASE',
  'SELECT',
  'HAVING',
  'PREWHERE',
  'NULL',
  'TRUE',
  'FALSE'
]);

/** The names `[a.][b.]c` that end at `end`, or null when the tokens there are no column. */
export function columnEndingAt(
  tokens: readonly SqlToken[],
  end: number,
  dialect: SqlDialect
): { qualifier: string[]; column: string } | null {
  const last = tokens[end];
  if (!isName(last)) return null;
  if (last.kind === 'word' && NOT_A_COLUMN.has(last.value.toUpperCase())) return null;
  const names = [nameOf(last, dialect)];
  let i = end;
  while (isSymbol(tokens[i - 1], '.') && isName(tokens[i - 2])) {
    names.unshift(nameOf(tokens[i - 2] as SqlToken, dialect));
    i -= 2;
  }
  // `x.` after another dot or a closing bracket is no plain column (`f(x).y`, `a..b`).
  if (isSymbol(tokens[i - 1], '.')) return null;
  // `x::int = ...`: a cast's type names no column.
  if (isSymbol(tokens[i - 1], '::')) return null;
  return { qualifier: names.slice(0, -1), column: names[names.length - 1] as string };
}

/**
 * The column of `INSERT INTO t (c1, c2) VALUES (.., '|')`: the string's position in its tuple
 * maps to the column list. A tuple with a nested bracket before the string, or no column list,
 * gives null.
 */
export function insertColumn(
  tokens: readonly SqlToken[],
  at: number,
  dialect: SqlDialect
): { qualifier: string[]; column: string } | null {
  let position = 0;
  let i = at - 1;
  for (; i >= 0; i--) {
    const token = tokens[i] as SqlToken;
    if (token.kind === 'close' || token.kind === 'open') break;
    if (isSymbol(token, ',')) position++;
    if (token.kind === 'word' && token.value.toUpperCase() === 'VALUES') return null;
  }
  if (tokens[i]?.kind !== 'open' || tokens[i]?.text !== '(') return null;
  // Before the tuple: VALUES, or `),` after an earlier tuple of the same list.
  let j = i - 1;
  while (isSymbol(tokens[j], ',') && tokens[j - 1]?.kind === 'close') {
    let depth = 0;
    let k = j - 1;
    for (; k >= 0; k--) {
      const kind = tokens[k]?.kind;
      if (kind === 'close') depth++;
      else if (kind === 'open' && --depth === 0) break;
    }
    if (k < 0) return null;
    j = k - 1;
  }
  if (keywordOf(tokens[j]) !== 'VALUES' || tokens[j - 1]?.kind !== 'close') return null;
  // The column list: `(c1, c2, ...)` of plain names, then the target and INTO.
  const names: string[] = [];
  let k = j - 2;
  for (; k >= 0; k--) {
    const token = tokens[k] as SqlToken;
    if (token.kind === 'open') break;
    if (isSymbol(token, ',')) continue;
    if (!isName(token)) return null;
    names.unshift(nameOf(token, dialect));
  }
  const target = columnEndingAt(tokens, k - 1, dialect);
  if (!target || names[position] === undefined) return null;
  const first = k - 1 - 2 * target.qualifier.length;
  const into = keywordOf(tokens[first - 1]);
  if (into !== 'INTO' && into !== 'TABLE') return null;
  return { qualifier: [...target.qualifier, target.column], column: names[position] as string };
}

/**
 * The value context of the caret, or null when the caret is in no string a column names. `all` are
 * `lexSql(text, dialect)` when the caller has them: one lexing a keystroke.
 */
export function valueContextAt(
  text: string,
  offset: number,
  dialect: SqlDialect,
  all: readonly SqlToken[] = lexSql(text, dialect)
): SqlValueContext | null {
  const string = tokenAt(all, offset);
  if (string?.kind !== 'string' || string.text.startsWith('$')) return null;
  const prefixed = string.text[0] !== "'";
  const innerStart = string.start + (prefixed ? 2 : 1);
  if (offset < innerStart) return null;
  const tokens = all.filter((token) => token.kind !== 'comment');
  const at = tokens.indexOf(string);
  const before = tokens[at - 1];
  // A cast makes the string another type's text: `'x'::text`.
  if (isSymbol(tokens[at + 1], '::')) return null;
  let named: { qualifier: string[]; column: string } | null = null;
  if (before?.kind === 'symbol' && COMPARE.has(before.text)) {
    named = columnEndingAt(tokens, at - 2, dialect);
  } else if (isSymbol(before, ',') || before?.kind === 'open') {
    // `col IN ('a', 'b', '|')`: step back over the earlier strings to the bracket.
    let i = at - 1;
    while (isSymbol(tokens[i], ',') && tokens[i - 1]?.kind === 'string') i -= 2;
    if (
      tokens[i]?.kind === 'open' &&
      tokens[i]?.text === '(' &&
      keywordOf(tokens[i - 1]) === 'IN'
    ) {
      // `NOT IN`, ClickHouse's `GLOBAL IN` and `GLOBAL NOT IN`.
      let end = i - 2;
      while (keywordOf(tokens[end]) === 'NOT' || keywordOf(tokens[end]) === 'GLOBAL') end--;
      named = columnEndingAt(tokens, end, dialect);
    } else {
      named = insertColumn(tokens, at, dialect);
    }
  }
  if (!named) return null;
  // A closed string that SQL follows as it should (an end, a bracket, a comma, a keyword): the
  // label replaces its whole inside, so `'|in progress'` gives `'done'`.
  // Else the inside, but no further than the word at the caret: a string the user has not closed
  // yet ends at a later quote of the line, and the text between is SQL.
  const inside = string.open ? string.end : string.end - 1;
  const next = tokens[at + 1];
  const closed =
    !string.open &&
    (next === undefined ||
      next.kind === 'close' ||
      (next.kind === 'symbol' && (next.text === ',' || next.text === ';')) ||
      FOLLOWS_VALUE.has(keywordOf(next) ?? ''));
  const word = /^[^'\s]*/.exec(text.slice(offset, inside))?.[0] ?? '';
  return {
    ...named,
    innerStart,
    innerEnd: closed ? inside : Math.min(inside, offset + word.length),
    escaped: dialect === 'clickhouse' || prefixed
  };
}

/** Keywords that come after a value: a string before one of them is closed where it should be. */
const FOLLOWS_VALUE = new Set([
  'AND',
  'OR',
  'THEN',
  'ELSE',
  'END',
  'WHEN',
  'WHERE',
  'ORDER',
  'GROUP',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'UNION',
  'RETURNING',
  'IS',
  'NOT'
]);

/** Names compare exactly: an unquoted PostgreSQL name is already folded. */
const same = (a: string | undefined, b: string) => a !== undefined && a === b;

/**
 * The facts of the context's column, `loading` while its relation's columns load, or null. `known`
 * holds the tokens or the scope of the caret when the caller has them.
 */
export function valueColumn(
  text: string,
  offset: number,
  context: Pick<SqlValueContext, 'qualifier' | 'column'>,
  source: SqlCompletionSource,
  dialect: SqlDialect,
  known: { tokens?: readonly SqlToken[]; scope?: SqlScope } = {}
): SqlColumnFacts | 'loading' | null {
  const columnsOf = (ref: SqlRelationRef) => {
    const columns = source.columnsOf?.(ref);
    if (columns === undefined) source.load?.([ref]);
    return columns;
  };
  const find = (columns: readonly SqlColumnFacts[] | null | undefined) =>
    columns === undefined ? 'loading' : (columns?.find((c) => c.name === context.column) ?? null);
  const { qualifier } = context;
  if (qualifier.length >= 2) {
    return find(
      columnsOf({
        schema: qualifier[qualifier.length - 2] as string,
        name: qualifier[qualifier.length - 1] as string
      })
    );
  }
  const scope = known.scope ?? analyzeScope(text, offset, dialect, known.tokens);
  const columnsIn = (relation: SqlScope['relations'][number]) =>
    relationColumns(relation, scope, text, dialect, columnsOf);
  if (qualifier.length === 1) {
    const name = qualifier[0] as string;
    const named =
      scope.relations.find((relation) => same(relation.alias, name)) ??
      scope.relations.find((relation) => !relation.alias && same(relation.name, name)) ??
      // ClickHouse reads a table's own name past its alias; PostgreSQL refuses it.
      (dialect === 'clickhouse'
        ? scope.relations.find((relation) => same(relation.name, name))
        : undefined);
    if (named) return find(columnsIn(named));
    if (scope.relations.some((relation) => same(relation.name, name))) return null;
    // An INSERT's target the scope does not list.
    return find(columnsOf({ name }));
  }
  // No qualifier: the one relation of the innermost block that has the column.
  const deepest = Math.max(0, ...scope.relations.map((relation) => relation.depth));
  for (let depth = 0; depth <= deepest; depth++) {
    const block = scope.relations.filter((relation) => relation.depth === depth);
    let loading = false;
    let unknown = false;
    const owners: SqlColumnFacts[] = [];
    for (const relation of block) {
      const columns = columnsIn(relation);
      // A table function or a body whose outputs cannot be told may hold the column out of sight.
      if (columns === null) unknown = true;
      const found = find(columns);
      if (found === 'loading') loading = true;
      else if (found) owners.push(found);
    }
    if (loading) return 'loading';
    if (owners.length === 1) return owners[0] as SqlColumnFacts;
    if (owners.length > 1 || unknown) return null;
  }
  return null;
}

/** A label as the string's text: quotes doubled, and backslashes too where the string reads them. */
export function valueText(label: string, context: SqlValueContext, dialect: SqlDialect): string {
  if (dialect === 'clickhouse') return label.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const doubled = label.replace(/'/g, "''");
  return context.escaped ? doubled.replace(/\\/g, '\\\\') : doubled;
}
