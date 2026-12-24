/**
 * Terminal groups: a row's group is the row and every row under it by `parent_operation_id`, at
 * any depth. A delete removes a group whole, and only when each of its rows is terminal, so active
 * work is never removed. Steps go with their row through their foreign key; write receipts and
 * `mcp_activity` are other tables and stay.
 */
import type { ActivityClearSummary } from '@shared/activity';
import { type SQL, sql } from 'drizzle-orm';
import type { DrizzleDB, DrizzleTransaction } from '../../platform/storage/database';

type Db = DrizzleDB | DrizzleTransaction;

const ACTIVE = sql.raw(`('queued', 'running')`);

/** A row is a root when it has no parent, or its parent row is gone. */
export const IS_ROOT = sql.raw(`(l.parent_operation_id IS NULL OR NOT EXISTS (
  SELECT 1 FROM operation_logs p WHERE p.operation_id = l.parent_operation_id))`);

/**
 * The rows of the terminal groups of the rows `start` selects (a `SELECT id` subquery). A group
 * with an active row gives none, and so does a group with a row outside `scope` (a condition on
 * the alias `l`): a clear never removes a row the user cannot see.
 *
 * Three walks, each over one row at most once: `down` is every row under a start
 * row; `blocked` is each active or hidden row of `down` and every row above it; `kept` is every
 * row under a start row that is not blocked. A start row is blocked exactly when its group holds
 * an active or hidden row, so `kept` is the union of the whole groups that may go. `UNION` stops
 * at a row a walk has seen, so a cycle of parent links ends.
 */
function terminalGroupRows(db: Db, start: SQL, scope: SQL): string[] {
  return db
    .all<{ id: string }>(
      sql`WITH RECURSIVE
        down(op_id, id) AS (
          SELECT operation_id, id FROM operation_logs WHERE id IN (${start})
          UNION
          SELECT c.operation_id, c.id
            FROM operation_logs c JOIN down d ON d.op_id IS NOT NULL AND c.parent_operation_id = d.op_id
        ),
        blocked(id, parent_id) AS (
          SELECT l.id, l.parent_operation_id FROM operation_logs l
            WHERE l.id IN (SELECT id FROM down) AND (l.status IN ${ACTIVE} OR NOT ${scope})
          UNION
          SELECT p.id, p.parent_operation_id
            FROM operation_logs p JOIN blocked b ON b.parent_id IS NOT NULL AND p.operation_id = b.parent_id
        ),
        kept(op_id, id) AS (
          SELECT operation_id, id FROM operation_logs
            WHERE id IN (${start}) AND id NOT IN (SELECT id FROM blocked)
          UNION
          SELECT c.operation_id, c.id
            FROM operation_logs c JOIN kept k ON k.op_id IS NOT NULL AND c.parent_operation_id = k.op_id
        )
        SELECT DISTINCT id FROM kept`
    )
    .map((row) => row.id);
}

/** Every row: the scope of a delete that no view window bounds (retention). */
const EVERY_ROW = sql.raw('1');

/** At most 500 values in one `IN` list. */
function chunks<T>(values: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += 500) out.push(values.slice(i, i + 500));
  return out;
}

export const idList = (ids: string[]) =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `
  );

function summaryOf(db: Db, ids: string[]): ActivityClearSummary {
  let steps = 0;
  for (const part of chunks(ids)) {
    steps +=
      db.all<{ n: number }>(
        sql`SELECT count(*) AS n FROM operation_log_steps s JOIN operation_logs l
          ON l.operation_id = s.operation_id WHERE l.id IN (${idList(part)})`
      )[0]?.n ?? 0;
  }
  return { records: ids.length, steps };
}

/** What `deleteTerminalGroups` would remove for the same `start` and `scope`. */
export function describeTerminalGroups(
  db: Db,
  start: SQL,
  scope: SQL = EVERY_ROW
): ActivityClearSummary {
  return summaryOf(db, terminalGroupRows(db, start, scope));
}

/**
 * Removes the terminal groups of the rows `start` selects, in one transaction. A group with a row
 * outside `scope` stays whole.
 */
export function deleteTerminalGroups(
  db: DrizzleDB,
  start: SQL,
  scope: SQL = EVERY_ROW
): ActivityClearSummary {
  return db.transaction((tx) => {
    const ids = terminalGroupRows(tx, start, scope);
    const summary = summaryOf(tx, ids);
    for (const part of chunks(ids)) {
      tx.run(sql`DELETE FROM operation_logs WHERE id IN (${idList(part)})`);
    }
    return summary;
  });
}

/**
 * The roots of the terminal groups past the newest `limit`: retention keeps the newest
 * terminal root groups by the root's end, `finished_at` or a legacy row's `created_at`, and an
 * active group neither goes nor counts. A `SELECT id` subquery.
 */
export function expiredRoots(limit: number): SQL {
  return sql`SELECT id FROM (
    WITH RECURSIVE grp(root_id, op_id, status) AS (
      SELECT l.id, l.operation_id, l.status FROM operation_logs l WHERE ${IS_ROOT}
      UNION
      SELECT g.root_id, c.operation_id, c.status
        FROM operation_logs c JOIN grp g ON g.op_id IS NOT NULL AND c.parent_operation_id = g.op_id
    )
    SELECT l.id FROM operation_logs l
    WHERE ${IS_ROOT} AND NOT EXISTS (
      SELECT 1 FROM grp g WHERE g.root_id = l.id AND g.status IN ${ACTIVE})
    ORDER BY coalesce(l.finished_at, l.created_at) DESC, l.id DESC LIMIT -1 OFFSET ${limit}
  )`;
}
