/**
 * The relations a SQL text names: each `[schema.]name [AS] alias` of FROM, JOIN, UPDATE, INSERT
 * INTO, MERGE and DELETE, in every statement and subquery, with the CTEs and derived tables told
 * apart. A light scanner over
 * `lexSql`: it reads half-typed text and says less when it cannot tell. Pure. The editor's caret
 * scope (`editor/sql/sqlScope.ts`), the plan view and the MCP Explain answer read it, so a plan names
 * a table by one rule in the window and in the sidecar.
 */
import { keywordOf, lexSql, type SqlDialect, type SqlToken } from './sqlTokens';

export interface SqlScopeRelation {
  schema?: string;
  name: string;
  alias?: string;
  kind: 'table' | 'cte' | 'derived';
  /** 0 for the caret's own query block, 1 for the block around it, and so on. */
  depth: number;
  /** A derived table's query: UTF-16 offsets inside its brackets. */
  body?: SqlRange;
}

/** A part of the text, as UTF-16 offsets. */
export interface SqlRange {
  start: number;
  end: number;
}

/** A CTE the caret's block can read: its body and its column list. */
export interface SqlCteDef {
  name: string;
  body: SqlRange;
  /** `WITH x (a, b) AS (...)`: the names that replace its outputs. */
  columns?: string[];
}

/** Words that end a FROM item: none of them is an alias. */
const ITEM_END = new Set(
  (
    'WHERE GROUP ORDER LIMIT HAVING WINDOW UNION INTERSECT EXCEPT ON USING JOIN INNER LEFT RIGHT ' +
    'FULL CROSS NATURAL OUTER SET VALUES RETURNING FINAL SAMPLE PREWHERE ARRAY GLOBAL ANY ALL ' +
    'ASOF SEMI ANTI PASTE OFFSET FETCH FOR QUALIFY SETTINGS FORMAT LATERAL TABLESAMPLE WITH ' +
    'SELECT FROM AS AND OR NOT UPDATE DELETE INSERT INTO OUTFILE DEFAULT OVERRIDING WHEN MERGE'
  ).split(' ')
);

export const isName = (token: SqlToken | undefined) =>
  token !== undefined &&
  (token.kind === 'quoted' || (token.kind === 'word' && !ITEM_END.has(token.value.toUpperCase())));

export const isSymbol = (token: SqlToken | undefined, text: string) =>
  token?.kind === 'symbol' && token.text === text;

/** The dialect of the text being read: PostgreSQL folds an unquoted name to lower case. */
let folding: SqlDialect = 'postgresql';

/** Set the dialect the next reads fold names by. */
export function setFolding(dialect: SqlDialect): void {
  folding = dialect;
}

/** A name token's name: PostgreSQL folds an unquoted one; a quoted one and ClickHouse's keep case. */
const nameOf = (token: SqlToken): string =>
  token.kind === 'word' && folding === 'postgresql' ? token.value.toLowerCase() : token.value;

/**
 * The index of the bracket that closes each open bracket, in one pass. A bracket that
 * is not closed before the next `;` or the end closes there.
 */
export function matchBrackets(tokens: readonly SqlToken[]): Int32Array {
  const match = new Int32Array(tokens.length).fill(-1);
  const stack: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as SqlToken;
    if (token.kind === 'open') stack.push(i);
    else if (token.kind === 'close') {
      const open = stack.pop();
      if (open !== undefined) match[open] = i;
    } else if (isSymbol(token, ';')) {
      for (const open of stack) match[open] = i;
      stack.length = 0;
    }
  }
  for (const open of stack) match[open] = tokens.length;
  return match;
}

/** The tokens of `tokens[from..to)` at bracket depth 0, brackets included. */
export function topLevel(
  tokens: readonly SqlToken[],
  match: Int32Array,
  from: number,
  to: number
): number[] {
  const out: number[] = [];
  for (let i = from; i < to; i++) {
    out.push(i);
    if ((tokens[i] as SqlToken).kind !== 'open') continue;
    const close = match[i] as number;
    if (close < 0 || close >= to) break;
    out.push(close);
    i = close;
  }
  return out;
}

/** A relation as the scanner finds it; `target` marks INSERT's, `start` is its first token. */
type Found = SqlScopeRelation & { target?: true; start?: number };

/**
 * One FROM item at `at` (an index into `idx`): `[schema.]name [AS] alias`, a derived table
 * `(...) [AS] alias`, or a table function `fn(...) [AS] alias`. Answers the relation and the index
 * after it, or null when the tokens are no item.
 */
function itemAt(
  tokens: readonly SqlToken[],
  idx: readonly number[],
  at: number,
  ctes: ReadonlySet<string>,
  depth: number,
  /** INSERT INTO's target: a bracket after it is the column list, not a table function. */
  target = false
): { relation: Found; next: number } | null {
  let k = at;
  // PostgreSQL's `ONLY t` and `LATERAL (...)`; ClickHouse's `INSERT INTO TABLE t`.
  const lead = keywordOf(tokens[idx[k] as number]);
  if (lead === 'ONLY' || lead === 'LATERAL' || (target && lead === 'TABLE')) k++;
  // ClickHouse's `INSERT INTO FUNCTION file(...)` writes to a table function: no relation.
  if (target && lead === 'FUNCTION') return null;
  const first = tokens[idx[k] as number];
  let relation: Found;
  if (first?.kind === 'open') {
    // A derived table: the bracket group, then its alias.
    const close = tokens[idx[k + 1] as number];
    relation = {
      name: '',
      kind: 'derived',
      depth,
      ...(close ? { body: { start: (first as SqlToken).end, end: close.start } } : {})
    };
    k += 2;
  } else if (isName(first)) {
    const parts = [nameOf(first as SqlToken)];
    k++;
    while (isSymbol(tokens[idx[k] as number], '.') && isName(tokens[idx[k + 1] as number])) {
      parts.push(nameOf(tokens[idx[k + 1] as number] as SqlToken));
      k += 2;
    }
    // A name still typed (`sales.|`) is no relation yet.
    if (isSymbol(tokens[idx[k] as number], '.')) return null;
    const name = parts[parts.length - 1] as string;
    const schema = parts.length > 1 ? parts[parts.length - 2] : undefined;
    if (!target && tokens[idx[k] as number]?.kind === 'open') {
      // A table function such as `numbers(10)` or `generate_series(...)`: no known columns.
      relation = { name, kind: 'derived', depth };
      k += 2;
    } else {
      relation = {
        ...(schema === undefined ? {} : { schema }),
        name,
        kind: schema === undefined && ctes.has(name.toLowerCase()) ? 'cte' : 'table',
        depth,
        ...(target ? { target: true as const } : {})
      };
    }
  } else {
    return null;
  }
  // ClickHouse's FINAL and SAMPLE end the item (`ITEM_END`), so they are never an alias.
  if (keywordOf(tokens[idx[k] as number]) === 'AS') k++;
  const alias = tokens[idx[k] as number];
  if (isName(alias)) {
    relation.alias = nameOf(alias as SqlToken);
    k++;
  }
  return { relation, next: k };
}

/** The relations a query block (one arm of it) names, at `depth`. */
export function relationsOf(
  tokens: readonly SqlToken[],
  idx: readonly number[],
  ctes: ReadonlySet<string>,
  depth: number
): Found[] {
  const out: Found[] = [];
  let altered = false;
  let deleting = false;
  let inserting = false;
  let merging = false;
  for (let k = 0; k < idx.length; k++) {
    const word = keywordOf(tokens[idx[k] as number]);
    if (word === 'ALTER') altered = true;
    if (word === 'DELETE') deleting = true;
    if (word === 'INSERT') inserting = true;
    if (word === 'MERGE') merging = true;
    // ClickHouse's `ARRAY JOIN arr` joins an array column, no table.
    const arrayJoin =
      word === 'JOIN' &&
      [idx[k - 1], idx[k - 2]].some((i) => keywordOf(tokens[i as number]) === 'ARRAY');
    // FROM a, b c and DELETE ... USING a, b: a list; JOIN t, UPDATE t, INSERT INTO t, MERGE INTO t,
    // MERGE ... USING t, ALTER TABLE t, DELETE FROM t: one item. `SELECT x INTO var` names no
    // relation, and ClickHouse's `ALTER TABLE t UPDATE col = ...` names no table after UPDATE.
    // `IS [NOT] DISTINCT FROM x` names no relation.
    const distinctFrom = word === 'FROM' && keywordOf(tokens[idx[k - 1] as number]) === 'DISTINCT';
    const list = (word === 'FROM' && !distinctFrom) || (word === 'USING' && deleting);
    const one =
      (word === 'JOIN' && !arrayJoin) ||
      (word === 'UPDATE' && !altered) ||
      (word === 'INTO' && (inserting || merging)) ||
      (word === 'USING' && merging) ||
      (word === 'TABLE' && keywordOf(tokens[idx[k - 1] as number]) === 'ALTER');
    if (!list && !one) continue;
    let at = k + 1;
    for (;;) {
      const item = itemAt(tokens, idx, at, ctes, depth, word === 'INTO');
      if (!item) break;
      out.push({ ...item.relation, start: idx[at] as number });
      at = item.next;
      if (!list || !isSymbol(tokens[idx[at] as number], ',')) break;
      at++;
    }
    k = at - 1;
  }
  return out;
}

/** A block's CTE names: `WITH [RECURSIVE] name [(cols)] AS [[NOT] MATERIALIZED] (...), ...`. */
function ctesOf(tokens: readonly SqlToken[], idx: readonly number[]): string[] {
  return cteDefsOf(tokens, idx).map((def) => def.name);
}

/** A block's CTEs with their bodies and column lists. */
export function cteDefsOf(tokens: readonly SqlToken[], idx: readonly number[]): SqlCteDef[] {
  const defs: SqlCteDef[] = [];
  if (keywordOf(tokens[idx[0] as number]) !== 'WITH') return defs;
  let k = 1;
  if (keywordOf(tokens[idx[k] as number]) === 'RECURSIVE') k++;
  for (;;) {
    const name = tokens[idx[k] as number];
    if (!isName(name)) break;
    k++;
    let columns: string[] | undefined;
    if (tokens[idx[k] as number]?.kind === 'open') {
      // The column list: the names between its brackets.
      const open = idx[k] as number;
      const close = idx[k + 1] as number;
      columns = tokens
        .slice(open + 1, close)
        .filter((token) => isName(token))
        .map((token) => nameOf(token));
      k += 2;
    }
    if (keywordOf(tokens[idx[k] as number]) !== 'AS') break;
    k++;
    if (keywordOf(tokens[idx[k] as number]) === 'NOT') k++;
    if (keywordOf(tokens[idx[k] as number]) === 'MATERIALIZED') k++;
    const open = tokens[idx[k] as number];
    const close = tokens[idx[k + 1] as number];
    if (open?.kind !== 'open' || !close) break;
    defs.push({
      name: nameOf(name as SqlToken),
      body: { start: open.end, end: close.start },
      ...(columns ? { columns } : {})
    });
    k += 2;
    if (!isSymbol(tokens[idx[k] as number], ',')) break;
    k++;
  }
  return defs;
}

/**
 * Calls `visit` with each table the text names, in every statement and subquery, CTEs and derived
 * tables left out, until it answers false. At most 400 blocks are read.
 */
function eachTable(text: string, dialect: SqlDialect, visit: (relation: Found) => boolean): void {
  folding = dialect;
  const tokens = lexSql(text, dialect).filter((token) => token.kind !== 'comment');
  const match = matchBrackets(tokens);
  let from = 0;
  let blocks = 0;
  for (let i = 0; i <= tokens.length; i++) {
    if (i < tokens.length && !isSymbol(tokens[i], ';')) continue;
    // The statement and each bracket group in it, with every CTE name of the statement.
    const ranges: number[][] = [topLevel(tokens, match, from, i)];
    for (let j = from; j < i && ranges.length < 400; j++) {
      if (tokens[j]?.kind === 'open') {
        ranges.push(topLevel(tokens, match, j + 1, Math.min(match[j] as number, i)));
      }
    }
    const ctes = new Set(ranges.flatMap((idx) => ctesOf(tokens, idx)).map((n) => n.toLowerCase()));
    for (const idx of ranges) {
      if (++blocks > 400) return;
      for (const relation of relationsOf(tokens, idx, ctes, 0)) {
        if (relation.kind === 'table' && !visit(relation)) return;
      }
    }
    from = i + 1;
  }
}

/**
 * Every table the text names, in every statement and subquery, once each: the editor loads their
 * columns before the user asks for them. CTEs (of any block of the statement) and
 * derived tables are left out. At most `limit`.
 */
export function namedRelations(
  text: string,
  dialect: SqlDialect = 'postgresql',
  limit = 16
): Array<{ schema?: string; name: string }> {
  const seen = new Map<string, { schema?: string; name: string }>();
  eachTable(text, dialect, ({ schema, name }) => {
    const key = `${schema ?? ''}.${name}`;
    if (!seen.has(key)) seen.set(key, schema === undefined ? { name } : { schema, name });
    return seen.size < limit;
  });
  return [...seen.values()];
}

/**
 * The table of each alias the text gives, by the alias in lower case.
 * An alias of two tables is left out, because the text does not say which one a plan means.
 */
export function relationAliases(
  text: string,
  dialect: SqlDialect = 'postgresql'
): Map<string, string> {
  const found = new Map<string, string | null>();
  eachTable(text, dialect, ({ alias, name }) => {
    const key = alias?.toLowerCase();
    const before = key === undefined ? undefined : found.get(key);
    if (key !== undefined) found.set(key, before === undefined || before === name ? name : null);
    return true;
  });
  return new Map([...found].filter((entry): entry is [string, string] => entry[1] !== null));
}

/**
 * Every table item the text names, in text order, with its schema and its alias as the text
 * writes them: `FROM sales.orders o` is `{ schema: 'sales', name: 'orders', alias: 'o' }`.
 * CTEs and derived tables are left out. At most `limit`.
 */
export function tableItems(
  text: string,
  dialect: SqlDialect = 'postgresql',
  limit = 400
): Array<{ schema?: string; name: string; alias?: string }> {
  const out: Array<{ schema?: string; name: string; alias?: string }> = [];
  eachTable(text, dialect, ({ schema, name, alias }) => {
    out.push({
      ...(schema === undefined ? {} : { schema }),
      name,
      ...(alias === undefined ? {} : { alias })
    });
    return out.length < limit;
  });
  return out;
}
