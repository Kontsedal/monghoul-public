/**
 * SQLite's Explain request, its prefix and the shape of a plan result. Pure.
 *
 * These parts are apart from the plan's reader (`sqlitePlan.ts`): the client needs the prefix at
 * boot, for the executed text, and it loads the reader only with the first result of this shape
 * (`.wiki/decisions/boot-critical-path.md`).
 */
import type { SqlExplainRequest } from '../sql/sqlExplain';
import type { SqlResult } from '../sql/sqlResult';

/** The text Explain puts before the statement. */
export const SQLITE_EXPLAIN_PREFIX = 'EXPLAIN QUERY PLAN ';

/** SQLite's one Explain request: the plan, with no option, and nothing runs. */
export const SQLITE_EXPLAIN: SqlExplainRequest = { mode: 'estimate', options: [] };

/** The columns of `EXPLAIN QUERY PLAN`'s rows. */
export const SQLITE_PLAN_COLUMNS = ['id', 'parent', 'notused', 'detail'];

/**
 * Whether a result has the shape of a plan: rows of the plan's four columns from a statement that
 * ran as `EXPLAIN`. The reader (`readSqlitePlan`) starts with this test, and then reads the rows.
 */
export function isSqlitePlanShape(result: SqlResult | null): boolean {
  if (result?.providerId !== 'sqlite' || result.payload?.kind !== 'tabular') return false;
  if (result.command !== 'EXPLAIN') return false;
  const names = result.payload.columns.map((column) => column.name);
  return names.join(',') === SQLITE_PLAN_COLUMNS.join(',');
}
