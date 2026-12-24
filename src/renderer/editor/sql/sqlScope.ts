/**
 * The scope of the caret in a SQL draft, for completion: the statement the
 * caret is in, the clause, the relations the query names (tables with their aliases, CTEs and
 * derived tables), and whether the caret is inside a string, a quoted name or a comment. A light
 * scanner over `lexSql`, never the server's parser: it must work on half-typed text and answer
 * within a keystroke. When it cannot tell, it says less (no relation, clause `other`), never a
 * wrong guess. Pure.
 *
 * The rules of SQL scope it keeps:
 * - Only the arm of a UNION, INTERSECT or EXCEPT that holds the caret counts.
 * - A subquery in an expression sees the relations of the blocks around it; a subquery in FROM or
 *   JOIN (not LATERAL) and a CTE body see none of them.
 * - A CTE is visible in its own block and every block inside it.
 * - INSERT's target is in scope for its column list, VALUES, RETURNING and ON CONFLICT, not for
 *   the query that gives the rows.
 */

import {
  cteDefsOf,
  isName,
  isSymbol,
  matchBrackets,
  relationsOf,
  type SqlCteDef,
  type SqlRange,
  type SqlScopeRelation,
  setFolding,
  topLevel
} from '@shared/providers/sql/sqlRelations';
import {
  keywordOf,
  lexSql,
  type SqlDialect,
  type SqlToken,
  tokenAt
} from '@shared/providers/sql/sqlTokens';
import { type SqlWindowPart, windowPartAt } from './sqlWindowScope';

export type { SqlCteDef, SqlRange, SqlScopeRelation } from '@shared/providers/sql/sqlRelations';
export { namedRelations, relationAliases } from '@shared/providers/sql/sqlRelations';

export type SqlClause =
  /** No clause yet: the statement is empty, or the caret is before its first keyword. */
  | 'start'
  | 'select-list'
  | 'from'
  | 'join-target'
  | 'join-on'
  /** `JOIN t USING (|)`: column names, never qualified. */
  | 'using'
  | 'where'
  /** ClickHouse's QUALIFY: a condition that may call a window function. */
  | 'qualify'
  | 'group-by'
  | 'having'
  | 'order-by'
  | 'limit'
  /** UPDATE's, INSERT INTO's or ALTER TABLE's target. */
  | 'table-target'
  /** The column an assignment sets: `SET |`, `SET a = 1, |`. Never qualified. */
  | 'set-target'
  | 'set'
  | 'values'
  | 'insert-columns'
  | 'other';

export interface SqlScope {
  clause: SqlClause;
  /** The caret's statement, as UTF-16 offsets of the whole text. */
  statementStart: number;
  statementEnd: number;
  /** The relations in scope, the caret's own block first. */
  relations: SqlScopeRelation[];
  /** The CTE names the caret's block can read. */
  ctes: string[];
  /** The same CTEs with their bodies, the innermost block's last. */
  cteDefs: SqlCteDef[];
  /** The select list of the caret's own arm, for its output aliases. */
  select?: SqlRange;
  /** Where the caret is: in code, or inside a string, a quoted name or a comment. */
  caretIn: 'code' | 'string' | 'quoted' | 'comment';
  /**
   * The JOIN at the caret, in a `join-target` or `join-on` clause: the relation it
   * joins, once its item is typed, and the relations of the caret's block before it.
   */
  join?: { target?: SqlScopeRelation; earlier: SqlScopeRelation[] };
  /**
   * The caret is inside a window's brackets, `OVER (...)` or `WINDOW w AS (...)`, and which part
   * of it: before PARTITION BY or ORDER BY, after one of them, or in the frame.
   */
  window?: SqlWindowPart;
}

/** The clause each keyword opens; USING and SET are read in `clauseOf`. */
const CLAUSE_OF: Record<string, SqlClause> = {
  SELECT: 'select-list',
  RETURNING: 'select-list',
  FROM: 'from',
  JOIN: 'join-target',
  ON: 'join-on',
  WHERE: 'where',
  PREWHERE: 'where',
  QUALIFY: 'qualify',
  GROUP: 'group-by',
  // A window's PARTITION BY and ORDER BY are expressions.
  WINDOW: 'group-by',
  HAVING: 'having',
  ORDER: 'order-by',
  LIMIT: 'limit',
  OFFSET: 'limit',
  FETCH: 'limit',
  SETTINGS: 'other',
  FORMAT: 'other',
  UPDATE: 'table-target',
  INTO: 'table-target',
  TABLE: 'table-target',
  VALUES: 'values'
};

const SET_OPERATORS = new Set(['UNION', 'INTERSECT', 'EXCEPT']);

/** The arm of a UNION, INTERSECT or EXCEPT that holds `offset`: its top-level tokens. */
function armAt(tokens: readonly SqlToken[], idx: readonly number[], offset: number): number[] {
  let start = 0;
  for (let k = 0; k < idx.length; k++) {
    const token = tokens[idx[k] as number] as SqlToken;
    if (token.start >= offset) break;
    if (SET_OPERATORS.has(keywordOf(token) ?? '')) start = k + 1;
  }
  let end = idx.length;
  for (let k = start; k < idx.length; k++) {
    if (SET_OPERATORS.has(keywordOf(tokens[idx[k] as number]) ?? '')) {
      end = k;
      break;
    }
  }
  return idx.slice(start, end);
}

/** A query starts here: SELECT, or WITH (a CTE), or a bracket around one. */
const startsQuery = (token: SqlToken | undefined) => {
  const word = keywordOf(token);
  return word === 'SELECT' || word === 'WITH';
};

/** Words that end a select list at its block's top level. */
const SELECT_END = new Set([
  'FROM',
  'INTO',
  'WHERE',
  'GROUP',
  'ORDER',
  'LIMIT',
  'UNION',
  'INTERSECT',
  'EXCEPT',
  'HAVING',
  'WINDOW'
]);

/** The select list of an arm: after SELECT (and DISTINCT or ALL), to the word that ends it. */
function selectOf(tokens: readonly SqlToken[], arm: readonly number[]): SqlRange | undefined {
  const at = arm.findIndex((i) => keywordOf(tokens[i]) === 'SELECT');
  if (at < 0) return undefined;
  const begin = tokens[arm[at] as number] as SqlToken;
  for (let k = at + 1; k < arm.length; k++) {
    const token = tokens[arm[k] as number] as SqlToken;
    const word = keywordOf(token) ?? '';
    // `a IS [NOT] DISTINCT FROM b` compares; its FROM ends no list.
    if (word === 'FROM' && keywordOf(tokens[arm[k - 1] as number]) === 'DISTINCT') continue;
    if (SELECT_END.has(word)) return { start: begin.end, end: token.start };
  }
  const last = tokens[arm[arm.length - 1] as number] as SqlToken;
  return { start: begin.end, end: last.end };
}

/** The clause of the last clause word before `offset` in a block's top-level tokens. */
function clauseOf(tokens: readonly SqlToken[], idx: readonly number[], offset: number): SqlClause {
  let clause: SqlClause = 'start';
  let altered = false;
  let deleting = false;
  let merging = false;
  /** The token before the word at the caret: SET or `,` there makes the caret a SET target. */
  let previous: SqlToken | undefined;
  /** A JOIN since the last clause word: only then does ON start a join condition. */
  let joined = false;
  for (let n = 0; n < idx.length; n++) {
    const token = tokens[idx[n] as number] as SqlToken;
    if (token.start >= offset) break;
    if (token.end < offset) previous = token;
    const word = keywordOf(token);
    if (word === null) continue;
    if (word === 'ALTER') altered = true;
    if (word === 'DELETE') deleting = true;
    if (word === 'MERGE') merging = true;
    const before = keywordOf(tokens[idx[n - 1] as number]);
    // `IS [NOT] DISTINCT FROM x` compares; it opens no FROM.
    if (word === 'FROM' && before === 'DISTINCT') continue;
    if (word === 'ON') {
      // `DISTINCT ON (...)` stays in the select list; `ON CONFLICT` is no join condition.
      if (keywordOf(tokens[idx[n + 1] as number]) === 'CONFLICT') clause = 'other';
      else if (joined || merging) clause = 'join-on';
      continue;
    }
    // ClickHouse's `LIMIT n BY col`: columns, as GROUP BY's.
    if (word === 'BY' && clause === 'limit') {
      clause = 'group-by';
      continue;
    }
    // ClickHouse's `ALTER TABLE t UPDATE col = ...`: the assignments, as SET's.
    const next =
      word === 'UPDATE' && altered
        ? 'set'
        : word === 'SET'
          ? 'set'
          : word === 'USING'
            ? deleting || merging
              ? 'from'
              : 'using'
            : CLAUSE_OF[word];
    if (next !== undefined) {
      clause = next;
      joined = word === 'JOIN';
    } else if (word === 'DELETE' || word === 'INSERT' || word === 'ALTER') clause = 'other';
  }
  if (
    clause === 'set' &&
    (isSymbol(previous, ',') ||
      keywordOf(previous) === 'SET' ||
      (altered && keywordOf(previous) === 'UPDATE'))
  ) {
    return 'set-target';
  }
  return clause;
}

/**
 * Whether `offset` is in the query of `INSERT ... SELECT`, where INSERT's target is out of scope:
 * after the SELECT (or WITH) that follows the target, and before RETURNING or ON CONFLICT.
 */
function inInsertQuery(tokens: readonly SqlToken[], idx: readonly number[], offset: number) {
  let inserting = false;
  let query = false;
  for (const i of idx) {
    const token = tokens[i] as SqlToken;
    if (token.start >= offset) break;
    const word = keywordOf(token);
    if (word === 'INSERT') inserting = true;
    else if (inserting && (word === 'SELECT' || word === 'WITH')) query = true;
    else if (word === 'RETURNING' || word === 'CONFLICT' || word === 'VALUES') query = false;
  }
  return query;
}

/**
 * Where `offset` is in an INSERT, for the relations a subquery or RETURNING may read:
 * `returning` after RETURNING, where only the target is in scope, and
 * `values` after VALUES, where the target is not.
 */
function insertPart(
  tokens: readonly SqlToken[],
  idx: readonly number[],
  offset: number
): 'returning' | 'values' | null {
  let inserting = false;
  let part: 'returning' | 'values' | null = null;
  for (const i of idx) {
    const token = tokens[i] as SqlToken;
    if (token.start >= offset) break;
    const word = keywordOf(token);
    if (word === 'INSERT') inserting = true;
    else if (!inserting) continue;
    else if (word === 'RETURNING') part = 'returning';
    else if (word === 'VALUES') part = 'values';
    else if (word === 'CONFLICT') part = null;
  }
  return part;
}

/**
 * Whether the query bracket at `open` reads only its own relations: a FROM or JOIN item that is
 * not LATERAL, or a CTE body. A subquery in an expression is correlated.
 */
function isolated(tokens: readonly SqlToken[], outer: readonly number[], open: number): boolean {
  // `FROM ((SELECT ...)) x`: the brackets around the query are one item.
  let first = open;
  while (tokens[first - 1]?.kind === 'open' && tokens[first - 1]?.text === '(') first--;
  const before = tokens[first - 1];
  const word = keywordOf(before);
  if (word === 'LATERAL') return false;
  if (word === 'FROM' || word === 'JOIN' || word === 'AS' || word === 'MATERIALIZED') return true;
  // `FROM a, (SELECT ...) b`: an item of a FROM list.
  return (
    isSymbol(before, ',') && clauseOf(tokens, outer, (tokens[first] as SqlToken).start) === 'from'
  );
}

/** The scope of `offset` in `text`. `tokens` are `lexSql(text, dialect)` when the caller has them. */
export function analyzeScope(
  text: string,
  offset: number,
  dialect: SqlDialect = 'postgresql',
  tokens: readonly SqlToken[] = lexSql(text, dialect)
): SqlScope {
  setFolding(dialect);
  const at = tokenAt(tokens, offset);
  const caretIn: SqlScope['caretIn'] =
    at?.kind === 'string'
      ? 'string'
      : at?.kind === 'quoted'
        ? 'quoted'
        : at?.kind === 'comment'
          ? 'comment'
          : 'code';
  const code = tokens.filter((token) => token.kind !== 'comment');
  const match = matchBrackets(code);
  // The statement: the tokens between the `;` before the caret and the one after it.
  let from = 0;
  let to = code.length;
  let statementStart = 0;
  let statementEnd = text.length;
  for (let i = 0; i < code.length; i++) {
    const token = code[i] as SqlToken;
    if (!isSymbol(token, ';')) continue;
    if (token.end <= offset) {
      from = i + 1;
      statementStart = token.end;
    } else {
      to = i;
      statementEnd = token.start;
      break;
    }
  }
  // The open brackets around the caret, innermost last.
  const stack: number[] = [];
  for (let i = from; i < to; i++) {
    const token = code[i] as SqlToken;
    if (token.start >= offset) break;
    if (token.kind === 'open') stack.push(i);
    else if (token.kind === 'close') stack.pop();
  }
  // The query blocks around the caret, innermost first: each open bracket that starts a query,
  // then the statement itself. `open` is the block's bracket, -1 for the statement.
  const blocks: Array<{ start: number; end: number; open: number }> = [];
  for (let s = stack.length - 1; s >= 0; s--) {
    const open = stack[s] as number;
    if (startsQuery(code[open + 1])) {
      blocks.push({ start: open + 1, end: Math.min(match[open] as number, to), open });
    }
  }
  blocks.push({ start: from, end: to, open: -1 });
  // Each block's top-level tokens, and the arm that holds the caret (or the block inside it).
  const idxOf = blocks.map((block) => topLevel(code, match, block.start, block.end));
  const arms = blocks.map((_, depth) => {
    const inner =
      depth === 0 ? offset : (code[(blocks[depth - 1] as { open: number }).open] as SqlToken).start;
    return armAt(code, idxOf[depth] as number[], inner);
  });
  // A CTE is visible in its own block and the blocks inside it.
  const cteDefs: SqlCteDef[] = [];
  for (let depth = blocks.length - 1; depth >= 0; depth--) {
    cteDefs.push(...cteDefsOf(code, idxOf[depth] as number[]));
  }
  const visible = cteDefs.map((def) => def.name);
  const cteSet = new Set(visible.map((name) => name.toLowerCase()));
  const relations: SqlScopeRelation[] = [];
  /** The caret block's relations with their first token, for the JOIN at the caret. */
  const own: Array<{ relation: SqlScopeRelation; start: number }> = [];
  for (let depth = 0; depth < blocks.length; depth++) {
    const arm = arms[depth] as number[];
    const inner =
      depth === 0 ? offset : (code[(blocks[depth - 1] as { open: number }).open] as SqlToken).start;
    const dropTarget = inInsertQuery(code, arm, inner);
    // RETURNING reads the target only; a subquery in VALUES reads no target.
    const part = insertPart(code, arm, inner);
    for (const { target, start, ...relation } of relationsOf(code, arm, cteSet, depth)) {
      if (target && dropTarget) continue;
      if (part === 'returning' && !target) continue;
      if (part === 'values' && target && depth > 0) continue;
      relations.push(relation);
      if (depth === 0) own.push({ relation, start: start ?? -1 });
    }
    const block = blocks[depth] as { open: number };
    // A FROM item or a CTE body reads no relation of the blocks around it.
    if (block.open >= 0 && isolated(code, arms[depth + 1] ?? [], block.open)) break;
  }
  let clause = clauseOf(code, arms[0] as number[], offset);
  // INSERT INTO t (|: the bracket after the target holds its column names.
  const innermost = stack[stack.length - 1];
  if (innermost !== undefined && !startsQuery(code[innermost + 1])) {
    let k = innermost - 1;
    while (k > from && (isName(code[k]) || isSymbol(code[k], '.'))) k--;
    if (keywordOf(code[k]) === 'INTO' && k < innermost - 1) clause = 'insert-columns';
  }
  // A window's brackets have clauses of their own: PARTITION BY reads as GROUP BY, ORDER BY as
  // ORDER BY.
  const window =
    innermost !== undefined && !startsQuery(code[innermost + 1])
      ? windowPartAt(code, innermost, offset)
      : null;
  if (window) clause = WINDOW_CLAUSE[window];
  const found =
    clause === 'join-target' || clause === 'join-on'
      ? joinAt(code, arms[0] as number[], offset, own, dialect)
      : undefined;
  const join = found?.join;
  // ON reads the items of its own join only: no item before a PostgreSQL comma, no UPDATE or
  // DELETE target, no later JOIN.
  const outOfOn = clause === 'join-on' ? (found?.outOfOn ?? new Set()) : new Set();
  return {
    clause,
    statementStart,
    statementEnd,
    relations: relations.filter((relation) => !outOfOn.has(relation)),
    ctes: visible,
    cteDefs,
    ...(selectOf(code, arms[0] as number[]) ? { select: selectOf(code, arms[0] as number[]) } : {}),
    caretIn,
    ...(join ? { join } : {}),
    ...(window ? { window } : {})
  };
}

/** The clause each part of a window reads as. */
const WINDOW_CLAUSE: Record<SqlWindowPart, SqlClause> = {
  start: 'other',
  partition: 'group-by',
  order: 'order-by',
  frame: 'other'
};

/**
 * The JOIN at the caret: the last JOIN keyword of the caret's arm before it (not ClickHouse's
 * ARRAY JOIN), the relation its item names, and the relations of its own join before it. A join
 * starts after FROM, after DELETE's USING, and, in PostgreSQL, after a FROM list's comma, which
 * binds looser than JOIN; ClickHouse reads a comma item in ON. `outOfOn`
 * are the block's relations its ON cannot read: those before the join and those after the caret.
 */
function joinAt(
  code: readonly SqlToken[],
  arm: readonly number[],
  offset: number,
  own: ReadonlyArray<{ relation: SqlScopeRelation; start: number }>,
  dialect: SqlDialect
): { join: NonNullable<SqlScope['join']>; outOfOn: Set<SqlScopeRelation> } | undefined {
  let keyword = -1;
  /** The token that starts the join of each JOIN keyword, and of the last one. */
  let begin = -1;
  let joinBegin = -1;
  let deleting = false;
  for (let k = 0; k < arm.length; k++) {
    const token = code[arm[k] as number] as SqlToken;
    if (token.start >= offset) break;
    const word = keywordOf(token);
    if (word === 'DELETE') deleting = true;
    // `IS [NOT] DISTINCT FROM x` compares.
    const distinctFrom = word === 'FROM' && keywordOf(code[arm[k - 1] as number]) === 'DISTINCT';
    if (
      (word === 'FROM' && !distinctFrom) ||
      (word === 'USING' && deleting) ||
      (dialect === 'postgresql' && isSymbol(token, ','))
    ) {
      begin = arm[k] as number;
    }
    if (word !== 'JOIN') continue;
    const before = [arm[k - 1], arm[k - 2]].map((i) => keywordOf(code[i as number]));
    if (!before.includes('ARRAY')) {
      keyword = arm[k] as number;
      joinBegin = begin;
    }
  }
  if (keyword < 0) return undefined;
  begin = joinBegin;
  const earlier = own.filter((item) => item.start > begin && item.start < keyword);
  const after = own
    .filter((item) => item.start > keyword && (code[item.start] as SqlToken).start < offset)
    .sort((a, b) => a.start - b.start);
  const target = after[0]?.relation;
  const outOfOn = new Set(
    own
      .filter(
        (item) =>
          item.start >= 0 && (item.start < begin || (code[item.start] as SqlToken).start >= offset)
      )
      .map((item) => item.relation)
  );
  return {
    join: { ...(target ? { target } : {}), earlier: earlier.map((item) => item.relation) },
    outOfOn
  };
}
