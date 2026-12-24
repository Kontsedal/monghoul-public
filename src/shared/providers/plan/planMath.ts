/**
 * The derived numbers of a plan model, computed one time for every engine: each node's
 * self time and share, its self cost and cost share when the plan has no time, and the
 * estimate's factor per loop. Pure. An adapter gives each node's inclusive time (`totalMs`) by
 * its engine's rules; this file only subtracts and divides.
 */
import type { PlanBuffers, PlanMetrics, PlanMisestimate, PlanNode } from './planModel';

/** Every node of a plan model, the root first. */
export function planModelNodes(root: PlanNode): PlanNode[] {
  const out: PlanNode[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop() as PlanNode;
    out.push(node);
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i] as PlanNode);
  }
  return out;
}

/** The floating-point error a sum of times can carry; a larger overrun is a real one. */
const ROUNDING_MS = 1e-9;

/** A total less its parts, never below 0: rounding and overlap can make the parts larger. */
export function selfOf(total: number, parts: readonly number[]): number {
  return Math.max(
    0,
    parts.reduce((left, part) => left - part, total)
  );
}

/**
 * How far an estimate was from the actual rows, per loop. Both counts are at least 1, so a node
 * that expected 0 rows and got 1 is exact, as PostgreSQL rounds an estimate up to 1.
 */
export function misestimateOf(estimatedPerLoop: number, actualPerLoop: number): PlanMisestimate {
  const estimated = Math.max(1, estimatedPerLoop);
  const actual = Math.max(1, actualPerLoop);
  if (actual === estimated) return { factor: 1, direction: 'exact' };
  return actual > estimated
    ? { factor: actual / estimated, direction: 'under' }
    : { factor: estimated / actual, direction: 'over' };
}

/** A count of one loop over all loops; `undefined` stays `undefined`. */
export const overLoops = (
  perLoop: number | undefined,
  loops: number | undefined
): number | undefined => (perLoop === undefined ? undefined : perLoop * (loops ?? 1));

/**
 * The rows a node removed over all loops: the sum of its counts of one loop (a filter, a recheck,
 * a join filter) times its loops. `undefined` when it gives none.
 */
export function rowsRemovedOf(
  perLoop: ReadonlyArray<number | undefined>,
  loops: number | undefined
): number | undefined {
  const given = perLoop.filter((count): count is number => count !== undefined);
  if (given.length === 0) return undefined;
  return given.reduce((sum, count) => sum + count, 0) * (loops ?? 1);
}

/**
 * The nodes whose times a node's time holds: its children, but not a child whose time another node
 * holds (`timeOwner`), and the nodes whose `timeOwner` it is.
 */
function partsOf(node: PlanNode, owned: ReadonlyMap<string, PlanNode[]>): PlanNode[] {
  const inside = node.children.filter((child) => child.timeOwner === undefined);
  return [...inside, ...(owned.get(node.id) ?? [])];
}

/**
 * Each timed node's time as its parent subtracts it: its own time, or the sum of its parts when
 * that is more. A time of one loop is rounded to 0.001 ms, so a node of 60,000 short loops can
 * give 0 ms over nodes that give 2 ms, and a node's time is never less than the times it holds.
 */
function heldTimes(root: PlanNode, owned: ReadonlyMap<string, PlanNode[]>): Map<string, number> {
  const held = new Map<string, number>();
  const visit = (node: PlanNode): number => {
    const known = held.get(node.id);
    if (known !== undefined) return known;
    // The node's own time first: a `timeOwner` that pointed back into the node ends here.
    held.set(node.id, node.metrics.totalMs ?? 0);
    const parts = partsOf(node, owned).reduce((sum, part) => sum + visit(part), 0);
    const ms = Math.max(node.metrics.totalMs ?? 0, parts);
    held.set(node.id, ms);
    return ms;
  };
  for (const node of planModelNodes(root)) visit(node);
  return held;
}

/** The fields of `PlanBuffers`, each a count PostgreSQL adds up over the nodes under a node. */
const BUFFER_FIELDS: ReadonlyArray<keyof PlanBuffers> = [
  'hit',
  'read',
  'dirtied',
  'written',
  'tempRead',
  'tempWritten',
  'ioReadMs',
  'ioWriteMs'
];

/**
 * A node's own buffers: its buffers with the nodes under it, less those of the nodes it holds
 * (`partsOf`, so a CTE's buffers come off its CTE Scan, as its time does). `over` is true when the
 * nodes it holds gave more than it did, and the field was cut at 0.
 */
function ownBuffers(
  total: PlanBuffers,
  parts: readonly PlanNode[]
): { own: PlanBuffers; over: boolean } {
  const own: PlanBuffers = {};
  let over = false;
  for (const field of BUFFER_FIELDS) {
    const value = total[field];
    if (value === undefined) continue;
    const held = parts.reduce((sum, part) => sum + (part.metrics.buffersTotal?.[field] ?? 0), 0);
    if (held > value + ROUNDING_MS) over = true;
    own[field] = Math.max(0, value - held);
  }
  return { own, over };
}

/**
 * A plan model with its derived numbers: `selfMs` and `share` where the nodes have a time,
 * `costSelf` where they have a cost and `costShare` of the sum of the self costs when the root has
 * no time, and `misestimate`
 * where a node has both row counts and ran at least one loop, and `buffers` and `ioMs` where the
 * node has `buffersTotal`. A node whose parts took more time or buffers than it gives is
 * `approximate`. The tree is copied, not changed.
 */
export function derivePlanMetrics(root: PlanNode): PlanNode {
  const owned = new Map<string, PlanNode[]>();
  for (const node of planModelNodes(root)) {
    if (node.timeOwner === undefined) continue;
    owned.set(node.timeOwner, [...(owned.get(node.timeOwner) ?? []), node]);
  }
  const timed = root.metrics.totalMs !== undefined;

  // The self costs: a node's cost less its children's, never below 0. A Limit passes up less cost
  // than its input's total, so a node whose children cost more than it is approximate, and the
  // cost share's base is the sum of the self costs, as the time share's is.
  const costSelf = new Map<string, number>();
  const costOver = new Set<string>();
  for (const node of planModelNodes(root)) {
    const total = node.metrics.costTotal;
    if (total === undefined) continue;
    const parts = node.children.map((child) => child.metrics.costTotal ?? 0);
    costSelf.set(node.id, selfOf(total, parts));
    if (parts.reduce((sum, cost) => sum + cost, 0) > total + ROUNDING_MS) costOver.add(node.id);
  }
  const costBase = [...costSelf.values()].reduce((sum, cost) => sum + cost, 0);

  // The self times first: the share's base is their sum.
  const held = heldTimes(root, owned);
  const selfMs = new Map<string, number>();
  const overrun = new Set<string>();
  for (const node of planModelNodes(root)) {
    const total = node.metrics.totalMs;
    if (total === undefined) continue;
    const parts = partsOf(node, owned).map((part) => held.get(part.id) ?? 0);
    selfMs.set(node.id, selfOf(total, parts));
    if (parts.reduce((sum, ms) => sum + ms, 0) > total + ROUNDING_MS) overrun.add(node.id);
  }
  const base = [...selfMs.values()].reduce((sum, ms) => sum + ms, 0);

  const derive = (node: PlanNode): PlanNode => {
    const metrics: PlanMetrics = { ...node.metrics };
    const self = selfMs.get(node.id);
    if (self !== undefined) {
      metrics.selfMs = self;
      if (base > 0) metrics.share = self / base;
    }
    const ownCost = costSelf.get(node.id);
    if (ownCost !== undefined) {
      metrics.costSelf = ownCost;
      if (!timed && costBase > 0) metrics.costShare = ownCost / costBase;
    }
    let buffersOver = false;
    if (metrics.buffersTotal !== undefined) {
      const { own, over } = ownBuffers(metrics.buffersTotal, partsOf(node, owned));
      metrics.buffers = own;
      buffersOver = over;
      if (own.ioReadMs !== undefined || own.ioWriteMs !== undefined) {
        metrics.ioMs = (own.ioReadMs ?? 0) + (own.ioWriteMs ?? 0);
      }
    }
    const { loops, rowsEstimated, rowsActual } = metrics;
    if (
      rowsEstimated !== undefined &&
      rowsActual !== undefined &&
      loops !== undefined &&
      loops > 0
    ) {
      metrics.misestimate = misestimateOf(rowsEstimated / loops, rowsActual / loops);
    }
    return {
      ...node,
      metrics,
      approximate:
        node.approximate ||
        overrun.has(node.id) ||
        buffersOver ||
        (!timed && costOver.has(node.id)),
      children: node.children.map(derive)
    };
  };
  return derive(root);
}
