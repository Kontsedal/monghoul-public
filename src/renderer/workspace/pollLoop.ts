/**
 * A controller-owned refetch cadence: call `refetch()` every `intervalMs` while `active()` says so.
 * Not olas's `refetchInterval`: that belongs to the shared cache entry and is not reactive, but two
 * monitor tabs on one connection pick their own intervals and pauses, and a change must apply at
 * once.
 *
 * - The first tick is at `intervalMs`; the subscription's own fetch is the immediate one.
 * - A hidden window reschedules without fetching. An inactive tab stays mounted and keeps polling.
 * - Every `await` is wrapped: an escaping rejection would end polling for good, silently, and
 *   olas's `refetch()` rejects for real (`QueryDisabledError`).
 * - Cancellation has two halves: `clearTimeout`, and a `cancelled` flag checked after the `await`.
 * - Ticks never overlap: the next one is scheduled after the `await`, so each gap is the interval
 *   plus the round trip. `computeRate` divides by the real elapsed time, so the numbers stay
 *   correct.
 *
 * There is no error input. A caller that should stop on an error puts it in `active()`, which is
 * tracked: `active: () => !!connectionId.value && !isPaused.value && !sub.error.value`. A manual
 * `refetch()` that succeeds clears the error and restarts the chain.
 */
import type { Ctx } from '@kontsedal/olas-core';

export interface PollLoopOptions {
  /** Tracked — read signals freely. False stops the chain and clears its timer. */
  active: () => boolean;
  /** Tracked. A change tears the pending timer down and re-arms at the new gap. */
  intervalMs: () => number;
  /** Awaited before the next tick is scheduled. May reject; the chain survives. */
  refetch: () => Promise<unknown>;
}

export function pollLoop(ctx: Ctx, options: PollLoopOptions): void {
  ctx.effect(() => {
    // Both reads are tracked. `intervalMs` is read before the guard so the dependency set is the
    // same on every run — a stylistic choice, not a correctness one.
    const active = options.active();
    const interval = options.intervalMs();
    if (!active) return;

    // Plain locals, not signals: nothing renders them, and keeping them out of the reactive graph
    // is what stops the loop re-triggering itself.
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function tick(): Promise<void> {
      // A hidden window keeps its rhythm but does no work. (The window, not the
      // app's own tab strip — see the header.)
      if (document.visibilityState === 'hidden') {
        timer = setTimeout(tick, interval);
        return;
      }

      try {
        await options.refetch();
      } catch {
        // Swallowed on purpose — see "Every `await` is wrapped" above.
      }

      // Dispose (or a re-run of this effect) can land while the fetch is in flight.
      // The timer handle cannot cover that window; without this the resolved fetch
      // would start a second chain that nothing owns.
      if (cancelled) return;
      timer = setTimeout(tick, interval);
    }

    timer = setTimeout(tick, interval);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });
}
