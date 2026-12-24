/**
 * The rows and the columns of the plan table. Pure. The table is a
 * tree: a row shows when no ancestor of it is closed. A large plan starts with its quiet branches
 * closed. A filter keeps each match and its ancestors, opens the ancestors, and dims the rest.
 */
import { planModelNodes } from '@shared/providers/plan/planMath';
import type { PlanEngine, PlanNode } from '@shared/providers/plan/planModel';

/**
 * What the measure column holds: the self time with its share, the planner's self cost with its
 * share when the plan has no time, a read's granules when it has neither, or nothing (SQLite).
 */
export type PlanMeasure = 'time' | 'cost' | 'granules' | 'none';

/** The columns a plan's table shows. */
export interface PlanColumns {
  measure: PlanMeasure;
  /** `actual`: the actual rows. `estimate`: the plan has no actual rows, so Rows is the estimate. */
  rows: 'actual' | 'estimate' | null;
  /** The Est. column: the estimate beside the actual rows, with the factor. */
  estimate: boolean;
  /** The Loops column: some node ran more than one loop. */
  loops: boolean;
  /**
   * MongoDB's columns, absent for a SQL plan: Rows reads Returned, and the documents and
   * the keys each stage examined.
   */
  /** `merge`: a sharded aggregate's merge part, which has no numbers. */
  mongodb?: { examined: boolean; keys: boolean; merge?: boolean };
}

/**
 * The steps from which the plan's header offers Filter steps. A plan of fewer
 * fits on one screen and a reader finds a step by eye; the captured plans run from 1 step (a
 * collection scan) and 7 (an aggregation) to 16 (a sharded aggregate) and 65 (a partitioned
 * PostgreSQL join). The `/` key opens the filter at any size.
 */
export const FILTER_MIN_STEPS = 8;

/** The steps of a plan's trees, each counted one time. */
export function stepCountOf(roots: readonly PlanNode[]): number {
  let count = 0;
  const walk = (nodes: readonly PlanNode[]) => {
    for (const node of nodes) {
      count += 1;
      walk(node.children);
    }
  };
  walk(roots);
  return count;
}

/** A share under 1% reads in the secondary colour, as a small number. */
export const quietShare = (share: number | undefined): boolean =>
  share !== undefined && share < 0.01;

/** A count of 0 reads in the secondary colour. */
export const quietCount = (count: number | undefined): boolean => count === 0;

/** The columns of the table over `nodes`, by the engine of the plan when it is known. */
export function planColumnsOf(nodes: readonly PlanNode[], engine?: PlanEngine): PlanColumns {
  const some = (test: (node: PlanNode) => boolean) => nodes.some(test);
  const actual = some((n) => n.metrics.rowsActual !== undefined);
  // A run that timed no step (PostgreSQL's TIMING OFF) shows its rows and loops, not the
  // planner's cost beside the measured rows.
  const measure: PlanMeasure = some((n) => n.metrics.selfMs !== undefined)
    ? 'time'
    : !actual && some((n) => n.metrics.costShare !== undefined)
      ? 'cost'
      : some((n) => n.metrics.granules !== undefined)
        ? 'granules'
        : 'none';
  const estimated = some((n) => n.metrics.rowsEstimated !== undefined);
  const columns: PlanColumns = {
    measure,
    rows: actual ? 'actual' : estimated ? 'estimate' : null,
    estimate: actual && estimated,
    // With no time, the loops are half of what the run measured, so they show.
    loops: some((n) => (n.metrics.loops ?? 1) > 1) || (actual && measure === 'none')
  };
  if (engine !== 'mongodb') return columns;
  // MongoDB counts no loops; its stages count the documents and the keys they examined.
  return {
    ...columns,
    loops: false,
    mongodb: {
      examined: some((n) => n.metrics.rowsRead !== undefined),
      keys: some((n) => n.metrics.keysRead !== undefined),
      ...(some((n) => n.kind === '$mergeCursors') ? { merge: true } : {})
    }
  };
}

/**
 * The documents a stage examined for each one it returned, when that is over 1: `×7.0`. Plain
 * text beside the count, so a reader sees how much a stage read for what it kept.
 */
export function examinedRatio(node: PlanNode): number | undefined {
  const read = node.metrics.rowsRead;
  const kept = node.metrics.rowsActual;
  if (read === undefined || kept === undefined || read <= 0) return undefined;
  const ratio = read / Math.max(kept, 1);
  return ratio > 1 ? ratio : undefined;
}

/** A node's share of the plan: of its time, else of its cost. */
export const shareOf = (node: PlanNode): number | undefined =>
  node.metrics.share ?? node.metrics.costShare;

/** The share of a node and every node under it. */
export const branchShare = (node: PlanNode): number =>
  planModelNodes(node).reduce((sum, n) => sum + (shareOf(n) ?? 0), 0);

export const stepsUnder = (node: PlanNode): number => planModelNodes(node).length - 1;

/** A plan over this many nodes starts with its quiet branches closed. */
export const LARGE_PLAN_NODES = 40;

/** A branch under this share of the plan is quiet. */
export const QUIET_SHARE = 0.01;

/**
 * The rows a large plan starts with closed: each branch whose share of the plan is under 1%, the
 * highest one only. A table root never closes. A plan of 40 nodes or fewer, or one with no
 * shares, starts open.
 */
export function initiallyClosed(roots: readonly PlanNode[]): Set<string> {
  const closed = new Set<string>();
  const all = roots.flatMap(planModelNodes);
  if (all.length <= LARGE_PLAN_NODES || !all.some((n) => shareOf(n) !== undefined)) return closed;
  const visit = (node: PlanNode, isRoot: boolean) => {
    if (!isRoot && node.children.length > 0 && branchShare(node) < QUIET_SHARE) {
      closed.add(node.id);
      return;
    }
    for (const child of node.children) visit(child, false);
  };
  for (const root of roots) visit(root, true);
  return closed;
}

/** The texts a filter reads of a node: its kind, relation, alias, index and conditions. */
const searchTextsOf = (node: PlanNode): string[] => [
  node.kind,
  node.relation ?? '',
  node.alias ?? '',
  node.index ?? '',
  ...node.conditions.map((condition) => condition.text)
];

/** Whether a node matches a filter, by its texts, case-insensitive. */
export function nodeMatches(node: PlanNode, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === '') return true;
  return searchTextsOf(node).some((text) => text.toLowerCase().includes(needle));
}

/**
 * The filter's answer: the matches, and the nodes it keeps lit, the matches and their
 * ancestors. `null` for an empty filter.
 */
export function filterOf(
  roots: readonly PlanNode[],
  query: string
): { matches: Set<string>; kept: Set<string>; holds: Set<string> } | null {
  if (query.trim() === '') return null;
  const matches = new Set<string>();
  const kept = new Set<string>();
  // The steps above a match: each opens to show it, also when it matches itself.
  const holds = new Set<string>();
  const visit = (node: PlanNode, path: readonly string[]) => {
    if (nodeMatches(node, query)) {
      matches.add(node.id);
      kept.add(node.id);
      for (const id of path) {
        kept.add(id);
        holds.add(id);
      }
    }
    for (const child of node.children) visit(child, [...path, node.id]);
  };
  for (const root of roots) visit(root, []);
  return { matches, kept, holds };
}

/** One row of the table. */
export interface PlanRow {
  node: PlanNode;
  /** 0 for a table root. */
  depth: number;
  parentId: string | null;
  expandable: boolean;
  expanded: boolean;
  /** The steps a closed row holds; 0 for an open row or a leaf. */
  hidden: number;
  /** A filter is on and the row neither matches nor holds a match. */
  dimmed: boolean;
  /** A filter is on and the row matches it. */
  match: boolean;
  /**
   * A compare is on and the step is the older plan's, gone from this plan:
   * a quiet row at its old place, with its numbers in Previous only. It takes no selection.
   */
  gone?: boolean;
}

/**
 * The rows with each gone step of a compare at its old place: just before the new step that took
 * its place (`replacedBy`), else after the subtree of the shown node that matches its old parent,
 * one level under it, or at the end of the table.
 */
export function withGoneRows(
  rows: readonly PlanRow[],
  gone: readonly PlanNode[],
  parentOf: ReadonlyMap<string, string | undefined>,
  replacedBy: (node: PlanNode) => string | undefined = () => undefined
): PlanRow[] {
  if (gone.length === 0) return [...rows];
  const out = [...rows];
  for (const node of gone) {
    const next = replacedBy(node);
    const at0 = next === undefined ? -1 : out.findIndex((row) => row.node.id === next);
    const successor = at0 >= 0 ? out[at0] : undefined;
    if (successor) {
      out.splice(at0, 0, {
        node,
        depth: successor.depth,
        parentId: successor.parentId,
        expandable: false,
        expanded: false,
        hidden: 0,
        dimmed: false,
        match: false,
        gone: true
      });
      continue;
    }
    const parentId = parentOf.get(node.id);
    const at = parentId === undefined ? -1 : out.findIndex((row) => row.node.id === parentId);
    const parent = at >= 0 ? out[at] : undefined;
    let end = out.length;
    if (parent) {
      end = at + 1;
      while (end < out.length && (out[end]?.depth ?? 0) > parent.depth) end += 1;
    }
    out.splice(end, 0, {
      node,
      depth: parent ? parent.depth + 1 : 0,
      parentId: parent ? parent.node.id : null,
      expandable: false,
      expanded: false,
      hidden: 0,
      dimmed: false,
      match: false,
      gone: true
    });
  }
  return out;
}

/**
 * The rows that show, in tree order. A row shows when no ancestor is closed. A filter opens the
 * ancestors of each match, so every match shows.
 */
export function visiblePlanRows(
  roots: readonly PlanNode[],
  closed: ReadonlySet<string>,
  query: string
): PlanRow[] {
  const filter = filterOf(roots, query);
  const rows: PlanRow[] = [];
  const visit = (node: PlanNode, depth: number, parentId: string | null) => {
    const expandable = node.children.length > 0;
    const holdsMatch = filter ? filter.holds.has(node.id) : false;
    const expanded = expandable && (!closed.has(node.id) || holdsMatch);
    rows.push({
      node,
      depth,
      parentId,
      expandable,
      expanded,
      hidden: expandable && !expanded ? stepsUnder(node) : 0,
      dimmed: filter !== null && !filter.kept.has(node.id),
      match: filter?.matches.has(node.id) ?? false
    });
    if (expanded) for (const child of node.children) visit(child, depth + 1, node.id);
  };
  for (const root of roots) visit(root, 0, null);
  return rows;
}

export { stoppedEarlyOf } from '@shared/providers/plan/planStops';

/** The ids of a node's ancestors, the root first; empty when the node is not in the plan. */
export function ancestorsOf(roots: readonly PlanNode[], id: string): string[] {
  const walk = (node: PlanNode, path: string[]): string[] | null => {
    if (node.id === id) return path;
    for (const child of node.children) {
      const found = walk(child, [...path, node.id]);
      if (found) return found;
    }
    return null;
  };
  for (const root of roots) {
    const found = walk(root, []);
    if (found) return found;
  }
  return [];
}

/** The node of the plan with an id, or `undefined`. */
export function nodeById(roots: readonly PlanNode[], id: string | null): PlanNode | undefined {
  if (id === null) return undefined;
  return roots.flatMap(planModelNodes).find((node) => node.id === id);
}

/**
 * The node with the largest share, which the header names when it holds half or more of the
 * time; `undefined` when no node has a share above 0.
 */
export function heaviestNodeId(nodes: readonly PlanNode[]): string | undefined {
  let best: PlanNode | undefined;
  for (const node of nodes) {
    const share = shareOf(node) ?? 0;
    if (share > 0 && share > (best ? (shareOf(best) ?? 0) : 0)) best = node;
  }
  return best?.id;
}

/** The px of a character of a step's name (12 px, medium) and of its parts (11 px mono). */
const NAME_CHAR_PX = 6.8;
const PART_CHAR_PX = 6.6;
/** The fewest characters a cut part shows: under it a part is a stub. */
const PART_MIN_CHARS = 6;

/**
 * How many of a step's parts after its name (the relation, the index, the join word, the key
 * detail) the step cell of `cellPx` shows: each whole while it fits,
 * then one cut part when 6 characters of it or more show, then none, so a cell never ends in a
 * stub such as "Hash Join inn…". The tooltip and the panel keep every part.
 */
export function stepPartsShown(
  cellPx: number,
  depth: number,
  name: string,
  parts: readonly string[]
): number {
  // The indent stops at 20% of the cell, and the chevron's room is 16 px.
  let left = cellPx - Math.min(depth * 12, cellPx * 0.2) - 16 - name.length * NAME_CHAR_PX;
  let shown = 0;
  for (const part of parts) {
    const whole = 8 + part.length * PART_CHAR_PX;
    if (left >= whole) {
      shown += 1;
      left -= whole;
      continue;
    }
    // A cut part shows its characters and an ellipsis.
    if (left >= 8 + (PART_MIN_CHARS + 1) * PART_CHAR_PX) shown += 1;
    break;
  }
  return shown;
}
