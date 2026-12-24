/**
 * A plan beside an older plan of the tab: which node of the shown
 * plan is which node of the baseline, the numbers each matched node had before, the nodes that
 * are new, the baseline's nodes that are gone, and why the numbers may not compare. Pure.
 *
 * A node matches by its kind, relation and index: first the baseline's node at the same path,
 * then the first unused baseline node of that kind, relation and index anywhere, in tree order. So
 * a plan that reads a table through an Index Scan in place of a Seq Scan shows the Seq Scan as
 * gone and the Index Scan as new. The view shows the numbers and never calls a run faster.
 */

import { planModelNodes } from '@shared/providers/plan/planMath';
import type { PlanModel, PlanNode, PlanSummary } from '@shared/providers/plan/planModel';
import { changeToneOf, changeWordsOf, type Tone } from './planColor';
import {
  approxMsText,
  countText,
  modeWords,
  nodeTitle,
  ofText,
  type PlanReadoutItem,
  planReadout,
  tableNodesOf,
  tableRootsOf
} from './planFormat';
import type { PlanColumns } from './planTable';

/** What the shown plan is beside the baseline. */
export interface PlanCompare {
  /** The baseline's node of each matched node of the shown plan, by the shown node's id. */
  before: ReadonlyMap<string, PlanNode>;
  /** The ids of the shown plan's nodes that have no match: new in this plan. */
  added: ReadonlySet<string>;
  /** The baseline's nodes that have no match, in the baseline's tree order. */
  gone: PlanNode[];
  /**
   * Where a gone step goes in the table: the shown node that matches its
   * old parent, or undefined at the top.
   */
  goneParent: ReadonlyMap<string, string | undefined>;
  /** The shown plan's new nodes, in its tree order. */
  addedNodes: PlanNode[];
  /**
   * The new read that replaced each gone read of a table, one to one: the same
   * relation, then the same alias, then the same place. The verdict's words and the gone row's
   * place read this one mapping.
   */
  replaced: ReadonlyMap<string, string>;
  /** The readout of the shown plan, each value with the baseline's before it: `10.4 ms → 2.1 ms`. */
  readout: PlanReadoutItem[];
  /** Why the two plans' numbers do not compare: another mode, options or statement. */
  notes: string[];
}

/**
 * The identity a node matches by: its kind, relation, alias and index. The alias tells two scans
 * of one table apart, as the buyer and the seller of a self join.
 */
const keyOf = (node: PlanNode) =>
  [node.kind, node.relation ?? '', node.alias ?? '', node.index ?? ''].join('\u0000');

/**
 * The shown plan's nodes matched to the baseline's: by path first, then by identity anywhere.
 * When two or more nodes of one identity are left on either side, none of them matches, because
 * the plans do not say which is which: no Before value is better than another node's.
 */
export function matchPlanNodes(
  baseline: readonly PlanNode[],
  shown: readonly PlanNode[]
): Map<string, PlanNode> {
  const byId = new Map(baseline.map((node) => [node.id, node]));
  const used = new Set<string>();
  const matches = new Map<string, PlanNode>();
  for (const node of shown) {
    const same = byId.get(node.id);
    if (same && keyOf(same) === keyOf(node)) {
      matches.set(node.id, same);
      used.add(same.id);
    }
  }
  const left = new Map<string, { before: PlanNode[]; after: PlanNode[] }>();
  const groupOf = (key: string) => {
    const group = left.get(key) ?? { before: [], after: [] };
    left.set(key, group);
    return group;
  };
  for (const node of baseline) if (!used.has(node.id)) groupOf(keyOf(node)).before.push(node);
  for (const node of shown) if (!matches.has(node.id)) groupOf(keyOf(node)).after.push(node);
  for (const { before, after } of left.values()) {
    const [old] = before;
    const [now] = after;
    if (before.length === 1 && after.length === 1 && old && now) matches.set(now.id, old);
  }
  return matches;
}

/** The readout of the shown plan with the baseline's value before each value both plans have. */
export function compareReadout(
  before: readonly PlanReadoutItem[],
  after: readonly PlanReadoutItem[]
): PlanReadoutItem[] {
  return after.map((item) => {
    const old = before.find((b) => b.label === item.label);
    if (!old) return item;
    const words =
      old.amount !== undefined && item.amount !== undefined
        ? changeWordsOf(old.amount, item.amount, item.unit ?? 'count')
        : undefined;
    return {
      ...item,
      value: `${old.value} → ${item.value}`,
      previous: old.value,
      current: item.value,
      ...(old.amount === undefined ? {} : { previousAmount: old.amount }),
      ...(words === undefined ? {} : { changeWords: words })
    };
  });
}

/** A plan's mode as words in a sentence. */
const MODE_NOUN: Record<PlanSummary['mode'], string> = {
  estimate: "the planner's estimate",
  analyze: 'a measured run',
  profile: "a run's profile"
};

/**
 * A statement with its ends trimmed. White space inside it stays, because a change inside a
 * string literal changes the statement.
 */
const plain = (text: string) => text.trim();

/** Why two plans' numbers do not compare, one sentence each. */
export function compareNotes(
  baseline: PlanSummary,
  shown: PlanSummary,
  statements: { baseline?: string | undefined; shown?: string | undefined }
): string[] {
  const notes: string[] = [];
  if (baseline.mode !== shown.mode) {
    notes.push(
      `The older plan is ${MODE_NOUN[baseline.mode]} and this plan is ${MODE_NOUN[shown.mode]}, so the numbers do not compare.`
    );
  } else if (baseline.options.join(' ') !== shown.options.join(' ')) {
    const words = (summary: PlanSummary) => modeWords(summary) || 'no options';
    notes.push(
      `The plans used other options: ${words(baseline)} before, ${words(shown)} now. Some numbers do not compare.`
    );
  }
  const { baseline: before, shown: after } = statements;
  if (before !== undefined && after !== undefined && plain(before) !== plain(after)) {
    notes.push('The plans are of other statements, so the numbers do not compare.');
  }
  return notes;
}

/** The shown plan beside the baseline. `statements` are the two plans' texts, when known. */
export function comparePlans(
  baseline: PlanModel,
  shown: PlanModel,
  statements: { baseline?: string | undefined; shown?: string | undefined } = {}
): PlanCompare {
  const before = tableNodesOf(baseline);
  const after = tableNodesOf(shown);
  const matches = matchPlanNodes(before, after);
  const used = new Set([...matches.values()].map((node) => node.id));
  const gone = before.filter((node) => !used.has(node.id));
  // A gone step's old parent, and the shown node that matches it.
  const parentOf = new Map<string, string>();
  for (const root of tableRootsOf(baseline)) {
    for (const each of planModelNodes(root)) {
      for (const child of each.children) parentOf.set(child.id, each.id);
    }
  }
  const shownOf = new Map([...matches].map(([shownId, old]) => [old.id, shownId]));
  const goneParent = new Map(
    gone.map((node) => {
      const parent = parentOf.get(node.id);
      return [node.id, parent === undefined ? undefined : shownOf.get(parent)] as const;
    })
  );
  const addedNodes = after.filter((node) => !matches.has(node.id));
  const shownParent = new Map<string, string>();
  for (const root of tableRootsOf(shown)) {
    for (const each of planModelNodes(root)) {
      for (const child of each.children) shownParent.set(child.id, each.id);
    }
  }
  const replaced = new Map<string, string>();
  const taken = new Set<string>();
  for (const old of gone) {
    if (old.relation === undefined) continue;
    const score = (now: PlanNode) =>
      (now.alias === old.alias ? 2 : 0) +
      (shownParent.get(now.id) === goneParent.get(old.id) ? 1 : 0);
    const best = addedNodes
      .filter((now) => now.relation === old.relation && !taken.has(now.id))
      .reduce<PlanNode | undefined>(
        (top, now) => (top === undefined || score(now) > score(top) ? now : top),
        undefined
      );
    if (best) {
      replaced.set(old.id, best.id);
      taken.add(best.id);
    }
  }
  return {
    before: matches,
    added: new Set(addedNodes.map((node) => node.id)),
    gone,
    goneParent,
    addedNodes,
    replaced,
    readout: compareReadout(planReadout(baseline), planReadout(shown)),
    notes: compareNotes(baseline.summary, shown.summary, statements)
  };
}

/** The verdict of a compare: the change of the plan's time, and what changed in its reads. */
export interface CompareVerdict {
  text: string;
  tone: Tone | undefined;
  /** "Index Scan on … replaced Seq Scan on …", when a read of one table changed. */
  path?: string;
}

/**
 * What the verdict line says of a compare: the plan's time change in
 * words, then each read of a table whose step changed. Undefined when the plans give no time to
 * compare and changed no read.
 */
export function compareVerdictOf(compare: PlanCompare): CompareVerdict | undefined {
  const time = compare.readout.find(
    (item) => item.unit === 'ms' && item.changeWords !== undefined && item.previous !== undefined
  );
  const paths = compare.gone.flatMap((old) => {
    const nowId = compare.replaced.get(old.id);
    const now = compare.addedNodes.find((node) => node.id === nowId);
    return now ? [`${nodeTitle(now)} replaced ${nodeTitle(old)}.`] : [];
  });
  const path = paths.length > 0 ? paths.join(' ') : undefined;
  if (!time && !path) return undefined;
  const tone =
    time?.amount !== undefined && time.previousAmount !== undefined
      ? changeToneOf(time.previousAmount, time.amount, 'ms')
      : undefined;
  return {
    text: time
      ? `${time.label} ${time.changeWords}: ${time.previous} → ${time.current}.`
      : 'The plans read the tables in another way.',
    tone,
    ...(path ? { path } : {})
  };
}

/**
 * A node's measure in the older plan, in the unit of the table's measure column: `4.61`, `245`,
 * `3 / 1,256`, or `new` and `never ran`; '' when it has none. The Previous column shows it.
 */
export function measureBeforeValue(
  node: PlanNode,
  compare: PlanCompare,
  columns: PlanColumns
): string {
  if (compare.added.has(node.id)) return 'new';
  const old = compare.before.get(node.id);
  if (!old) return '';
  const m = old.metrics;
  if (m.loops === 0) return 'never ran';
  if (columns.measure === 'time') {
    return m.selfMs === undefined ? '' : approxMsText(m.selfMs, old.approximate);
  }
  if (columns.measure === 'cost') return m.costSelf === undefined ? '' : countText(m.costSelf);
  if (columns.measure === 'granules') return m.granules ? ofText(m.granules) : '';
  return '';
}

/** A node's rows in the older plan, as the Rows column counts them: `2,154`; '' when none. */
export function rowsBeforeValue(
  node: PlanNode,
  compare: PlanCompare,
  columns: PlanColumns
): string {
  const old = compare.before.get(node.id);
  if (!old) return '';
  const rows = columns.rows === 'actual' ? old.metrics.rowsActual : old.metrics.rowsEstimated;
  return rows === undefined ? '' : countText(rows);
}
