/**
 * Which view the result panel shows; `resultViewer.views.ts` owns the member for it.
 *
 * The view-reset effect tracks the result value, the chart config, the result type, the supported
 * views, the tab's `viewType` and the error. It peeks the user's default view, so changing that
 * setting does not reset the view on screen. `lastResultValue`, `lastChartConfig` and
 * `suppressViewReset` are plain `let`s, so writing them does not re-trigger the effect.
 *
 * Three things must not reset the view:
 *
 * - An optimistic patch: the inline edit and delete set `setSuppressViewReset(true)` before the
 *   patched `tab` lands.
 * - A failed run: it has no value, so `supportedViews` collapses to `[VISUAL]`, and re-picking
 *   would dispose the chosen view's member with its chart draft, column widths or expanded paths.
 *   The same check guards the debloater fallback and `viewMembers`; all three must agree.
 * - A change to the default view, covered by the peek.
 */
import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import { computed, createMutation, createQuery, signal } from '@kontsedal/olas-core';
import { getDefaultResultViewQuery } from '@renderer/data/queries/uiState';
import { visibleResultViews } from '@renderer/featureVisibility/featureRegistry';
import {
  detectResultType,
  getDefaultView,
  SUPPORTED_VIEWS,
  VIEW_LABELS,
  ViewType
} from '@renderer/results/values/resultTypes';
import { trackEvent } from '@renderer/utils/telemetry';
import type { QueryTab, ResultViewType } from '@shared/types';

export interface ResultViewerViewSelectionCollaborators {
  tab: ReadSignal<QueryTab>;
  resultValue: ReadSignal<unknown>;
  /** Set only by a failed run: the second of the three no-reset cases in the header. */
  resultError: ReadSignal<string | undefined>;
  /** A genuine new result sends the user back to page 1. */
  currentPage: Signal<number>;
}

export function createResultViewerViewSelection(
  ctx: Ctx,
  deps: ResultViewerViewSelectionCollaborators
) {
  const { tab, resultValue, resultError, currentPage } = deps;

  const currentView = signal<ViewType | null>(null);

  /** Plain `let`s — nothing renders them, so they stay out of the reactive graph. */
  let lastResultValue: unknown;
  let lastChartConfig: unknown;
  let suppressViewReset = false;

  const defaultViewSub = createQuery(ctx, getDefaultResultViewQuery, { key: () => [] as [] });
  const defaultResultView = computed<string | null>(() => defaultViewSub.data.value ?? null);

  const resultChartConfig = computed(() => tab.value?.result?.chartConfig);
  const persistedViewType = computed(() => tab.value?.viewType);

  const resultType = computed(() => detectResultType(resultValue.value));

  const supportedViews = computed<ViewType[]>(() =>
    visibleResultViews(
      SUPPORTED_VIEWS[resultType.value],
      (id) => ctx.deps.features.isVisible(id),
      getDefaultView(resultType.value)
    )
  );

  const setViewTypeMutation = createMutation(ctx, {
    id: 'tab.setViewType',
    mutate: (vars: { id: string; viewType: ResultViewType }, { signal: sig }) =>
      ctx.deps.trpc.tab.setViewType.mutate(vars, { signal: sig })
  });
  // No toast: changing the default view is a preference write, and the `onSuccess` refetch
  // is the whole effect.
  const setDefaultResultViewMutation = createMutation(ctx, {
    id: 'uiState.setDefaultResultView',
    mutate: (vars: { view: 'table' | 'tree' | null }, { signal: sig }) =>
      ctx.deps.trpc.uiState.setDefaultResultView.mutate(vars, { signal: sig }),
    onSuccess: () => {
      // Fire-and-forget — nothing sequences on the refreshed preference.
      defaultViewSub.refetch().catch(() => {});
    }
  });

  function handleViewChange(view: ViewType): void {
    currentView.set(view);
    // Switching never leaves this process, so this event is the only record of which of the six
    // result views people use.
    trackEvent('result:view_changed', { view: view as ResultViewType });
    setViewTypeMutation
      .run({ id: tab.peek().id, viewType: view as ResultViewType })
      .catch(() => {});
  }

  function handleSetDefaultResultView(view: string | null): void {
    setDefaultResultViewMutation.run({ view: view as 'table' | 'tree' | null }).catch(() => {});
    if (view) {
      ctx.deps.toast.success(`Default view set to ${VIEW_LABELS[view as ViewType] ?? view}`);
    } else {
      ctx.deps.toast.success('Default view reset to auto-detect');
    }
  }

  // The view-reset trap — see the header. The default view is `.peek()`ed, never tracked.
  ctx.effect(() => {
    const rv = resultValue.value;
    const cc = resultChartConfig.value;
    const rtype = resultType.value;
    const views = supportedViews.value;
    const persisted = persistedViewType.value;
    const err = resultError.value;

    const resultChanged = rv !== lastResultValue;
    const chartConfigAdded = cc && cc !== lastChartConfig;
    lastResultValue = rv;
    lastChartConfig = cc;

    if (suppressViewReset) {
      suppressViewReset = false;
      return;
    }

    // **A FAILED run picks no view** — the second no-reset case in the header.
    if (err) return;

    if (chartConfigAdded && !resultChanged && views.includes(ViewType.CHART)) {
      currentView.set(ViewType.CHART);
      return;
    }

    if (resultChanged) {
      if (persisted) {
        const p = persisted as ViewType;
        if (views.includes(p)) {
          currentView.set(p);
          currentPage.set(1);
          return;
        }
      }
      if (cc && views.includes(ViewType.CHART)) {
        currentView.set(ViewType.CHART);
      } else {
        // `.peek()` — untracked: changing the default view must NOT reset the current one.
        const def = defaultViewSub.data.peek();
        if (def && views.includes(def as ViewType)) {
          currentView.set(def as ViewType);
        } else {
          currentView.set(views[0] ?? getDefaultView(rtype));
        }
      }
      currentPage.set(1);
    }
  });

  // Debloater fallback: if the active view got hidden, drop to a visible one.
  ctx.effect(() => {
    const cv = currentView.value;
    const views = supportedViews.value;
    const rtype = resultType.value;
    // This is for a view the DEBLOATER hid, not for one a failed run made momentarily
    // unsupported: with no value every view but the no-value default looks hidden, and acting
    // on that would undo the reset the effect above just declined to make.
    if (resultError.value) return;
    if (cv && !views.includes(cv)) {
      currentView.set(views[0] ?? getDefaultView(rtype));
    }
  });

  return {
    currentView,
    resultType,
    supportedViews,
    defaultResultView,
    handleViewChange,
    handleSetDefaultResultView,
    /** The first no-reset case — see the header. The two patch modules call this. */
    setSuppressViewReset: (next: boolean) => {
      suppressViewReset = next;
    }
  };
}
