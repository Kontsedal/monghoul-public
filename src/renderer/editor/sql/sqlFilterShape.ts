/**
 * The shape of a statement for click-to-filter: where its top-level clauses
 * are, so a condition or a sort key can go in at the right place. Pure; a token scan in the style of
 * `sqlScope.ts`, because the server gives no clause structure and ClickHouse has no parser.
 *
 * - A statement that starts with SELECT or WITH is changed in place: its main SELECT is the one at
 *   bracket depth 0 (a CTE's body is inside brackets). A set operator at depth 0 (UNION, INTERSECT,
 *   EXCEPT) makes it a set: a filter wraps it, and a sort goes after its last arm.
 * - A statement that starts with `(`, TABLE or VALUES is wrapped. Any other statement (SHOW,
 *   EXPLAIN, a write) is refused.
 * - The clauses after the main FROM are read at depth 0 only: PREWHERE, WHERE, GROUP BY, HAVING,
 *   QUALIFY, WINDOW, ORDER BY, LIMIT, OFFSET, FETCH, FOR UPDATE and the like, SETTINGS, FORMAT and
 *   INTO. A FROM after DISTINCT (`a IS DISTINCT FROM b`) is no clause; `format(...)` and
 *   `settings(...)` calls are no clauses.
 * - An unclosed string, quoted name or comment, or a statement with no FROM, is refused: the scan
 *   is not sure where the text ends.
 * Comments are left out of the tokens, so an edit never moves one.
 */
import { keywordOf, lexSql, type SqlDialect, type SqlToken } from '@shared/providers/sql/sqlTokens';

type ClauseWord =
  | 'FROM'
  | 'PREWHERE'
  | 'WHERE'
  | 'GROUP BY'
  | 'HAVING'
  | 'QUALIFY'
  | 'WINDOW'
  | 'ORDER BY'
  | 'LIMIT'
  | 'OFFSET'
  | 'FETCH'
  | 'FOR'
  | 'SETTINGS'
  | 'FORMAT'
  | 'INTO';

/** A top-level clause: its first keyword's token, and its body's tokens `[bodyStart, bodyEnd)`. */
export interface SqlClause {
  word: ClauseWord;
  start: number;
  bodyStart: number;
  bodyEnd: number;
}

export type SqlFilterShape =
  | { kind: 'refused'; reason: string }
  | {
      kind: 'select';
      /** The statement's code tokens (no comments), with UTF-16 offsets in the statement. */
      tokens: SqlToken[];
      /** The select list: its tokens `[listStart, listEnd)`, after SELECT and DISTINCT or ALL. */
      listStart: number;
      listEnd: number;
      /** The main SELECT's clauses, in their order. */
      clauses: SqlClause[];
      /** `SELECT DISTINCT ON (...)`: a WHERE would act before it. */
      distinctOn: boolean;
    }
  | {
      /** Wrapped: a set (UNION...), or a statement that starts with `(`, TABLE or VALUES. */
      kind: 'wrap';
      tokens: SqlToken[];
      /** The clauses after the last arm of a set (its ORDER BY, LIMIT); none for another wrap. */
      clauses: SqlClause[];
      /** The select list of the first arm, for the output names; absent for TABLE or VALUES. */
      listStart?: number;
      listEnd?: number;
      set: boolean;
    };

export const NOT_SELECT_TEXT = 'Only a SELECT statement can be filtered.';
export const NO_FROM_TEXT = 'This query has no FROM, so there is nothing to filter.';
export const OPEN_TEXT_TEXT = 'The query has an unclosed string, name or comment.';

const SET_OPERATORS = new Set(['UNION', 'INTERSECT', 'EXCEPT']);
/** The clauses after a set's last arm, or a wrapped statement's, that act on the whole. */
const TAIL_WORDS = new Set<ClauseWord>([
  'ORDER BY',
  'LIMIT',
  'OFFSET',
  'FETCH',
  'SETTINGS',
  'FORMAT'
]);
const FOR_NEXT = new Set(['UPDATE', 'SHARE', 'NO', 'KEY']);
const SINGLE = new Set([
  'PREWHERE',
  'WHERE',
  'HAVING',
  'QUALIFY',
  'WINDOW',
  'LIMIT',
  'OFFSET',
  'FETCH',
  'SETTINGS',
  'FORMAT',
  'INTO'
]);

/** The tokens' bracket depth before each token. */
function depths(tokens: readonly SqlToken[]): number[] {
  const out: number[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === 'close') depth = Math.max(0, depth - 1);
    out.push(depth);
    if (token.kind === 'open') depth++;
  }
  return out;
}

/** The clause keyword that starts at token `i`, and how many tokens it takes; null for none. */
function clauseAt(
  tokens: readonly SqlToken[],
  i: number,
  dialect: SqlDialect
): { word: ClauseWord; size: number } | null {
  const word = keywordOf(tokens[i]);
  if (word === null) return null;
  const next = tokens[i + 1];
  const nextWord = keywordOf(next);
  if (word === 'GROUP' && nextWord === 'BY') return { word: 'GROUP BY', size: 2 };
  if (word === 'ORDER' && nextWord === 'BY') return { word: 'ORDER BY', size: 2 };
  if (word === 'FOR' && nextWord !== null && FOR_NEXT.has(nextWord))
    return { word: 'FOR', size: 1 };
  if (word === 'FROM') {
    // `a IS [NOT] DISTINCT FROM b` compares.
    return keywordOf(tokens[i - 1]) === 'DISTINCT' ? null : { word: 'FROM', size: 1 };
  }
  if (!SINGLE.has(word)) return null;
  // SETTINGS and FORMAT are ClickHouse's clauses, before a setting's or a format's name. A
  // column of that name (`WHERE settings = 1`) and a call (`format('%s', x)`) are none, and
  // PostgreSQL has neither clause.
  if (word === 'FORMAT' || word === 'SETTINGS') {
    if (dialect !== 'clickhouse' || next?.kind !== 'word') return null;
  }
  return { word: word as ClauseWord, size: 1 };
}

/** The clauses from token `from` to `to` at depth 0. */
function clausesIn(
  tokens: readonly SqlToken[],
  level: readonly number[],
  from: number,
  to: number,
  dialect: SqlDialect
): SqlClause[] {
  const found: SqlClause[] = [];
  for (let i = from; i < to; i++) {
    if (level[i] !== 0) continue;
    const clause = clauseAt(tokens, i, dialect);
    if (!clause) continue;
    found.push({ word: clause.word, start: i, bodyStart: i + clause.size, bodyEnd: to });
    i += clause.size - 1;
  }
  for (let k = 0; k < found.length - 1; k++) {
    (found[k] as SqlClause).bodyEnd = (found[k + 1] as SqlClause).start;
  }
  return found;
}

/** Where the select list of the SELECT at token `at` starts: after DISTINCT [ON (...)] or ALL. */
function listStartAfter(tokens: readonly SqlToken[], at: number): number {
  let i = at + 1;
  const word = keywordOf(tokens[i]);
  if (word === 'ALL') return i + 1;
  if (word !== 'DISTINCT') return i;
  i++;
  if (keywordOf(tokens[i]) !== 'ON' || tokens[i + 1]?.kind !== 'open') return i;
  let depth = 0;
  for (let k = i + 1; k < tokens.length; k++) {
    if (tokens[k]?.kind === 'open') depth++;
    else if (tokens[k]?.kind === 'close' && --depth === 0) return k + 1;
  }
  return tokens.length;
}

export function analyzeShape(text: string, dialect: SqlDialect): SqlFilterShape {
  const all = lexSql(text, dialect);
  if (all.some((token) => token.open)) return { kind: 'refused', reason: OPEN_TEXT_TEXT };
  const tokens = all.filter((token) => token.kind !== 'comment');
  // A trailing `;` is no part of the statement.
  while (tokens.length > 0 && tokens[tokens.length - 1]?.text === ';') tokens.pop();
  const first = tokens[0];
  const firstWord = keywordOf(first);
  const level = depths(tokens);
  if (first?.kind === 'open' || firstWord === 'TABLE' || firstWord === 'VALUES') {
    // Its depth-0 ORDER BY and LIMIT: a wrap must not filter limited rows.
    return {
      kind: 'wrap',
      tokens,
      clauses: clausesIn(tokens, level, 0, tokens.length, dialect).filter((c) =>
        TAIL_WORDS.has(c.word)
      ),
      set: false
    };
  }
  if (firstWord !== 'SELECT' && firstWord !== 'WITH')
    return { kind: 'refused', reason: NOT_SELECT_TEXT };
  const select = tokens.findIndex((token, i) => level[i] === 0 && keywordOf(token) === 'SELECT');
  if (select < 0) return { kind: 'refused', reason: NOT_SELECT_TEXT };
  // A set operator at depth 0; ClickHouse's `* EXCEPT (a)` follows a star and is no set.
  let lastSet = -1;
  for (let i = select + 1; i < tokens.length; i++) {
    const word = keywordOf(tokens[i]);
    if (level[i] !== 0 || word === null || !SET_OPERATORS.has(word)) continue;
    if (word === 'EXCEPT' && tokens[i - 1]?.text === '*') continue;
    lastSet = i;
  }
  const listStart = listStartAfter(tokens, select);
  const from = tokens.findIndex(
    (_token, i) => i > select && level[i] === 0 && clauseAt(tokens, i, dialect)?.word === 'FROM'
  );
  if (lastSet >= 0) {
    // The clauses after the last arm's own FROM belong to the set: its ORDER BY, LIMIT.
    let armEnd = lastSet + 1;
    while (
      armEnd < tokens.length &&
      (level[armEnd] !== 0 || keywordOf(tokens[armEnd]) !== 'FROM')
    ) {
      armEnd++;
    }
    // A last arm with no FROM (`UNION SELECT 1 LIMIT 5`): its clauses start after the operator.
    if (armEnd >= tokens.length) armEnd = lastSet + 1;
    const tail = clausesIn(tokens, level, armEnd, tokens.length, dialect).filter((clause) =>
      TAIL_WORDS.has(clause.word)
    );
    return {
      kind: 'wrap',
      tokens,
      clauses: tail,
      listStart,
      listEnd: from > 0 && from < lastSet ? from : listStart,
      set: true
    };
  }
  if (from < 0) return { kind: 'refused', reason: NO_FROM_TEXT };
  return {
    kind: 'select',
    tokens,
    listStart,
    listEnd: from,
    clauses: clausesIn(tokens, level, from, tokens.length, dialect),
    distinctOn:
      keywordOf(tokens[select + 1]) === 'DISTINCT' && keywordOf(tokens[select + 2]) === 'ON'
  };
}
