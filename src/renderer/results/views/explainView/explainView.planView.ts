/**
 * The plan table's state (closed rows, the selected node and its panel, the filter, the open
 * findings strip), a sibling of `explainView.controller.ts` on its `ctx`. Keyed by the plan model
 * it was made for, so a new Explain gets a fresh state with no reset effect, closing a large plan's
 * quiet branches (`initiallyClosed`). The tab's history comes from the result's owner: a baseline
 * turns the compare on, and `comparePlans` gives the before numbers for the table, readout and
 * copies.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import type {
  PlanCandidate,
  PlanExtra,
  PlanModel,
  PlanNode,
  PlanSummary
} from '@shared/providers/plan/planModel';
import type { PlanCopy, PlanHistoryView, PlanShape, PlanSource } from './explainView.types';
import { type StepColors, stepColorsOf } from './planModel/planColor';
import { comparePlans, type PlanCompare } from './planModel/planCompare';
import {
  mergeSentence,
  type PlanReadoutItem,
  planReadout,
  tableNodesOf,
  tableRootsOf
} from './planModel/planFormat';
import { groupingOf, isGroupId, type PlanGroup } from './planModel/planGroups';
import { planFindingsOf } from './planModel/planStrip';
import {
  ancestorsOf,
  initiallyClosed,
  nodeById,
  type PlanColumns,
  type PlanRow,
  planColumnsOf,
  stoppedEarlyOf,
  visiblePlanRows,
  withGoneRows
} from './planModel/planTable';
import { planAsMarkdown, planAsText } from './planModel/planText';
import { type TimeLayout, timeLayout } from './planModel/planTime';
import type { PlanViewMemory } from './planViewMemory';

export interface PlanState {
  model: PlanModel | undefined;
  closed: ReadonlySet<string>;
  selectedId: string | null;
  panelOpen: boolean;
  findingsOpen: boolean;
  filter: string;
  /** The Time view's zoomed step, or null for the whole plan. */
  zoomId: string | null;
  /** The group rows the user opened: a group starts closed. */
  openGroups: ReadonlySet<string>;
}

const freshState = (model: PlanModel | undefined): PlanState => ({
  model,
  closed: model ? initiallyClosed(tableRootsOf(model)) : new Set(),
  selectedId: null,
  panelOpen: false,
  findingsOpen: false,
  filter: '',
  zoomId: null,
  openGroups: new Set()
});

const NO_ROOTS: PlanNode[] = [];
const NO_FINDINGS: PlanFinding[] = [];
const NO_READOUT: PlanReadoutItem[] = [];
const NO_CANDIDATES: PlanCandidate[] = [];

const COPIED: Record<PlanCopy, string> = {
  text: 'Copied the plan as text',
  markdown: 'Copied the plan as Markdown',
  raw: "Copied the server's answer"
};

export function createPlanView(
  ctx: Ctx,
  inputs: {
    model: ReadSignal<PlanModel | undefined>;
    source: ReadSignal<PlanSource | undefined>;
    history: ReadSignal<PlanHistoryView | null>;
    /**
     * The findings the strip lists: the model's own by default. MongoDB's drop the index offers a
     * collection already covers; a signal it reads keeps the strip current.
     */
    findings?: (model: PlanModel) => PlanFinding[];
    /**
     * The tab's memory of its plan view: the drawing, and the last state with the
     * result it belongs to. With none, the view keeps both for its own life only.
     */
    memory?: PlanViewMemory<PlanState>;
    /** The result document the plan comes from: the same result keeps its state in `memory`. */
    identity?: ReadSignal<object | undefined>;
  }
) {
  const { source, memory, identity } = inputs;
  const stored = signal<PlanState | null>(null);
  const state = computed<PlanState>(() => {
    const model = inputs.model.value;
    const s = stored.value;
    if (s && s.model === model) return s;
    // The same result after JSON and back: its model is built again, its state is kept.
    const kept = memory?.kept.value;
    const id = identity?.value;
    if (!s && model && kept && id !== undefined && kept.identity === id) {
      return { ...kept.state, model };
    }
    return freshState(model);
  });
  const update = (patch: Partial<Omit<PlanState, 'model'>>) => {
    const next = { ...state.peek(), ...patch };
    stored.set(next);
    const id = identity?.peek();
    if (memory && id !== undefined) memory.kept.set({ identity: id, state: next });
  };

  /** The plan's own trees, before the repeated steps fold into groups. */
  const planRoots = computed(() => {
    const model = inputs.model.value;
    return model ? tableRootsOf(model) : NO_ROOTS;
  });
  const nodes = computed(() => {
    const model = inputs.model.value;
    return model ? tableNodesOf(model) : NO_ROOTS;
  });
  const columns = computed<PlanColumns>(() =>
    planColumnsOf(nodes.value, inputs.model.value?.summary.engine)
  );
  const findingsOf = inputs.findings ?? planFindingsOf;
  const findings = computed<PlanFinding[]>(() => {
    const model = inputs.model.value;
    return model ? findingsOf(model) : NO_FINDINGS;
  });
  /** The shown plan beside the history's baseline, while a compare is on. */
  const compare = computed<PlanCompare | null>(() => {
    const model = inputs.model.value;
    const baseline = inputs.history.value?.baseline;
    if (!model || !baseline || baseline.model === model) return null;
    return comparePlans(baseline.model, model, {
      baseline: baseline.statement,
      shown: source.value?.statement
    });
  });
  const readout = computed<PlanReadoutItem[]>(() => {
    const model = inputs.model.value;
    return model ? (compare.value?.readout ?? planReadout(model)) : NO_READOUT;
  });
  /** The colour roles of each step: from the findings, the shares and the compare. */
  const colors = computed<ReadonlyMap<string, StepColors>>(() =>
    stepColorsOf(nodes.value, findings.value, compare.value, columns.value.measure)
  );
  /**
   * The table's trees with each run of repeated siblings as one group row. A member with a
   * finding, a warm or hot member and the selected member stay rows of their own. A group is
   * closed until the user opens it, and a filter's match opens it.
   */
  let lastGrouping: {
    trees: readonly PlanNode[];
    kept: string;
    result: ReturnType<typeof groupingOf>;
  } | null = null;
  const grouping = computed(() => {
    const flagged = new Set(findings.value.flatMap((finding) => finding.nodeId ?? []));
    const heat = colors.value;
    const selected = state.value.selectedId;
    const trees = planRoots.value;
    const keep = (node: PlanNode) =>
      flagged.has(node.id) ||
      node.id === selected ||
      (heat.get(node.id)?.heat ?? 'cool') !== 'cool';
    // The same trees and the same kept steps give the same groups, as the same objects, so a
    // filter or a selection that keeps the groups is no new plan to `plan.roots`' readers.
    const compared = compare.value !== null;
    const kept = `${compared}|${nodes.value
      .filter(keep)
      .map((node) => node.id)
      .join('|')}`;
    if (lastGrouping && lastGrouping.trees === trees && lastGrouping.kept === kept) {
      return lastGrouping.result;
    }
    const result = groupingOf(trees, keep, compared);
    lastGrouping = { trees, kept, result };
    return result;
  });
  /**
   * The trees the table draws. The same trees while the grouping is the same, so a new selection
   * or filter is no new plan to `plan.roots`' readers (a new plan closes the filter).
   */
  let lastRoots: PlanNode[] = NO_ROOTS;
  const roots = computed(() => {
    const next = grouping.value.roots;
    const same = next.length === lastRoots.length && next.every((root, i) => root === lastRoots[i]);
    if (!same) lastRoots = next;
    return lastRoots;
  });
  const groups = computed<ReadonlyMap<string, PlanGroup>>(() => grouping.value.groups);
  /** The closed rows: the ones the user or a large plan closed, and every group not opened. */
  const closedRows = computed<ReadonlySet<string>>(() => {
    const open = state.value.openGroups;
    const closedGroups = [...groups.value.keys()].filter((id) => !open.has(id));
    return closedGroups.length === 0
      ? state.value.closed
      : new Set([...state.value.closed, ...closedGroups]);
  });
  const rows = computed<PlanRow[]>(() => {
    const shown = visiblePlanRows(roots.value, closedRows.value, state.value.filter);
    const on = compare.value;
    // A compare's gone steps are rows at their old places.
    return on
      ? withGoneRows(shown, on.gone, on.goneParent, (old) => on.replaced.get(old.id))
      : shown;
  });
  const selectedId = computed(() => state.value.selectedId);
  const selectedNode = computed(() => nodeById(roots.value, state.value.selectedId));
  /*
   * The Time view. The shape is kept for the controller's life, over new plans; the
   * zoom is the plan's. A plan with neither time nor cost, and a compare, have no Time view.
   */
  const shape = memory?.shape ?? signal<PlanShape>('table');
  const timeWhole = computed<TimeLayout | undefined>(() => {
    const model = inputs.model.value;
    return model ? timeLayout(model) : undefined;
  });
  const timeAvailable = computed(() => timeWhole.value !== undefined && compare.value === null);
  const shownShape = computed<PlanShape>(() =>
    shape.value === 'time' && timeAvailable.value ? 'time' : 'table'
  );
  const time = computed<TimeLayout | undefined>(() => {
    const model = inputs.model.value;
    if (!model || shownShape.value !== 'time') return undefined;
    const zoomId = state.value.zoomId;
    return zoomId === null ? timeWhole.value : timeLayout(model, zoomId);
  });

  // The note the readout carries: a sharded aggregate's merge part has no numbers.
  const readoutNote = computed(() => {
    const model = inputs.model.value;
    return model ? mergeSentence(model) : undefined;
  });

  /** Select a node and open every closed row above it, a group too, so the row shows. */
  function select(id: string, panel?: boolean): void {
    if (!nodeById(roots.peek(), id)) return;
    const closed = new Set(state.peek().closed);
    const openGroups = new Set(state.peek().openGroups);
    for (const ancestor of ancestorsOf(roots.peek(), id)) {
      closed.delete(ancestor);
      if (isGroupId(ancestor)) openGroups.add(ancestor);
    }
    update({
      selectedId: id,
      closed,
      openGroups,
      ...(panel === undefined ? {} : { panelOpen: panel })
    });
  }

  function setClosed(id: string, close: boolean): void {
    if (isGroupId(id)) {
      const openGroups = new Set(state.peek().openGroups);
      if (close) openGroups.delete(id);
      else openGroups.add(id);
      update({ openGroups });
      return;
    }
    const closed = new Set(state.peek().closed);
    if (close) closed.add(id);
    else closed.delete(id);
    update({ closed });
  }

  /** The selected row's place in the rows that show, or -1. */
  const selectedIndex = () => rows.peek().findIndex((row) => row.node.id === selectedId.peek());

  function selectAt(index: number, step: 1 | -1 = 1): void {
    const list = rows.peek();
    // A gone step's row takes no selection: the move goes on to the next row.
    for (
      let at = Math.max(0, Math.min(list.length - 1, index));
      at >= 0 && at < list.length;
      at += step
    ) {
      const row = list[at];
      if (row && !row.gone) {
        select(row.node.id);
        return;
      }
    }
  }

  function copy(kind: PlanCopy): void {
    const model = inputs.model.peek();
    if (!model) return;
    const on = compare.peek();
    const baseline = inputs.history.peek()?.baseline;
    const versus = on && baseline ? { compare: on, baseline: baseline.words } : undefined;
    const text =
      kind === 'text'
        ? planAsText(model, findings.peek(), versus)
        : kind === 'markdown'
          ? planAsMarkdown(model, findings.peek(), source.peek()?.statement, versus)
          : source.peek()?.raw;
    if (text === undefined) return;
    void ctx.deps.clipboard
      .writeText(text)
      .then(() => ctx.deps.toast.success(COPIED[kind]))
      .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
  }

  return {
    summary: computed<PlanSummary | undefined>(() => inputs.model.value?.summary),
    extras: computed<PlanExtra[]>(() => inputs.model.value?.summary.extras ?? []),
    /** The candidate plans the planner did not pick (MongoDB's rejected plans). */
    rejected: computed<PlanCandidate[]>(() => inputs.model.value?.rejected ?? NO_CANDIDATES),
    roots,
    /** The group rows by their ids, with their members. */
    groups,
    /** The steps under a Limit that stopped early, whose estimates do not compare. */
    stoppedEarly: computed<ReadonlySet<string>>(() => stoppedEarlyOf(planRoots.value)),
    columns,
    rows,
    findings,
    readout,
    selectedId,
    selectedNode,
    readoutNote,
    panelOpen: computed(() => state.value.panelOpen && selectedNode.value !== undefined),
    findingsOpen: computed(() => state.value.findingsOpen),
    filter: computed(() => state.value.filter),
    hasRaw: computed(() => source.value !== undefined),
    history: inputs.history,
    compare,
    colors,
    /** The drawing shown: the table, or the Time view where the plan has one. */
    shape: shownShape,
    timeAvailable,
    time,
    zoomId: computed(() => state.value.zoomId),
    setShape: (next: PlanShape) => shape.set(next),
    /** Zoom the Time view to a step, or out to the whole plan with null. */
    // A group is no step of the model: its zoom is its parent's, where its members are drawn.
    zoomTo: (id: string | null) =>
      update({ zoomId: id && isGroupId(id) ? (groups.value.get(id)?.parentId ?? null) : id }),

    /** Select a node; `panel` opens or closes its panel too. */
    select,
    /** Open or close a row. A closed row that held the selection takes it. */
    toggle(id: string): void {
      const row = rows.peek().find((r) => r.node.id === id);
      if (!row?.expandable) return;
      const selected = selectedId.peek();
      setClosed(id, row.expanded);
      if (row.expanded && selected !== null && ancestorsOf(roots.peek(), selected).includes(id)) {
        update({ selectedId: id });
      }
    },
    /** ArrowDown and ArrowUp: the next or the previous row; the first row when none is selected. */
    move(delta: 1 | -1): void {
      const index = selectedIndex();
      selectAt(index < 0 ? 0 : index + delta, delta);
    },
    first: () => selectAt(0),
    last: () => selectAt(rows.peek().length - 1, -1),
    /** ArrowRight: open a closed row, else go to an open row's first child. */
    right(): void {
      const row = rows.peek()[selectedIndex()];
      if (!row?.expandable) return;
      if (!row.expanded) setClosed(row.node.id, false);
      else if (row.node.children[0]) select(row.node.children[0].id);
    },
    /** ArrowLeft: close an open row, else go to the parent. */
    left(): void {
      const row = rows.peek()[selectedIndex()];
      if (!row) return;
      if (row.expandable && row.expanded) setClosed(row.node.id, true);
      else if (row.parentId !== null) select(row.parentId);
    },
    openPanel(): void {
      if (selectedId.peek() !== null) update({ panelOpen: true });
    },
    closePanel: () => update({ panelOpen: false }),
    setFilter: (filter: string) => update({ filter }),
    toggleFindings: () => update({ findingsOpen: !state.peek().findingsOpen }),
    /** A finding's row: select the node it names and open its panel. */
    showFinding(finding: PlanFinding): void {
      if (finding.nodeId) select(finding.nodeId, true);
    },
    copy,
    copySql(sql: string): void {
      void ctx.deps.clipboard
        .writeText(sql)
        .then(() => ctx.deps.toast.success('Copied the statement'))
        .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
    }
  };
}

export type PlanViewApi = ReturnType<typeof createPlanView>;
