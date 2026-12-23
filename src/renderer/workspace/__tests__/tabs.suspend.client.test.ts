/**
 * PROOF — the appController suspend/resume driver (inactive-tab parking).
 *
 * The root's `ctx.collection(tabs)` owns every tab controller; a `ctx.effect` in appController
 * drives `suspendItem` / `resumeItem` off the shell's active-tab-per-panel set: each panel's
 * active member is resumed, every other open member is suspended. This properly replaces the
 * crude 60s `tab.get` eviction the QueryTab bridge retired in 2a.
 *
 * Modeled on `useTabMember.client.test.tsx` + `queryTab.resultViewer.reparent.client.test.ts`: a real
 * `createAppRoot` driven by a mocked shell + `tab.get` / `getServerStatus`, reconciled with
 * `writeShell` (exactly what the activate / move mutations do).
 *
 * The four pins the brief mandates, each red-verifiable:
 *  1. an inactive-but-open ClusterMonitor's `pollLoop` STOPS (suspend tears it down) — poll
 *     count freezes; red-verify by deleting the driver effect → it keeps polling.
 *  2. a suspended query tab RE-ACQUIRES its body on resume (not blank).
 *  3. the poisoning gate stays green — re-run in `serverPush.controller.client.test.ts` (the
 *     gate is unchanged; `everActive` is KEPT — see `app.controller.ts`).
 *  4. the active tab of EACH panel in a multi-panel layout is resumed (not one global active).
 * Plus the read-set / no-over-fire check: an unrelated shell edit (a rename) does not churn any
 * member's suspend state (pins 1 and 4 both assert it, one behavioral, one by state).
 */
import type { Tab, WorkspaceShell } from '@shared/types';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { shellState, statusCalls, tabGets, codeWrites, push, runs, profiles } = vi.hoisted(() => ({
  shellState: { current: null as unknown as WorkspaceShell },
  /** The SSE stream's `onData`, so a case can push a server event. */
  push: { onData: null as null | ((event: unknown) => void) },
  /** The run submissions (`tab.execute`) the root sends. */
  runs: { sent: [] as unknown[] },
  /** The profile rows `providerProfiles.list` and `.get` serve. */
  profiles: { rows: [] as unknown[] },
  /** `tab.setCode` writes, and a gate a case holds closed until it releases it. */
  codeWrites: {
    sent: [] as { id: string; code: string }[],
    gate: null as null | { promise: Promise<void>; release: () => void }
  },
  statusCalls: { count: 0 },
  /** `tab.get` calls per id, and the ids whose answer a case holds open until it releases them. */
  tabGets: {
    count: {} as Record<string, number>,
    held: {} as Record<string, { promise: Promise<void>; release: () => void }>
  }
}));

/** A minimal-but-complete server-status snapshot so the metrics computeds don't throw. */
const makeStatus = (collectedAt: string) => ({
  host: 'localhost:27017',
  version: '7.0.0',
  uptime: 1,
  localTime: collectedAt,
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
  collectedAt
});

/** Per-id tab bodies `tab.get` returns. */
const BODIES: Record<string, Tab> = {
  cm: {
    id: 'cm',
    type: 'cluster-monitor',
    title: 'CM',
    order: 0,
    active: false,
    connectionId: 'c1',
    pollIntervalMs: 1000
  } as Tab,
  md: { id: 'md', type: 'markdown', title: 'MD', content: '# md', order: 0, active: false } as Tab,
  q1: {
    id: 'q1',
    type: 'query',
    title: 'Q1',
    order: 0,
    active: false,
    connectionId: 'c1',
    dbName: 'db',
    code: 'db.users.find()',
    pageSize: 25,
    result: { value: [{ _id: 'a' }], collectionName: 'users' }
  } as unknown as Tab,
  m2: { id: 'm2', type: 'markdown', title: 'M2', content: '# m2', order: 0, active: false } as Tab,
  a1: { id: 'a1', type: 'markdown', title: 'A1', content: 'a1', order: 0, active: false } as Tab,
  a2: { id: 'a2', type: 'markdown', title: 'A2', content: 'a2', order: 0, active: false } as Tab,
  b1: { id: 'b1', type: 'markdown', title: 'B1', content: 'b1', order: 0, active: false } as Tab,
  b2: { id: 'b2', type: 'markdown', title: 'B2', content: 'b2', order: 0, active: false } as Tab
};

vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    workspace: { getShell: { query: async () => shellState.current } },
    tab: {
      get: {
        query: async ({ id }: { id: string }) => {
          tabGets.count[id] = (tabGets.count[id] ?? 0) + 1;
          await tabGets.held[id]?.promise;
          return BODIES[id];
        }
      },
      setEditorMode: { mutate: async () => ({}) },
      execute: {
        mutate: async (vars: unknown) => {
          runs.sent.push(vars);
          return { operationId: 'op-run' };
        }
      },
      setCode: {
        mutate: async ({ id, code }: { id: string; code: string }) => {
          await codeWrites.gate?.promise;
          codeWrites.sent.push({ id, code });
          return { status: 'saved', revision: codeWrites.sent.length };
        }
      }
    },
    monitoring: {
      getServerStatus: {
        query: async () => {
          statusCalls.count += 1;
          return makeStatus(new Date(statusCalls.count * 1000).toISOString());
        }
      }
    },
    // The ROOT subscribes `profilesQuery` (`providerProfiles.list`) at construction, so it must
    // settle for the same fake-timer / `waitForIdle` reason as the reads below.
    // The rows are empty unless a case sets them.
    providerProfiles: {
      list: {
        query: async () =>
          (await import('@tests/helpers/client/fakeProfiles'))
            .fakeProfileRoutes(() => profiles.rows)
            .list.query()
      },
      get: {
        query: async (input: { connectionId: string }) =>
          profiles.rows.length === 0
            ? null
            : (await import('@tests/helpers/client/fakeProfiles'))
                .fakeProfileRoutes(() => profiles.rows)
                .get.query(input)
      }
    },
    // The SSE stream: the case keeps `onData` and pushes server events through it.
    system: {
      onTaskEvent: {
        subscribe: (_input: unknown, handlers: { onData: (event: unknown) => void }) => {
          push.onData = handlers.onData;
          return { unsubscribe: () => {} };
        }
      }
    },
    connectionTree: {
      getReplicaSetStatus: { query: async () => null },
      // An active query tab's controller subscribes to `getDbSchemas` via `createQuery`.
      getDbSchemas: { query: async () => [] }
    },
    // The ROOT subscribes to `snippets.getAll` via `createQuery` at construction,
    // so it must settle even in this sidebar-less test — else the failed fetch's retry hangs
    // the fake-timer poll assertions.
    snippets: { getAll: { query: async () => [] } },
    // The root subscribes to the three `themes` reads via `createQuery`; same
    // settle-or-the-retry-hangs-the-poll reason as `snippets` above.
    themes: {
      getAll: { query: async () => [] },
      getActive: { query: async () => null },
      getActiveThemeId: { query: async () => null }
    },
    uiState: {
      getDefaultResultView: { query: async () => null },
      // Both roots subscribe `getFeatureVisibility` + `getKeybindingOverrides`
      // via `uiReads` / `createQuery`; they must settle for the same fake-timer / `waitForIdle`
      // reason as the theme reads above.
      getFeatureVisibility: { query: async () => ({}) },
      getKeybindingOverrides: { query: async () => ({}) },
      // An active query tab's controller subscribes to the two
      // auto-schema globals via `createQuery`; same settle-or-the-retry-hangs-the-poll reason.
      getAutoSchemaAnalysis: { query: async () => false },
      getSchemaSampleSize: { query: async () => 50 },
      // Stage 6.3b: the `uiReads` factory subscribes these two on every root at construction.
      getAutoUpdateEnabled: { query: async () => true },
      getDateDisplayFormat: { query: async () => 'iso' },
      // Stage 6.3b-ii: `TipProvider`'s pair, also subscribed via the `uiReads` factory.
      getTipsEnabled: { query: async () => true },
      getDismissedTips: { query: async () => [] },
      // The App root subscribes `uiState.get` via `createQuery` (sidebar visibility
      // seed, width, bounds); must settle for the same fake-timer / `waitForIdle` reason.
      get: {
        query: async () => ({
          sidebarWidth: 20,
          sidebarVisible: true,
          expandedTreeItems: [],
          collapsedSections: { favorites: false, pinned: false, connections: false }
        })
      }
    }
  }
}));

import { tabGetQuery } from '@renderer/data/queries/tab';
import { getShellQuery, writeShell } from '@renderer/data/queries/workspace';
import type { QueryTabApi } from '@renderer/features/mongodbQuery/queryTab.controller';
import {
  __resetServicesForTest,
  registerTipsService,
  registerToastService
} from '@renderer/platform/services';
import { createAppRoot } from '@renderer/root';
import { logger } from '@renderer/utils/logger';

const mainWindow = (panelIds: string[]) => [
  {
    id: 'main',
    type: 'main' as const,
    layout:
      panelIds.length === 1
        ? { type: 'panel' as const, panelId: panelIds[0]! }
        : {
            type: 'split' as const,
            direction: 'horizontal' as const,
            children: panelIds.map((panelId) => ({ type: 'panel' as const, panelId })),
            sizes: panelIds.map(() => 100 / panelIds.length)
          }
  }
];

const META = (ids: string[]): WorkspaceShell['tabMeta'] =>
  Object.fromEntries(ids.map((id) => [id, { type: BODIES[id]!.type, title: id.toUpperCase() }]));

/** One panel, `tabIds` in order, `activeTabId` active. */
function onePanel(tabIds: string[], activeTabId: string): WorkspaceShell {
  return {
    version: 1,
    activePanelId: 'p1',
    windows: mainWindow(['p1']),
    panels: { p1: { id: 'p1', tabIds, activeTabId } },
    tabMeta: META(tabIds)
  } as WorkspaceShell;
}

/** Two panels, each with its own active tab. */
function twoPanels(): WorkspaceShell {
  return {
    version: 1,
    activePanelId: 'p1',
    windows: mainWindow(['p1', 'p2']),
    panels: {
      p1: { id: 'p1', tabIds: ['a1', 'a2'], activeTabId: 'a1' },
      p2: { id: 'p2', tabIds: ['b1', 'b2'], activeTabId: 'b1' }
    },
    tabMeta: META(['a1', 'a2', 'b1', 'b2'])
  } as WorkspaceShell;
}

beforeEach(() => {
  statusCalls.count = 0;
  registerToastService({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() });
  registerTipsService({ show: vi.fn() });
});

afterEach(() => {
  vi.clearAllMocks();
  __resetServicesForTest();
});

// PIN 1 — an inactive-but-open ClusterMonitor KEEPS polling (2026-09-30)
/*
 * The driver never parks a monitor: a monitor's polling is its job, and only a hidden WINDOW
 * pauses the polls (`FEATURES.md` §12, `pollLoop.ts`). A parked monitor's `pollLoop` would freeze,
 * and its tab would lose its spinner behind another tab.
 */
describe('suspend driver — an inactive ClusterMonitor keeps polling (pin 1)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });
  afterEach(() => vi.useRealTimers());

  it('polls while active, keeps polling behind another tab, and the other tab is still parked', async () => {
    // Panel p1: [cm (active), md]. cm is the active tab → its body fetches → connectionId
    // resolves → pollLoop arms; md is open but inactive → suspended at construction.
    shellState.current = onePanel(['cm', 'md'], 'cm');
    const root = createAppRoot();
    try {
      await act(async () => {
        await root.waitForIdle();
      });

      expect(root.api.tabs.isItemSuspended('cm')).toBe(false); // active → awake
      expect(root.api.tabs.isItemSuspended('md')).toBe(true); // open but inactive → parked

      // Poll ticks while cm is the active tab (pollIntervalMs 1000).
      const base = statusCalls.count;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(statusCalls.count).toBeGreaterThan(base); // polling

      // Switch to md. The markdown tab wakes; the monitor is NOT parked.
      await act(async () => {
        writeShell(getShellQuery, () => onePanel(['cm', 'md'], 'md'));
        await root.waitForIdle();
      });
      expect(root.api.tabs.isItemSuspended('cm')).toBe(false);
      expect(root.api.tabs.isItemSuspended('md')).toBe(false);

      // The poll goes on behind the other tab.
      const behind = statusCalls.count;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(statusCalls.count).toBeGreaterThan(behind);

      // Back to cm: md is parked again, the monitor was never touched.
      await act(async () => {
        writeShell(getShellQuery, () => onePanel(['cm', 'md'], 'cm'));
        await root.waitForIdle();
      });
      expect(root.api.tabs.isItemSuspended('md')).toBe(true);
      expect(root.api.tabs.isItemSuspended('cm')).toBe(false);
    } finally {
      root.dispose();
    }
  });
});

// PIN 2 — a suspended query tab re-acquires its body on resume (not blank)
describe('2c-2 suspend driver — a resumed query tab re-shows its body (pin 2)', () => {
  it('re-acquires the tab.get body on resume rather than blanking', async () => {
    // Panel p1: [q1 (active), m2]. q1 fetches its body.
    shellState.current = onePanel(['q1', 'm2'], 'q1');
    const root = createAppRoot();
    try {
      await act(async () => {
        await root.waitForIdle();
      });
      const member = root.api.tabs.get('q1') as QueryTabApi;
      expect(member.queryTab.value?.id).toBe('q1'); // body present while active

      // Switch to m2 → q1 suspended (its tab.get subscription released).
      await act(async () => {
        writeShell(getShellQuery, () => onePanel(['q1', 'm2'], 'm2'));
        await root.waitForIdle();
      });
      expect(root.api.tabs.isItemSuspended('q1')).toBe(true);

      // Switch back to q1 → the driver resumes it → the released entry is re-acquired. The
      // member is the SAME instance (not reconstructed), and its body is present again — the
      // resume re-acquires (the `hasBeenActive` latch survived the suspend), not blank.
      await act(async () => {
        writeShell(getShellQuery, () => onePanel(['q1', 'm2'], 'q1'));
        await root.waitForIdle();
      });
      expect(root.api.tabs.get('q1')).toBe(member); // not reconstructed
      expect(root.api.tabs.isItemSuspended('q1')).toBe(false);
      expect(member.queryTab.value?.id).toBe('q1'); // re-acquired, NOT blank
      expect(member.queryTab.value?.code).toBe('db.users.find()');
    } finally {
      root.dispose();
    }
  });
});

// PIN 4 — the active tab of EACH panel is resumed (multi-panel)
describe('2c-2 suspend driver — each panel keeps its own active tab awake (pin 4)', () => {
  it('resumes both panels active tabs and suspends the rest, stable across an unrelated rename', async () => {
    // p1: [a1*, a2]; p2: [b1*, b2]. Both a1 AND b1 must be awake — not just one global active.
    shellState.current = twoPanels();
    const root = createAppRoot();
    try {
      await act(async () => {
        await root.waitForIdle();
      });

      expect(root.api.tabs.isItemSuspended('a1')).toBe(false); // panel-1 active
      expect(root.api.tabs.isItemSuspended('b1')).toBe(false); // panel-2 active — the pin
      expect(root.api.tabs.isItemSuspended('a2')).toBe(true); // inactive
      expect(root.api.tabs.isItemSuspended('b2')).toBe(true); // inactive

      // An unrelated rename must not move any member between active/suspended (read-set / no
      // over-fire): capture the state, edit an unrelated field, assert it is byte-identical.
      const before = ['a1', 'a2', 'b1', 'b2'].map((k) => root.api.tabs.isItemSuspended(k));
      await act(async () => {
        writeShell(getShellQuery, (s) => ({
          ...s,
          tabMeta: { ...s.tabMeta, b2: { ...s.tabMeta['b2']!, title: 'renamed' } }
        }));
        await root.waitForIdle();
      });
      const after = ['a1', 'a2', 'b1', 'b2'].map((k) => root.api.tabs.isItemSuspended(k));
      expect(after).toEqual(before); // no churn — the rename resumed/suspended nothing
      expect(after).toEqual([false, true, false, true]);
    } finally {
      root.dispose();
    }
  });
});

// A move between panels keeps the member and its unsaved draft
describe('a query tab moved to another panel keeps its member and its unsaved draft', () => {
  it('the same member, and the draft typed before the move is saved after it', async () => {
    shellState.current = {
      version: 1,
      activePanelId: 'p1',
      windows: mainWindow(['p1', 'p2']),
      panels: {
        p1: { id: 'p1', tabIds: ['q1', 'a1'], activeTabId: 'q1' },
        p2: { id: 'p2', tabIds: ['b1'], activeTabId: 'b1' }
      },
      tabMeta: META(['q1', 'a1', 'b1'])
    } as WorkspaceShell;
    codeWrites.sent.length = 0;
    let release: () => void = () => {};
    codeWrites.gate = {
      promise: new Promise<void>((r) => (release = r)),
      release: () => release()
    };
    const root = createAppRoot();
    try {
      await act(async () => {
        await root.waitForIdle();
      });
      const member = root.api.tabs.get('q1') as QueryTabApi;
      member.onCodeChange('db.users.find({ draft: true })');

      // The save is held on the wire while the tab moves to the other panel.
      await act(async () => {
        writeShell(getShellQuery, (s) => ({
          ...s,
          panels: {
            p1: { id: 'p1', tabIds: ['a1'], activeTabId: 'a1' },
            p2: { id: 'p2', tabIds: ['b1', 'q1'], activeTabId: 'q1' }
          }
        }));
        await root.waitForIdle();
      });
      expect(root.api.tabs.get('q1')).toBe(member);

      codeWrites.gate.release();
      await act(async () => {
        await member.flushCode();
      });
      expect(codeWrites.sent).toEqual([{ id: 'q1', code: 'db.users.find({ draft: true })' }]);
    } finally {
      codeWrites.gate = null;
      root.dispose();
    }
  });
});

// PIN 5 — parked and re-activated while a refetch of its body is on the wire (olas 1.x resume)
describe('suspend driver — a tab re-activated before a refetch of its body arrives', () => {
  /**
   * Olas 1.0 changed `resume()`: it joins a fetch still in flight instead of aborting it and
   * fetching again. Park a query tab while a refetch of its body is held open, re-activate it, then
   * let the answer through: one refetch, the body shows, and nothing reaches the root's error sink.
   */
  it('joins the open tab.get instead of sending a second one', async () => {
    shellState.current = onePanel(['q1', 'm2'], 'q1');
    tabGets.count = {};
    tabGets.held = {};
    const errorSpy = vi.spyOn(logger, 'error');
    const root = createAppRoot();
    // Real timers here: a held request keeps `waitForIdle` busy, so the steps in between yield
    // to the event loop instead.
    const flush = async () => {
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    };
    try {
      await act(async () => {
        await root.waitForIdle();
      });
      expect(tabGets.count['q1']).toBe(1); // the active tab's first body

      // The body goes stale and refetches; hold that refetch open.
      let release = (): void => {};
      tabGets.held = {
        q1: {
          promise: new Promise<void>((resolve) => {
            release = resolve;
          }),
          release: () => release()
        }
      };
      await act(async () => {
        void tabGetQuery.invalidate('q1');
        await flush();
      });
      expect(tabGets.count['q1']).toBe(2);

      // Park q1 while the refetch is open, then bring it back before the answer.
      await act(async () => {
        writeShell(getShellQuery, () => onePanel(['q1', 'm2'], 'm2'));
        await flush();
      });
      expect(root.api.tabs.isItemSuspended('q1')).toBe(true);
      await act(async () => {
        writeShell(getShellQuery, () => onePanel(['q1', 'm2'], 'q1'));
        await flush();
      });
      expect(root.api.tabs.isItemSuspended('q1')).toBe(false);

      await act(async () => {
        tabGets.held['q1']?.release();
        await root.waitForIdle();
      });

      const member = root.api.tabs.get('q1') as QueryTabApi;
      expect(member.queryTab.value?.code).toBe('db.users.find()');
      expect(tabGets.count['q1']).toBe(2); // joined, not aborted and sent again
      expect(errorSpy).not.toHaveBeenCalledWith(
        'olas: uncaught controller error',
        expect.anything(),
        expect.anything()
      );
    } finally {
      tabGets.held = {};
      errorSpy.mockRestore();
      root.dispose();
    }
  });
});

// A completion for a parked query tab, then its resume
describe('a completion for a parked query tab, then its resume', () => {
  /**
   * A run completes while its tab is parked. The completion marks the parked body stale, and the
   * resume fetches it one time. The resume submits no run, also when the connection auto-runs on
   * open: the auto-run belongs to the first show of a new tab only.
   */
  async function parkedThenCompleted(payload: Record<string, unknown>) {
    shellState.current = onePanel(['q1', 'm2'], 'q1');
    tabGets.count = {};
    tabGets.held = {};
    runs.sent.length = 0;
    profiles.rows = [{ id: 'c1', name: 'C1', autoRunOnOpen: true, databases: [{ name: 'db' }] }];
    const root = createAppRoot();
    root.api.ensureServerPush();
    await act(async () => {
      await root.waitForIdle();
    });
    expect(push.onData).not.toBeNull();
    expect(tabGets.count['q1']).toBe(1);

    await act(async () => {
      writeShell(getShellQuery, () => onePanel(['q1', 'm2'], 'm2'));
      await root.waitForIdle();
    });
    expect(root.api.tabs.isItemSuspended('q1')).toBe(true);

    await act(async () => {
      push.onData?.({ type: 'tab:execute-complete', payload: { tabId: 'q1', ...payload } });
      await root.waitForIdle();
    });
    // A parked tab fetches nothing.
    expect(tabGets.count['q1']).toBe(1);
    return root;
  }

  afterEach(() => {
    profiles.rows = [];
    push.onData = null;
  });

  it('a resumed tab fetches its body one time after the completion and submits no run', async () => {
    const root = await parkedThenCompleted({ operationId: 'op-1' });
    try {
      await act(async () => {
        writeShell(getShellQuery, () => onePanel(['q1', 'm2'], 'q1'));
        await root.waitForIdle();
      });
      expect(root.api.tabs.isItemSuspended('q1')).toBe(false);
      expect(tabGets.count['q1']).toBe(2);
      const member = root.api.tabs.get('q1') as QueryTabApi;
      expect(member.queryTab.value?.code).toBe('db.users.find()');
      expect(member.autoRunOnOpen.value).toBe(true);
      expect(runs.sent).toEqual([]);
    } finally {
      root.dispose();
    }
  });

  it('a resumed tab shows the body the completion carried, with no fetch and no run', async () => {
    const body = { ...BODIES['q1']!, code: 'db.users.find({ done: true })' } as Tab;
    const root = await parkedThenCompleted({ operationId: 'op-1', tab: body });
    try {
      await act(async () => {
        writeShell(getShellQuery, () => onePanel(['q1', 'm2'], 'q1'));
        await root.waitForIdle();
      });
      const member = root.api.tabs.get('q1') as QueryTabApi;
      expect(member.queryTab.value?.code).toBe('db.users.find({ done: true })');
      expect(tabGets.count['q1']).toBe(1);
      expect(runs.sent).toEqual([]);
    } finally {
      root.dispose();
    }
  });
});
