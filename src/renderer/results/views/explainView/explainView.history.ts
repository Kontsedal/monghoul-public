/**
 * The plans of a MongoDB query tab's Explain runs: the SQL tab's history
 * (`providerQuery.planHistory.ts`) over the explain results of the tab. The result viewer builds
 * it with the first Explain view and keeps it for the tab's life, because a Run between two
 * explains disposes the Explain view's controller.
 *
 * An explain of the toolbar is no operation of its own, so a run is the result's document: a new
 * explain writes a new document, which takes the next id and the time it showed.
 */
import {
  type CtrlApi,
  computed,
  defineController,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import {
  createPlanHistory,
  type PlanRun
} from '@renderer/features/sqlQuery/plan/providerQuery.planHistory';
import type { ExplainStats, QueryTab } from '@shared/types';
import type { PlanSource } from './explainView.types';

export interface MongodbPlanHistoryProps {
  tab: ReadSignal<QueryTab | undefined>;
}

/** The result's document when it is one object, the shape an explain has. */
function documentOf(tab: QueryTab | undefined): Record<string, unknown> | null {
  const result = tab?.result;
  const value = result?.value;
  if (!result || result.executing || result.error) return null;
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export const mongodbPlanHistoryController = defineController(
  (ctx, props: MongodbPlanHistoryProps) => {
    const runs = new WeakMap<object, PlanRun>();
    let count = 0;
    const document = computed(() => documentOf(props.tab.value));
    /** The run of the shown document: one id and one time for each document. */
    const run = computed<PlanRun | null>(() => {
      const doc = document.value;
      if (!doc) return null;
      const known = runs.get(doc);
      if (known) return known;
      count += 1;
      const made: PlanRun = {
        operationId: `explain-${count}`,
        executedAt: new Date(ctx.deps.now()).toISOString(),
        executionTimeMs: props.tab.peek()?.result?.executionTimeMs ?? 0
      };
      runs.set(doc, made);
      return made;
    });
    /** The server's answer and the query, for the plan's copies. */
    const source = computed<PlanSource | undefined>(() => {
      const doc = document.value;
      if (!doc) return undefined;
      const code = props.tab.peek()?.code;
      return { raw: JSON.stringify(doc, null, 2), ...(code ? { statement: code } : {}) };
    });
    const history = createPlanHistory(ctx, {
      result: run,
      document,
      source,
      stats: signal<ExplainStats | null>(null)
    });
    return { history, source };
  }
);

export type MongodbPlanHistoryApi = CtrlApi<typeof mongodbPlanHistoryController>;
