/**
 * What the Interface settings leave on in a SQL draft: the views of a read and of a plan,
 * and the Explain button. A view the settings hide is not offered, and a result whose stored view
 * is hidden shows the first view left, as a MongoDB result does (`visibleResultViews`).
 */
import { type Ctx, computed, type ReadSignal } from '@kontsedal/olas-core';
import { visibleResultViews } from '@renderer/featureVisibility/featureRegistry';
import { ViewType } from '@renderer/results/values/resultTypes';
import type { ProviderQueryTab, ProviderResultView } from '@shared/providers/providerTab';

/** The views of a SQL read. */
export const SQL_RESULT_VIEWS: readonly ViewType[] = [ViewType.TABLE, ViewType.RAW, ViewType.CHART];

/** The views of a result that is a plan: MongoDB's Explain view first. */
export const PLAN_RESULT_VIEWS: readonly ViewType[] = [
  ViewType.ADVANCED_EXPLAIN,
  ViewType.TABLE,
  ViewType.RAW
];

/** The header's view of the draft's view. */
export const PROVIDER_VIEW_TYPES: Record<ProviderResultView, ViewType> = {
  table: ViewType.TABLE,
  raw: ViewType.RAW,
  chart: ViewType.CHART
};

/** The draft's view of the header's view. */
export const providerViewOf = (view: ViewType): ProviderResultView =>
  view === ViewType.RAW ? 'raw' : view === ViewType.CHART ? 'chart' : 'table';

/**
 * The view a result shows: the picked one, or the first view the Interface settings leave on
 * when they hide it. The result's view and its controllers both read it, so they agree.
 */
export function shownViewOf(picked: ViewType, views: readonly ViewType[]): ViewType {
  return views.includes(picked) ? picked : (views[0] ?? picked);
}

export function createProviderResultViews(
  ctx: Ctx,
  record: ReadSignal<ProviderQueryTab | undefined>
) {
  const isVisible = (id: string) => ctx.deps.features.isVisible(id);
  const readViews = computed(() => visibleResultViews(SQL_RESULT_VIEWS, isVisible, ViewType.TABLE));
  /** The result view: the grid, the raw text or the chart. */
  const view = computed(() => record.value?.view ?? 'table');
  return {
    /** The views a read offers, in order. */
    readViews,
    /** The views a plan offers, in order. */
    planViews: computed(() =>
      visibleResultViews(PLAN_RESULT_VIEWS, isVisible, ViewType.ADVANCED_EXPLAIN)
    ),
    /** Explain is a visible toolbar button (the `editor.explain` feature). */
    explainVisible: ctx.deps.features.isVisible('editor.explain'),
    view,
    /**
     * The view a read shows: the stored one, or the first one the settings leave on. An apply's
     * outcome toast and the chart's member follow it, not the stored view.
     */
    shownView: computed(() =>
      providerViewOf(shownViewOf(PROVIDER_VIEW_TYPES[view.value], readViews.value))
    )
  };
}
