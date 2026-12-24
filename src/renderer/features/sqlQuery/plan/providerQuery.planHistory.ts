/**
 * The plans of a tab's Explain runs: the last five, kept in
 * memory for the tab's life and lost when the tab closes. A MongoDB query tab keeps its own
 * (`explainView.history.ts`). A plan joins when the tab shows a result
 * that is a plan, an Explain's or a typed EXPLAIN's, one time by its operation. The plan header
 * lists them, shows an older one in place of the latest, and compares the shown plan with one.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { mongodbModeLabel } from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.explainMenu';
import type {
  PlanBaseline,
  PlanHistoryItem,
  PlanSource
} from '@renderer/results/views/explainView/explainView.types';
import { planModelOfDocument } from '@renderer/results/views/explainView/planModel/planDocument';
import {
  countText,
  msText,
  tableNodesOf
} from '@renderer/results/views/explainView/planModel/planFormat';
import type { PlanModel } from '@shared/providers/plan/planModel';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';

import type { ExplainStats } from '@shared/types';

/** How many plans a tab keeps. */
export const PLAN_HISTORY_MAX = 5;

/**
 * The run of a plan as the history reads it: a SQL result, or the run a MongoDB tab's Explain
 * gave (`explainView.history.ts`).
 */
export interface PlanRun {
  /** The run's identity: the operation of a SQL run. */
  operationId: string;
  executedAt: string;
  executionTimeMs: number;
  /** What the server was asked, when the result says. */
  explain?: SqlExplainRequest;
}

/** One plan of the tab. */
export interface PlanHistoryEntry {
  /** The operation of the run that gave the plan. */
  id: string;
  /** When the run ran, as the result says. */
  at: string;
  /** What the server was asked: the result's request, else the model's mode and options. */
  request: SqlExplainRequest;
  /** The Explain view's document of the plan, the raw answer and the statement when known. */
  document: Record<string, unknown>;
  source: PlanSource | undefined;
  model: PlanModel;
  /** The result header's badge of the plan, and the run's time, for an older plan shown. */
  stats: ExplainStats | null;
  timeMs: number;
}

/** The time of day of a run, `14:02`, in the window's zone. */
export const timeOfDay = (at: string): string =>
  new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** A plan's total in words: its time, else its cost, its rows to read, or its steps. */
export function measureOf(model: PlanModel): string | undefined {
  const { summary } = model;
  if (summary.executionMs !== undefined) return `${msText(summary.executionMs)} ms`;
  if (summary.cost !== undefined) return `cost ${countText(summary.cost)}`;
  if (summary.rowsToRead !== undefined) return `${countText(summary.rowsToRead)} rows to read`;
  const steps = tableNodesOf(model).length;
  return `${countText(steps)} ${steps === 1 ? 'step' : 'steps'}`;
}

const MODE_WORD: Record<PlanModel['summary']['mode'], string> = {
  estimate: 'Estimate',
  analyze: 'Analyze',
  profile: 'Profile'
};

/** A MongoDB plan in the words of MongoDB's Explain menu, and any other in the model's. */
function modeWordOf(summary: PlanModel['summary']): string {
  const mongodb = summary.engine === 'mongodb' ? mongodbModeLabel(summary.options[0]) : undefined;
  return mongodb ?? MODE_WORD[summary.mode];
}

/** The menu's item of the plan at `index` of `count`. */
export function historyItemOf(
  entry: PlanHistoryEntry,
  index: number,
  count: number
): PlanHistoryItem {
  const time = timeOfDay(entry.at);
  const measure = measureOf(entry.model);
  return {
    id: entry.id,
    position: index + 1,
    time,
    ...(measure ? { measure } : {}),
    mode: modeWordOf(entry.model.summary),
    label: [`Plan ${index + 1} of ${count}`, time, measure].filter(Boolean).join(' · ')
  };
}

/** The entry of a plan result, or `null` when the result is no plan. */
function entryOf(
  result: PlanRun,
  document: Record<string, unknown>,
  source: PlanSource | undefined,
  stats: ExplainStats | null
): PlanHistoryEntry | null {
  const model = planModelOfDocument(document, source?.statement ?? source?.names);
  if (!model) return null;
  return {
    id: result.operationId,
    at: result.executedAt,
    request: result.explain ?? {
      mode: model.summary.mode === 'analyze' ? 'analyze' : 'estimate',
      options: model.summary.options
    },
    document,
    source,
    model,
    stats,
    timeMs: result.executionTimeMs
  };
}

export function createPlanHistory(
  ctx: Ctx,
  inputs: {
    result: ReadSignal<PlanRun | null>;
    document: ReadSignal<Record<string, unknown> | null>;
    source: ReadSignal<PlanSource | undefined>;
    stats: ReadSignal<ExplainStats | null>;
  }
) {
  const entries = signal<PlanHistoryEntry[]>([]);
  /** The older plan the user picked, while the latest is the one it was picked under. */
  const picked = signal<{ id: string; latestId: string } | null>(null);
  const baselineId = signal<string | null>(null);

  // A plan result joins the history one time; a statement known later fills its entry.
  ctx.effect(() => {
    const result = inputs.result.value;
    const document = inputs.document.value;
    const source = inputs.source.value;
    if (!result || !document) return;
    const list = entries.peek();
    const at = list.findIndex((entry) => entry.id === result.operationId);
    const known = at >= 0 ? list[at] : undefined;
    if (known && (known.source?.statement !== undefined || source?.statement === undefined)) return;
    const entry = entryOf(result, document, source, inputs.stats.peek());
    if (!entry) return;
    entries.set(
      known
        ? list.map((each, i) => (i === at ? entry : each))
        : [...list, entry].slice(-PLAN_HISTORY_MAX)
    );
  });

  /** The plan of the shown result: the latest. */
  const latest = computed(() => {
    const id = inputs.result.value?.operationId;
    return entries.value.find((entry) => entry.id === id) ?? null;
  });
  /** The older plan shown in the latest's place, while the latest has not moved on. */
  const older = computed<PlanHistoryEntry | null>(() => {
    const pick = picked.value;
    const now = latest.value;
    if (!pick || !now || pick.latestId !== now.id || pick.id === now.id) return null;
    return entries.value.find((entry) => entry.id === pick.id) ?? null;
  });
  const shown = computed(() => older.value ?? latest.value);
  const items = computed<PlanHistoryItem[]>(() => {
    const list = entries.value;
    return list.map((entry, i) => historyItemOf(entry, i, list.length));
  });
  const baseline = computed<PlanBaseline | null>(() => {
    const id = baselineId.value;
    const on = shown.value;
    if (id === null || !on || id === on.id) return null;
    const list = entries.value;
    const index = list.findIndex((entry) => entry.id === id);
    const entry = list[index];
    if (!entry) return null;
    const item = historyItemOf(entry, index, list.length);
    return {
      id,
      model: entry.model,
      ...(entry.source?.statement === undefined ? {} : { statement: entry.source.statement }),
      words: `plan ${item.position} of ${list.length}, ${item.time}`
    };
  });

  return {
    entries,
    items,
    latest,
    /** The older plan the view shows in place of the latest, or null for the latest. */
    older,
    shownId: computed(() => shown.value?.id ?? null),
    baseline,
    /** Show a plan of the history; the latest's id goes back to the latest. */
    show(id: string): void {
      const now = latest.peek();
      if (!now) return;
      picked.set(id === now.id ? null : { id, latestId: now.id });
    },
    /** Compare the shown plan with a plan of the history, or stop with null. */
    compareWith(id: string | null): void {
      baselineId.set(id);
    }
  };
}

export type PlanHistory = ReturnType<typeof createPlanHistory>;
