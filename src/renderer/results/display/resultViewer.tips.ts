/** The result viewer's contextual tips. */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { ViewType } from '@renderer/results/values/resultTypes';

/** Narrow signals, so a tip fires on its own trigger and nothing else. */
export function showResultTips(
  ctx: Ctx,
  {
    currentView,
    resultValue,
    resultHasMore,
    isFullscreen
  }: {
    currentView: ReadSignal<ViewType | null>;
    resultValue: ReadSignal<unknown>;
    resultHasMore: ReadSignal<boolean | undefined>;
    isFullscreen: ReadSignal<boolean>;
  }
): void {
  ctx.effect(() => {
    const v = currentView.value;
    const hasValue = !!resultValue.value;
    if (!v || !hasValue) return;
    if (v === ViewType.TABLE) ctx.deps.tips.show('result-table-view');
    else if (v === ViewType.TREE) ctx.deps.tips.show('result-tree-view');
  });
  ctx.effect(() => {
    if (resultHasMore.value) ctx.deps.tips.show('query-result-capped');
  });
  ctx.effect(() => {
    if (isFullscreen.value) ctx.deps.tips.show('fullscreen-mode');
  });
}
