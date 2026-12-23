/** The runs the result viewer starts, and the clock of the one that is going. */
import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';

export function createResultRuns(
  ctx: Ctx,
  { tabId, isLoadingMore }: { tabId: () => string; isLoadingMore: Signal<boolean> }
) {
  /**
   * Rerun with a larger limit through the Run action, the same selection included. Rows arrive on
   * `tab:execute-complete`; the sidecar keeps only the newest run.
   */
  function handleLoadMore(limit: number): void {
    isLoadingMore.set(true);
    const resultLimit = limit === 0 ? 10_000_000 : limit;
    void ctx.deps.commands
      .runs()
      .execute(tabId(), { resultLimit, repeat: true })
      .finally(() => isLoadingMore.set(false));
  }

  /** The Run of a stopped auto-run's prompt: an ordinary Run of the tab. */
  function runQuery(): void {
    void ctx.deps.commands.runs().execute(tabId());
  }

  return { handleLoadMore, runQuery };
}

/** Execution elapsed ticker. The interval exists only while `executing`. */
export function tickExecElapsed(
  ctx: Ctx,
  {
    executing: resultExecuting,
    startedAt: resultStartedAt,
    execElapsed
  }: {
    executing: ReadSignal<boolean | undefined>;
    startedAt: ReadSignal<string | undefined>;
    execElapsed: Signal<string>;
  }
): void {
  ctx.effect(() => {
    const executing = resultExecuting.value;
    const startedAt = resultStartedAt.value;
    if (executing) {
      const startTime = startedAt ? new Date(startedAt).getTime() : ctx.deps.now();
      const tick = () => execElapsed.set(((ctx.deps.now() - startTime) / 1000).toFixed(1));
      tick();
      const id = setInterval(tick, 100);
      return () => clearInterval(id);
    }
    execElapsed.set('');
    return undefined;
  });
}
