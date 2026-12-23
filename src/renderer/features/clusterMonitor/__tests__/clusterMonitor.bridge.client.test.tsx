/**
 * A bridge test: the real view rendered through the real bridge and the real `createAppRoot`,
 * because the seams below cannot break loudly anywhere else.
 *
 * The controller reads `tab.get` with `createQuery(ctx, tabGetQuery)`, so the record arrives
 * through the root's `deps.trpc`, the vanilla `@renderer/platform/client`, whose `tab.get.query` this file
 * mocks. `landTab(tab)` sets that mock's return and invalidates the olas entry so the subscription
 * refetches and the record lands.
 *
 * The seams pinned here:
 * - The record reaches the memoized view. Without the controller's `createQuery` read, or with the
 *   enabled gate never latching, the view's `if (!ctrl.tab) return null` never lifts.
 * - The once-shown `enabled` gate: `tab.get.query` is not called while the tab has never been
 *   active. It is called once the tab is activated, and it stays enabled after the tab is hidden
 *   again, so the subscription does not detach.
 * - The pollInterval seed is derived off the subscription: a warm tab seeds before paint (no
 *   flash), a cold start corrects when the first tab lands, and once seeded it never re-seeds on
 *   a later record change.
 * - The memo dependency array (`monitorView`, `elapsed`).
 * - Pause keeps the metrics on screen.
 */
import { tabGetQuery } from '@renderer/data/queries/tab';
import type { ClusterMonitorTab } from '@shared/types';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const stores = vi.hoisted(() => {
  return {
    /** What `@renderer/platform/client`'s `tab.get.query` returns — the olas fetcher reads it. */
    tab: { current: undefined as ClusterMonitorTab | undefined },
    /** Every `{ id }` the vanilla `tab.get.query` was called with — the enabled-gate probe. */
    tabGetCalls: [] as Array<{ id: string }>,
    status: { current: null as unknown },
    statusFails: { current: false },
    statusCalls: [] as Array<{ connectionId: string }>,
    pollWrites: [] as Array<{ id: string; pollIntervalMs: number }>,
    /**
     * The controller is owned by the root's `ctx.collection(tabs)`, so it only exists once the
     * shell carries `tab-1`. The root fetches this via `getShellQuery` (the vanilla
     * `workspace.getShell.query`). `tab-1` is seeded not initially active (`activeTabId` is a
     * sentinel, so `isTabInitiallyActive` is false), so the component's `isActive` prop stays
     * the sole enablement driver via the bridge's `setActive` push, which is what
     * the once-shown-gate cases exercise.
     */
    shell: {
      current: {
        version: 1,
        activePanelId: 'p1',
        windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
        panels: { p1: { id: 'p1', tabIds: ['tab-1'], activeTabId: '__inactive__' } },
        tabMeta: { 'tab-1': { type: 'cluster-monitor', title: 'Monitor', connectionId: 'conn-1' } }
      } as unknown
    }
  };
});

// The component reads nothing from the hooks client. A minimal stub keeps the real module (and
// its client construction) out of the test. The root's `deps.trpc` is this vanilla client. The
// olas `tabGetQuery` / `serverStatusQuery` fetchers and the `setPollInterval` mutation all go
// through here.
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    workspace: { getShell: { query: async () => stores.shell.current } },
    tab: {
      get: {
        query: async (input: { id: string }) => {
          stores.tabGetCalls.push(input);
          return stores.tab.current;
        }
      },
      setPollInterval: {
        mutate: async (input: { id: string; pollIntervalMs: number }) => {
          stores.pollWrites.push(input);
          return { ok: true };
        }
      }
    },
    monitoring: {
      getServerStatus: {
        query: async (input: { connectionId: string }) => {
          stores.statusCalls.push(input);
          if (stores.statusFails.current) throw new Error('Connection refused');
          return stores.status.current;
        }
      }
    }
  }
}));

// `clusterMonitor.view.tsx` statically imports `SlowQueries.view`, which reaches
// `MonacoViewer`. Nothing here renders it (operations view is never opened); the mock only
// keeps the editor's `virtual:` module out of the import graph.
vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: ({ value }: { value: string }) => <pre>{value}</pre>
}));

import { TOO_NARROW_FOR_CARDS } from '@renderer/features/clusterMonitor/clusterMonitor.bridge';
import { ClusterMonitor } from '@renderer/features/clusterMonitor/index';

const TAB: ClusterMonitorTab = {
  id: 'tab-1',
  type: 'cluster-monitor',
  title: 'Monitor',
  order: 0,
  active: true,
  connectionId: 'conn-1',
  pollIntervalMs: 5000
};

const STATUS = {
  host: 'db.example.test:27017',
  version: '7.0.4',
  uptime: 86400,
  localTime: '2026-01-01T00:00:00.000Z',
  process: 'mongod',
  storageEngine: 'wiredTiger',
  connections: { current: 10, available: 990, totalCreated: 100 },
  memory: { resident: 512, virtual: 2048 },
  opcounters: { insert: 1, query: 2, update: 3, delete: 4, getmore: 5, command: 6 },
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
  collectedAt: '2026-01-01T00:00:00.000Z'
};

async function renderMonitor(props: { isActive?: boolean } = {}) {
  const harness = testHarness();
  const view = render(<ClusterMonitor tabId="tab-1" isActive={props.isActive ?? true} />, {
    wrapper: harness.wrapper
  });
  // The controller is owned by the root's collection, constructed once the shell (`getShellQuery`)
  // lands; the `tab.get` and status fetches resolve after. `waitForIdle` drains all of it, so the
  // member exists and the view has attached before we observe it.
  await act(async () => {
    await harness.root.waitForIdle();
  });
  return view;
}

/** Land (or change) the record: set the fetcher's return + invalidate so the sub refetches. */
async function landTab(tab: ClusterMonitorTab | undefined) {
  stores.tab.current = tab;
  await act(async () => {
    tabGetQuery.invalidate('tab-1');
  });
}

/**
 * A segment of one of the toolbar's two `SegmentedGroup`s, by its visible word. The interval
 * group is the wide branch: `useContainerWidth` measures 0 in happy-dom and bails, so `isSmall`
 * stays false.
 *
 * It is a `radio`, not a `button`, and the assertions use `toBeChecked()`: happy-dom computes no
 * styles, so a class-based fill is invisible to it, and `toBeChecked()` reads the state out of the
 * accessibility tree, which is what a screen reader reads and what the paint is derived from.
 */
const segment = (label: string): HTMLElement => screen.getByRole('radio', { name: label });

beforeEach(() => {
  stores.tab.current = undefined;
  stores.tabGetCalls.length = 0;
  stores.statusCalls.length = 0;
  stores.pollWrites.length = 0;
  stores.status.current = STATUS;
  stores.statusFails.current = false;
});

describe('ClusterMonitor bridge — the record reaches the view (the seam)', () => {
  it('renders nothing until the tab lands, then the toolbar and the metrics', async () => {
    const { container } = await renderMonitor();

    expect(container.firstChild).toBeNull();
    expect(stores.statusCalls).toEqual([]);

    await landTab(TAB);

    expect(screen.getByLabelText('Pause monitoring')).toBeInTheDocument();
    expect(stores.statusCalls).toEqual([{ connectionId: 'conn-1' }]);
    // And the fetched sample reaches the memoized view.
    expect(screen.getByText('db.example.test:27017')).toBeInTheDocument();
    expect(screen.getByText('MongoDB 7.0.4')).toBeInTheDocument();
  });
});

describe('ClusterMonitor bridge — the once-shown enabled gate', () => {
  it('does not fetch tab.get until the tab has been shown', async () => {
    await renderMonitor({ isActive: false });
    expect(stores.tabGetCalls).toEqual([]);
  });

  it('fetches tab.get once the tab is shown, and stays enabled after it is hidden again', async () => {
    const { rerender } = await renderMonitor({ isActive: true });
    expect(stores.tabGetCalls.length).toBeGreaterThan(0);
    expect(stores.tabGetCalls[0]).toEqual({ id: 'tab-1' });

    const callsWhenShown = stores.tabGetCalls.length;
    await act(async () => {
      rerender(<ClusterMonitor tabId="tab-1" isActive={false} />);
    });
    // Still enabled (the latch never un-sets), so a later invalidate still refetches — the
    // subscription did NOT detach when the tab went inactive.
    await landTab(TAB);
    expect(stores.tabGetCalls.length).toBeGreaterThan(callsWhenShown);
  });
});

describe('ClusterMonitor bridge — the poll-interval seed and write', () => {
  it('opens on the interval the tab row carries (warm — no flash)', async () => {
    // The tab is warm before render, so the seed lands in the effect phase before the
    // toolbar is observed.
    stores.tab.current = { ...TAB, pollIntervalMs: 10000 };
    await renderMonitor();

    expect(segment('10s')).toBeChecked();
    expect(segment('5s')).not.toBeChecked();
  });

  it('corrects a cold-start interval once the first tab lands', async () => {
    // A `useState` seed would stay at 5s on a cold cache and never correct. Deriving the seed off
    // the subscription means the first tab to land (asynchronously, after a cold render) sets the
    // interval. The toolbar only appears once a tab lands, so the correction is observed as
    // the first landed tab's interval being selected, not the 5s default.
    await renderMonitor(); // cold — no toolbar yet
    await landTab({ ...TAB, pollIntervalMs: 30000 });

    expect(segment('30s')).toBeChecked();
    expect(segment('5s')).not.toBeChecked();
  });

  it('does not re-seed after the first tab has landed', async () => {
    stores.tab.current = { ...TAB, pollIntervalMs: 30000 };
    await renderMonitor();
    expect(segment('30s')).toBeChecked();

    // A later record change must not overwrite the seeded (or user-picked) interval.
    await landTab({ ...TAB, pollIntervalMs: 1000 });

    expect(segment('30s')).toBeChecked();
    expect(segment('1s')).not.toBeChecked();
  });

  it('moves the selection and persists it when an interval is clicked', async () => {
    stores.tab.current = TAB;
    await renderMonitor();

    await act(async () => {
      fireEvent.click(segment('1s'));
    });

    expect(segment('1s')).toBeChecked();
    expect(stores.pollWrites).toEqual([{ id: 'tab-1', pollIntervalMs: 1000 }]);
  });
});

describe('ClusterMonitor bridge — pause through the real button', () => {
  it('keeps the metrics on screen and swaps the label', async () => {
    // Gating the query's `enabled` on `isPaused` would blank this panel, because an olas
    // subscription detaches where a react-query observer keeps reporting the cached entry.
    stores.tab.current = TAB;
    await renderMonitor();
    expect(screen.getByText('db.example.test:27017')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByLabelText('Pause monitoring'));
    });

    expect(screen.getByLabelText('Resume monitoring')).toBeInTheDocument();
    // The status area does not repeat what the button says.
    expect(screen.queryByText('Paused')).not.toBeInTheDocument();
    expect(screen.getByText('db.example.test:27017')).toBeInTheDocument();
  });
});

describe('ClusterMonitor bridge — the memo dependency array', () => {
  /**
   * The bridge returns one object to a `memo()`-wrapped view, so a value that is not in the
   * `useMemo` deps never arrives. `monitorView` and `elapsed` have no other gate in the suite.
   */
  it('flips the view toggle when nothing else in the array is moving', async () => {
    // An errored poll is the only state that isolates `monitorView`: the chain has stopped
    // (no fetch moves `data`/`isFetching`/`history`), `elapsed`'s next tick is a real second
    // away, and `isPaused`/`pollInterval` are untouched.
    stores.statusFails.current = true;
    stores.tab.current = TAB;
    await renderMonitor();

    expect(screen.getByText('Failed to fetch server status')).toBeInTheDocument();
    expect(segment('Metrics')).toBeChecked();

    await act(async () => {
      fireEvent.click(segment('Operations'));
    });

    expect(segment('Operations')).toBeChecked();
    expect(segment('Metrics')).not.toBeChecked();
  });

  it('advances the elapsed label on its own 1s tick', async () => {
    vi.useFakeTimers();
    try {
      stores.tab.current = TAB;
      const { wrapper } = testHarness();
      render(<ClusterMonitor tabId="tab-1" isActive={true} />, { wrapper });
      // Advancing 0 flushes the shell fetch's microtask so the collection constructs the
      // member and the view attaches, then the record + elapsed effect land — all before the
      // first tick assertion below.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(screen.queryByText('3s')).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });

      expect(screen.getByText('3s')).toBeInTheDocument();
      expect(stores.statusCalls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ClusterMonitor bridge — what the view measures', () => {
  /**
   * The observer keys off a content floor, not a toolbar breakpoint: `clusterMonitor.widths.ts`
   * adds the toolbar's tiers up from the parts in the row. What the hook needs is one number, and
   * the floor is the one decision about the width alone.
   */
  it('keeps the content floor at 260', () => {
    expect(TOO_NARROW_FOR_CARDS).toBe(260);
  });

  it('attaches the ref useContainerWidth handed out to the toolbar container', async () => {
    const observed: Element[] = [];
    class SpyResizeObserver {
      observe(node: Element) {
        observed.push(node);
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', SpyResizeObserver);

    try {
      stores.tab.current = TAB;
      const { container } = await renderMonitor();
      expect(observed).toContain(container.firstChild);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
