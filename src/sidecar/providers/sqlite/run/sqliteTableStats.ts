/**
 * The table facts of a SQLite Explain: after `EXPLAIN QUERY PLAN`, the read asks the file
 * which names of the plan are tables of `main`, whether the file has `sqlite_stat1`, and the
 * stat1 rows of those tables. Each read is a SELECT on the same host, so it changes nothing. A
 * file with no `sqlite_stat1` is the normal case: ANALYZE never ran on it, and that is no error.
 *
 * A plan names a table by its alias when the query gives one (`SCAN o`), and SQLite 3.53 gives no
 * `AS` there, so an aliased table gets no facts. The plan model then shows no row count for it.
 */
import {
  SQLITE_TABLE_STATS_ROWS_MAX,
  SQLITE_TABLE_STATS_TABLES_MAX,
  SQLITE_TABLE_STATS_TEXT_MAX,
  type SqliteTableStats
} from '@shared/providers/sql/sqlResult';
import { SQLITE_PLAN_COLUMNS, sqlitePlanReadNames } from '@shared/providers/sqlite/sqlitePlan';
import type { SqliteHostRequestBody, SqliteQueryAnswer } from '../host/sqliteHostProtocol';
import type { SqliteCell } from '../host/sqliteValues';

/** The host's request, as a lease gives it. */
type HostRequest = <T>(body: SqliteHostRequestBody) => Promise<T>;

/** The bytes each fact read may answer: the facts are a few short rows. */
const FACTS_BUDGET_BYTES = 1024 * 1024;

/** The text of a cell, or null for a NULL or a value that is not text. */
const textOf = (cell: SqliteCell | undefined): string | null =>
  cell?.kind === 'text' && !cell.cut ? cell.text : null;

/** Whether an answer is the rows of `EXPLAIN QUERY PLAN`. */
export const isSqlitePlanAnswer = (answer: SqliteQueryAnswer): boolean =>
  answer.columns.map((column) => column.name).join(',') === SQLITE_PLAN_COLUMNS.join(',');

/** `?, ?, ?` for a list of values. */
const marks = (count: number) => Array.from({ length: count }, () => '?').join(', ');

/**
 * The table facts of a plan's answer, or undefined when its steps read no table. A failed read
 * throws: the caller leaves the facts out of the result.
 */
export async function readSqliteTableStats(
  request: HostRequest,
  plan: SqliteQueryAnswer
): Promise<SqliteTableStats | undefined> {
  const details = plan.rows.flatMap((row) => textOf(row[3]) ?? []);
  const names = sqlitePlanReadNames(details)
    .filter((name) => name.length <= SQLITE_TABLE_STATS_TEXT_MAX)
    .slice(0, SQLITE_TABLE_STATS_TABLES_MAX);
  if (names.length === 0) return undefined;
  const schema = await request<SqliteQueryAnswer>({
    op: 'query',
    // `sqlite_master` is the name every version knows; SQLite matches a table's name in any case.
    sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND (name = 'sqlite_stat1' OR lower(name) IN (${marks(names.length)}))`,
    params: names.map((name) => name.toLowerCase()),
    cap: SQLITE_TABLE_STATS_TABLES_MAX + 1,
    budgetBytes: FACTS_BUDGET_BYTES
  });
  const found = schema.rows.flatMap((row) => textOf(row[0]) ?? []);
  const lowered = new Set(names.map((name) => name.toLowerCase()));
  const tables = found.filter((name) => lowered.has(name.toLowerCase()));
  const stat1 = found.includes('sqlite_stat1');
  const stats = new Map<string, SqliteTableStats['tables'][number]['stats']>(
    tables.map((name) => [name, []])
  );
  if (stat1 && tables.length > 0) {
    const answer = await request<SqliteQueryAnswer>({
      op: 'query',
      sql: `SELECT tbl, idx, stat FROM sqlite_stat1 WHERE tbl IN (${marks(tables.length)})`,
      params: tables,
      cap: SQLITE_TABLE_STATS_TABLES_MAX * SQLITE_TABLE_STATS_ROWS_MAX,
      budgetBytes: FACTS_BUDGET_BYTES
    });
    for (const row of answer.rows) {
      const rows = stats.get(textOf(row[0]) ?? '');
      const stat = textOf(row[2]);
      const index = textOf(row[1]);
      if (!rows || stat === null || rows.length >= SQLITE_TABLE_STATS_ROWS_MAX) continue;
      if (stat.length > SQLITE_TABLE_STATS_TEXT_MAX) continue;
      if (index !== null && index.length > SQLITE_TABLE_STATS_TEXT_MAX) continue;
      rows.push({ index, stat });
    }
  }
  return { stat1, tables: [...stats].map(([name, rows]) => ({ name, stats: rows })) };
}
