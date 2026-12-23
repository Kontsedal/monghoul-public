/**
 * The table and column of a ClickHouse result's columns. ClickHouse
 * sends no source per result column, so the sidecar reads it from the tab's own text, and only
 * when the text is a plain read of one table: `SELECT [DISTINCT] * | name, ... FROM [db.]table`
 * with no expression, no join, no union, no subquery or table function as the source, and only
 * `FINAL`, `SAMPLE`, `PREWHERE`, `WHERE`, `GROUP BY`, `HAVING`, `ORDER BY`, `LIMIT` and `OFFSET`
 * after the table. `AS` and `WITH` give no source at any depth: ClickHouse lets an alias in the
 * WHERE name a result column (`WHERE (7 AS user_id) = 7` makes `user_id` the constant 7).
 * Any other text gives no source, so a cell gets no link: a missed link is better than a
 * wrong one. Pure; no request.
 */
import { type ClickhouseSqlToken, keywordOf, lexClickhouse } from '../statements/clickhouseTokens';

/** The words that may follow the table: the clauses of a plain read. */
const CLAUSES = new Set([
  'FINAL',
  'SAMPLE',
  'PREWHERE',
  'WHERE',
  'GROUP',
  'HAVING',
  'ORDER',
  'LIMIT',
  'OFFSET'
]);

/** Words that, outside brackets, make the source more than one table or change the output. */
const REFUSED = new Set([
  'JOIN',
  'ARRAY',
  'UNION',
  'INTERSECT',
  'EXCEPT',
  'WINDOW',
  'QUALIFY',
  'INTO',
  'FORMAT',
  'SETTINGS',
  'WITH',
  'FROM'
]);

/** Words that define a name at any depth, which can then stand for a result column. */
const NAMING = new Set(['AS', 'WITH']);

/** Words that are never a column name in a select list. */
const NOT_A_NAME = new Set(['SELECT', 'DISTINCT', 'FROM', 'AS', 'ALL']);

const isSymbol = (token: ClickhouseSqlToken | undefined, text: string) =>
  token?.kind === 'symbol' && token.text === text;

/** A name token's name: a word as typed, a quoted name with its escapes read; else null. */
function nameOf(token: ClickhouseSqlToken | undefined): string | null {
  if (!token) return null;
  if (token.kind === 'word') return NOT_A_NAME.has(token.text.toUpperCase()) ? null : token.text;
  if (token.kind !== 'quoted') return null;
  const quote = token.text[0] as string;
  return token.text
    .slice(1, -1)
    .replace(new RegExp(`\\\\(.)|${quote === '`' ? '``' : '""'}`, 'gs'), (_match, escaped) =>
      escaped !== undefined ? escaped : quote
    );
}

/** A plain one-table read: its table, its listed columns, and what follows the table. */
export interface SingleTableSource {
  /** The table's database: the read's, or the one the text names. */
  database: string;
  table: string;
  /** `*` for every column. */
  columns: '*' | string[];
  /** The read has DISTINCT, which the grid's edit refuses. */
  distinct: boolean;
  /** The tokens after the table, with no trailing semicolon. */
  tail: ClickhouseSqlToken[];
}

/**
 * The table and the listed columns (`*` for every column) of a plain one-table read; else null.
 * A table of another database gives null, because a map holds one database, unless
 * `anyDatabase`, which the grid's edit sets.
 */
export function singleTableSource(
  text: string,
  database: string,
  options: { anyDatabase?: boolean } = {}
): SingleTableSource | null {
  const lexed = lexClickhouse(text);
  if (!lexed.ok) return null;
  const semicolon = lexed.tokens.findIndex((token) => token.kind === 'semicolon');
  if (semicolon !== -1 && lexed.tokens.slice(semicolon).some((t) => t.kind !== 'semicolon')) {
    return null;
  }
  const body = semicolon === -1 ? lexed.tokens : lexed.tokens.slice(0, semicolon);
  let i = 0;
  if (keywordOf(body[i]) !== 'SELECT') return null;
  i++;
  const distinct = keywordOf(body[i]) === 'DISTINCT';
  if (distinct) i++;
  let columns: '*' | string[];
  if (isSymbol(body[i], '*')) {
    columns = '*';
    i++;
  } else {
    columns = [];
    for (;;) {
      const name = nameOf(body[i]);
      if (name === null) return null;
      columns.push(name);
      i++;
      if (!isSymbol(body[i], ',')) break;
      i++;
    }
  }
  if (keywordOf(body[i]) !== 'FROM') return null;
  i++;
  const first = nameOf(body[i]);
  if (first === null) return null;
  i++;
  let table = first;
  let tableDatabase = database;
  if (isSymbol(body[i], '.')) {
    const second = nameOf(body[i + 1]);
    // A map holds one database, so a table of another database has no node of this map.
    if (second === null || (first !== database && !options.anyDatabase)) return null;
    table = second;
    tableDatabase = first;
    i += 2;
  }
  // An alias, a comma join, a table function's bracket or a join word right after the table.
  if (i < body.length && !CLAUSES.has(keywordOf(body[i]) ?? '')) return null;
  const tail = body.slice(i);
  let depth = 0;
  for (; i < body.length; i++) {
    const token = body[i] as ClickhouseSqlToken;
    const word = keywordOf(token) ?? '';
    if (token.kind === 'open') depth++;
    else if (token.kind === 'close') depth--;
    else if (NAMING.has(word) || (depth === 0 && REFUSED.has(word))) return null;
  }
  return { database: tableDatabase, table, columns, distinct, tail };
}

/**
 * Each result column's map node and column, by its ID: the read's table and the column's name,
 * when the text is a plain one-table read whose listed columns are the result's, in order. A name
 * that comes two times in the result is left out.
 */
export function clickhouseColumnSources(
  text: string,
  database: string,
  columns: readonly { id: string; name: string }[]
): Record<string, { collection: string; column: string }> {
  const source = singleTableSource(text, database);
  if (!source) return {};
  if (
    source.columns !== '*' &&
    (source.columns.length !== columns.length ||
      columns.some((column, i) => column.name !== (source.columns as string[])[i]))
  ) {
    return {};
  }
  const seen = new Map<string, number>();
  for (const column of columns) seen.set(column.name, (seen.get(column.name) ?? 0) + 1);
  const out: Record<string, { collection: string; column: string }> = {};
  for (const column of columns) {
    if (seen.get(column.name) === 1) {
      out[column.id] = { collection: source.table, column: column.name };
    }
  }
  return out;
}
