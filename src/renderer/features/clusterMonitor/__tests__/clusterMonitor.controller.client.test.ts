/**
 * Rewritten for the olas controller: `createTestController` + one plain deps
 * object, where the hook's version needed three `vi.mock` calls (the mutations
 * barrel, `useContainerWidth`, and the whole tRPC client).
 *
 * The 32 pure-function cases moved to `clusterMonitor.helpers.client.test.ts` with their functions
 * (corollary). Of the React-wiring cases, the `hasBeenActiveRef` gate on `tab.get` moved to
 * `clusterMonitor.bridge.client.test.tsx`; the **container-width trio was dropped**, deliberately and with
 * a cost. `useContainerWidth` measures 0 under happy-dom and bails, so `isSmall` can never flip and
 * the old assertions only held because that test `vi.mock`ed the hook — the mock this migration
 * exists to delete. What survives is two shape pins in the bridge test (the breakpoint constant,
 * and that the view's ref is the one `useContainerWidth` handed out); a `toolbarRef` that measures
 * the wrong element, or a dead-band regression, has no gate. Same class as SnippetsModal's splitter
 * and LogsModal's drag-to-resize: behavior that moved to the bridge and is uncovered there.
 *
 * ## Driving the query and the poll
 *
 * Two mechanics, both the same trap:
 *
 * 1. **The first fetch is issued synchronously inside the enable-flip.** Here the
 *    flip is `c.tab.set(TAB)` — the binding effect runs on the write and the
 *    fetcher body executes to its first `await` right there — so a fixture must be
 *    in place *before* that line, never after it.
 * 2. **Later polls only happen when timers advance**, so a mid-run change needs
 *    `advanceTimersByTimeAsync`, and every cadence assertion lands on both sides of
 *    the boundary (`interval - 1` then `1`).
 *
 * Payloads are module constants: a fixture rebuilt per call defeats olas's
 * structural sharing and can ignite an effect loop that looks like a product bug
 * (the OOM trap).
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { tabGetQuery } from '@renderer/data/queries/tab';
import {
  type ClusterMonitorControllerProps,
  clusterMonitorController
} from '@renderer/features/clusterMonitor/clusterMonitor.controller';
import {
  MAX_HISTORY,
  type ServerStatus
} from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import { createAppEvents } from '@renderer/platform/events';
import { OIDC_SIGN_IN_REQUIRED_TEXT } from '@shared/oidcSignIn';
import type { ClusterMonitorTab } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const TAB: ClusterMonitorTab = {
  id: 'tab-1',
  type: 'cluster-monitor',
  title: 'Monitor',
  order: 0,
  active: true,
  connectionId: 'conn-1',
  pollIntervalMs: 5000
};

const OTHER_TAB: ClusterMonitorTab = { ...TAB, connectionId: 'conn-2' };

function makeStatus(collectedAt: string, overrides: Partial<ServerStatus> = {}): ServerStatus {
  return {
    host: 'localhost:27017',
    version: '7.0.0',
    uptime: 86400,
    localTime: collectedAt,
    process: 'mongod',
    storageEngine: 'wiredTiger',
    connections: { current: 10, available: 990, totalCreated: 100 },
    memory: { resident: 512, virtual: 2048 },
    opcounters: { insert: 1000, query: 5000, update: 2000, delete: 500, getmore: 300, command: 0 },
    network: { bytesIn: 1048576, bytesOut: 2097152, numRequests: 50000 },
    globalLock: {
      currentQueue: { total: 0, readers: 0, writers: 0 },
      activeClients: { total: 5, readers: 3, writers: 2 }
    },
    wiredTiger: {
      cacheSize: 1073741824,
      cacheUsed: 536870912,
      dirtyBytes: 1048576,
      pagesRead: 10000,
      pagesWritten: 5000,
      evictedUnmodified: 100,
      evictedModified: 50,
      readTicketsAvailable: 120,
      readTicketsTotal: 128,
      writeTicketsAvailable: 120,
      writeTicketsTotal: 128
    },
    cursors: { open: 5, noTimeout: 0, timedOut: 2 },
    documentMetrics: { returned: 100000, inserted: 1000, updated: 2000, deleted: 500 },
    queryExecutor: { scanned: 50000, scannedObjects: 30000 },
    replication: null,
    collectedAt,
    ...overrides
  };
}

const T0 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-01T00:00:02.000Z';
const T4 = '2026-01-01T00:00:04.000Z';

const STATUS_A = makeStatus(T0);
/** Two seconds later, with 100 more queries — 50/s. */
const STATUS_B = makeStatus(T2, {
  opcounters: { insert: 1000, query: 5100, update: 2000, delete: 500, getmore: 300, command: 0 }
});
const STATUS_C = makeStatus(T4, {
  opcounters: { insert: 1000, query: 5300, update: 2000, delete: 500, getmore: 300, command: 0 }
});
/** Same `collectedAt` as `STATUS_A`, different content — what the dedupe guards. */
const RESAMPLED_AT_T0 = makeStatus(T0, { uptime: 86_460 });

function makeDeps() {
  const events = createAppEvents();
  const statusCalls: Array<{ connectionId: string }> = [];
  const pollIntervalWrites: Array<{ id: string; pollIntervalMs: number }> = [];
  const tabGetCalls: Array<{ id: string }> = [];

  let respond: () => ServerStatus = () => STATUS_A;
  let writeRejects = false;
  // `tab.get` is olas; the controller subscribes it via `createQuery(ctx, tabGetQuery)`,
  // whose fetcher calls `deps.trpc.tab.get.query`. A mutable holder feeds the record the way
  // the old `c.tab.set(...)` did — see `injectTab` below.
  let tabRespond: ClusterMonitorTab | undefined;

  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };

  const deps = {
    trpc: {
      monitoring: {
        getServerStatus: {
          query: async (input: { connectionId: string }) => {
            statusCalls.push(input);
            return respond();
          }
        }
      },
      tab: {
        get: {
          query: async (input: { id: string }) => {
            tabGetCalls.push(input);
            return tabRespond;
          }
        },
        setPollInterval: {
          mutate: async (input: { id: string; pollIntervalMs: number }) => {
            pollIntervalWrites.push(input);
            if (writeRejects) throw new Error('write failed');
            return { ok: true };
          }
        }
      }
    },
    queryClient: {} as never,
    events,
    toast,
    modals: { close: vi.fn(), closeAll: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    // A real clock so vitest's fake timers drive the elapsed counter the way they
    // drive its `setInterval`; a fixed `now` would freeze it independently of them.
    now: () => Date.now()
  } as unknown as Record<string, unknown>;

  return {
    deps,
    events,
    toast,
    statusCalls,
    pollIntervalWrites,
    tabGetCalls,
    /** Read at fetch time, so a swap lands for the *next* request. */
    setResponse: (fn: () => ServerStatus) => {
      respond = fn;
    },
    failWith: (message: string) => {
      respond = () => {
        throw new Error(message);
      };
    },
    setWriteRejects: (value: boolean) => {
      writeRejects = value;
    },
    /** The `tab.get` fetcher's return — feeds the olas subscription (see `injectTab`). */
    setTab: (tab: ClusterMonitorTab | undefined) => {
      tabRespond = tab;
    }
  };
}

function build(deps: Record<string, unknown>, props: Partial<ClusterMonitorControllerProps> = {}) {
  return createTestController(clusterMonitorController, {
    deps: deps as never,
    // `initialActive: true` so the `tabGetQuery` subscription is live from construction (the
    // old tests injected the tab by writing a signal; now the record arrives via the fetcher).
    props: { tabId: 'tab-1', initialActive: true, ...props }
  });
}

/** Let an in-flight fetch resolve without advancing to the next poll. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/**
 * Sets the `tab.get` fetcher's return and
 * invalidates the olas entry so the subscription refetches and the record lands (the tab's
 * `connectionId` then drives the serverStatus query, exactly as the pushed signal did).
 */
type Harness = ReturnType<typeof makeDeps>;
async function injectTab(h: Harness, tab: ClusterMonitorTab | undefined): Promise<void> {
  h.setTab(tab);
  tabGetQuery.invalidate('tab-1');
  await settle();
}

/**
 * Hold the NEXT serverStatus fetch open so a test can observe the in-flight window (loading
 * spinner / the tab-spinner rising edge) that `injectTab`'s `settle()` would otherwise close.
 * The tab.get fetch inside `injectTab` still lands the record; only the status fetch hangs
 * until the returned `release()` resolves it. Later polls return `value` normally.
 */
function deferNextStatus(h: Harness, value: ServerStatus): () => void {
  let release = () => {};
  let used = false;
  h.setResponse(() => {
    if (used) return value;
    used = true;
    return new Promise<ServerStatus>((resolve) => {
      release = () => resolve(value);
    }) as unknown as ServerStatus;
  });
  return () => release();
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
}

beforeEach(() => {
  vi.useFakeTimers();
  setVisibility('visible');
});

afterEach(() => {
  vi.useRealTimers();
  setVisibility('visible');
});

describe('clusterMonitorController — initial state', () => {
  it('starts unpaused, on metrics, with nothing collected', () => {
    const h = makeDeps();
    const c = build(h.deps);

    expect(c.api.isPaused.value).toBe(false);
    expect(c.api.pauseLabel.value).toBe('Pause monitoring');
    expect(c.api.monitorView.value).toBe('metrics');
    expect(c.api.data.value).toBeUndefined();
    expect(c.api.history.value).toEqual([]);
    expect(c.api.rates.value).toBeNull();
    expect(c.api.healthAlerts.value).toEqual([]);
    expect(c.api.elapsed.value).toBe(0);
    expect(c.api.isError.value).toBe(false);
    expect(c.api.errorMessage.value).toBeUndefined();

    c.dispose();
  });

  it('seeds pollInterval from the first landed tab, and stays 5000 until one lands', async () => {
    // The interval is derived off the `tabGetQuery` subscription (a one-shot
    // latch), not a construction prop. A warm tab (holder set before construction) lands in
    // the settle phase and seeds before anything observes it — the no-flash behavior.
    const h = makeDeps();
    h.setTab({ ...TAB, pollIntervalMs: 10000 });
    const seeded = build(h.deps);
    await settle();
    expect(seeded.api.pollInterval.value).toBe(10000);
    seeded.dispose();

    const h2 = makeDeps(); // holder undefined — cold
    const unseeded = build(h2.deps);
    await settle();
    expect(unseeded.api.pollInterval.value).toBe(5000);
    unseeded.dispose();
  });

  it('corrects a cold-start interval once the first tab lands (bounded improvement)', async () => {
    // DELTA: a `useState(tab?.pollIntervalMs ?? 5000)` runs once and a tab landing later
    // never corrects it (a cold start stays at 5s until the tab is reopened). Deriving off
    // the subscription means the first landed tab seeds it — an
    // improvement, bounded to the cold-start case. BACKLOG-noted.
    const h = makeDeps();
    const c = build(h.deps); // cold
    expect(c.api.pollInterval.value).toBe(5000);

    await injectTab(h, { ...TAB, pollIntervalMs: 30000 });

    expect(c.api.pollInterval.value).toBe(30000);
    c.dispose();
  });

  it('never re-seeds pollInterval after the first tab has landed', async () => {
    // The other half of the latch: once seeded from the first tab, a LATER record change
    // (or the user's own selection) must not be overwritten by a re-seed.
    const h = makeDeps();
    h.setTab({ ...TAB, pollIntervalMs: 30000 });
    const c = build(h.deps);
    await settle();
    expect(c.api.pollInterval.value).toBe(30000);

    await injectTab(h, { ...TAB, pollIntervalMs: 1000 });

    expect(c.api.pollInterval.value).toBe(30000);
    c.dispose();
  });
});

describe('clusterMonitorController — the tab and the connection id', () => {
  it('has no connection id until the bridge pushes a tab, and fetches nothing', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    expect(c.api.connectionId.value).toBeUndefined();
    await advance(60_000);
    expect(h.statusCalls).toEqual([]);

    c.dispose();
  });

  it('fetches for the pushed tab as soon as it lands', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);

    // Synchronous, inside the enable-flip — no timer advance needed.
    expect(h.statusCalls).toEqual([{ connectionId: 'conn-1' }]);
    expect(c.api.connectionId.value).toBe('conn-1');
    await settle();
    expect(c.api.data.value).toBe(STATUS_A);
    expect(c.api.tab.value).toBe(TAB);

    c.dispose();
  });
});

describe('clusterMonitorController — the three loading states', () => {
  it('is not loading before a connection id exists', () => {
    // The view falls through to its blank branch here, not to the loader — the hook
    // had the same shape because react-query reports `isLoading: false` while
    // disabled.
    const h = makeDeps();
    const c = build(h.deps);

    expect(c.api.isLoading.value).toBe(false);
    c.dispose();
  });

  it('is loading during the first real fetch, and not after it', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    // Hold the first status fetch open so the loading window is observable (the tab.get
    // fetch still lands the record inside injectTab).
    const release = deferNextStatus(h, STATUS_A);
    await injectTab(h, TAB);
    expect(c.api.isLoading.value).toBe(true);

    release();
    await settle();
    expect(c.api.isLoading.value).toBe(false);
    expect(c.api.data.value).toBe(STATUS_A);

    // And a poll refetch over existing data must not flash the loader.
    h.setResponse(() => STATUS_B);
    await advance(5000);
    expect(c.api.isLoading.value).toBe(false);

    c.dispose();
  });
});

describe('clusterMonitorController — the poll', () => {
  it('polls at the tab interval, first tick a full gap after the initial fetch', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();
    expect(h.statusCalls.length).toBe(1);

    await advance(4999);
    expect(h.statusCalls.length).toBe(1);
    await advance(1);
    expect(h.statusCalls.length).toBe(2);
    await advance(5000);
    expect(h.statusCalls.length).toBe(3);

    c.dispose();
  });

  it('re-arms at the new gap when the interval changes', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();
    await advance(2000);

    c.api.handlePollIntervalChange(1000);

    expect(c.api.pollInterval.value).toBe(1000);
    await advance(999);
    expect(h.statusCalls.length).toBe(1);
    await advance(1);
    expect(h.statusCalls.length).toBe(2);

    c.dispose();
  });

  it('stops while paused and resumes on unpause', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();

    c.api.togglePause();
    await advance(60_000);
    // Nothing but the initial fetch.
    expect(h.statusCalls.length).toBe(1);

    c.api.togglePause();
    await settle();
    // The resume refetch (pinned on its own below), then the cadence again.
    expect(h.statusCalls.length).toBe(2);
    await advance(5000);
    expect(h.statusCalls.length).toBe(3);

    c.dispose();
  });

  it('stops on an error and restarts after a successful manual retry', async () => {
    // The hook's `refetchInterval: (query) => query.state.error ? false : pollInterval`,
    // reproduced by folding the error into `pollLoop`'s `active`.
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();

    h.failWith('Connection refused');
    await advance(5000);
    expect(h.statusCalls.length).toBe(2);
    expect(c.api.isError.value).toBe(true);

    await advance(60_000);
    expect(h.statusCalls.length).toBe(2);

    h.setResponse(() => STATUS_B);
    c.api.refetch();
    await settle();
    expect(c.api.isError.value).toBe(false);
    expect(h.statusCalls.length).toBe(3);

    await advance(4999);
    expect(h.statusCalls.length).toBe(3);
    await advance(1);
    expect(h.statusCalls.length).toBe(4);

    c.dispose();
  });

  it('a missing OIDC sign-in stops the poll once, and Sign in connects and reads again', async () => {
    const h = makeDeps();
    const connect = vi.fn(async (_input: { connectionId: string }) => ({ success: true }));
    (h.deps['trpc'] as Record<string, unknown>)['connectionTree'] = {
      connect: { mutate: connect }
    };
    const c = build(h.deps);
    await injectTab(h, TAB);
    await settle();

    h.failWith(OIDC_SIGN_IN_REQUIRED_TEXT);
    await advance(5000);
    expect(c.api.needsSignIn.value).toBe(true);
    // The poll stopped on the error: no stream of failures, and no toast of its own.
    await advance(60_000);
    expect(h.statusCalls.length).toBe(2);
    expect(h.toast.error).not.toHaveBeenCalled();

    h.setResponse(() => STATUS_B);
    await c.api.signIn();
    await settle();
    expect(connect).toHaveBeenCalledWith({ connectionId: 'conn-1' });
    expect(c.api.isError.value).toBe(false);
    expect(c.api.needsSignIn.value).toBe(false);
    expect(h.statusCalls.length).toBe(3);
    c.dispose();
  });

  it('a failed Sign in says why, and reads nothing again', async () => {
    const h = makeDeps();
    const connect = vi.fn(async () => {
      throw new Error('The sign-in was cancelled. Connect again to sign in.');
    });
    (h.deps['trpc'] as Record<string, unknown>)['connectionTree'] = {
      connect: { mutate: connect }
    };
    const c = build(h.deps);
    await injectTab(h, TAB);
    await settle();
    h.failWith(OIDC_SIGN_IN_REQUIRED_TEXT);
    await advance(5000);

    await c.api.signIn();
    await settle();
    expect(h.toast.error).toHaveBeenCalledWith('Failed to connect', {
      detail: 'The sign-in was cancelled. Connect again to sign in.',
      key: 'oidc-sign-in:conn-1'
    });
    expect(h.statusCalls.length).toBe(2);
    c.dispose();
  });

  it('does not poll while the window is hidden, and resumes when it is shown', async () => {
    // The *window*, not this tab: an inactive Monghoul tab stays mounted and keeps
    // polling, either way.
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();

    setVisibility('hidden');
    await advance(15_000);
    expect(h.statusCalls.length).toBe(1);

    setVisibility('visible');
    await advance(5000);
    expect(h.statusCalls.length).toBe(2);

    c.dispose();
  });

  it('stops polling when disposed', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();
    c.dispose();

    await advance(60_000);
    expect(h.statusCalls.length).toBe(1);
  });
});

describe('clusterMonitorController — pause freezes rather than clears', () => {
  /**
   * These three are the migration's sharpest edge. react-query's observer keeps
   * reporting the cached entry while `enabled` is false; an olas subscription
   * *detaches*, so `data` and `error` go `undefined`. Gating `enabled` on
   * `isPaused` — the obvious port — therefore blanks the metrics panel the moment
   * the user pauses, which is the opposite of what pause is for. The controller
   * gates `enabled` on the connection id only and stops the *poll* instead.
   */
  it('keeps the last sample on screen while paused', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();
    expect(c.api.data.value).toBe(STATUS_A);

    c.api.togglePause();

    expect(c.api.data.value).toBe(STATUS_A);
    expect(c.api.rates.value).not.toBeNull();
    expect(c.api.healthAlerts.value.length).toBeGreaterThan(0);

    c.dispose();
  });

  it('keeps the error panel visible while paused', async () => {
    const h = makeDeps();
    h.failWith('Connection refused');
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();
    expect(c.api.isError.value).toBe(true);

    c.api.togglePause();

    expect(c.api.isError.value).toBe(true);
    expect(c.api.errorMessage.value).toBe('Connection refused');

    c.dispose();
  });

  it('refetches immediately on resume', async () => {
    // What the hook got for free: re-enabling a `staleTime: 0` query refetches.
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();
    c.api.togglePause();
    await advance(60_000);
    expect(h.statusCalls.length).toBe(1);

    h.setResponse(() => STATUS_B);
    c.api.togglePause();

    expect(h.statusCalls.length).toBe(2);
    await settle();
    // `toEqual`, not `toBe`: olas structural-shares a new payload over the previous
    // one, so the object the subscription holds is deep-equal rather than identical.
    expect(c.api.data.value).toEqual(STATUS_B);

    c.dispose();
  });

  it('toggles isPaused and its label', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.togglePause();
    expect(c.api.isPaused.value).toBe(true);
    expect(c.api.pauseLabel.value).toBe('Resume monitoring');

    c.api.togglePause();
    expect(c.api.isPaused.value).toBe(false);
    expect(c.api.pauseLabel.value).toBe('Pause monitoring');

    c.dispose();
  });
});

describe('clusterMonitorController — query options', () => {
  it('does not retry a failed status read', async () => {
    // `retry: 0`, copied from the call site's `retry: false`. The root default is 1,
    // so without the override every failure would cost two requests and the error
    // panel would appear a round trip late.
    const h = makeDeps();
    h.failWith('nope');
    const c = build(h.deps);

    await injectTab(h, TAB);
    await advance(1000);

    expect(h.statusCalls.length).toBe(1);
    expect(c.api.isError.value).toBe(true);

    c.dispose();
  });

  it('never serves a cached snapshot when a connection is re-selected', async () => {
    // `staleTime: 0`. Re-binding to an entry that already has data refetches only
    // because it is immediately stale; at the root's 5-minute default the monitor
    // would show a frozen snapshot with no indication it was old. The connection id
    // does not change in the live app — this is the observable form of the option.
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();
    await injectTab(h, OTHER_TAB);
    await settle();
    expect(h.statusCalls.length).toBe(2);

    await injectTab(h, TAB);

    expect(h.statusCalls.length).toBe(3);
    expect(h.statusCalls[2]).toEqual({ connectionId: 'conn-1' });

    c.dispose();
  });
});

describe('clusterMonitorController — history', () => {
  it('appends each new sample', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();
    h.setResponse(() => STATUS_B);
    await advance(5000);

    expect(c.api.history.value.map((entry) => entry.data)).toEqual([STATUS_A, STATUS_B]);
    expect(c.api.history.value.map((entry) => entry.timestamp)).toEqual([
      new Date(T0).getTime(),
      new Date(T2).getTime()
    ]);

    c.dispose();
  });

  it('adds one chart point per new sample, read with the rates, and none for a repeat', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();
    expect(c.api.chartHistory.value).toHaveLength(1);
    expect(c.api.chartHistory.value[0]!.t).toBe(new Date(T0).getTime());

    // The same sample again adds nothing.
    await advance(5000);
    expect(c.api.chartHistory.value).toHaveLength(1);

    h.setResponse(() => STATUS_B);
    await advance(5000);
    const points = c.api.chartHistory.value;
    expect(points.map((p) => p.t)).toEqual([new Date(T0).getTime(), new Date(T2).getTime()]);
    // The second point reads the rates between the two samples, as the cards do.
    expect(points[1]!.values['ops.commands']).toBe(c.api.rates.value?.command);
    expect(points[1]!.values['connections.current']).toBe(STATUS_B.connections.current);

    expect(c.api.chartWindow.value).toBe(300_000);
    c.api.setChartWindow(60_000);
    expect(c.api.chartWindow.value).toBe(60_000);

    c.dispose();
  });

  it('ignores a repeat of the same collectedAt', async () => {
    // Preserved dedupe. A server that has not re-sampled yet must not add a flat
    // step to every sparkline and a zero to every rate.
    //
    // The payload has to *differ* for this to gate anything: an identical one is
    // structurally shared, so `data` keeps its identity, the computed dedupes on
    // `Object.is` and the effect never re-runs — which is a second mechanism, not
    // this one. `>= last` passes the identical-payload version of this test
    // (measured), so the sample below carries a moved `uptime` under the same
    // `collectedAt`, which is exactly the case the guard exists for.
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();

    // Identical payload: nothing re-renders, nothing is appended.
    await advance(5000);
    expect(c.api.history.value).toHaveLength(1);

    // Changed payload, same `collectedAt`: the effect runs and the guard rejects it.
    h.setResponse(() => RESAMPLED_AT_T0);
    await advance(5000);

    expect(h.statusCalls.length).toBe(3);
    expect(c.api.history.value).toHaveLength(1);
    expect(c.api.history.value[0]!.data).toBe(STATUS_A);

    c.dispose();
  });

  it('caps the ring buffer at MAX_HISTORY and keeps the newest', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();

    for (let i = 1; i <= MAX_HISTORY + 5; i++) {
      const status = makeStatus(new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString());
      h.setResponse(() => status);
      await advance(5000);
    }

    expect(c.api.history.value).toHaveLength(MAX_HISTORY);
    expect(c.api.history.value[MAX_HISTORY - 1]!.timestamp).toBe(
      Date.UTC(2026, 0, 1, 0, 0, MAX_HISTORY + 5)
    );
    // The first sample has been dropped.
    expect(c.api.history.value[0]!.timestamp).toBeGreaterThan(new Date(T0).getTime());

    c.dispose();
  });

  it('derives both spark timestamp series from history', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();
    h.setResponse(() => STATUS_B);
    await advance(5000);
    h.setResponse(() => STATUS_C);
    await advance(5000);

    expect(c.api.sparkTs.value).toEqual([
      new Date(T0).getTime(),
      new Date(T2).getTime(),
      new Date(T4).getTime()
    ]);
    // Rates exist between samples, so the series starts one late.
    expect(c.api.rateSparkTs.value).toEqual([new Date(T2).getTime(), new Date(T4).getTime()]);

    c.dispose();
  });
});

describe('clusterMonitorController — rates', () => {
  it('is null until data lands and zero until there are two samples', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    expect(c.api.rates.value).toBeNull();

    await injectTab(h, TAB);
    await settle();

    expect(c.api.rates.value?.query).toBe(0);

    c.dispose();
  });

  it('computes per-second rates from the last two samples', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();
    h.setResponse(() => STATUS_B);
    await advance(5000);

    // 100 queries over the two seconds between the samples' collectedAt.
    expect(c.api.rates.value?.query).toBe(50);
    expect(c.api.rates.value?.insert).toBe(0);

    c.dispose();
  });

  it('reports zero WiredTiger rates when the engine reports no cache', async () => {
    const withoutWt = makeStatus(T0, { wiredTiger: null, storageEngine: 'inMemory' });
    const h = makeDeps();
    h.setResponse(() => withoutWt);
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();

    expect(c.api.rates.value?.wtPagesRead).toBe(0);
    expect(c.api.rates.value?.wtPagesWritten).toBe(0);

    c.dispose();
  });
});

describe('clusterMonitorController — healthAlerts', () => {
  /** Builds a controller whose only sample is `status`. */
  async function withStatus(status: ServerStatus) {
    const h = makeDeps();
    h.setResponse(() => status);
    const c = build(h.deps);
    await injectTab(h, TAB);
    await settle();
    return c;
  }

  const wiredTigerAt = (used: number) => ({
    cacheSize: 1073741824,
    cacheUsed: used,
    dirtyBytes: 0,
    pagesRead: 0,
    pagesWritten: 0,
    evictedUnmodified: 0,
    evictedModified: 0,
    readTicketsAvailable: 128,
    readTicketsTotal: 128,
    writeTicketsAvailable: 128,
    writeTicketsTotal: 128
  });

  const CACHE_OK = makeStatus(T0, { wiredTiger: wiredTigerAt(536870912) }); // 50%
  const CACHE_WARN = makeStatus(T0, { wiredTiger: wiredTigerAt(858993459) }); // ~80%
  const CACHE_CRITICAL = makeStatus(T0, { wiredTiger: wiredTigerAt(1020054733) }); // ~95%

  it('grades cache usage ok / warn / critical', async () => {
    const ok = await withStatus(CACHE_OK);
    expect(ok.api.healthAlerts.value.find((a) => a.label === 'Cache')).toMatchObject({
      label: 'Cache',
      value: '50%',
      severity: 'ok'
    });
    ok.dispose();

    const warn = await withStatus(CACHE_WARN);
    expect(warn.api.healthAlerts.value.find((a) => a.label === 'Cache')?.severity).toBe('warn');
    warn.dispose();

    const critical = await withStatus(CACHE_CRITICAL);
    expect(critical.api.healthAlerts.value.find((a) => a.label === 'Cache')?.severity).toBe(
      'critical'
    );
    critical.dispose();
  });

  const CONN_OK = makeStatus(T0, { connections: { current: 10, available: 990, totalCreated: 1 } });
  const CONN_HOT = makeStatus(T0, {
    connections: { current: 900, available: 100, totalCreated: 1 }
  });

  it('reports connections as current/total and grades the ratio', async () => {
    const ok = await withStatus(CONN_OK);
    expect(ok.api.healthAlerts.value.find((a) => a.label === 'Connections')).toMatchObject({
      label: 'Connections',
      // `formatNumber`, the same one the Connections card uses — the strip printed raw integers
      // and read `148/51200` beside a card reading `51.1K` for the identical figure.
      value: '10/1.0K',
      severity: 'ok'
    });
    ok.dispose();

    const hot = await withStatus(CONN_HOT);
    expect(hot.api.healthAlerts.value.find((a) => a.label === 'Connections')?.severity).toBe(
      'critical'
    );
    hot.dispose();
  });

  const REPLICATED = makeStatus(T0, {
    replication: {
      setName: 'rs0',
      myState: 1,
      members: [
        {
          name: 'node1:27017',
          stateStr: 'PRIMARY',
          health: 1,
          self: true,
          uptime: 86400,
          pingMs: 0,
          lagSeconds: 0,
          optimeDate: null,
          lastHeartbeat: null
        },
        {
          name: 'node2:27017',
          stateStr: 'SECONDARY',
          health: 1,
          self: false,
          uptime: 86400,
          pingMs: 1,
          lagSeconds: 15,
          optimeDate: null,
          lastHeartbeat: null
        }
      ]
    }
  });

  it('adds a replica-lag alert only when replication is reported', async () => {
    const replicated = await withStatus(REPLICATED);
    expect(replicated.api.healthAlerts.value.find((a) => a.label === 'Max Lag')).toMatchObject({
      label: 'Max Lag',
      value: '15s',
      severity: 'warn'
    });
    replicated.dispose();

    const standalone = await withStatus(STATUS_A);
    expect(standalone.api.healthAlerts.value.find((a) => a.label === 'Max Lag')).toBeUndefined();
    standalone.dispose();
  });

  const QUEUED = makeStatus(T0, {
    globalLock: {
      currentQueue: { total: 8, readers: 5, writers: 3 },
      activeClients: { total: 5, readers: 3, writers: 2 }
    }
  });

  /**
   * The lock-queue row shows below 1 too, so the panel says the lock queue is clear rather than
   * saying nothing, as every other alert does with its three-tier ladder.
   */
  it('reports the lock queue at every level, clear included', async () => {
    const queued = await withStatus(QUEUED);
    expect(queued.api.healthAlerts.value.find((a) => a.label === 'Lock Queue')).toMatchObject({
      label: 'Lock Queue',
      value: '8',
      severity: 'critical'
    });
    queued.dispose();

    const idle = await withStatus(STATUS_A);
    expect(idle.api.healthAlerts.value.find((a) => a.label === 'Lock Queue')).toMatchObject({
      label: 'Lock Queue',
      value: '0',
      severity: 'ok'
    });
    idle.dispose();
  });

  it('warns from one queued operation up', async () => {
    const c = await withStatus(
      makeStatus(T0, {
        globalLock: {
          currentQueue: { total: 1, readers: 1, writers: 0 },
          activeClients: { total: 5, readers: 3, writers: 2 }
        }
      })
    );
    expect(c.api.healthAlerts.value.find((a) => a.label === 'Lock Queue')?.severity).toBe('warn');
    c.dispose();
  });

  it('always reports active operations', async () => {
    const c = await withStatus(STATUS_A);
    expect(c.api.healthAlerts.value.find((a) => a.label === 'Active Ops')).toMatchObject({
      label: 'Active Ops',
      value: '5',
      severity: 'ok'
    });
    c.dispose();
  });

  /** The alert had no `critical` tier at all, however high the count went. */
  it('climbs from ok through warn to critical as the clients pile up', async () => {
    const at = async (total: number) => {
      const c = await withStatus(
        makeStatus(T0, {
          globalLock: {
            currentQueue: { total: 0, readers: 0, writers: 0 },
            activeClients: { total, readers: total, writers: 0 }
          }
        })
      );
      const severity = c.api.healthAlerts.value.find((a) => a.label === 'Active Ops')?.severity;
      c.dispose();
      return severity;
    };

    expect(await at(100)).toBe('ok');
    expect(await at(101)).toBe('warn');
    expect(await at(500)).toBe('warn');
    expect(await at(501)).toBe('critical');
  });
});

describe('clusterMonitorController — the elapsed counter', () => {
  it('starts ticking a second after construction, not immediately', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await advance(999);
    expect(c.api.elapsed.value).toBe(0);
    await advance(1);
    expect(c.api.elapsed.value).toBe(1);
    await advance(2000);
    expect(c.api.elapsed.value).toBe(3);

    c.dispose();
  });

  it('freezes while paused', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await advance(3000);
    expect(c.api.elapsed.value).toBe(3);

    c.api.togglePause();
    await advance(10_000);

    expect(c.api.elapsed.value).toBe(3);
    c.dispose();
  });

  it('accumulates across pause/resume cycles', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await advance(3000);
    c.api.togglePause();
    await advance(10_000);
    c.api.togglePause();

    // Resuming does not write either — the first update is a tick away.
    expect(c.api.elapsed.value).toBe(3);
    await advance(1000);
    expect(c.api.elapsed.value).toBe(4);
    await advance(1000);
    expect(c.api.elapsed.value).toBe(5);

    c.dispose();
  });

  it('stops on dispose', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    await advance(2000);
    c.dispose();
    await advance(10_000);

    expect(c.api.elapsed.value).toBe(2);
  });

  it('survives a suspend/resume — the counter banks and continues (Phase-4-2c-2)', async () => {
    // The appController suspend driver parks an inactive-but-open monitor. Suspend tears down
    // the elapsed effect; its cleanup now BANKS the running segment (rather than only banking
    // on pause), so resume continues from where it left off instead of silently resetting to 0.
    const h = makeDeps();
    const c = build(h.deps);

    await advance(3000);
    expect(c.api.elapsed.value).toBe(3);

    c.suspend(); // interval torn down + segment (3s) banked into elapsedBase
    await advance(10_000);
    expect(c.api.elapsed.value).toBe(3); // frozen while suspended — no ticking interval

    c.resume(); // effect re-runs; first update is a tick away (banked base preserved)
    expect(c.api.elapsed.value).toBe(3);
    await advance(1000);
    expect(c.api.elapsed.value).toBe(4); // continues from 3, NOT reset to 0/1
    await advance(1000);
    expect(c.api.elapsed.value).toBe(5);

    c.dispose();
  });
});

describe('clusterMonitorController — the poll-interval write', () => {
  it('updates the local value and persists it', async () => {
    const h = makeDeps();
    const c = build(h.deps);
    await injectTab(h, TAB);

    c.api.handlePollIntervalChange(10000);

    expect(c.api.pollInterval.value).toBe(10000);
    expect(h.pollIntervalWrites).toEqual([{ id: 'tab-1', pollIntervalMs: 10000 }]);

    c.dispose();
  });

  it('changes the local value but writes nothing without a tab', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.handlePollIntervalChange(2000);

    expect(c.api.pollInterval.value).toBe(2000);
    expect(h.pollIntervalWrites).toEqual([]);

    c.dispose();
  });

  it('says nothing when the write fails', async () => {
    // Preserved: the deleted `useSetPollInterval` wrapper had no `onError`, and
    // react-query swallowed the rejection. The `.catch(() => {})` at the call site is
    // what keeps that true now that an olas mutation rejects for real — dropping it
    // fails this file as an *unhandled rejection* rather than as an assertion
    // (measured), which is the only trace a silent write leaves.
    const h = makeDeps();
    h.setWriteRejects(true);
    const c = build(h.deps);
    await injectTab(h, TAB);

    expect(() => c.api.handlePollIntervalChange(1000)).not.toThrow();
    await settle();

    expect(h.pollIntervalWrites).toHaveLength(1);
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(h.toast.success).not.toHaveBeenCalled();
    // The user's choice stands regardless of what the row says.
    expect(c.api.pollInterval.value).toBe(1000);

    c.dispose();
  });
});

describe('clusterMonitorController — the tab spinner events', () => {
  it('emits start on the rising edge and complete on the falling one, every poll', async () => {
    const h = makeDeps();
    const started: Array<{ tabId: string }> = [];
    const completed: Array<{ tabId: string }> = [];
    h.events.queryExecuteStart.on((payload) => started.push(payload));
    h.events.queryExecuteComplete.on((payload) => completed.push(payload));

    const c = build(h.deps);
    expect(started).toEqual([]);

    // Hold the first status fetch open so the rising edge is observable before the fall.
    const release = deferNextStatus(h, STATUS_A);
    await injectTab(h, TAB);
    expect(started).toEqual([{ tabId: 'tab-1' }]);
    expect(completed).toEqual([]);

    release();
    await settle();
    expect(completed).toEqual([{ tabId: 'tab-1' }]);

    h.setResponse(() => STATUS_B);
    await advance(5000);
    expect(started).toHaveLength(2);
    expect(completed).toHaveLength(2);

    c.dispose();
  });

  it('emits complete once on dispose, so the tab never keeps spinning', () => {
    const h = makeDeps();
    const c = build(h.deps);
    const completed: Array<{ tabId: string }> = [];
    h.events.queryExecuteComplete.on((payload) => completed.push(payload));

    c.dispose();

    expect(completed).toEqual([{ tabId: 'tab-1' }]);
  });
});

describe('clusterMonitorController — the rest of the surface', () => {
  it('switches the monitor view both ways', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setMonitorView('operations');
    expect(c.api.monitorView.value).toBe('operations');
    c.api.setMonitorView('metrics');
    expect(c.api.monitorView.value).toBe('metrics');

    c.dispose();
  });

  it('exposes the error message and clears it on a successful retry', async () => {
    const h = makeDeps();
    h.failWith('Connection refused');
    const c = build(h.deps);

    await injectTab(h, TAB);
    await settle();
    expect(c.api.isError.value).toBe(true);
    expect(c.api.errorMessage.value).toBe('Connection refused');

    h.setResponse(() => STATUS_A);
    c.api.refetch();
    await settle();

    expect(c.api.isError.value).toBe(false);
    expect(c.api.errorMessage.value).toBeUndefined();
    expect(c.api.data.value).toBe(STATUS_A);

    c.dispose();
  });

  it('swallows a rejecting refetch rather than surfacing it', async () => {
    // react-query's `refetch()` never rejected; olas's does. Retry is a
    // plain `onClick`, so an escaping rejection would be an unhandled one.
    const h = makeDeps();
    h.failWith('still broken');
    const c = build(h.deps);
    await injectTab(h, TAB);
    await settle();

    expect(() => c.api.refetch()).not.toThrow();
    await settle();
    expect(h.toast.error).not.toHaveBeenCalled();

    c.dispose();
  });

  it('does not throw when Retry is pressed before a tab exists', async () => {
    // The subscription is detached, and olas rejects that with a
    // `QueryDisabledError` rather than no-opping.
    const h = makeDeps();
    const c = build(h.deps);

    expect(() => c.api.refetch()).not.toThrow();
    await settle();

    c.dispose();
  });
});

/**
 * The tab owns the Operations view.
 *
 * `SlowQueries` built its own `useSession`, so switching to Metrics disposed every
 * filter, the sort, the expansion and the history buffer. It is an `attachWhen` child now;
 * these cases pin that the predicate is still `monitorView === 'operations'` and that coming
 * back really does mint a fresh controller. The mechanism itself is in `attachWhen.client.test.ts`.
 */
describe('clusterMonitorController — the Operations child (Phase 7a)', () => {
  it('holds nothing while Metrics is showing', async () => {
    const h = makeDeps();
    const c = build(h.deps);
    await settle();

    expect(c.api.monitorView.value).toBe('metrics');
    expect(c.api.slowQueries.value).toBeNull();
    c.dispose();
  });

  it('builds it on the switch to Operations and disposes it on the way back', async () => {
    const h = makeDeps();
    const c = build(h.deps);
    await settle();

    c.api.setMonitorView('operations');
    await settle();
    const operations = c.api.slowQueries.value;
    expect(operations).not.toBeNull();

    c.api.setMonitorView('metrics');
    await settle();
    expect(c.api.slowQueries.value).toBeNull();

    // Back again: a fresh controller, so the filters and history really did reset.
    c.api.setMonitorView('operations');
    await settle();
    expect(c.api.slowQueries.value).not.toBe(operations);
    c.dispose();
  });
});
