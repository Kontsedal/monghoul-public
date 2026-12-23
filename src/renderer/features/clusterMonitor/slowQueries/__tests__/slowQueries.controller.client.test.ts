/**
 * The slow queries controller, driven through `createTestController` with one plain deps object.
 *
 * Driving the queries and the polls:
 *
 * 1. **The ops fetch is issued at construction**, synchronously inside `createQuery`'s binding
 *    effect, because `enabled` is `() => true`. A fixture must be in place *before* `build(...)`.
 * 2. **Every other query fetches on its enable-flip or its key change**: entering Profiler for
 *    `listDatabaseNames`, the auto-selected database for the other two. Each is a separate
 *    microtask hop, so call `settle()` more than once where a fetch depends on a previous result.
 * 3. **Later polls only happen when timers advance**, so a mid-run change needs
 *    `advanceTimersByTimeAsync`, and cadence assertions land on both sides of the boundary
 *    (`interval - 1`, then `1`).
 *
 * Payloads are module constants: a fixture rebuilt per call defeats olas's structural sharing and
 * can start an effect loop that looks like a product bug. The reverse holds too: two *identical*
 * payloads share structure, so `data`'s identity never moves and the history effect never re-runs.
 * Every fixture meant as a second sample differs from the first.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { mongodbMonitorAdapter } from '@renderer/features/clusterMonitor/mongodb/mongodb.monitorAdapter';
import {
  type SlowQueriesControllerProps,
  slowQueriesController
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.controller';
import {
  MAX_HISTORY,
  type Operation,
  type ProfilerEntry
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function makeOp(overrides: Partial<Operation> = {}): Operation {
  return {
    opid: 'op-1',
    type: 'query',
    namespace: 'mydb.users',
    durationSecs: 2.5,
    durationMicros: 2500000,
    planSummary: 'IXSCAN { _id: 1 }',
    commandShape: 'find({})',
    rawCommand: { find: 'users' },
    client: '192.168.1.1:54321',
    appName: 'MyApp',
    description: 'query mydb.users',
    waitingForLock: false,
    numYields: 10,
    ...overrides
  };
}

function makeEntry(overrides: Partial<ProfilerEntry> = {}): ProfilerEntry {
  return {
    ts: '2024-01-01T00:00:00Z',
    millis: 150,
    op: 'query',
    ns: 'mydb.users',
    planSummary: 'IXSCAN { _id: 1 }',
    keysExamined: 100,
    docsExamined: 50,
    nreturned: 50,
    responseLength: 2048,
    client: '192.168.1.1:54321',
    appName: 'MyApp',
    user: 'admin',
    command: { find: 'users' },
    commandShape: 'find({})',
    ...overrides
  };
}

const OPS_EMPTY = { operations: [] as Operation[] };

const OP_USERS = makeOp({ opid: '1', namespace: 'mydb.users' });
const OP_ORDERS = makeOp({ opid: '2', namespace: 'mydb.orders' });
const OP_USERS_ARCHIVE = makeOp({ opid: '3', namespace: 'mydb.users_archive' });
const OPS_THREE_NAMESPACES = { operations: [OP_USERS, OP_ORDERS, OP_USERS_ARCHIVE] };

const OPS_CLIENTS = {
  operations: [
    makeOp({ opid: '1', client: '10.0.0.1:5000' }),
    makeOp({ opid: '2', client: '10.0.0.2:5000' })
  ]
};
const OPS_APPNAMES = {
  operations: [
    makeOp({ opid: '1', appName: 'MyWebApp' }),
    makeOp({ opid: '2', appName: 'MyWorker' })
  ]
};
const OPS_TYPES = {
  operations: [makeOp({ opid: '1', type: 'query' }), makeOp({ opid: '2', type: 'update' })]
};
const OPS_MIXED_CASE = { operations: [makeOp({ opid: '1', namespace: 'MyDB.Users' })] };

const OPS_DURATIONS = {
  operations: [
    makeOp({ opid: '1', durationSecs: 1 }),
    makeOp({ opid: '2', durationSecs: 5 }),
    makeOp({ opid: '3', durationSecs: 3 })
  ]
};
const OPS_ZA = {
  operations: [
    makeOp({ opid: '1', namespace: 'z.collection' }),
    makeOp({ opid: '2', namespace: 'a.collection' })
  ]
};
const OPS_PLANS = {
  operations: [
    makeOp({ opid: '1', planSummary: 'IXSCAN' }),
    makeOp({ opid: '2', planSummary: 'COLLSCAN' })
  ]
};
const OPS_COLLSCANS = {
  operations: [
    makeOp({ opid: '1', planSummary: 'COLLSCAN' }),
    makeOp({ opid: '2', planSummary: 'IXSCAN { _id: 1 }' }),
    makeOp({ opid: '3', planSummary: 'COLLSCAN' })
  ]
};
const OPS_LOCKS = {
  operations: [
    makeOp({ opid: '1', waitingForLock: true }),
    makeOp({ opid: '2', waitingForLock: false }),
    makeOp({ opid: '3', waitingForLock: true })
  ]
};
const OPS_MAX_DURATION = {
  operations: [
    makeOp({ opid: '1', durationSecs: 2 }),
    makeOp({ opid: '2', durationSecs: 10 }),
    makeOp({ opid: '3', durationSecs: 5 })
  ]
};

/** Two slow ops, then the same pair minus one — the history "completed" transition. */
const OPS_SLOW_PAIR = {
  operations: [
    makeOp({ opid: 'slow-1', durationSecs: 3 }),
    makeOp({ opid: 'slow-2', durationSecs: 4 })
  ]
};
const OPS_SLOW_ONE = { operations: [makeOp({ opid: 'slow-1', durationSecs: 9 })] };
/** A later sample of `slow-1` that has lost its plan / shape / raw command. */
const OPS_SLOW_ONE_DEGRADED = {
  operations: [
    makeOp({
      opid: 'slow-1',
      durationSecs: 12,
      durationMicros: 12_000_000,
      planSummary: '',
      commandShape: '',
      rawCommand: null
    })
  ]
};
/**
 * Below the 1s history threshold — plus one op sitting *exactly* on it, because the
 * comparison is `>=` and nothing else in this file distinguishes that from `>`.
 */
const OPS_FAST = {
  operations: [
    makeOp({ opid: 'fast-1', durationSecs: 0.4 }),
    makeOp({ opid: 'exactly-1s', durationSecs: 1 })
  ]
};

const OPS_ONE_NEW = { operations: [makeOp({ opid: 'n1', durationSecs: 0.1 })] };
const OPS_TWO_NEW = {
  operations: [makeOp({ opid: 'n1', durationSecs: 0.1 }), makeOp({ opid: 'n2', durationSecs: 0.2 })]
};

/** 201 slow ops — one over `MAX_HISTORY`. Built once, at module scope. */
const OPS_OVER_LIMIT = {
  operations: Array.from({ length: MAX_HISTORY + 1 }, (_, i) =>
    makeOp({ opid: `bulk-${i}`, durationSecs: 2 })
  )
};

const PROFILER_THREE = {
  entries: [
    makeEntry({ ns: 'mydb.users', millis: 200, docsExamined: 10, ts: '2024-01-03T00:00:00Z' }),
    makeEntry({ ns: 'mydb.orders', millis: 300, docsExamined: 500, ts: '2024-01-01T00:00:00Z' }),
    makeEntry({ ns: 'other.logs', millis: 100, docsExamined: 100, ts: '2024-01-02T00:00:00Z' })
  ]
};
const PROFILER_EMPTY = { entries: [] as ProfilerEntry[] };

const DB_NAMES = { databases: ['admin', 'mydb'] };
const DB_NAMES_EMPTY = { databases: [] as string[] };

const STATUS_SLOW = { level: 1, slowms: 100 };
const STATUS_OFF = { level: 0, slowms: 100 };
const STATUS_ALL = { level: 2, slowms: 250 };

interface OpsInput {
  connectionId: string;
  minDurationSecs: number;
  excludeInternal: boolean;
}
interface ProfilerInput {
  connectionId: string;
  dbName: string;
  minMillis: number;
  limit: number;
}

function makeDeps() {
  const opsCalls: OpsInput[] = [];
  const profilerCalls: ProfilerInput[] = [];
  const statusCalls: Array<{ connectionId: string; dbName: string }> = [];
  const dbNamesCalls: Array<{ connectionId: string }> = [];
  const killCalls: Array<{
    connectionId: string;
    opid: string | number;
    bypassWriteProtection?: true;
  }> = [];
  const levelCalls: Array<{
    connectionId: string;
    dbName: string;
    level: number;
    bypassWriteProtection?: true;
  }> = [];
  const exportJSONCalls: Array<{
    source: unknown;
    data: unknown;
    grant: string;
    prettyPrint?: boolean;
  }> = [];
  const exportCSVCalls: Array<{ source: unknown; data: unknown; grant: string }> = [];
  const saveFileCalls: Array<[string, string]> = [];

  let opsRespond: () => { operations: Operation[] } = () => OPS_EMPTY;
  let profilerRespond: () => { entries: ProfilerEntry[] } = () => PROFILER_EMPTY;
  let statusRespond: () => { level: number; slowms: number } = () => STATUS_SLOW;
  let dbNamesRespond: () => { databases: string[] } = () => DB_NAMES;
  let killRejects: string | null = null;
  let profiles: readonly unknown[] = [];
  let levelRejects: string | null = null;
  let exportRejects: string | null = null;
  let savePath: string | null = '/tmp/profiler-data.json';
  let saveGate: Promise<void> | null = null;

  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };

  const deps = {
    trpc: {
      monitoring: {
        getCurrentOps: {
          query: async (input: OpsInput) => {
            opsCalls.push(input);
            return opsRespond();
          }
        },
        getProfilerData: {
          query: async (input: ProfilerInput) => {
            profilerCalls.push(input);
            return profilerRespond();
          }
        },
        getProfilerStatus: {
          query: async (input: { connectionId: string; dbName: string }) => {
            statusCalls.push(input);
            return statusRespond();
          }
        },
        listDatabaseNames: {
          query: async (input: { connectionId: string }) => {
            dbNamesCalls.push(input);
            return dbNamesRespond();
          }
        },
        killOp: {
          mutate: async (input: {
            connectionId: string;
            opid: string | number;
            bypassWriteProtection?: true;
          }) => {
            killCalls.push(input);
            if (killRejects) throw new Error(killRejects);
            return { success: true as const };
          }
        },
        setProfilingLevel: {
          mutate: async (input: {
            connectionId: string;
            dbName: string;
            level: number;
            bypassWriteProtection?: true;
          }) => {
            levelCalls.push(input);
            if (levelRejects) throw new Error(levelRejects);
            return { success: true as const };
          }
        }
      },
      providerProfiles: fakeProfileRoutes(() => profiles),
      export: {
        exportQueryResultToJSON: {
          mutate: async (input: {
            source: unknown;
            data: unknown;
            grant: string;
            prettyPrint?: boolean;
          }) => {
            exportJSONCalls.push(input);
            if (exportRejects) throw new Error(exportRejects);
            return { success: true as const };
          }
        },
        exportQueryResultToCSV: {
          mutate: async (input: { source: unknown; data: unknown; grant: string }) => {
            exportCSVCalls.push(input);
            if (exportRejects) throw new Error(exportRejects);
            return { success: true as const };
          }
        }
      }
    },
    dialog: {
      saveFileGrant: async (fileType: string, defaultName: string) => {
        saveFileCalls.push([fileType, defaultName]);
        // A native picker is open for as long as the user takes; `holdSaveDialog()`
        // makes that window addressable.
        if (saveGate) await saveGate;
        return savePath === null ? null : { path: savePath, grant: `grant:${savePath}` };
      }
    },
    queryClient: {} as never,
    toast,
    modals: { close: vi.fn(), closeAll: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    // A real clock so vitest's fake timers drive `seenAt` / `completedAt` the way they
    // drive the buffer's own effect.
    now: () => Date.now()
  } as unknown as Record<string, unknown>;

  return {
    deps,
    toast,
    opsCalls,
    profilerCalls,
    statusCalls,
    dbNamesCalls,
    killCalls,
    levelCalls,
    /** The profiles `adminProtection` reads, for the kill's confirmation. */
    setProfiles: (rows: readonly unknown[]) => {
      profiles = rows;
    },
    exportJSONCalls,
    exportCSVCalls,
    saveFileCalls,
    /** Read at fetch time, so a swap lands for the *next* request. */
    setOps: (value: { operations: Operation[] }) => {
      opsRespond = () => value;
    },
    failOps: (message: string) => {
      opsRespond = () => {
        throw new Error(message);
      };
    },
    setProfiler: (value: { entries: ProfilerEntry[] }) => {
      profilerRespond = () => value;
    },
    failProfiler: (error: unknown) => {
      profilerRespond = () => {
        throw error;
      };
    },
    setStatus: (value: { level: number; slowms: number }) => {
      statusRespond = () => value;
    },
    failStatus: (error: unknown) => {
      statusRespond = () => {
        throw error;
      };
    },
    setDbNames: (value: { databases: string[] }) => {
      dbNamesRespond = () => value;
    },
    setKillRejects: (message: string | null) => {
      killRejects = message;
    },
    setLevelRejects: (message: string | null) => {
      levelRejects = message;
    },
    setExportRejects: (message: string | null) => {
      exportRejects = message;
    },
    setSavePath: (path: string | null) => {
      savePath = path;
    },
    /** Keep the picker open until the returned function is called. */
    holdSaveDialog: (): (() => void) => {
      let release = () => {};
      saveGate = new Promise<void>((resolve) => {
        release = () => {
          saveGate = null;
          resolve();
        };
      });
      return release;
    }
  };
}

function build(deps: Record<string, unknown>, props: Partial<SlowQueriesControllerProps> = {}) {
  return createTestController(slowQueriesController, {
    deps: deps as never,
    props: {
      connectionId: 'conn-1',
      initialPollInterval: 3000,
      initialIsPaused: false,
      operations: mongodbMonitorAdapter.operations,
      ...props
    }
  });
}

/** Let an in-flight fetch resolve without advancing to the next poll. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/**
 * Enter Profiler the way the UI does: the mode flip enables `listDatabaseNames`, whose
 * result auto-selects a database, which is what enables the profiler data and status
 * queries. Three dependent hops, hence three settles.
 */
async function enterProfiler(c: ReturnType<typeof build>): Promise<void> {
  c.api.setViewMode('profiler');
  await settle();
  await settle();
  await settle();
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

describe('slowQueriesController — initial state', () => {
  it('starts in live mode with no filters, no expansion and nothing armed', () => {
    const h = makeDeps();
    const c = build(h.deps);

    expect(c.api.connectionId).toBe('conn-1');
    expect(c.api.viewMode.value).toBe('live');
    expect(c.api.nsFilter.value).toBe('');
    expect(c.api.minDurationSecs.value).toBe(0);
    expect(c.api.profilerMinMillis.value).toBe(0);
    expect(c.api.excludeInternal.value).toBe(true);
    expect(c.api.expandedOp.value).toBeNull();
    expect(c.api.expandedProfilerIdx.value).toBeNull();
    expect(c.api.isFiltered.value).toBe(false);
    expect(c.api.killingOpId.value).toBeNull();
    expect(c.api.opsSort.value).toEqual({ key: 'duration', dir: 'desc' });
    expect(c.api.profilerSort.value).toEqual({ key: 'duration', dir: 'desc' });
    expect(c.api.profilerDb.value).toBe('');
    expect(c.api.historySize.value).toBe(0);
    expect(c.api.exporting.value).toBe(false);

    c.dispose();
  });

  it('seeds the pushed pair from its construction props', () => {
    const h = makeDeps();
    const c = build(h.deps, { initialPollInterval: 10_000, initialIsPaused: true });

    expect(c.api.pollInterval.value).toBe(10_000);
    expect(c.api.isPaused.value).toBe(true);

    c.dispose();
  });
});

describe('slowQueriesController — the ops query', () => {
  it("fetches at construction with the hook's exact input shape", () => {
    const h = makeDeps();
    h.setOps(OPS_THREE_NAMESPACES);
    const c = build(h.deps);

    // Synchronous, inside the binding effect — no timer advance needed.
    expect(h.opsCalls).toEqual([
      { connectionId: 'conn-1', minDurationSecs: 0, excludeInternal: true }
    ]);

    c.dispose();
  });

  it('sends the duration filter in live mode and 0 everywhere else', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps);
    await settle();

    c.api.setMinDurationSecs(5);
    await settle();
    expect(h.opsCalls.at(-1)).toEqual({
      connectionId: 'conn-1',
      minDurationSecs: 5,
      excludeInternal: true
    });

    c.api.setViewMode('history');
    await settle();
    expect(h.opsCalls.at(-1)?.minDurationSecs).toBe(0);

    c.dispose();
  });

  it('re-keys on the user-ops toggle', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps);
    await settle();

    c.api.toggleExcludeInternal();
    await settle();

    expect(c.api.excludeInternal.value).toBe(false);
    expect(h.opsCalls.at(-1)).toEqual({
      connectionId: 'conn-1',
      minDurationSecs: 0,
      excludeInternal: false
    });

    c.dispose();
  });

  it('refetches a key it has already used — the `staleTime: 0` the hook passed', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps);
    await settle();

    c.api.setMinDurationSecs(5);
    await settle();
    const afterSwitch = h.opsCalls.length;

    c.api.setMinDurationSecs(0);
    await settle();

    // A cached entry exists for `minDurationSecs: 0`; with any non-zero staleTime it
    // would have been served from it.
    expect(h.opsCalls.length).toBe(afterSwitch + 1);

    c.dispose();
  });

  it('attempts a failing fetch exactly once — the `retry: false` the hook passed', async () => {
    const h = makeDeps();
    h.failOps('Connection refused');
    const c = build(h.deps);
    await advance(1000);

    expect(h.opsCalls).toHaveLength(1);
    expect(c.api.opsIsError.value).toBe(true);
    expect(c.api.opsError.value?.message).toBe('Connection refused');

    c.dispose();
  });

  it('is loading during the first fetch and not once rows are on screen', async () => {
    const h = makeDeps();
    h.setOps(OPS_THREE_NAMESPACES);
    const c = build(h.deps);

    expect(c.api.opsIsLoading.value).toBe(true);
    await settle();
    expect(c.api.opsIsLoading.value).toBe(false);
    expect(c.api.filtered.value).toHaveLength(3);

    c.dispose();
  });

  it('flags a forbidden error and leaves an ordinary one unflagged', async () => {
    const forbidden = makeDeps();
    forbidden.failOps('not authorized to view current operations');
    const a = build(forbidden.deps);
    await settle();
    expect(a.api.opsIsError.value).toBe(true);
    expect(a.api.opsIsForbidden.value).toBe(true);
    a.dispose();

    const other = makeDeps();
    other.failOps('Connection timeout');
    const b = build(other.deps);
    await settle();
    expect(b.api.opsIsError.value).toBe(true);
    expect(b.api.opsIsForbidden.value).toBe(false);
    b.dispose();
  });

  it('refetchOps() retries after an error and clears it', async () => {
    const h = makeDeps();
    h.failOps('Connection refused');
    const c = build(h.deps);
    await settle();
    expect(c.api.opsIsError.value).toBe(true);

    h.setOps(OPS_THREE_NAMESPACES);
    c.api.refetchOps();
    await settle();

    expect(c.api.opsIsError.value).toBe(false);
    expect(c.api.filtered.value).toHaveLength(3);

    c.dispose();
  });
});

describe('slowQueriesController — the ops poll', () => {
  it('polls at the pushed interval, on both sides of the boundary', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 3000 });
    await settle();
    expect(h.opsCalls).toHaveLength(1);

    await advance(2999);
    expect(h.opsCalls).toHaveLength(1);
    await advance(1);
    expect(h.opsCalls).toHaveLength(2);

    c.dispose();
  });

  it('re-arms at the new gap when the bridge pushes a different interval', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 30_000 });
    await settle();

    c.api.pollInterval.set(1000);
    await advance(999);
    expect(h.opsCalls).toHaveLength(1);
    await advance(1);
    expect(h.opsCalls).toHaveLength(2);

    c.dispose();
  });

  it('stops on an error and restarts once a manual retry succeeds', async () => {
    const h = makeDeps();
    h.failOps('boom');
    const c = build(h.deps, { initialPollInterval: 1000 });
    await settle();
    expect(h.opsCalls).toHaveLength(1);

    await advance(5000);
    expect(h.opsCalls).toHaveLength(1);

    h.setOps(OPS_EMPTY);
    c.api.refetchOps();
    await settle();
    expect(h.opsCalls).toHaveLength(2);

    await advance(1000);
    expect(h.opsCalls).toHaveLength(3);

    c.dispose();
  });

  it('stops while paused and keeps the table on screen', async () => {
    // Gating `enabled` on `isPaused` would blank `filtered` here: a detached olas subscription
    // reports nothing, so the paused table must come from a subscription that stays attached.
    const h = makeDeps();
    h.setOps(OPS_THREE_NAMESPACES);
    const c = build(h.deps, { initialPollInterval: 1000 });
    await settle();

    c.api.isPaused.set(true);
    await advance(5000);

    expect(h.opsCalls).toHaveLength(1);
    expect(c.api.filtered.value).toHaveLength(3);
    expect(c.api.opsIsLoading.value).toBe(false);

    c.dispose();
  });

  it('refetches once on resume, then resumes the cadence', async () => {
    // The subscription never detaches while paused, so the resume effect issues the refetch.
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 1000 });
    await settle();
    c.api.isPaused.set(true);
    await advance(5000);
    expect(h.opsCalls).toHaveLength(1);

    c.api.isPaused.set(false);
    await settle();
    expect(h.opsCalls).toHaveLength(2);

    await advance(1000);
    expect(h.opsCalls).toHaveLength(3);

    c.dispose();
  });

  it('does not refetch on construction when it opens paused', async () => {
    // The resume edge is seeded from the same prop the signal is, so an already-paused construction
    // is not a resume: only the one attach fetch happens.
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialIsPaused: true, initialPollInterval: 1000 });
    await advance(5000);

    expect(h.opsCalls).toHaveLength(1);

    c.dispose();
  });

  it('stops entirely while Profiler is showing', async () => {
    // The `viewMode !== 'profiler'` half of `active()`. Without it the ops list keeps polling
    // behind a view that cannot show it, doubling this tab's request rate next to the profiler's
    // own poll.
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 1000 });
    await enterProfiler(c);
    const before = h.opsCalls.length;

    await advance(10_000);

    expect(h.opsCalls.length).toBe(before);

    c.dispose();
  });

  it('keeps its rhythm but does no work while the window is hidden', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 1000 });
    await settle();

    setVisibility('hidden');
    await advance(3000);
    expect(h.opsCalls).toHaveLength(1);

    setVisibility('visible');
    await advance(1000);
    expect(h.opsCalls).toHaveLength(2);

    c.dispose();
  });

  it('stops polling at dispose', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 1000 });
    await settle();

    c.dispose();
    await advance(10_000);

    expect(h.opsCalls).toHaveLength(1);
  });
});

describe('slowQueriesController — accepted deltas from the always-enabled ops query', () => {
  it('a key change while paused fires one fetch the hook would not', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await settle();
    c.api.setMinDurationSecs(5);
    await settle();
    const before = h.opsCalls.length;

    c.api.isPaused.set(true);
    h.setOps(OPS_SLOW_PAIR);
    // live → history flips the key's `minDurationSecs` component to 0.
    c.api.setViewMode('history');
    await settle();

    expect(h.opsCalls.length).toBe(before + 1);
    expect(h.opsCalls.at(-1)?.minDurationSecs).toBe(0);
    // The result reaches the paused display too.
    expect(c.api.filtered.value.map((op) => op.opid)).toEqual(['slow-2', 'slow-1']);
    expect(c.api.historySize.value).toBe(2);

    c.dispose();
  });

  it('entering profiler with a duration filter fires one ops fetch, and its sample enters history', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await settle();
    c.api.setMinDurationSecs(5);
    await settle();
    const before = h.opsCalls.length;

    h.setOps(OPS_SLOW_PAIR);
    c.api.setViewMode('profiler');
    await settle();

    expect(h.opsCalls.length).toBe(before + 1);
    expect(h.opsCalls.at(-1)?.minDurationSecs).toBe(0);
    expect(c.api.historySize.value).toBe(2);

    c.dispose();
  });

  it('a live and history toggle re-arms the poll gap', async () => {
    // With no duration filter the toggle leaves the key as it was, so the only change is the
    // poll: `active()` reads `viewMode`, so the toggle re-runs the poll's effect and arms a new
    // full gap from the toggle.
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 1000 });
    await settle();
    const before = h.opsCalls.length;

    await advance(900);
    c.api.setViewMode('history');
    await advance(100);
    expect(h.opsCalls.length).toBe(before);

    await advance(899);
    expect(h.opsCalls.length).toBe(before);
    await advance(1);
    expect(h.opsCalls.length).toBe(before + 1);

    c.dispose();
  });

  it('opening while paused fetches once, where the hook showed nothing', async () => {
    const h = makeDeps();
    h.setOps(OPS_THREE_NAMESPACES);
    const c = build(h.deps, { initialIsPaused: true });

    expect(h.opsCalls).toHaveLength(1);
    await settle();
    expect(c.api.filtered.value).toHaveLength(3);

    c.dispose();
  });
});

describe('slowQueriesController — filtering', () => {
  async function withOps(h: ReturnType<typeof makeDeps>, ops: { operations: Operation[] }) {
    h.setOps(ops);
    const c = build(h.deps);
    await settle();
    return c;
  }

  it('filters by namespace', async () => {
    const h = makeDeps();
    const c = await withOps(h, OPS_THREE_NAMESPACES);

    c.api.setNsFilter('users');

    expect(c.api.filtered.value).toHaveLength(2);
    expect(c.api.filtered.value.map((op) => op.opid)).toEqual(expect.arrayContaining(['1', '3']));
    c.dispose();
  });

  it('filters by client', async () => {
    const h = makeDeps();
    const c = await withOps(h, OPS_CLIENTS);
    c.api.setNsFilter('10.0.0.1');
    expect(c.api.filtered.value).toHaveLength(1);
    expect(c.api.filtered.value[0]?.opid).toBe('1');
    c.dispose();
  });

  it('filters by appName', async () => {
    const h = makeDeps();
    const c = await withOps(h, OPS_APPNAMES);
    c.api.setNsFilter('webapp');
    expect(c.api.filtered.value).toHaveLength(1);
    c.dispose();
  });

  it('filters by operation type', async () => {
    const h = makeDeps();
    const c = await withOps(h, OPS_TYPES);
    c.api.setNsFilter('update');
    expect(c.api.filtered.value).toHaveLength(1);
    expect(c.api.filtered.value[0]?.opid).toBe('2');
    c.dispose();
  });

  it('filters case-insensitively', async () => {
    const h = makeDeps();
    const c = await withOps(h, OPS_MIXED_CASE);
    c.api.setNsFilter('mydb');
    expect(c.api.filtered.value).toHaveLength(1);
    c.dispose();
  });

  it('isFiltered follows the search box and the duration filter', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setNsFilter('test');
    expect(c.api.isFiltered.value).toBe(true);
    c.api.setNsFilter('');
    expect(c.api.isFiltered.value).toBe(false);
    c.api.setMinDurationSecs(1);
    expect(c.api.isFiltered.value).toBe(true);

    c.dispose();
  });

  it('handleNsClick toggles the filter on and back off', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.handleNsClick('mydb.users');
    expect(c.api.nsFilter.value).toBe('mydb.users');
    c.api.handleNsClick('mydb.users');
    expect(c.api.nsFilter.value).toBe('');

    c.dispose();
  });

  it('filters profiler entries by namespace', async () => {
    const h = makeDeps();
    h.setProfiler(PROFILER_THREE);
    const c = build(h.deps);
    await enterProfiler(c);

    c.api.setNsFilter('orders');

    expect(c.api.profilerFiltered.value).toHaveLength(1);
    expect(c.api.profilerFiltered.value[0]?.ns).toBe('mydb.orders');

    c.dispose();
  });
});

describe('slowQueriesController — sorting', () => {
  it('sorts live ops by duration descending by default', async () => {
    const h = makeDeps();
    h.setOps(OPS_DURATIONS);
    const c = build(h.deps);
    await settle();

    expect(c.api.filtered.value.map((op) => op.opid)).toEqual(['2', '3', '1']);
    c.dispose();
  });

  it('toggles direction on the same key and resets to desc on a new one', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.toggleOpsSort('duration');
    expect(c.api.opsSort.value).toEqual({ key: 'duration', dir: 'asc' });
    c.api.toggleOpsSort('namespace');
    expect(c.api.opsSort.value).toEqual({ key: 'namespace', dir: 'desc' });

    c.dispose();
  });

  it('sorts by namespace', async () => {
    const h = makeDeps();
    h.setOps(OPS_ZA);
    const c = build(h.deps);
    await settle();

    c.api.toggleOpsSort('namespace');
    expect(c.api.filtered.value[0]?.opid).toBe('1');

    c.dispose();
  });

  it('sorts by plan summary', async () => {
    const h = makeDeps();
    h.setOps(OPS_PLANS);
    const c = build(h.deps);
    await settle();

    c.api.toggleOpsSort('plan');
    expect(c.api.filtered.value[0]?.opid).toBe('1');

    c.dispose();
  });

  it('toggles the profiler sort the same way', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.toggleProfilerSort('duration');
    expect(c.api.profilerSort.value).toEqual({ key: 'duration', dir: 'asc' });
    c.api.toggleProfilerSort('scanned');
    expect(c.api.profilerSort.value).toEqual({ key: 'scanned', dir: 'desc' });

    c.dispose();
  });

  it('sorts profiler entries by millis, docsExamined and timestamp', async () => {
    const h = makeDeps();
    h.setProfiler(PROFILER_THREE);
    const c = build(h.deps);
    await enterProfiler(c);

    expect(c.api.profilerFiltered.value.map((e) => e.millis)).toEqual([300, 200, 100]);

    c.api.toggleProfilerSort('scanned');
    expect(c.api.profilerFiltered.value.map((e) => e.docsExamined)).toEqual([500, 100, 10]);

    c.api.toggleProfilerSort('time');
    expect(c.api.profilerFiltered.value.map((e) => e.ts)).toEqual([
      '2024-01-03T00:00:00Z',
      '2024-01-02T00:00:00Z',
      '2024-01-01T00:00:00Z'
    ]);

    c.api.toggleProfilerSort('namespace');
    expect(c.api.profilerFiltered.value.map((e) => e.ns)).toEqual([
      'other.logs',
      'mydb.users',
      'mydb.orders'
    ]);

    c.dispose();
  });
});

describe('slowQueriesController — stats', () => {
  it('counts totals, COLLSCANs, lock waits and the longest duration', async () => {
    const h = makeDeps();
    h.setOps(OPS_COLLSCANS);
    const withScans = build(h.deps);
    await settle();
    expect(withScans.api.stats.value.total).toBe(3);
    expect(withScans.api.stats.value.collScanCount).toBe(2);
    withScans.dispose();

    const locks = makeDeps();
    locks.setOps(OPS_LOCKS);
    const withLocks = build(locks.deps);
    await settle();
    expect(withLocks.api.stats.value.lockWaitCount).toBe(2);
    withLocks.dispose();

    const durations = makeDeps();
    durations.setOps(OPS_MAX_DURATION);
    const withDurations = build(durations.deps);
    await settle();
    expect(withDurations.api.stats.value.maxDuration).toBe(10);
    expect(withDurations.api.maxDuration.value).toBe(10);
    withDurations.dispose();
  });

  it('reports zero for an empty list', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps);
    await settle();

    expect(c.api.stats.value).toEqual({
      total: 0,
      collScanCount: 0,
      lockWaitCount: 0,
      maxDuration: 0
    });
    expect(c.api.maxDuration.value).toBe(0);

    c.dispose();
  });

  it('preserved quirk: live mode counts the unfiltered list, history mode the filtered one', async () => {
    const h = makeDeps();
    h.setOps(OPS_THREE_NAMESPACES);
    const c = build(h.deps);
    await settle();

    c.api.setNsFilter('orders');
    expect(c.api.filtered.value).toHaveLength(1);
    // Live: the summary bar ignores the search box.
    expect(c.api.stats.value.total).toBe(3);

    // History: it does not. (All three ops are ≥1s, so all three are in the buffer.)
    c.api.setViewMode('history');
    expect(c.api.stats.value.total).toBe(1);

    c.dispose();
  });
});

describe('slowQueriesController — the history buffer', () => {
  it('records ops at or over the 1s threshold and ignores faster ones', async () => {
    const h = makeDeps();
    h.setOps(OPS_FAST);
    const c = build(h.deps);
    await settle();

    // `>=`, not `>`: the op sitting exactly on the threshold is recorded, the 0.4s one
    // is not.
    expect(c.api.historySize.value).toBe(1);
    c.api.setViewMode('history');
    expect(c.api.filtered.value.map((op) => op.opid)).toEqual(['exactly-1s']);
    c.api.setViewMode('live');

    h.setOps(OPS_SLOW_PAIR);
    await advance(3000);
    expect(c.api.historySize.value).toBe(3);

    c.dispose();
  });

  it('marks an op completed once it leaves the live list, and keeps it', async () => {
    const h = makeDeps();
    h.setOps(OPS_SLOW_PAIR);
    const c = build(h.deps, { initialPollInterval: 1000 });
    await settle();

    h.setOps(OPS_SLOW_ONE);
    await advance(1000);

    c.api.setViewMode('history');
    const entries = c.api.filtered.value;
    expect(entries).toHaveLength(2);
    const gone = entries.find((op) => op.opid === 'slow-2');
    const still = entries.find((op) => op.opid === 'slow-1');
    expect((gone as { completedAt: number | null }).completedAt).toBeGreaterThan(0);
    expect((still as { completedAt: number | null }).completedAt).toBeNull();

    c.dispose();
  });

  it('completes a run whose row stays but stopped, and records the next apart', async () => {
    const h = makeDeps();
    h.setOps({ operations: [makeOp({ opid: 'c1', durationSecs: 30 })] });
    const c = build(h.deps, { initialPollInterval: 1000 });
    await settle();
    // The client stopped waiting: its row stays, with no wait.
    h.setOps({ operations: [makeOp({ opid: 'c1', durationSecs: 0 })] });
    await advance(1000);
    // A new wait of the same client.
    h.setOps({ operations: [makeOp({ opid: 'c1', durationSecs: 5 })] });
    await advance(1000);

    c.api.setViewMode('history');
    const entries = c.api.filtered.value as Array<{
      durationSecs: number;
      completedAt: number | null;
    }>;
    expect(entries).toHaveLength(2);
    expect(entries.map((e) => [e.durationSecs, e.completedAt === null]).sort()).toEqual([
      [30, false],
      [5, true]
    ]);
    c.dispose();
  });

  it('updates a running op in place and keeps its last known plan and command', async () => {
    const h = makeDeps();
    h.setOps(OPS_SLOW_ONE);
    const c = build(h.deps, { initialPollInterval: 1000 });
    await settle();

    h.setOps(OPS_SLOW_ONE_DEGRADED);
    await advance(1000);

    c.api.setViewMode('history');
    const entry = c.api.filtered.value[0] as unknown as Operation & { seenAt: number };
    expect(entry.durationSecs).toBe(12);
    expect(entry.durationMicros).toBe(12_000_000);
    // The `||` fallbacks: a sample that lost these must not erase what was recorded.
    expect(entry.planSummary).toBe('IXSCAN { _id: 1 }');
    expect(entry.commandShape).toBe('find({})');
    expect(entry.rawCommand).toEqual({ find: 'users' });

    c.dispose();
  });

  it(`trims to ${MAX_HISTORY}, oldest first`, async () => {
    const h = makeDeps();
    h.setOps(OPS_SLOW_PAIR);
    const c = build(h.deps, { initialPollInterval: 1000 });
    await settle();
    expect(c.api.historySize.value).toBe(2);

    h.setOps(OPS_OVER_LIMIT);
    await advance(1000);

    expect(c.api.historySize.value).toBe(MAX_HISTORY);
    c.api.setViewMode('history');
    const ids = c.api.filtered.value.map((op) => String(op.opid));
    // The two oldest entries are the ones that went.
    expect(ids).not.toContain('slow-1');
    expect(ids).not.toContain('slow-2');

    c.dispose();
  });

  it('survives a live→history switch without re-recording, and resets on dispose', async () => {
    const h = makeDeps();
    h.setOps(OPS_SLOW_PAIR);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await settle();
    expect(c.api.historySize.value).toBe(2);

    c.api.setViewMode('history');
    await settle();
    expect(c.api.historySize.value).toBe(2);
    c.dispose();

    // A fresh mount is a fresh buffer — switching to Metrics unmounts this feature.
    const again = build(h.deps);
    expect(again.api.historySize.value).toBe(0);
    again.dispose();
  });
});

describe('slowQueriesController — the new-op highlight', () => {
  it('highlights ids that were not in the previous sample, and clears after 2s', async () => {
    const h = makeDeps();
    h.setOps(OPS_ONE_NEW);
    const c = build(h.deps, { initialPollInterval: 5000 });
    await settle();

    expect([...c.api.newOpIds.value]).toEqual(['n1']);

    await advance(2000);
    expect(c.api.newOpIds.value.size).toBe(0);

    c.dispose();
  });

  it("preserved quirk: an older batch's timer cuts a newer batch's highlight short", async () => {
    // The previous timer is never cleared, so the t0 timer fires 2s after t0 and clears the batch
    // that arrived at t1 after only (2000 - t1) ms of highlight.
    const h = makeDeps();
    h.setOps(OPS_ONE_NEW);
    const c = build(h.deps, { initialPollInterval: 1000 });
    await settle();
    expect([...c.api.newOpIds.value]).toEqual(['n1']);

    h.setOps(OPS_TWO_NEW);
    await advance(1000); // t = 1000: the second batch highlights `n2`
    expect([...c.api.newOpIds.value]).toEqual(['n2']);

    await advance(1000); // t = 2000: the FIRST batch's timer fires
    expect(c.api.newOpIds.value.size).toBe(0);

    c.dispose();
  });
});

describe('slowQueriesController — killing an operation', () => {
  it('arms on the first click and does not write', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.handleKillClick('op-123', 'db.users');

    expect(c.api.killingOpId.value).toBe('op-123');
    expect(h.killCalls).toEqual([]);
    c.dispose();
  });

  it('confirms on the second click: disarms, writes, and toasts immediately', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps);
    await settle();

    c.api.handleKillClick('op-123', 'db.users');
    c.api.handleKillClick('op-123', 'db.users');

    expect(c.api.killingOpId.value).toBeNull();
    expect(h.killCalls).toEqual([{ connectionId: 'conn-1', opid: 'op-123' }]);
    expect(h.toast.success).toHaveBeenCalledWith('Kill signal sent');

    c.dispose();
  });

  it('disarms itself after 3 seconds', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.handleKillClick('op-123', 'db.users');
    expect(c.api.killingOpId.value).toBe('op-123');
    vi.advanceTimersByTime(3000);
    expect(c.api.killingOpId.value).toBeNull();

    c.dispose();
  });

  it('moves the armed target to another op without writing', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.handleKillClick('op-1', 'db.users');
    c.api.handleKillClick('op-2', 'db.users');

    expect(c.api.killingOpId.value).toBe('op-2');
    expect(h.killCalls).toEqual([]);
    c.dispose();
  });

  it('re-arming restarts the 3s window rather than inheriting the old timer', () => {
    /**
     * Gates the **arm** branch's `clearTimeout`. The **confirm** branch's identical line is
     * redundant: every path out of the confirm state either arms again, and the arm branch clears
     * the stale timer itself, or lets that timer fire against an already-null `killingOpId`. It
     * stays as defence, and the controller says so.
     */
    const h = makeDeps();
    const c = build(h.deps);

    c.api.handleKillClick('op-1', 'db.users');
    vi.advanceTimersByTime(2000);
    c.api.handleKillClick('op-2', 'db.users');
    vi.advanceTimersByTime(1500);

    // The first timer would have fired at 3000 and disarmed `op-2` early.
    expect(c.api.killingOpId.value).toBe('op-2');
    vi.advanceTimersByTime(1500);
    expect(c.api.killingOpId.value).toBeNull();

    c.dispose();
  });

  it('toasts the killed opid and refetches the ops list on success', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps);
    await settle();
    const before = h.opsCalls.length;

    c.api.handleKillClick('op-99', 'db.users');
    c.api.handleKillClick('op-99', 'db.users');
    await settle();

    expect(h.toast.success).toHaveBeenCalledWith('Killed operation op-99');
    expect(h.opsCalls.length).toBe(before + 1);

    c.dispose();
  });

  it('toasts the prefixed server message on failure', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setKillRejects('Permission denied');
    const c = build(h.deps);
    await settle();

    c.api.handleKillClick('op-99', 'db.users');
    c.api.handleKillClick('op-99', 'db.users');
    await settle();

    expect(h.toast.error).toHaveBeenCalledWith('Failed to kill operation', {
      detail: 'Permission denied'
    });
    c.dispose();
  });

  it("exposes the write's pending flag", async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps);
    await settle();
    expect(c.api.killIsPending.value).toBe(false);

    c.api.handleKillClick('op-1', 'db.users');
    c.api.handleKillClick('op-1', 'db.users');
    expect(c.api.killIsPending.value).toBe(true);
    await settle();
    expect(c.api.killIsPending.value).toBe(false);

    c.dispose();
  });

  it('clears the arm timer at dispose', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.handleKillClick('op-1', 'db.users');
    c.dispose();
    vi.advanceTimersByTime(5000);

    // With the dispose cleanup gone the timer still fires and writes `null`.
    expect(c.api.killingOpId.value).toBe('op-1');
  });
});

describe('slowQueriesController — view modes', () => {
  it('switches between the three modes', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps);
    await settle();

    c.api.setViewMode('history');
    expect(c.api.viewMode.value).toBe('history');
    await enterProfiler(c);
    expect(c.api.viewMode.value).toBe('profiler');
    c.api.setViewMode('live');
    expect(c.api.viewMode.value).toBe('live');

    c.dispose();
  });

  it('counts profiler entries in profiler mode and filtered ops elsewhere', async () => {
    const h = makeDeps();
    h.setOps(OPS_THREE_NAMESPACES);
    h.setProfiler(PROFILER_THREE);
    const c = build(h.deps);
    await settle();
    expect(c.api.displayCount.value).toBe(3);

    await enterProfiler(c);
    expect(c.api.displayCount.value).toBe(3);
    c.api.setNsFilter('orders');
    expect(c.api.displayCount.value).toBe(1);

    c.dispose();
  });

  it('refetches the ops list when Profiler is left, unless paused', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);
    const before = h.opsCalls.length;

    c.api.setViewMode('live');
    await settle();
    expect(h.opsCalls.length).toBe(before + 1);

    // Paused, nothing fetches on the way back.
    c.api.isPaused.set(true);
    await enterProfiler(c);
    const beforePaused = h.opsCalls.length;
    c.api.setViewMode('live');
    await settle();
    expect(h.opsCalls.length).toBe(beforePaused);

    c.dispose();
  });

  it('refetches the profiler rows on re-entry, but skips the first entry', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setProfiler(PROFILER_THREE);
    const c = build(h.deps, { initialPollInterval: 60_000 });

    // First entry: `profilerDb` is still empty when the mode flips, so the skip is
    // right — the auto-select's `enabled` flip is what fetches.
    await enterProfiler(c);
    expect(h.profilerCalls).toHaveLength(1);

    c.api.setViewMode('live');
    await settle();
    // Re-entry: the subscription never detached, so this refetch is the only mechanism.
    c.api.setViewMode('profiler');
    await settle();
    expect(h.profilerCalls).toHaveLength(2);

    c.dispose();
  });

  it('does not refetch when the current mode is re-selected', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);
    const opsBefore = h.opsCalls.length;
    const profilerBefore = h.profilerCalls.length;

    c.api.setViewMode('profiler');
    await settle();

    expect(h.opsCalls.length).toBe(opsBefore);
    expect(h.profilerCalls.length).toBe(profilerBefore);

    c.dispose();
  });

  it('a live↔history switch with no duration filter fetches nothing', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await settle();
    const before = h.opsCalls.length;

    c.api.setViewMode('history');
    await settle();
    c.api.setViewMode('live');
    await settle();

    // The key is identical in both modes when the filter is 0, so nothing re-keys and
    // neither branch of `setViewMode` applies.
    expect(h.opsCalls.length).toBe(before);

    c.dispose();
  });
});

describe('slowQueriesController — the profiler database picker', () => {
  it('fetches the database list only in profiler mode, and auto-selects the first', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps);
    await advance(5000);
    expect(h.dbNamesCalls).toEqual([]);

    await enterProfiler(c);

    expect(h.dbNamesCalls).toEqual([{ connectionId: 'conn-1' }]);
    expect(c.api.databases.value).toEqual(['admin', 'mydb']);
    expect(c.api.profilerDb.value).toBe('admin');

    c.dispose();
  });

  it('leaves a chosen database alone when a later list arrives', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps);
    c.api.setProfilerDb('mydb');
    await enterProfiler(c);

    expect(c.api.profilerDb.value).toBe('mydb');
    c.dispose();
  });

  it('selects nothing when the list is empty', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setDbNames(DB_NAMES_EMPTY);
    const c = build(h.deps);
    await enterProfiler(c);

    expect(c.api.profilerDb.value).toBe('');
    expect(c.api.databases.value).toEqual([]);
    c.dispose();
  });

  it('does not re-fetch the list on a profiler re-entry inside the 30s staleTime', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);
    expect(h.dbNamesCalls).toHaveLength(1);

    c.api.setViewMode('live');
    await advance(5000);
    await enterProfiler(c);

    expect(h.dbNamesCalls).toHaveLength(1);
    c.dispose();
  });

  it("exposes the list query's loading and error state for the picker", async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps);
    expect(c.api.databasesLoading.value).toBe(false);
    expect(c.api.databasesError.value).toBeUndefined();

    await enterProfiler(c);
    expect(c.api.databasesLoading.value).toBe(false);
    expect(c.api.databases.value).toEqual(['admin', 'mydb']);

    c.dispose();
  });
});

describe('slowQueriesController — the profiler data query', () => {
  it('fetches with the database, the millis filter and the fixed 200 limit', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setProfiler(PROFILER_THREE);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);

    expect(h.profilerCalls).toEqual([
      { connectionId: 'conn-1', dbName: 'admin', minMillis: 0, limit: 200 }
    ]);

    c.api.setProfilerMinMillis(500);
    await settle();
    expect(h.profilerCalls.at(-1)?.minMillis).toBe(500);

    c.dispose();
  });

  it('polls only while profiler mode is showing, and stops on pause', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setProfiler(PROFILER_THREE);
    const c = build(h.deps, { initialPollInterval: 1000 });
    await enterProfiler(c);
    const start = h.profilerCalls.length;

    await advance(1000);
    expect(h.profilerCalls.length).toBe(start + 1);

    c.api.isPaused.set(true);
    await advance(5000);
    expect(h.profilerCalls.length).toBe(start + 1);

    // Resume refetches the *profiler* subscription, because that is the active one.
    c.api.isPaused.set(false);
    await settle();
    expect(h.profilerCalls.length).toBe(start + 2);

    c.api.setViewMode('live');
    await settle();
    const afterLeaving = h.profilerCalls.length;
    await advance(5000);
    expect(h.profilerCalls.length).toBe(afterLeaving);

    c.dispose();
  });

  it('retains its rows after leaving profiler mode', async () => {
    // The reason `enabled` is not gated on `viewMode`: a detached subscription reports `undefined`,
    // and re-entry would flash an empty table.
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setProfiler(PROFILER_THREE);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);
    expect(c.api.profilerFiltered.value).toHaveLength(3);

    c.api.setViewMode('live');
    await settle();
    expect(c.api.profilerFiltered.value).toHaveLength(3);

    c.dispose();
  });

  it('flags a forbidden profiler error and stops the poll', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.failProfiler(Object.assign(new Error('nope'), { data: { code: 'FORBIDDEN' } }));
    const c = build(h.deps, { initialPollInterval: 1000 });
    await enterProfiler(c);

    expect(c.api.profilerIsError.value).toBe(true);
    expect(c.api.profilerIsForbidden.value).toBe(true);
    const calls = h.profilerCalls.length;
    await advance(5000);
    expect(h.profilerCalls.length).toBe(calls);

    c.dispose();
  });

  it('refetches a millis filter it used moments ago — the `staleTime: 0` the hook passed', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setProfiler(PROFILER_THREE);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);

    c.api.setProfilerMinMillis(500);
    await settle();
    const afterSwitch = h.profilerCalls.length;

    c.api.setProfilerMinMillis(0);
    await settle();

    // The entry for `minMillis: 0` is seconds old and still cached; with any non-zero
    // staleTime the rows would be replayed instead of re-read.
    expect(h.profilerCalls.length).toBe(afterSwitch + 1);

    c.dispose();
  });

  it('refetchProfiler() is the Retry button', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setProfiler(PROFILER_THREE);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);
    const before = h.profilerCalls.length;

    c.api.refetchProfiler();
    await settle();

    expect(h.profilerCalls.length).toBe(before + 1);
    c.dispose();
  });
});

describe('slowQueriesController — the profiler status', () => {
  it('reports profilingOff only when the server says level 0', async () => {
    const off = makeDeps();
    off.setOps(OPS_EMPTY);
    off.setStatus(STATUS_OFF);
    const a = build(off.deps);
    await enterProfiler(a);
    expect(a.api.profilingOff.value).toBe(true);
    expect(a.api.level.value).toBe(0);
    a.dispose();

    const on = makeDeps();
    on.setOps(OPS_EMPTY);
    on.setStatus(STATUS_ALL);
    const b = build(on.deps);
    await enterProfiler(b);
    expect(b.api.profilingOff.value).toBe(false);
    expect(b.api.level.value).toBe(2);
    expect(b.api.slowms.value).toBe(250);
    b.dispose();
  });

  it('defaults to level 0 / 100ms before a status lands, without claiming profiling is off', () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps);

    expect(c.api.level.value).toBe(0);
    expect(c.api.slowms.value).toBe(100);
    // `data?.level === 0` is false while `data` is undefined — an absent status is not
    // "profiling off", which is what keeps the banner from flashing.
    expect(c.api.profilingOff.value).toBe(false);

    c.dispose();
  });

  it('fetches the status only in profiler mode, and once per database', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await advance(5000);
    expect(h.statusCalls).toEqual([]);

    await enterProfiler(c);
    expect(h.statusCalls).toEqual([{ connectionId: 'conn-1', dbName: 'admin' }]);

    c.api.setProfilerDb('mydb');
    await settle();
    expect(h.statusCalls.at(-1)).toEqual({ connectionId: 'conn-1', dbName: 'mydb' });

    c.dispose();
  });

  it('does not poll the status', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 1000 });
    await enterProfiler(c);
    expect(h.statusCalls).toHaveLength(1);

    await advance(30_000);
    expect(h.statusCalls).toHaveLength(1);

    c.dispose();
  });

  it('re-entry inside the 10s staleTime keeps the values and fetches nothing', async () => {
    // Detaching leaves the cache *entry* alive for `gcTime`, so re-attaching restores `data`
    // synchronously and refetches only when the entry is stale. No empty flash.
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setStatus(STATUS_ALL);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);
    expect(c.api.slowms.value).toBe(250);

    c.api.setViewMode('live');
    await settle();
    // Detached: the subscription reports nothing while the entry lives on.
    expect(c.api.level.value).toBe(0);

    await advance(5000);
    c.api.setViewMode('profiler');

    expect(c.api.level.value).toBe(2);
    expect(c.api.slowms.value).toBe(250);
    expect(h.statusCalls).toHaveLength(1);

    c.dispose();
  });

  it('re-entry after the 10s staleTime serves the cached pair and refetches behind it', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setStatus(STATUS_ALL);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);

    c.api.setViewMode('live');
    await advance(11_000);
    h.setStatus(STATUS_OFF);
    c.api.setViewMode('profiler');

    // Stale-while-revalidate.
    expect(c.api.level.value).toBe(2);
    expect(h.statusCalls).toHaveLength(2);
    await settle();
    expect(c.api.level.value).toBe(0);

    c.dispose();
  });

  it('after gcTime the entry is dropped and the defaults show for one round trip', async () => {
    // The one place the detach is visible: with zero subscribers while the user is in Live, the
    // entry is collected after 5 minutes.
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setStatus(STATUS_ALL);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);
    expect(c.api.slowms.value).toBe(250);

    c.api.setViewMode('live');
    await advance(5 * 60_000 + 1000);
    c.api.setViewMode('profiler');

    expect(c.api.level.value).toBe(0);
    expect(c.api.slowms.value).toBe(100);
    await settle();
    expect(c.api.level.value).toBe(2);
    expect(c.api.slowms.value).toBe(250);

    c.dispose();
  });

  it('exposes a raw status error so the widget can tell forbidden from anything else', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.failStatus(Object.assign(new Error('nope'), { data: { code: 'FORBIDDEN' } }));
    const c = build(h.deps);
    await enterProfiler(c);

    expect(c.api.statusError.value).toBeDefined();
    c.dispose();
  });
});

describe('slowQueriesController — setting the profiling level', () => {
  it("writes for the selected database and toasts the level's label", async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);
    const statusBefore = h.statusCalls.length;

    c.api.setLevel(2);
    await settle();

    expect(h.levelCalls).toEqual([{ connectionId: 'conn-1', dbName: 'admin', level: 2 }]);
    expect(h.toast.success).toHaveBeenCalledWith('Profiling level set to All');
    // The write moves the value the status query reports, and nothing else refreshes it.
    expect(h.statusCalls.length).toBe(statusBefore + 1);

    c.dispose();
  });

  it('falls back to the raw level when it is outside the table', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);

    c.api.setLevel(7);
    await settle();

    expect(h.toast.success).toHaveBeenCalledWith('Profiling level set to 7');
    c.dispose();
  });

  it('toasts the server message bare on failure — no prefix', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setLevelRejects('not authorized on mydb to execute command');
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);

    c.api.setLevel(1);
    await settle();

    expect(h.toast.error).toHaveBeenCalledWith('not authorized on mydb to execute command');
    c.dispose();
  });

  it("exposes the write's pending flag", async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);
    expect(c.api.setLevelPending.value).toBe(false);

    c.api.setLevel(1);
    expect(c.api.setLevelPending.value).toBe(true);
    await settle();
    expect(c.api.setLevelPending.value).toBe(false);

    c.dispose();
  });
});

describe('slowQueriesController — exporting profiler data', () => {
  async function inProfiler(h: ReturnType<typeof makeDeps>) {
    h.setOps(OPS_EMPTY);
    h.setProfiler(PROFILER_THREE);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);
    return c;
  }

  it('asks for a JSON path, writes the filtered rows pretty-printed, and toasts the count', async () => {
    const h = makeDeps();
    h.setSavePath('/tmp/out.json');
    const c = await inProfiler(h);

    c.api.onExport('json');
    await settle();

    // The shared save table supplies the filter label (`JSON File`) and the default filename.
    expect(h.saveFileCalls).toEqual([['json', 'profiler-data']]);
    expect(h.exportJSONCalls).toEqual([
      {
        source: { kind: 'profiler', connectionId: 'conn-1' },
        data: c.api.profilerFiltered.value,
        grant: 'grant:/tmp/out.json',
        prettyPrint: true
      }
    ]);
    expect(h.toast.success).toHaveBeenCalledWith('Exported 3 entries to JSON');

    c.dispose();
  });

  it('writes CSV without prettyPrint and toasts CSV', async () => {
    const h = makeDeps();
    h.setSavePath('/tmp/out.csv');
    const c = await inProfiler(h);

    c.api.onExport('csv');
    await settle();

    expect(h.saveFileCalls).toEqual([['csv', 'profiler-data']]);
    expect(h.exportCSVCalls).toEqual([
      {
        source: { kind: 'profiler', connectionId: 'conn-1' },
        data: c.api.profilerFiltered.value,
        grant: 'grant:/tmp/out.csv'
      }
    ]);
    expect(h.toast.success).toHaveBeenCalledWith('Exported 3 entries to CSV');

    c.dispose();
  });

  it('exports what the filter shows, not the whole page', async () => {
    const h = makeDeps();
    h.setSavePath('/tmp/out.json');
    const c = await inProfiler(h);
    c.api.setNsFilter('orders');

    c.api.onExport('json');
    await settle();

    expect((h.exportJSONCalls[0]!.data as ProfilerEntry[]).map((e) => e.ns)).toEqual([
      'mydb.orders'
    ]);
    expect(h.toast.success).toHaveBeenCalledWith('Exported 1 entries to JSON');

    c.dispose();
  });

  it('writes the rows as of the click, not as of the dialog closing', async () => {
    // A poll landing behind the native picker must not change what is written.
    const h = makeDeps();
    h.setSavePath('/tmp/out.json');
    const c = await inProfiler(h);
    expect(c.api.profilerFiltered.value).toHaveLength(3);

    const closeDialog = h.holdSaveDialog();
    c.api.onExport('json');
    await settle();

    // The picker is still open, and a poll lands behind it.
    h.setProfiler(PROFILER_EMPTY);
    c.api.refetchProfiler();
    await settle();
    expect(c.api.profilerFiltered.value).toHaveLength(0);

    closeDialog();
    await settle();

    expect((h.exportJSONCalls[0]!.data as ProfilerEntry[]).length).toBe(3);
    expect(h.toast.success).toHaveBeenCalledWith('Exported 3 entries to JSON');

    c.dispose();
  });

  it('says nothing and writes nothing when the dialog is cancelled', async () => {
    const h = makeDeps();
    h.setSavePath(null);
    const c = await inProfiler(h);

    c.api.onExport('json');
    await settle();

    expect(h.exportJSONCalls).toEqual([]);
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(c.api.exporting.value).toBe(false);

    c.dispose();
  });

  it('raises the pending flag for the write only, and lowers it on failure too', async () => {
    const h = makeDeps();
    h.setSavePath('/tmp/out.json');
    h.setExportRejects('disk full');
    const c = await inProfiler(h);

    c.api.onExport('json');
    expect(c.api.exporting.value).toBe(false); // still in the dialog
    await settle();

    expect(h.toast.error).toHaveBeenCalledWith('Export failed', { detail: 'disk full' });
    expect(c.api.exporting.value).toBe(false);

    c.dispose();
  });
});

describe('slowQueriesController — expansion and the toggles', () => {
  it('toggles a row open and closed', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.handleToggleExpand('op-1');
    expect(c.api.expandedOp.value).toBe('op-1');
    c.api.handleToggleExpand('op-1');
    expect(c.api.expandedOp.value).toBeNull();
    c.api.handleToggleExpand('op-1');
    c.api.handleToggleExpand('op-2');
    expect(c.api.expandedOp.value).toBe('op-2');

    c.dispose();
  });

  it('toggles a profiler row open and closed', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.handleToggleProfilerExpand(3);
    expect(c.api.expandedProfilerIdx.value).toBe(3);
    c.api.handleToggleProfilerExpand(3);
    expect(c.api.expandedProfilerIdx.value).toBeNull();

    c.dispose();
  });

  it('toggleExcludeInternal flips, and two calls in one frame land where the updater form would', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.toggleExcludeInternal();
    expect(c.api.excludeInternal.value).toBe(false);
    // `peek()` reads the live value, so a second call in the same frame flips back; a stale-closure
    // setter would not.
    c.api.toggleExcludeInternal();
    expect(c.api.excludeInternal.value).toBe(true);

    c.dispose();
  });
});

describe('slowQueriesController — a kill in write-protected scope', () => {
  const PROTECTED = [
    {
      id: 'conn-1',
      name: 'Prod-EU',
      writeProtection: { enabled: true, protectedDatabases: ['shop'] }
    }
  ];

  it('asks first, naming the scope, and sends the flag when confirmed', async () => {
    const h = makeDeps();
    h.setProfiles(PROTECTED);
    const c = build(h.deps);
    await settle();
    const ask = (h.deps['confirm'] as { ask: ReturnType<typeof vi.fn> }).ask;

    c.api.handleKillClick('op-7', 'shop.orders');
    c.api.handleKillClick('op-7', 'shop.orders');
    await settle();

    expect(ask).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0]?.[0]).toMatchObject({
      title: 'Kill Operation',
      variant: 'danger',
      protection: { connectionName: 'Prod-EU', dbName: 'shop', collectionName: 'orders' }
    });
    expect(h.killCalls).toEqual([
      { connectionId: 'conn-1', opid: 'op-7', bypassWriteProtection: true }
    ]);
    c.dispose();
  });

  it('sends nothing when the user cancels, and asks nothing outside the scope', async () => {
    const h = makeDeps();
    h.setProfiles(PROTECTED);
    const c = build(h.deps);
    await settle();
    const ask = (h.deps['confirm'] as { ask: ReturnType<typeof vi.fn> }).ask;
    ask.mockResolvedValueOnce(false);

    c.api.handleKillClick('op-7', 'shop.orders');
    c.api.handleKillClick('op-7', 'shop.orders');
    await settle();
    expect(h.killCalls).toEqual([]);

    c.api.handleKillClick('op-8', 'logs.events');
    c.api.handleKillClick('op-8', 'logs.events');
    await settle();
    expect(ask).toHaveBeenCalledOnce();
    expect(h.killCalls).toEqual([{ connectionId: 'conn-1', opid: 'op-8' }]);
    c.dispose();
  });
});

describe('slowQueriesController — the profiler switch in write-protected scope', () => {
  const PROTECTED = [
    {
      id: 'conn-1',
      name: 'Prod-EU',
      writeProtection: { enabled: true, protectedDatabases: ['admin'] }
    }
  ];

  it('asks first, naming the database, and sends the flag when confirmed', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setProfiles(PROTECTED);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);
    const ask = (h.deps['confirm'] as { ask: ReturnType<typeof vi.fn> }).ask;

    c.api.setLevel(2);
    await settle();

    expect(ask).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0]?.[0]).toMatchObject({
      title: 'Set Profiling Level',
      message: 'Set the profiling level of "admin" to All anyway?',
      confirmLabel: 'Set Anyway',
      variant: 'danger',
      protection: { connectionName: 'Prod-EU', dbName: 'admin' }
    });
    expect(h.levelCalls).toEqual([
      { connectionId: 'conn-1', dbName: 'admin', level: 2, bypassWriteProtection: true }
    ]);
    c.dispose();
  });

  it('sends nothing when the user cancels, and asks nothing outside the scope', async () => {
    const h = makeDeps();
    h.setOps(OPS_EMPTY);
    h.setProfiles(PROTECTED);
    const c = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(c);
    const ask = (h.deps['confirm'] as { ask: ReturnType<typeof vi.fn> }).ask;
    ask.mockResolvedValueOnce(false);

    c.api.setLevel(1);
    await settle();
    expect(h.levelCalls).toEqual([]);
    expect(h.toast.success).not.toHaveBeenCalledWith('Profiling level set to Slow');

    h.setProfiles([{ ...PROTECTED[0], writeProtection: { enabled: false } }]);
    const open = build(h.deps, { initialPollInterval: 60_000 });
    await enterProfiler(open);
    open.api.setLevel(1);
    await settle();
    expect(ask).toHaveBeenCalledOnce();
    expect(h.levelCalls).toEqual([{ connectionId: 'conn-1', dbName: 'admin', level: 1 }]);
    open.dispose();
    c.dispose();
  });
});
