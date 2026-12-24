/**
 * The counts of the activity list: how many visible rows match, and how
 * many of them have each state, category and origin. Each group is counted under the filter less
 * its own field, as the facets are, so each option shows how many rows it would add. The
 * children of listed rows are counted in one read: a root shows how many attempts it holds.
 */
import type { ActivityChildren, ActivityFacetCounts } from '@shared/activity';
import { type SQL, sql } from 'drizzle-orm';
import type { DrizzleDB } from '../../platform/storage/database';
import { CATEGORY, type FilterField } from './activityFilter';

/** The conditions of the scope and the filter, less the fields in `omit`. */
export type ScopedConditions = (omit: readonly FilterField[]) => SQL[];

export const NO_COUNTS: ActivityFacetCounts = { total: 0, states: {}, categories: {}, origins: {} };

function grouped(db: DrizzleDB, column: SQL, where: SQL[]): Record<string, number> {
  const rows = db.all<{ v: string | null; n: number }>(
    sql`SELECT ${column} AS v, count(*) AS n FROM operation_logs l
      WHERE ${sql.join(where, sql` AND `)} GROUP BY v`
  );
  const out: Record<string, number> = {};
  for (const row of rows) if (row.v !== null) out[row.v] = row.n;
  return out;
}

/** The total and the counts by state, category and origin. */
export function facetCounts(db: DrizzleDB, conditions: ScopedConditions): ActivityFacetCounts {
  const all = conditions([]);
  return {
    total:
      db.all<{ n: number }>(
        sql`SELECT count(*) AS n FROM operation_logs l WHERE ${sql.join(all, sql` AND `)}`
      )[0]?.n ?? 0,
    states: grouped(db, sql.raw('l.status'), conditions(['states'])),
    categories: grouped(db, CATEGORY, conditions(['categories', 'actions'])),
    // A row written before 1.9.2 has no origin: the filter reads it as the user's.
    origins: grouped(db, sql.raw(`coalesce(l.origin, 'user')`), conditions(['origins']))
  };
}

/**
 * The visible children of each operation in `operationIds`: their number, and how many failed
 * and how many still run. An operation with no child is left out.
 */
export function childrenOf(
  db: DrizzleDB,
  operationIds: readonly string[],
  scope: SQL
): Map<string, ActivityChildren> {
  const out = new Map<string, ActivityChildren>();
  if (operationIds.length === 0) return out;
  const rows = db.all<{ p: string; n: number; e: number; r: number }>(
    sql`SELECT l.parent_operation_id AS p, count(*) AS n,
        sum(CASE WHEN l.status = 'error' THEN 1 ELSE 0 END) AS e,
        sum(CASE WHEN l.status IN ('queued', 'running') THEN 1 ELSE 0 END) AS r
      FROM operation_logs l
      WHERE l.parent_operation_id IN (${sql.join(
        operationIds.map((id) => sql`${id}`),
        sql`, `
      )}) AND ${scope}
      GROUP BY l.parent_operation_id`
  );
  for (const row of rows) out.set(row.p, { total: row.n, failed: row.e, running: row.r });
  return out;
}
