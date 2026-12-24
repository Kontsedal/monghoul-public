/** Where the draft's run stands: its operation, its phase, and a read that runs under the grid. */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { operationsMap } from '@renderer/data/operationsFeed';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { ProviderQueryTab } from '@shared/providers/providerTab';

/** `committing`: a write's COMMIT went out, so Stop has no effect. */
export type RunPhase = 'idle' | 'waiting' | 'running' | 'committing' | 'stopping';

export function createRunPhase(
  ctx: Ctx,
  {
    tabId,
    record,
    runs
  }: {
    tabId: string;
    record: ReadSignal<ProviderQueryTab | undefined>;
    runs: Pick<RunSubmissions, 'running' | 'stopping'>;
  }
) {
  /** The tab's running operation: this window's, else the stored mark's. */
  const runningOperation = computed(
    () => runs.running.value.get(tabId) ?? record.value?.execution?.operationId
  );
  const phase = computed<RunPhase>(() => {
    if (runs.stopping.value.has(tabId)) return 'stopping';
    const running = runningOperation.value;
    if (running === undefined && !record.value?.execution) return 'idle';
    // The sidecar turns a write's Cancel off as its COMMIT goes out: Committing.
    const operation = running === undefined ? undefined : operationsMap.value.get(running);
    if (operation?.info.cancellable === false) return 'committing';
    // The sidecar marks a run that waits for an admission slot until it takes one.
    return operation?.info.waitingForSlot ? 'waiting' : 'running';
  });
  /** A post-commit read keeps the grid drawn with a Refreshing mark. */
  const quietRead = signal(false);
  ctx.effect(() => {
    if (phase.value === 'idle') quietRead.set(false);
  });
  const refreshing = computed(() => quietRead.value && phase.value !== 'idle');

  return { runningOperation, phase, quietRead, refreshing };
}
