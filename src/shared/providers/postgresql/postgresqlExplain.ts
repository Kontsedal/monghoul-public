/**
 * PostgreSQL's Explain requests, their prefixes and the shape of a plan result. Pure.
 *
 * These parts are apart from the plan's reader (`postgresqlPlan.ts`): the client needs them at
 * boot, for the Explain menu and the executed text, and it loads the reader only with the first
 * result of this shape (`.wiki/decisions/boot-critical-path.md`).
 */
import type { SqlExplainRequest } from '../sql/sqlExplain';
import { type SqlResult, tabularOf } from '../sql/sqlResult';

/** The Explain request of a data change, and of Estimate plan: the plan, and nothing runs. */
export const EXPLAIN_ESTIMATE: SqlExplainRequest = { mode: 'estimate', options: [] };

/**
 * The Explain request of a read, as MongoDB's Explain runs `executionStats`: the read
 * runs in its own READ ONLY transaction under Run's time limit, Stop and caps, and the plan has
 * the actual rows and times. BUFFERS adds each node's blocks: it costs the read little,
 * and PostgreSQL 18 adds it to ANALYZE by default.
 */
export const EXPLAIN_ANALYZE: SqlExplainRequest = {
  mode: 'analyze',
  options: ['ANALYZE', 'BUFFERS']
};

/** The text Explain puts before a statement for `request`: its options, then the JSON format. */
export const postgresqlExplainPrefix = (request: SqlExplainRequest): string =>
  `EXPLAIN (${[...request.options, 'FORMAT JSON'].join(', ')}) `;

/**
 * The text Explain puts before a data change statement. It plans the write and runs nothing.
 */
export const EXPLAIN_PREFIX = postgresqlExplainPrefix(EXPLAIN_ESTIMATE);

/** The text Explain puts before a read. */
export const EXPLAIN_ANALYZE_PREFIX = postgresqlExplainPrefix(EXPLAIN_ANALYZE);

/**
 * Whether a result has the shape of a plan: one row of one `json` column, `QUERY PLAN`. The
 * reader (`readPostgresqlPlan`) starts with this test, and then reads the JSON.
 */
export function isPostgresqlPlanShape(result: SqlResult | null): boolean {
  const payload = tabularOf(result);
  if (payload?.columns.length !== 1 || payload.rows.length !== 1) return false;
  const [column] = payload.columns;
  return column?.name === 'QUERY PLAN' && column.category === 'json';
}
