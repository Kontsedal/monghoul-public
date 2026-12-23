/**
 * The shape of a SQLite read the grid may edit: one table, `SELECT <names or *> FROM "t" [WHERE ...] [ORDER BY ...]
 * [LIMIT ...]`, read from the lexer's tokens. Each result column is a plain name, so it maps to a
 * table column by its name. A join, a list of tables, a subquery in FROM, GROUP BY, DISTINCT, a set
 * operation, an alias or an expression column gives no shape: the result stays a read. Pure.
 */
import { lexSqlite, type SqliteSqlToken } from '@shared/providers/sqlite/sqliteTokens';
import { sqliteNameText } from '../statements/sqlitePragma';

/** A read of one table: the table's name, and its result columns' names or `*`. */
export interface SqliteEditableSelect {
  table: string;
  columns: '*' | string[];
}

const upper = (token: SqliteSqlToken | undefined) =>
  token?.kind === 'word' ? token.text.toUpperCase() : '';

const isName = (token: SqliteSqlToken | undefined) =>
  token?.kind === 'word' || token?.kind === 'quoted';

/** The words after the table that keep the read on one table. */
const TAIL_STARTS = new Set(['WHERE', 'ORDER', 'LIMIT']);

/** The words that, outside brackets, join or group rows. */
const MANY_ROWS = new Set([
  'JOIN',
  'GROUP',
  'HAVING',
  'UNION',
  'EXCEPT',
  'INTERSECT',
  'WINDOW',
  'NATURAL',
  'CROSS',
  'INDEXED'
]);

/** The tokens outside brackets, from `from` on. */
function topLevel(tokens: readonly SqliteSqlToken[], from: number): SqliteSqlToken[] {
  const out: SqliteSqlToken[] = [];
  let depth = 0;
  for (const token of tokens.slice(from)) {
    if (token.text === '(') depth += 1;
    else if (token.text === ')') depth -= 1;
    else if (depth === 0) out.push(token);
  }
  return out;
}

/** The read's table and columns, or null when the grid may not edit it. */
export function sqliteEditableSelect(text: string): SqliteEditableSelect | null {
  const lexed = lexSqlite(text);
  if (!lexed.ok) return null;
  const tokens = lexed.tokens.filter((token) => token.kind !== 'semicolon');
  if (upper(tokens[0]) !== 'SELECT') return null;
  let at = 1;
  if (upper(tokens[at]) === 'ALL') at += 1;
  // The column list: `*`, or plain names with commas between.
  const names: string[] = [];
  let star = false;
  for (;;) {
    const token = tokens[at];
    if (token?.kind === 'symbol' && token.text === '*') star = true;
    else if (isName(token) && upper(token) !== 'FROM') names.push(sqliteNameText(token));
    else return null;
    at += 1;
    if (tokens[at]?.text === ',') {
      at += 1;
      continue;
    }
    break;
  }
  // `rowid, *` is Browse's read of a table with no key: the capture maps the answer's
  // column names, so a mix of names and `*` is safe.
  if (upper(tokens[at]) !== 'FROM') return null;
  at += 1;
  // `main."t"` names the same table as `"t"`.
  if (upper(tokens[at]) === 'MAIN' && tokens[at + 1]?.text === '.') at += 2;
  const table = tokens[at];
  if (!isName(table)) return null;
  at += 1;
  const next = tokens[at];
  if (next !== undefined && !TAIL_STARTS.has(upper(next))) return null;
  for (const token of topLevel(tokens, at)) {
    if (MANY_ROWS.has(upper(token))) return null;
  }
  return { table: sqliteNameText(table), columns: star ? '*' : names };
}
