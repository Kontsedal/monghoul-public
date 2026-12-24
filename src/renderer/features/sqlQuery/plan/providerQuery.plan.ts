/**
 * The plan view of a SQL draft: a result that is a plan (the engine's plan reader,
 * `sqlPlanReaders.ts`) opens in MongoDB's Explain view, with the plan's scan badge in the header.
 * Table and JSON stay; a pick of one holds for that result only, so the next plan opens on the plan
 * again, and the tab's stored view stays the view of its row results.
 *
 * It also holds the profile of a ClickHouse read's run (`providerQuery.runProfile.ts`):
 * the plan and the profile are the two views of what a statement does, and the read's result is
 * where the sidecar can find the run.
 *
 * The plan itself, its badge and the tab's plan history are a member
 * (`providerQuery.planMember.ts`) in a chunk that loads with the first result of a plan's shape
 * (`planShape` in `sqlClientAdapters.ts`) or the first open of the Explain menu
 * (`boot-critical-path.md`, "The plan and the chart load on first use"). While it loads, such a
 * result shows the plan view with no plan yet, as a chart shows before its chunk. The member then
 * lives for the tab's life, so the history outlives the Explain view, which a switch to Table or
 * JSON disposes.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { visibleResultViews } from '@renderer/featureVisibility/featureRegistry';
import { lazyModule, loadWhen } from '@renderer/platform/lazyModule';
import { ViewType } from '@renderer/results/values/resultTypes';
import type { PlanState } from '@renderer/results/views/explainView/explainView.planView';
import { createPlanViewMemory } from '@renderer/results/views/explainView/planViewMemory';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions.types';
import { sqlClientAdapterOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { PLAN_RESULT_VIEWS } from '../resultArea/providerQuery.resultViews';
import type { PlanMemberApi } from './providerQuery.planMember';
import { createRunProfile } from './providerQuery.runProfile';

export type PlanResultView = 'plan' | 'table' | 'raw';

/** The plan's chunk: the readers, the history and MongoDB's Explain view controller. */
export const planMembers = lazyModule(() => import('./providerQuery.planMember'));

/** The words of a failed load of the plan's chunk. The result then shows its rows. */
export const PLAN_LOAD_FAILED = 'The plan view did not load';

/** A plan's view by the result view type it shows as. */
const PLAN_VIEW_OF: Partial<Record<ViewType, PlanResultView>> = {
  [ViewType.ADVANCED_EXPLAIN]: 'plan',
  [ViewType.TABLE]: 'table',
  [ViewType.RAW]: 'raw'
};

const PLAN_KEY = (): 'plan' => 'plan';

export function createProviderPlan(
  ctx: Ctx,
  inputs: {
    result: ReadSignal<SqlResult | null>;
    tabId: string;
    placed: RunSubmissions['placed'];
    /** The tab's draft: its text names the tables of a plan this window did not run. */
    draft?: ReadSignal<ProviderQueryTab | undefined>;
  }
) {
  /** The result has its engine's plan shape: a plan, once the reader reads it. */
  const planShaped = computed(() => {
    const result = inputs.result.value;
    return result !== null && (sqlClientAdapterOf(result.providerId)?.planShape?.(result) ?? false);
  });
  /** The result whose load of the chunk failed: it shows its rows, and the next result tries again. */
  const failedFor = signal<string | null>(null);
  const loaded = loadWhen(ctx, planMembers, {
    when: () => planShaped.value && inputs.result.value?.operationId !== failedFor.value,
    onError: (error) => {
      failedFor.set(inputs.result.peek()?.operationId ?? null);
      ctx.deps.toast.error(PLAN_LOAD_FAILED, {
        detail: error instanceof Error ? error.message : String(error)
      });
    }
  });

  /** The tab had a result of a plan's shape: its member then stays for the tab's life. */
  let hadPlan = false;
  const members = ctx.collection({
    source: computed(() => {
      if (planShaped.value) hadPlan = true;
      const module = loaded.value;
      return module && hadPlan ? [module] : [];
    }),
    keyOf: PLAN_KEY,
    factory: (module) => ({
      controller: module.planMemberController,
      props: {
        result: inputs.result,
        tabId: inputs.tabId,
        placed: inputs.placed,
        draft: inputs.draft
      }
    })
  });
  const member = computed<PlanMemberApi | undefined>(() => members.items.value[0]?.api);

  /** The result is a plan: the reader read one, or it has a plan's shape while the chunk loads. */
  const isPlan = computed(() => {
    const result = inputs.result.value;
    if (!result || !planShaped.value) return false;
    const loadedMember = member.value;
    if (loadedMember) return loadedMember.plan.value !== null;
    return failedFor.value !== result.operationId;
  });

  /** Table or JSON picked for one plan result, by its operation. */
  const picked = signal<{ operationId: string; view: 'table' | 'raw' } | null>(null);
  /** The view of a plan result, or `null` when the result is not a plan. */
  const view = computed<PlanResultView | null>(() => {
    const result = inputs.result.value;
    if (!isPlan.value || !result) return null;
    const choice = picked.value;
    const chosen = choice && choice.operationId === result.operationId ? choice.view : 'plan';
    // A view the Interface settings hide gives way to the first one left,
    // here and not in the view, so the Explain controller below follows the view shown.
    const shown = visibleResultViews(
      PLAN_RESULT_VIEWS,
      (id) => ctx.deps.features.isVisible(id),
      ViewType.ADVANCED_EXPLAIN
    ).flatMap((type) => PLAN_VIEW_OF[type] ?? []);
    return shown.includes(chosen) ? chosen : (shown[0] ?? chosen);
  });

  /**
   * The plan view's memory: the Table or Time drawing and the inspection of the
   * shown plan, kept while the user looks at the table or JSON of the plan's result.
   */
  const planMemory = createPlanViewMemory<PlanState>();
  const explain = ctx.collection({
    source: computed(() => {
      const module = loaded.value;
      return view.value === 'plan' && module ? [module] : [];
    }),
    keyOf: PLAN_KEY,
    factory: (module) => ({
      controller: module.explainViewController,
      props: { memory: planMemory }
    })
  });

  return {
    plan: computed(() => member.value?.plan.value ?? null),
    document: computed(() => member.value?.document.value ?? null),
    source: computed(() => member.value?.source.value),
    /** The tab's plans, once the plan's chunk loaded. */
    history: computed(() => member.value?.history),
    /** The run time of the shown plan: an older plan's, while the view shows one. */
    shownTimeMs: computed(() => member.value?.shownTimeMs.value),
    runProfile: createRunProfile(ctx, { result: inputs.result, isPlan, tabId: inputs.tabId }),
    /** The badge of the shown plan: an older plan's, while the view shows one. */
    stats: computed(() => member.value?.stats.value ?? null),
    view,
    explain,
    setView(next: PlanResultView): void {
      const result = inputs.result.peek();
      if (!result) return;
      picked.set(next === 'plan' ? null : { operationId: result.operationId, view: next });
    }
  };
}

export type ProviderPlan = ReturnType<typeof createProviderPlan>;
