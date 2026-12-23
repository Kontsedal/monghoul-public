/**
 * The server health banner controller. It is a persistent feature, so its loop is started by
 * construction rather than by a gesture, and what must be proven is that it stops exactly once and
 * starts exactly once.
 *
 * ## Driving the loop
 *
 * Same two mechanics as `longTask.client.test.ts`, applied to a hand-rolled timer chain rather than a
 * polled query:
 *
 * 1. **The chain is armed by construction, not by a call.** There is no `start()` to sit behind:
 *    the 10s timer is registered while the controller is being built, so every probe happens
 *    inside some `tick()`. The fake's verdict is read at *call* time, which is what lets the
 *    recovery cases flip `setAlive` mid-run and have the next probe see it; a flip only has to
 *    land before the tick that fires the probe it is meant for. (`longTask()` is the opposite
 *    case: its first fetch is issued synchronously inside `start()`, so its fake has to be in
 *    place on the line *before*.)
 * 2. **`advanceTimersByTimeAsync`, and land on boundaries.** The next timer is scheduled in a
 *    microtask *after* the probe resolves, so `tick()` advances and then flushes; and every
 *    expected fire is advanced to exactly, so the "nothing yet" assertions can use `interval - 1`
 *    without drifting.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { serverHealthBannerController } from '@renderer/features/serverHealthBanner/serverHealthBanner.controller';
import type { HealthCadence } from '@renderer/platform/services/platform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The cadence constants, copied from the controller. */
const BOOTSTRAP = 10_000;
const HEALTHY = 30_000;
const UNHEALTHY = 5_000;
const PING_TIMEOUT = 4_000;

function makeDeps(cadence?: Partial<HealthCadence>) {
  // Flipped between ticks, the way `longTask.client.test.ts` swaps its task list.
  let alive = true;
  const ping = vi.fn(async (_timeoutMs: number) => alive);
  const reload = vi.fn(() => {});
  const relaunch = vi.fn(async () => {});
  const stopListeners = new Set<() => void>();
  const onServerStopped = vi.fn((listener: () => void) => {
    stopListeners.add(listener);
    return () => stopListeners.delete(listener);
  });

  const deps = {
    trpc: {} as never,
    queryClient: {} as never,
    events: {} as never,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    keybindings: {} as never,
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog: {} as never,
    formatter: {} as never,
    opener: {} as never,
    platform: { isMac: () => true, reload, relaunch },
    health: { ping, cadence, onServerStopped },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return {
    deps,
    ping,
    reload,
    relaunch,
    stopListeners,
    /** What the shell's `sidecar-stopped` does, through the bridge. */
    stop: () => {
      for (const listener of [...stopListeners]) listener();
    },
    setAlive: (value: boolean) => {
      alive = value;
    }
  };
}

const make = (deps: Record<string, unknown>) =>
  createTestController(serverHealthBannerController, {
    deps: deps as never,
    props: undefined as never
  });

/** Advance `ms`, then let the probe's continuation schedule the next timer. */
async function tick(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await vi.advanceTimersByTimeAsync(0);
}

describe('serverHealthBannerController — the bootstrap delay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts clean and probes nothing for the first 10 seconds', async () => {
    const { deps, ping } = makeDeps();
    const c = make(deps);

    expect(c.api.isDead.value).toBe(false);
    expect(c.api.isReloading.value).toBe(false);

    await tick(BOOTSTRAP - 1);
    expect(ping).not.toHaveBeenCalled();

    c.dispose();
  });

  it('probes once at 10s, with the 4s timeout', async () => {
    const { deps, ping } = makeDeps();
    const c = make(deps);

    await tick(BOOTSTRAP);

    expect(ping).toHaveBeenCalledTimes(1);
    expect(ping).toHaveBeenCalledWith(PING_TIMEOUT);
    expect(c.api.isDead.value).toBe(false);

    c.dispose();
  });
});

describe('serverHealthBannerController — cadence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('probes every 30s while healthy', async () => {
    const { deps, ping } = makeDeps();
    const c = make(deps);

    await tick(BOOTSTRAP);
    expect(ping).toHaveBeenCalledTimes(1);

    await tick(HEALTHY - 1);
    expect(ping).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(ping).toHaveBeenCalledTimes(2);

    await tick(HEALTHY);
    expect(ping).toHaveBeenCalledTimes(3);
    expect(c.api.isDead.value).toBe(false);

    c.dispose();
  });

  it('drops to 5s after a single failure, without raising the banner', async () => {
    const { deps, ping, setAlive } = makeDeps();
    setAlive(false);
    const c = make(deps);

    await tick(BOOTSTRAP);
    expect(ping).toHaveBeenCalledTimes(1);
    expect(c.api.isDead.value).toBe(false);

    await tick(UNHEALTHY - 1);
    expect(ping).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(ping).toHaveBeenCalledTimes(2);
    expect(c.api.isDead.value).toBe(false);

    c.dispose();
  });
});

describe('serverHealthBannerController — the failure threshold', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('raises the banner on the third consecutive failure, and not before', async () => {
    const { deps, setAlive } = makeDeps();
    setAlive(false);
    const c = make(deps);

    await tick(BOOTSTRAP);
    expect(c.api.isDead.value).toBe(false);

    await tick(UNHEALTHY);
    expect(c.api.isDead.value).toBe(false);

    await tick(UNHEALTHY);
    expect(c.api.isDead.value).toBe(true);

    c.dispose();
  });

  it('a REJECTED probe counts as a failure and the chain survives it', async () => {
    // `HealthService.ping` promises never to reject, so this can only happen if that contract
    // breaks. The point is what happens then: the loop is infinite and never restarts, so an
    // escaping throw would not fail one probe, it would end health monitoring for the life of the
    // window, in silence.
    const { deps, ping } = makeDeps();
    ping.mockImplementation(async (_timeoutMs: number) => {
      throw new Error('the contract broke');
    });
    const c = make(deps);

    await tick(BOOTSTRAP);
    expect(ping).toHaveBeenCalledTimes(1);
    expect(c.api.isDead.value).toBe(false);

    // Counted, and at the 5s unhealthy cadence rather than the healthy 30s.
    await tick(UNHEALTHY);
    expect(ping).toHaveBeenCalledTimes(2);
    expect(c.api.isDead.value).toBe(false);

    await tick(UNHEALTHY);
    expect(ping).toHaveBeenCalledTimes(3);
    expect(c.api.isDead.value).toBe(true);

    // Still probing afterwards: this is the assertion that would fail if the throw escaped.
    await tick(UNHEALTHY);
    expect(ping).toHaveBeenCalledTimes(4);

    c.dispose();
  });

  it('a success clears the banner and resets the counter, so three more are needed', async () => {
    const { deps, setAlive } = makeDeps();
    setAlive(false);
    const c = make(deps);

    await tick(BOOTSTRAP);
    await tick(UNHEALTHY);
    await tick(UNHEALTHY);
    expect(c.api.isDead.value).toBe(true);

    setAlive(true);
    await tick(UNHEALTHY);
    expect(c.api.isDead.value).toBe(false);

    // The counter really is back to zero: the next failure is the *first* one
    // again, so one more probe must not re-raise the banner.
    setAlive(false);
    await tick(HEALTHY);
    expect(c.api.isDead.value).toBe(false);
    await tick(UNHEALTHY);
    expect(c.api.isDead.value).toBe(false);
    await tick(UNHEALTHY);
    expect(c.api.isDead.value).toBe(true);

    c.dispose();
  });
});

/**
 * A healthy to dead transition does not restart the loop, so it does not re-incur the fixed 10s
 * bootstrap delay (that delay exists to let the app settle at start-up). The loop runs
 * continuously.
 */
describe('serverHealthBannerController — a transition does not restart the loop', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the 5s cadence when the banner appears (hook: waited 10s)', async () => {
    const { deps, ping, setAlive } = makeDeps();
    setAlive(false);
    const c = make(deps);

    await tick(BOOTSTRAP);
    await tick(UNHEALTHY);
    await tick(UNHEALTHY);
    expect(c.api.isDead.value).toBe(true);
    expect(ping).toHaveBeenCalledTimes(3);

    await tick(UNHEALTHY);
    expect(ping).toHaveBeenCalledTimes(4);

    c.dispose();
  });

  it('returns straight to the 30s cadence when the banner clears (hook: waited 10s)', async () => {
    const { deps, ping, setAlive } = makeDeps();
    setAlive(false);
    const c = make(deps);

    await tick(BOOTSTRAP);
    await tick(UNHEALTHY);
    await tick(UNHEALTHY);
    setAlive(true);
    await tick(UNHEALTHY);
    expect(c.api.isDead.value).toBe(false);
    expect(ping).toHaveBeenCalledTimes(4);

    // Where a restarting loop would have probed again.
    await tick(BOOTSTRAP);
    expect(ping).toHaveBeenCalledTimes(4);

    await tick(HEALTHY - BOOTSTRAP);
    expect(ping).toHaveBeenCalledTimes(5);

    c.dispose();
  });
});

describe('serverHealthBannerController — dispose', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('cancels the chain before it has probed at all', async () => {
    const { deps, ping } = makeDeps();
    const c = make(deps);

    c.dispose();

    await tick(BOOTSTRAP + HEALTHY);
    expect(ping).not.toHaveBeenCalled();
  });

  it('stops a running chain', async () => {
    const { deps, ping } = makeDeps();
    const c = make(deps);

    await tick(BOOTSTRAP);
    expect(ping).toHaveBeenCalledTimes(1);

    c.dispose();

    await tick(HEALTHY * 3);
    expect(ping).toHaveBeenCalledTimes(1);
  });

  it('a probe still in flight when dispose lands never reschedules', async () => {
    const { deps, ping } = makeDeps();
    let release: ((alive: boolean) => void) | undefined;
    ping.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        })
    );
    const c = make(deps);

    await tick(BOOTSTRAP);
    expect(ping).toHaveBeenCalledTimes(1);

    // The clearTimeout in the cleanup cannot reach this probe: only the `cancelled` flag can.
    c.dispose();
    release?.(false);

    await tick(HEALTHY + UNHEALTHY);
    expect(ping).toHaveBeenCalledTimes(1);
  });

  it('construct → dispose → construct leaves exactly one loop (StrictMode)', async () => {
    // `useSession` does this on every dev mount. Two live chains would mean
    // two probes per interval for the life of the window.
    const { deps, ping } = makeDeps();
    const first = make(deps);
    first.dispose();
    const second = make(deps);

    await tick(BOOTSTRAP);
    expect(ping).toHaveBeenCalledTimes(1);

    await tick(HEALTHY);
    expect(ping).toHaveBeenCalledTimes(2);

    second.dispose();
  });
});

describe('serverHealthBannerController — Restart App', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('flags the reload before handing the webview over, in that order', () => {
    const { deps, reload } = makeDeps();
    const c = make(deps);

    // `reload()` never returns in the app, so the disabled "Restarting…" state
    // has to be set first or it is never painted.
    let seenWhileReloading: boolean | null = null;
    reload.mockImplementation(() => {
      seenWhileReloading = c.api.isReloading.value;
    });

    c.api.onReload();

    expect(c.api.isReloading.value).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(seenWhileReloading).toBe(true);

    c.dispose();
  });
});

describe('serverHealthBannerController — a cadence from the deps', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('turns dead after the three short waits it is given, not after 20s', async () => {
    const { deps, ping, setAlive } = makeDeps({ bootstrapMs: 40, unhealthyMs: 10 });
    setAlive(false);
    const c = make(deps);

    await tick(39);
    expect(ping).not.toHaveBeenCalled();
    await tick(1);
    expect(ping).toHaveBeenCalledTimes(1);
    await tick(10);
    expect(c.api.isDead.value).toBe(false);
    await tick(10);
    expect(ping).toHaveBeenCalledTimes(3);
    expect(c.api.isDead.value).toBe(true);

    c.dispose();
  });

  it('keeps the real value for a wait the deps do not name', async () => {
    const { deps, ping } = makeDeps({ bootstrapMs: 40 });
    const c = make(deps);

    await tick(40);
    expect(ping).toHaveBeenCalledTimes(1);
    await tick(HEALTHY - 1);
    expect(ping).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(ping).toHaveBeenCalledTimes(2);

    c.dispose();
  });

  it('stops probing after dispose, with the short waits too', async () => {
    const { deps, ping, setAlive } = makeDeps({ bootstrapMs: 10, unhealthyMs: 10 });
    setAlive(false);
    const c = make(deps);

    await tick(10);
    expect(ping).toHaveBeenCalledTimes(1);
    c.dispose();
    await tick(1000);
    expect(ping).toHaveBeenCalledTimes(1);
  });
});

describe('serverHealthBannerController — the shell reports a stopped service', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the stopped state at once, with no probe, and stops probing', async () => {
    const { deps, ping, stop } = makeDeps();
    const c = make(deps);
    await tick(BOOTSTRAP);
    expect(ping).toHaveBeenCalledTimes(1);

    stop();

    expect(c.api.isStopped.value).toBe(true);
    await tick(HEALTHY * 3);
    expect(ping).toHaveBeenCalledTimes(1);

    c.dispose();
  });

  it('restarts the whole app, never a reload that would find no service', async () => {
    const { deps, reload, relaunch, stop } = makeDeps();
    const c = make(deps);
    stop();

    c.api.onRestart();

    expect(c.api.isReloading.value).toBe(true);
    expect(relaunch).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();

    c.dispose();
  });

  it('lets the user try again when the restart fails', async () => {
    const { deps, relaunch, stop } = makeDeps();
    relaunch.mockRejectedValueOnce(new Error('no permission'));
    const c = make(deps);
    stop();

    c.api.onRestart();
    await tick(0);

    expect(c.api.isReloading.value).toBe(false);

    c.dispose();
  });

  it('lets go of the stop listener on dispose', () => {
    const { deps, stopListeners } = makeDeps();
    const c = make(deps);
    expect(stopListeners.size).toBe(1);

    c.dispose();

    expect(stopListeners.size).toBe(0);
  });
});
