/**
 * The workspaces of the MongoDB Explain scenes: one query tab whose result is an explain,
 * in the plan view every engine shares. Each names one state of the plan a user meets.
 */

import type { QueryResult, QueryTab, Tab } from '@shared/types';
import type { Emit } from '../mocks/trpc';
import {
  AGGREGATION_EXPLAIN,
  COLLATED_EXPLAIN,
  COLLSCAN_EXPLAIN,
  ID_LIMIT_EXPLAIN,
  IN_MEMORY_SORT_EXPLAIN,
  INDEXED_EXPLAIN,
  LOOKUP_SCAN_EXPLAIN,
  QUERY_PLANNER_EXPLAIN,
  REJECTED_PLANS_EXPLAIN,
  SHARDED_AGGREGATE_EXPLAIN,
  SHARDED_EXPLAIN
} from './mongodbExplains';
import { panel, queryTab, result, workspace } from './workspace';

/** The result header's scan badge of an explain. */
type Stats = {
  ms: number;
  docs: number;
  keys: number;
  returned: number;
  summary: string;
  index?: string;
};

/** One query tab in one panel, showing an explain of `code`. */
function explainPlan(
  code: string,
  value: Record<string, unknown>,
  stats: Stats | null,
  title = 'orders · explain',
  where: { connectionId?: string; collectionName?: string } = {}
) {
  const { connectionId, collectionName } = where;
  return workspace([
    panel('panel-main', [
      queryTab({
        title,
        code,
        dbName: 'shop',
        ...(connectionId ? { connectionId } : {}),
        viewType: 'advanced_explain',
        result: result(value, {
          // The run's collection: the Explain view reads its indexes for the offers.
          ...(collectionName ? { collectionName } : {}),
          executionTimeMs: stats?.ms ?? 3,
          // A typed `.explain()` is an ordinary run whose answer the sidecar does not explain
          // again, so a plan that ran nothing has no scan badge.
          ...(stats
            ? {
                explainStats: {
                  docsExamined: stats.docs,
                  keysExamined: stats.keys,
                  nReturned: stats.returned,
                  executionTimeMs: stats.ms,
                  planSummary: stats.summary,
                  ...(stats.index ? { indexName: stats.index } : {})
                }
              }
            : {})
        })
      })
    ])
  ]);
}

/** A query the planner answered with an index scan, with the plan it rejected. */
export const INDEXED_EXPLAIN_PLAN = explainPlan(
  "db.orders.find({ status: { $ne: 'cancelled' } }).sort({ placedAt: -1 }).explain('executionStats')",
  INDEXED_EXPLAIN,
  { ms: 14, docs: 5120, keys: 5120, returned: 4812, summary: 'IXSCAN', index: 'placedAt_-1' }
);

/**
 * A find by `_id` with a limit, all stages at 0 ms.
 * Explain's button clears the run's scan badge (`queryToolbar.controller.ts`), so it has none.
 */
export const ID_LIMIT_EXPLAIN_PLAN = explainPlan(
  "db.orders.find({ _id: { $gte: ObjectId('665f00000000000000000000') } }).limit(100)",
  ID_LIMIT_EXPLAIN,
  null
);

/** The same kind of query with no index to serve it: 1.8 million documents read to return 40. */
export const COLLSCAN_EXPLAIN_PLAN = explainPlan(
  "db.orders.find({ status: 'refunded' }).explain('executionStats')",
  COLLSCAN_EXPLAIN,
  { ms: 2418, docs: 1_842_006, keys: 0, returned: 40, summary: 'COLLSCAN' }
);

/**
 * The collection scan on Staging, where `status_1` is hidden: the finding offers to unhide it and
 * no Create index.
 */
export const HIDDEN_INDEX_PLAN = explainPlan(
  "db.orders.find({ status: 'refunded' }).explain('executionStats')",
  COLLSCAN_EXPLAIN,
  { ms: 2418, docs: 1_842_006, keys: 0, returned: 40, summary: 'COLLSCAN' },
  'orders · explain',
  { connectionId: 'conn-staging', collectionName: 'orders' }
);

/** The collection scan of a query with a collation: its index offer carries the collation. */
export const COLLATED_EXPLAIN_PLAN = explainPlan(
  "db.orders.find({ status: 'Refunded' }).collation({ locale: 'en', strength: 2 }).explain('executionStats')",
  COLLATED_EXPLAIN,
  { ms: 2418, docs: 1_842_006, keys: 0, returned: 40, summary: 'COLLSCAN' }
);

/** An index finds the orders, and a SORT orders 96,310 of them in memory. */
export const IN_MEMORY_SORT_PLAN = explainPlan(
  "db.orders.find({ status: 'shipped' }).sort({ total: -1 }).explain('executionStats')",
  IN_MEMORY_SORT_EXPLAIN,
  { ms: 412, docs: 96_310, keys: 96_310, returned: 96_310, summary: 'IXSCAN', index: 'status_1' }
);

/** `allPlansExecution`: the winning plan, and the trial of the plan the planner rejected. */
export const REJECTED_PLANS_PLAN = explainPlan(
  "db.orders.find({ status: 'shipped', placedAt: { $gte: ISODate('2026-10-01') } }).explain('allPlansExecution')",
  REJECTED_PLANS_EXPLAIN,
  { ms: 9, docs: 2611, keys: 2611, returned: 2204, summary: 'IXSCAN', index: 'placedAt_-1' }
);

/** `queryPlanner`: the plan the planner picked, with no numbers, because nothing ran. */
export const QUERY_PLANNER_PLAN = explainPlan(
  "db.orders.find({ status: 'shipped', placedAt: { $gte: ISODate('2026-10-01') } }).explain('queryPlanner')",
  QUERY_PLANNER_EXPLAIN,
  null
);

/** A sharded find: each shard's scan under the merge. */
export const SHARDED_EXPLAIN_PLAN = explainPlan(
  "db.orders.find({ status: 'refunded' }).explain('executionStats')",
  SHARDED_EXPLAIN,
  { ms: 610, docs: 1_842_006, keys: 0, returned: 40, summary: 'COLLSCAN' }
);

/** A sharded `$group`: the merger part's stages, and each shard's pipeline under the merge. */
export const SHARDED_AGGREGATE_PLAN = explainPlan(
  `db.orders.aggregate([
  { $group: { _id: '$status', revenue: { $sum: '$total' } } },
  { $sort: { revenue: -1 } }
]).explain('executionStats')`,
  SHARDED_AGGREGATE_EXPLAIN,
  null
);

/** An aggregate: the stages at the top of the table, the `$cursor`'s plan under it. */
export const AGGREGATION_EXPLAIN_PLAN = explainPlan(
  `db.orders.aggregate([
  { $match: { placedAt: { $gte: ISODate('2026-01-01') } } },
  { $lookup: { from: 'customers', localField: 'customerId', foreignField: '_id', as: 'customer' } },
  { $group: { _id: '$customer.region', revenue: { $sum: '$total' }, orders: { $sum: 1 } } },
  { $sort: { revenue: -1 } },
  { $limit: 10 }
]).explain('executionStats')`,
  AGGREGATION_EXPLAIN,
  { ms: 705, docs: 12_400, keys: 12_400, returned: 10, summary: 'IXSCAN', index: 'placedAt_-1' }
);

/** A `$lookup` that scans `orders` once for each gold customer. */
export const LOOKUP_SCAN_PLAN = explainPlan(
  `db.customers.aggregate([
  { $match: { tier: 'gold' } },
  { $lookup: { from: 'orders', localField: '_id', foreignField: 'customerId', as: 'orders' } },
  { $project: { name: 1, orderCount: { $size: '$orders' } } }
]).explain('executionStats')`,
  LOOKUP_SCAN_EXPLAIN,
  { ms: 96_440, docs: 3100, keys: 0, returned: 420, summary: 'COLLSCAN' },
  'customers · explain'
);

/**
 * The sidecar's pushes of two later Explain runs in the collection scan's tab: a rerun with the
 * same plan, then the run after an index on `status`. Each brings a new explain document, and the
 * tab's plan history keeps one plan for each, as `planHistoryPushes` does for PostgreSQL.
 *
 * The pushes wait for the first plan's table: the history is built with the plan view, so a push
 * that came first would be lost.
 */
export function mongodbPlanHistoryPushes(emit: Emit): () => void {
  const tab = COLLSCAN_EXPLAIN_PLAN.tabs[0] as QueryTab & { result: QueryResult };
  const run = (value: Record<string, unknown>, executionTimeMs: number): Tab => ({
    ...tab,
    result: {
      ...tab.result,
      value: structuredClone(value) as QueryResult['value'],
      executionTimeMs
    }
  });
  const runs = [run(COLLSCAN_EXPLAIN, 2390), run(INDEXED_EXPLAIN, 14)];
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const start = () => {
    if (!document.querySelector('[data-testid="plan-tree"]')) {
      timers.push(setTimeout(start, 50));
      return;
    }
    runs.forEach((next, i) => {
      timers.push(
        setTimeout(
          () => emit({ type: 'tab:execute-complete', payload: { tabId: next.id, tab: next } }),
          300 * (i + 1)
        )
      );
    });
  };
  start();
  return () => {
    for (const timer of timers) clearTimeout(timer);
  };
}
