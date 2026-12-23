/**
 * A SQLite plan in the Explain view: the document the view gets and
 * the result header's badge. The plan is `EXPLAIN QUERY
 * PLAN`: each step is SQLite's own text, such as `SEARCH orders USING INDEX orders_by_day
 * (placed_at>?)`. The plan table draws the plan model, so this file builds no stages
 * and no grade.
 */
import { sqliteNamedOf, sqliteSubqueryNames } from '@shared/providers/plan/planFindings.sqlite';
import { sqliteNamesOf } from '@shared/providers/plan/planStatement';
import {
  type SqlitePlanNode,
  type SqliteRead,
  sqlitePlanNodes,
  sqliteReadOf,
  sqliteStepOf
} from '@shared/providers/sqlite/sqlitePlan';
import type { ExplainStats } from '@shared/types';

/** The key of the document the Explain view gets for a SQLite plan. */
const PLAN_KEY = '$sqlitePlan';

export function sqliteExplainDocument(plan: SqlitePlanNode): Record<string, unknown> {
  return { [PLAN_KEY]: plan };
}

/** The plan in an Explain view's document, or `null` for another engine's. */
export function sqlitePlanOf(data: Record<string, unknown>): SqlitePlanNode | null {
  const plan = data[PLAN_KEY];
  return plan && typeof plan === 'object' ? (plan as SqlitePlanNode) : null;
}

/** The reads of a plan, in the steps' order. */
const readsOf = (plan: SqlitePlanNode): Array<SqliteRead & { node: SqlitePlanNode }> =>
  sqlitePlanNodes(plan).flatMap((node) => {
    const read = sqliteReadOf(node);
    return read ? [{ ...read, node }] : [];
  });

/** A read's words for the badge: `SCAN orders`, by its table when the plan or the statement says. */
function readWords(plan: SqlitePlanNode, node: SqlitePlanNode, statement?: string): string {
  const step = sqliteStepOf(node.nodeType);
  const aliases = statement === undefined ? undefined : sqliteNamesOf(statement);
  const named = sqliteNamedOf(step, plan.tableStats, sqliteSubqueryNames(plan), aliases);
  if (named.table === undefined) return node.nodeType;
  return `${step.kind === 'scan' ? 'SCAN' : 'SEARCH'} ${named.table}`;
}

/**
 * The badge's stats: the first read's step, by its table when the plan's table facts or the
 * statement say which. SQLite gives no counts, time or estimate.
 */
export function sqliteExplainStats(plan: SqlitePlanNode, statement?: string): ExplainStats {
  const first = readsOf(plan)[0]?.node;
  return {
    planSummary: first ? readWords(plan, first, statement) : plan.nodeType,
    docsExamined: 0,
    keysExamined: 0,
    nReturned: 0,
    executionTimeMs: 0,
    estimate: {}
  };
}
