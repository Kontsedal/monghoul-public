/**
 * The Sidebar as a persistent child of the root, suspended while hidden, and
 * `query.refreshCollection` working while the sidebar is hidden.
 *
 * Built on a real `createAppRoot` driven by a mocked `@renderer/platform/client` (the
 * `tabs.suspend.client.test.ts` harness), so the actual `appController`, `sidebarController` and tab
 * collection are exercised: `ensureSidebar`, the `sidebarVisible` suspend/resume driver, and
 * `makeRefreshCollectionHandler` (the real App-bridge dispatch handler).
 *
 * Pins:
 *  1. `ensureSidebar` constructs ONCE and persists; `root.sidebar` is null before, the same api
 *     after.
 *  2. The `getConnectionStatuses` 30s poll runs while shown, FREEZES when hidden (suspend releases
 *     the entry), and refetches on re-show.
 *  3. With the sidebar HIDDEN, the dispatch refreshes the ACTIVE TAB's collection (the indexes
 *     refresh, `describe` with `refresh`, and `calculateCollectionStats`) against a target derived
 *     from an always-active source: the shell and the active tab's warm `tab.get`.
 *  4. The sidebar's OWN fallback (`activeCollectionTreeId`, read from its `tab.get` subscription)
 *     works while SHOWN but is stale while HIDDEN, so reading the target from the suspended
 *     subscription would break pin 3.
 *
 * The command must leave the sidebar bridge, which unmounts on hide. That is covered in
 * `sidebar.bridge.client.test.tsx` and `useGlobalCommands.client.test.ts`.
 */
import type { Tab, WorkspaceShell } from '@shared/types';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { shellState, spies } = vi.hoisted(() => ({
  shellState: { current: null as unknown as WorkspaceShell },
  spies: {
    getConnectionStatuses: 0,
    refreshIndexes: [] as unknown[],
    calculateCollectionStats: [] as unknown[]
  }
}));

/** Two query tabs, on different collections (the code regex names each collection). */
const Q1_BODY = {
  id: 'q1',
  type: 'query',
  title: 'Local:shop:orders',
  order: 0,
  active: true,
  connectionId: 'c1',
  dbName: 'shop',
  code: 'db.collection("orders").find()',
  pageSize: 25
} as unknown as Tab;
const Q2_BODY = {
  id: 'q2',
  type: 'query',
  title: 'Local:shop:products',
  order: 1,
  active: false,
  connectionId: 'c1',
  dbName: 'shop',
  code: 'db.collection("products").find()',
  pageSize: 25
} as unknown as Tab;
/** A cluster-monitor tab: a tab with NO collection. */
const CM_BODY = {
  id: 'cm',
  type: 'cluster-monitor',
  title: 'Monitor',
  order: 2,
  active: false,
  connectionId: 'c1',
  pollIntervalMs: 1000
} as unknown as Tab;
const BODIES: Record<string, Tab> = { q1: Q1_BODY, q2: Q2_BODY, cm: CM_BODY };

/** The collections each refresh must target (from the code regex). */
const TARGET = { connectionId: 'c1', dbName: 'shop', collectionName: 'orders' };
const TARGET2 = { connectionId: 'c1', dbName: 'shop', collectionName: 'products' };

/** Minimal-but-complete server status so the ClusterMonitor member constructs cleanly. */
const makeStatus = () => ({
  host: 'localhost:27017',
  version: '7.0.0',
  uptime: 1,
  localTime: '2026-08-08T00:00:00.000Z',
  process: 'mongod',
  storageEngine: 'wiredTiger',
  connections: { current: 10, available: 990, totalCreated: 100 },
  memory: { resident: 512, virtual: 2048 },
  opcounters: { insert: 1, query: 1, update: 1, delete: 1, getmore: 1, command: 1 },
  network: { bytesIn: 1, bytesOut: 1, numRequests: 1 },
  globalLock: {
    currentQueue: { total: 0, readers: 0, writers: 0 },
    activeClients: { total: 0, readers: 0, writers: 0 }
  },
  wiredTiger: {
    cacheSize: 1,
    cacheUsed: 0,
    dirtyBytes: 0,
    pagesRead: 0,
    pagesWritten: 0,
    evictedUnmodified: 0,
    evictedModified: 0,
    readTicketsAvailable: 0,
    readTicketsTotal: 0,
    writeTicketsAvailable: 0,
    writeTicketsTotal: 0
  },
  cursors: { open: 0, noTimeout: 0, timedOut: 0 },
  documentMetrics: { returned: 0, inserted: 0, updated: 0, deleted: 0 },
  queryExecutor: { scanned: 0, scannedObjects: 0 },
  replication: null,
  collectedAt: '2026-08-08T00:00:00.000Z'
});

vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    workspace: {
      getShell: { query: async () => shellState.current },
      updateLayoutSizes: { mutate: async () => ({}) }
    },
    tab: {
      get: { query: async ({ id }: { id: string }) => BODIES[id] },
      setEditorMode: { mutate: async () => ({}) }
    },
    monitoring: { getServerStatus: { query: async () => makeStatus() } },
    uiState: {
      getDefaultResultView: { query: async () => null },
      // Both roots subscribe `getFeatureVisibility` + `getKeybindingOverrides`
      // via `uiReads` / `createQuery`.
      getFeatureVisibility: { query: async () => ({}) },
      getKeybindingOverrides: { query: async () => ({}) },
      // The active query tab's controller subscribes to the two
      // auto-schema globals via `createQuery`; they must settle for the same fake-timer /
      // `waitForIdle` reason as `getDbSchemas` below.
      getAutoSchemaAnalysis: { query: async () => false },
      getSchemaSampleSize: { query: async () => 50 },
      // The `uiReads` factory subscribes these two on every root at construction.
      getAutoUpdateEnabled: { query: async () => true },
      getDateDisplayFormat: { query: async () => 'iso' },
      // `TipProvider`'s pair, also subscribed via the `uiReads` factory.
      getTipsEnabled: { query: async () => true },
      getDismissedTips: { query: async () => [] },
      // The sidebar child owns the empty-state panel as a 0-or-1 collection sourced off
      // `hasConnections`, and `providerProfiles.list` resolves `[]` here, so the member IS
      // constructed and subscribes all five preference reads. The other four are mocked above; this
      // is the fifth. Without it the failed fetch's retry never advances under fake timers.
      getTelemetryEnabled: { query: async () => true },
      // The App root AND the sidebar child subscribe `uiState.get` via `createQuery`
      // (sidebar `collapsedSections` + the expansion seed; App `sidebarVisible`/width/bounds). Must
      // settle for the same fake-timer / `waitForIdle` reason as the reads above.
      get: {
        query: async () => ({
          sidebarWidth: 20,
          sidebarVisible: true,
          expandedTreeItems: [],
          collapsedSections: { favorites: false, pinned: false, connections: false }
        })
      },
      updateCollapsedSections: { mutate: async () => ({}) },
      setSidebarVisible: { mutate: async () => ({}) },
      updateSidebarWidth: { mutate: async () => ({}) }
    },
    sidebarTree: { getBySection: { query: async () => [] } },
    // The sidebar child also subscribes to `favoriteQueries.getAll` via `createQuery`.
    favoriteQueries: { getAll: { query: async () => [] } },
    // The root AND the sidebar child subscribe to `snippets.getAll` via
    // `createQuery`; it must settle for the same fake-timer / `waitForIdle` reason as above.
    snippets: { getAll: { query: async () => [] } },
    // The root subscribes to the three `themes` reads via `createQuery`; they
    // must settle for the same fake-timer / `waitForIdle` reason as above.
    themes: {
      getAll: { query: async () => [] },
      getActive: { query: async () => null },
      getActiveThemeId: { query: async () => null }
    },
    // The profile writes the sidebar builds at construction.
    providerProfiles: {
      // The root and the sidebar child subscribe `profilesQuery` at construction (a list read,
      // then a view read per row), so it must settle for the same fake-timer reason as below.
      list: { query: async () => [] },
      get: { query: async () => null },
      disconnect: { mutate: async () => {} },
      delete: { mutate: async () => ({ favoritesKept: 0, favoritesMoved: 0 }) }
    },
    // The sidebar child subscribes `listPins` and the cached rows (`listCachedResources`) via
    // `createQuery`, so both must settle for the same fake-timer / `waitForIdle` reason as the
    // reads below. A collection refresh lists its indexes through `describe` with `refresh`, which
    // the spy records.
    providerCatalog: {
      listPins: { query: async () => [] },
      listCachedResources: { query: async () => ({ items: [], nextCursor: null }) },
      describeChildren: {
        query: async () => ({ listing: { state: 'never', listedAt: null }, items: [] })
      },
      describe: {
        query: async (input: {
          connectionId: string;
          locator: { database: string; collection: string };
          refresh?: boolean;
        }) => {
          if (input.refresh) {
            spies.refreshIndexes.push({
              connectionId: input.connectionId,
              dbName: input.locator.database,
              collectionName: input.locator.collection
            });
          }
          return {};
        }
      }
    },
    connectionTree: {
      getReplicaSetStatus: { query: async () => null },
      // The active query tab's controller subscribes to `getDbSchemas` via `createQuery`. It
      // must settle: otherwise, under this pin's fake timers, a failed fetch's retry never
      // advances and `waitForIdle` hangs.
      getDbSchemas: { query: async () => [] },
      getConnectionStatuses: {
        query: async () => {
          spies.getConnectionStatuses += 1;
          return {};
        }
      },
      calculateCollectionStats: {
        mutate: async (vars: unknown) => {
          spies.calculateCollectionStats.push(vars);
          return {};
        }
      }
    }
  }
}));

import { getShellQuery, writeShell } from '@renderer/data/queries/workspace';
import { makeRefreshCollectionHandler } from '@renderer/data/refreshCollection';
import { trpcClient } from '@renderer/platform/client';
import {
  __resetServicesForTest,
  registerTipsService,
  registerToastService
} from '@renderer/platform/services';
import { createAppRoot } from '@renderer/root';
import { encodeTreeId } from '@renderer/utils/treeIds';

/** One panel with both tabs; `activeTabId` chooses which is active. */
const shell = (activeTabId: 'q1' | 'q2' = 'q1'): WorkspaceShell =>
  ({
    version: 1,
    activePanelId: 'p1',
    windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
    panels: { p1: { id: 'p1', tabIds: ['q1', 'q2'], activeTabId } },
    tabMeta: {
      q1: { type: 'query', title: 'Local:shop:orders' },
      q2: { type: 'query', title: 'Local:shop:products' }
    }
  }) as WorkspaceShell;

/** One panel, a cluster-monitor active (no collection) + a query tab behind it. */
const shellMonitor = (): WorkspaceShell =>
  ({
    version: 1,
    activePanelId: 'p1',
    windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
    panels: { p1: { id: 'p1', tabIds: ['cm', 'q1'], activeTabId: 'cm' } },
    tabMeta: {
      cm: { type: 'cluster-monitor', title: 'Monitor' },
      q1: { type: 'query', title: 'Local:shop:orders' }
    }
  }) as WorkspaceShell;

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  shellState.current = shell();
  spies.getConnectionStatuses = 0;
  spies.refreshIndexes.length = 0;
  spies.calculateCollectionStats.length = 0;
  registerToastService({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() });
  registerTipsService({ show: vi.fn() });
});

afterEach(() => {
  vi.clearAllMocks();
  __resetServicesForTest();
});

describe('sidebar child — lazy construct then persist (pin 1)', () => {
  it('root.sidebar is null until ensureSidebar; then a stable, persistent instance', async () => {
    const root = createAppRoot();
    try {
      // Never shown → not constructed (this is why an eager child in the factory is not
      // needed and would only cost every createAppRoot test the sidebar's trpc surface).
      expect(root.api.sidebar).toBeNull();

      const api1 = root.api.ensureSidebar();
      expect(root.api.sidebar).toBe(api1); // now present via the non-constructing accessor
      const api2 = root.api.ensureSidebar();
      expect(api2).toBe(api1); // idempotent — one instance, reused across mounts
    } finally {
      root.dispose();
    }
  });
});

describe('sidebar child — getConnectionStatuses poll stops when hidden (pin 2)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });
  afterEach(() => vi.useRealTimers());

  it('polls while shown, FREEZES while hidden, refetches on re-show', async () => {
    const root = createAppRoot();
    try {
      root.api.ensureSidebar(); // shown (sidebarVisible defaults true) → active
      await act(async () => {
        await root.waitForIdle();
      });

      const base = spies.getConnectionStatuses;
      expect(base).toBeGreaterThanOrEqual(1); // initial fetch on construction

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      const shown = spies.getConnectionStatuses;
      expect(shown).toBeGreaterThan(base); // polling while shown

      // Hide → the driver suspends the sidebar; its poll entry is released.
      await act(async () => {
        root.api.hide();
        await root.waitForIdle();
      });
      const frozen = spies.getConnectionStatuses;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(spies.getConnectionStatuses).toBe(frozen); // FROZEN — the poll stopped

      // Show → resume re-acquires the stale entry and refetches.
      await act(async () => {
        root.api.show();
        await root.waitForIdle();
      });
      expect(spies.getConnectionStatuses).toBeGreaterThan(frozen); // refetched on re-show
    } finally {
      root.dispose();
    }
  });
});

describe('query.refreshCollection while the sidebar is hidden (pins 3 + 4, BACKLOG #16)', () => {
  it('the always-active dispatch refreshes the active tab collection WHILE HIDDEN (pin 3)', async () => {
    const root = createAppRoot();
    try {
      root.api.ensureSidebar();
      await act(async () => {
        await root.waitForIdle();
      });

      // Hide the sidebar → the driver suspends it (poll stopped, tree effects torn down,
      // its own tab.get subscription detached) — but the controller PERSISTS.
      await act(async () => {
        root.api.hide();
        await root.waitForIdle();
      });

      // The real App-bridge dispatch handler: derives the target from the always-active
      // shell + the active tab's warm tab.get body, then services it through the
      // persistent-suspended sidebar (`refreshActiveCollection` ctx.on survives suspend,
      // and its createMutation writes still run).
      const handler = makeRefreshCollectionHandler(root.api, trpcClient);
      await act(async () => {
        await handler();
        await flush();
      });

      expect(spies.refreshIndexes).toContainEqual(TARGET); // refreshed WHILE HIDDEN
      expect(spies.calculateCollectionStats).toContainEqual(TARGET);
    } finally {
      root.dispose();
    }
  });

  it('a run from the palette refreshes the current tab’s collection, not the focused row', async () => {
    const root = createAppRoot();
    try {
      const sidebar = root.api.ensureSidebar();
      await act(async () => {
        await root.waitForIdle();
      });
      // The tree's focus is on another collection, which the chord refreshes first.
      sidebar.focusedItemId.set(encodeTreeId('collection', 'c1', 'shop', 'products'));

      await act(async () => {
        await makeRefreshCollectionHandler(root.api, trpcClient)({ tabOnly: true });
        await flush();
      });
      expect(spies.refreshIndexes).toContainEqual(TARGET);
      expect(spies.refreshIndexes).not.toContainEqual(TARGET2);

      await act(async () => {
        await makeRefreshCollectionHandler(root.api, trpcClient)();
        await flush();
      });
      expect(spies.refreshIndexes).toContainEqual(TARGET2);
    } finally {
      root.dispose();
    }
  });

  it('the dispatch tracks the CURRENT active tab via the live shell, not the sidebar frozen source (pin 4, red-verify ruling 3)', async () => {
    const root = createAppRoot();
    try {
      const sidebar = root.api.ensureSidebar();
      // Push the sidebar its active-tab id, as the bridge does while shown — q1 active.
      sidebar.workspaceData.set(shell('q1'));
      await act(async () => {
        await root.waitForIdle();
      });

      // Hide: the bridge unmounts, so the sidebar's `workspaceData` FREEZES at q1 (it can no longer
      // be pushed). The sidebar's own `tab.get` subscription is NOT nulled by suspend: it keeps
      // reading q1's still-warm entry, so its `activeCollectionTreeId` is STALE (q1), not null.
      await act(async () => {
        root.api.hide();
        await root.waitForIdle();
      });

      // The active tab CHANGES to q2 in the live shell while hidden (e.g. an MCP / other
      // path activates it). Only `app.shell` sees this; the sidebar's frozen source does not.
      await act(async () => {
        writeShell(getShellQuery, () => shell('q2'));
        await root.waitForIdle();
      });

      // The always-mounted dispatch reads the live `app.shell` → targets q2 (products), the CURRENT
      // active tab. Reading the sidebar's frozen source would have targeted q1 (orders), so the
      // assertion below breaks if the target is read from the sidebar instead of the always-active
      // source.
      await act(async () => {
        await makeRefreshCollectionHandler(root.api, trpcClient)();
        await flush();
      });
      expect(spies.refreshIndexes).toContainEqual(TARGET2); // current tab (products)
      expect(spies.refreshIndexes).not.toContainEqual(TARGET); // NOT the stale q1 (orders)
      expect(spies.calculateCollectionStats).toContainEqual(TARGET2);
    } finally {
      root.dispose();
    }
  });

  it('does NOTHING when the active tab has no collection (cluster-monitor) while hidden', async () => {
    const root = createAppRoot();
    try {
      const sidebar = root.api.ensureSidebar();
      // Stale self-target: the sidebar last saw q1 active, so a fall-through to its own
      // (stale-while-hidden) activeCollectionTreeId WOULD refresh q1/orders.
      sidebar.workspaceData.set(shell('q1'));
      // Let the initial getShell fetch settle FIRST, then override — otherwise the
      // in-flight fetch (shellState.current == q1 active) lands after writeShell and clobbers it.
      await act(async () => {
        await root.waitForIdle();
      });
      // The LIVE active tab is now a cluster-monitor — it has no collection to refresh.
      writeShell(getShellQuery, () => shellMonitor());
      await act(async () => {
        await root.waitForIdle();
      });
      await act(async () => {
        root.api.hide();
        await root.waitForIdle();
      });

      // The dispatch resolves the active tab's collection as `null` (cluster-monitor) and
      // passes an EXPLICIT null → `refreshFocusedCollection(null)` is a NO-OP.
      await act(async () => {
        await makeRefreshCollectionHandler(root.api, trpcClient)();
        await flush();
      });

      // No refresh at all. A conflated `let target = activeFallback ?? null; if (!target) …` would
      // fall through to the sidebar's STALE activeCollectionTreeId and wrongly refresh q1/orders
      // here.
      expect(spies.refreshIndexes).toHaveLength(0);
      expect(spies.calculateCollectionStats).toHaveLength(0);
    } finally {
      root.dispose();
    }
  });
});
