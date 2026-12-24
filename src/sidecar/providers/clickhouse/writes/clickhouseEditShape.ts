/**
 * Which ClickHouse reads the result grid may edit: one SELECT of one table, with `*` or plain
 * column names, and after the table only WHERE, ORDER BY, LIMIT and OFFSET. Anything else is
 * `shape`: DISTINCT, an alias, an expression column, a join, a table function, a subquery
 * anywhere, FINAL, SAMPLE, PREWHERE, GROUP BY, HAVING, LIMIT ... BY, WITH and AS at any depth.
 * The plain read is `singleTableSource`'s; this file adds the edit's own refusals. The capture
 * maps each result column to a table column. Pure.
 */
import { singleTableSource } from '../run/clickhouseResultSource';
import { type ClickhouseSqlToken, keywordOf } from '../statements/clickhouseTokens';

/** The one table of an editable read, and the columns it names (`*` for every column). */
export interface ClickhouseEditableSelect {
  database: string;
  table: string;
  columns: '*' | string[];
}

/** The clauses an editable read may have after its table. */
const EDIT_CLAUSES = new Set(['WHERE', 'ORDER', 'LIMIT', 'OFFSET']);

/** Clause words that, outside brackets, make a read not editable. */
const OTHER_CLAUSES = new Set([
  'FINAL',
  'SAMPLE',
  'PREWHERE',
  'GROUP',
  'HAVING',
  'WINDOW',
  'QUALIFY',
  'INTERPOLATE',
  'PARALLEL',
  'SETTINGS',
  'FORMAT',
  'INTO',
  'TOTALS'
]);

/** The one table of an editable SELECT, or null for `shape`; `database` is the run's database. */
export function clickhouseEditableSelect(
  text: string,
  database: string
): ClickhouseEditableSelect | null {
  const source = singleTableSource(text, database, { anyDatabase: true });
  if (!source || source.distinct) return null;
  let depth = 0;
  let clause: string | null = null;
  for (const token of source.tail as ClickhouseSqlToken[]) {
    if (token.kind === 'open') depth++;
    else if (token.kind === 'close') depth--;
    const word = token.kind === 'word' ? keywordOf(token) : null;
    if (word === null) continue;
    // A subquery anywhere can read other rows into the condition or the order.
    if (word === 'SELECT' || word === 'FROM') return null;
    if (depth !== 0) continue;
    if (OTHER_CLAUSES.has(word)) return null;
    if (EDIT_CLAUSES.has(word)) {
      clause = word;
      continue;
    }
    // LIMIT n BY a: a BY after LIMIT keeps some rows of each group.
    if (word === 'BY' && clause === 'LIMIT') return null;
  }
  return { database: source.database, table: source.table, columns: source.columns };
}
