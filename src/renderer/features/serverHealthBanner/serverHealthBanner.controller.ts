/**
 * The sidecar-liveness banner, an `attachOnce` child of the main root (`ensureServerHealthBanner`),
 * in practice never disposed.
 *
 * The probe loop starts at construction, so cancellation must be real: every test root is disposed,
 * and a chain that outlived it would ping for the life of the process. The `cancelled` flag covers
 * a probe already in flight at dispose, which the timer handle cannot. `deps.health.ping` is one
 * uncached round trip, not a query (see `HealthService` in `platform/services/platform.ts`).
 *
 * The 10s start delay applies to the first probe only. The loop runs continuously and switches
 * between 30s and 5s itself; restarting it on each healthy and dead transition would re-apply a
 * delay meant for app start. Pinned by a test.
 */
import { defineController, signal } from '@kontsedal/olas-core';
import type { HealthCadence } from '@renderer/platform/services/platform';

/**
 * Three consecutive failures before the banner appears, so a transient network
 * hiccup never raises a false alarm.
 */
const FAILURE_THRESHOLD = 3;
const PING_TIMEOUT = 4_000;

/**
 * The real waits. `ctx.deps.health.cadence` may replace any of them, and only a story does: the
 * Storybook scenes of the dead banner set short ones. The bootstrap wait only ever applies to the
 * first probe, see "The 10s bootstrap delay applies to the FIRST probe only".
 */
export const HEALTH_CADENCE: HealthCadence = {
  bootstrapMs: 10_000,
  healthyMs: 30_000,
  unhealthyMs: 5_000
};

export const serverHealthBannerController = defineController((ctx) => {
  const isDead = signal(false);
  /** The shell reported that the sidecar exited. Only a restart of the whole app recovers. */
  const isStopped = signal(false);
  const isReloading = signal(false);

  ctx.effect(() => {
    // Reads no signals, so it runs exactly once at construction and its cleanup
    // runs exactly once at dispose. That is the whole point: the loop must not
    // restart when `isDead` flips.

    // Plain locals rather than signals: nothing renders either of them, and
    // keeping them out of the reactive graph is what stops the loop from
    // re-triggering itself (the `taskSeen` call in `longTask()`).
    let consecutiveFailures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const cadence = { ...HEALTH_CADENCE, ...ctx.deps.health.cadence };

    async function check(): Promise<void> {
      // `ping` resolves `false` rather than rejecting, by contract — so this
      // `catch` is unreachable today and is here structurally, not defensively.
      // It is the only `await` in a chain that is infinite and never restarts, so
      // an escaping throw would not fail one probe: it would end health
      // monitoring for the life of the window, silently, in every window. So the contract is not
      // trusted. `try`, not `.catch()`, so a synchronous throw is covered too.
      let alive: boolean;
      try {
        alive = await ctx.deps.health.ping(PING_TIMEOUT);
      } catch {
        alive = false;
      }

      // Dispose can land while a probe is in flight; the timer handle cannot
      // cover that, and without this the resolved probe would start a fresh
      // chain nothing owns.
      if (cancelled) return;

      if (alive) {
        consecutiveFailures = 0;
        // Unconditional rather than guarded on `isDead`: an olas `set` dedupes on `Object.is`, so a
        // redundant write notifies nobody.
        isDead.set(false);
      } else {
        consecutiveFailures++;
      }

      if (consecutiveFailures >= FAILURE_THRESHOLD) isDead.set(true);

      // Next check: faster while anything is outstanding.
      const interval = consecutiveFailures > 0 ? cadence.unhealthyMs : cadence.healthyMs;
      timer = setTimeout(check, interval);
    }

    timer = setTimeout(check, cadence.bootstrapMs);

    // No probe can answer after the stop, and the bridge sends none, so the loop ends here.
    const stopListening = ctx.deps.health.onServerStopped(() => {
      cancelled = true;
      clearTimeout(timer);
      isStopped.set(true);
    });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      stopListening();
    };
  });

  return {
    isDead,
    isStopped,
    isReloading,

    /** After a stop: a reload would find no sidecar, so the whole app starts again. */
    onRestart() {
      isReloading.set(true);
      ctx.deps.platform.relaunch().catch((error: unknown) => {
        ctx.deps.log.warn('The app could not restart', { error: String(error) });
        isReloading.set(false);
      });
    },

    onReload() {
      // Paint the disabled/"Restarting…" state BEFORE handing the webview over, since `reload()`
      // never returns.
      isReloading.set(true);
      ctx.deps.platform.reload();
    }
  };
});
