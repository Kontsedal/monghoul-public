/**
 * The steps a Limit stopped early, for the table's
 * estimate cell and for PostgreSQL's misestimate rule, which must agree.
 */
import { planModelNodes } from './planMath';
import type { PlanNode } from './planModel';

/**
 * The steps under a Limit that stopped early: the Limit got the rows it
 * estimated while its input expected more, so the steps under it ran only part of their rows and
 * their estimates do not compare. The PostgreSQL misestimate rule skips the same steps.
 */
export function stoppedEarlyOf(roots: readonly PlanNode[]): Set<string> {
  const out = new Set<string>();
  // The early stop goes down only through steps that pull their input as they go.
  // A blocking step read all its input before it gave a row: it stopped early, the steps
  // under it did not.
  const mark = (node: PlanNode) => {
    out.add(node.id);
    if (blocking(node)) return;
    for (const child of node.children) {
      // A hash join builds its Hash from the whole inner input; its outer input streams.
      if (child.kind === 'Hash' && node.kind === 'Hash Join') continue;
      mark(child);
    }
  };
  for (const node of roots.flatMap(planModelNodes)) {
    const input = node.children[0];
    const m = node.metrics;
    if (node.kind !== 'Limit' || !input || m.rowsActual === undefined) continue;
    if (m.rowsEstimated === undefined || input.metrics.rowsEstimated === undefined) continue;
    if (input.metrics.rowsEstimated <= m.rowsEstimated || m.rowsActual < m.rowsEstimated) continue;
    for (const child of node.children) mark(child);
  }
  return out;
}

/**
 * The steps that read all their input before they give a row, by engine:
 * PostgreSQL's Sort, Hash, a plain or hashed Aggregate, a hashed SetOp, and a WindowAgg's Sort
 * (the Sort under it); MongoDB's SORT, GROUP, `$sort`, `$group`, `$bucket` and `$bucketAuto`;
 * ClickHouse's Sorting, Aggregating, MergingAggregated and CreatingSets. An Incremental Sort, a
 * sorted Aggregate (GroupAggregate), a Materialize and a Memoize give rows as they go.
 */
const BLOCKING = new Set([
  'Sort',
  'Hash',
  'SORT',
  'GROUP',
  '$sort',
  '$group',
  '$bucket',
  '$bucketAuto',
  'Sorting',
  'Aggregating',
  'MergingAggregated',
  'CreatingSets'
]);

function blocking(node: PlanNode): boolean {
  if (BLOCKING.has(node.kind)) return true;
  const strategy = node.extras.find((extra) => extra.label === 'Strategy')?.value;
  if (node.kind === 'Aggregate') return strategy !== 'Sorted';
  if (node.kind === 'SetOp') return strategy === 'Hashed';
  return false;
}
