/** The seconds the monitor ran, without the time it was paused. */
import { type Ctx, type ReadSignal, signal } from '@kontsedal/olas-core';

export function createElapsed(ctx: Ctx, isPaused: ReadSignal<boolean>): ReadSignal<number> {
  /** Plain `let`s: they must survive effect re-runs to carry time across a pause. */
  let elapsedBase = 0;
  let resumedAt: number | null = null;
  const elapsed = signal(0);

  ctx.effect(() => {
    // Paused: no ticking interval and no cleanup — the *active* run's cleanup already banked
    // the segment (below) and nulled `resumedAt`, so the displayed value freezes at whatever
    // the last tick showed.
    if (isPaused.value) return;

    resumedAt = ctx.deps.now();
    // No immediate write: the first update lands at the 1s tick.
    const interval = setInterval(() => {
      const running = resumedAt ? Math.floor((ctx.deps.now() - resumedAt) / 1000) : 0;
      elapsed.set(elapsedBase + running);
    }, 1000);
    // Bank the running segment on every teardown, suspend included, so uptime survives a tab
    // switch. `resumedAt` is nulled so nothing counts twice.
    return () => {
      clearInterval(interval);
      if (resumedAt !== null) {
        elapsedBase += Math.floor((ctx.deps.now() - resumedAt) / 1000);
        resumedAt = null;
      }
    };
  });

  return elapsed;
}
