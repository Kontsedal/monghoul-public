/**
 * How many runs live `longTask()` handles are awaiting, app-wide. The operations poll
 * (`queries/operations.ts`) reads it: between `longTask.start()` and the operation's registration
 * the server reports nothing, and the poll must not slow to idle while a modal waits. A non-zero
 * count does not mean the task exists yet.
 *
 * Its own file because declaring it in `longTask.ts` would make a runtime import cycle with
 * `operationsQuery`. Every retain must pair with a release, so only `longTask()` calls the two
 * functions, guarded per handle; everyone else reads `activeLongTaskRuns`.
 */
import { type ReadSignal, signal } from '@kontsedal/olas-core';

const activeRuns = signal(0);

/** Read-only to everyone. Written only through the two functions below. */
export const activeLongTaskRuns: ReadSignal<number> = activeRuns;

/** Claim a slot. Call only from `longTask()`'s guarded `retain()`. */
export function retainLongTaskRun(): void {
  activeRuns.update((n) => n + 1);
}

/** Give a slot back. Call only from `longTask()`'s guarded `release()`. */
export function releaseLongTaskRun(): void {
  activeRuns.update((n) => n - 1);
}
