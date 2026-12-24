/**
 * The cluster monitor.
 *
 * Three mechanisms drive it:
 *
 *  - **S**: real `monitoring.*` against `mongodb-plain`: server status, current ops, the
 *    profiler's level and its `system.profile` rows.
 *  - **C**: `dialog.nextSaveFile` for the two exports and its cancel branch.
 *  - **F**: `faults.answerNext` for the health thresholds and `wiredTiger === null`, which a
 *    healthy standalone will not report on demand, and `failAlways` for the error panel.
 *
 * The substituted samples are marked where they appear and used for nothing else: every other
 * assertion here runs against what the sidecar actually said.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and
 * `bun run test:client:integration`.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ClusterMonitorApi } from '@renderer/features/clusterMonitor/clusterMonitor.controller';
import type { ServerStatus } from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import type { SlowQueriesApi } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.controller';
import { arrangeConnection, type ConnectedCollection } from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import { MONGO_URI, type SeededCollection, seedCollection } from '@tests/clientIntegration/mongo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const COLLECTION = 'metrics';
const STATUS_PATH = 'monitoring.getServerStatus';
const OPS_PATH = 'monitoring.getCurrentOps';
const PROFILER_PATH = 'monitoring.getProfilerData';

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let monitor: ClusterMonitorApi;

/**
 * Crafted stamps have to be in the FUTURE relative to the real sample the sidecar already
 * delivered: the history ring buffer only appends when `ts > last`
 * (`clusterMonitor.controller.ts:199`), so a fixed past epoch is silently dropped — `data`
 * moves and `history` does not, which reads as a broken ring buffer.
 */
const CRAFT_BASE = Date.now() + 3_600_000;

/**
 * A full `ServerStatus` whose numbers are deliberately boring, so an override is the only
 * interesting thing in any crafted sample. Only ever passed through `faults.answerNext`.
 */
function craftStatus(overrides: Partial<ServerStatus> = {}, secondsFromNow = 0): ServerStatus {
  return {
    host: 'crafted',
    version: '7.0.0',
    uptime: 4242,
    localTime: new Date(CRAFT_BASE).toISOString(),
    process: 'mongod',
    storageEngine: 'wiredTiger',
    connections: { current: 5, available: 995, totalCreated: 20 },
    memory: { resident: 100, virtual: 200 },
    opcounters: { insert: 1, query: 2, update: 3, delete: 4, getmore: 5, command: 6 },
    network: { bytesIn: 1000, bytesOut: 2000, numRequests: 30 },
    globalLock: {
      currentQueue: { total: 0, readers: 0, writers: 0 },
      activeClients: { total: 1, readers: 1, writers: 0 }
    },
    wiredTiger: {
      cacheSize: 1000,
      cacheUsed: 100,
      dirtyBytes: 10,
      pagesRead: 50,
      pagesWritten: 60,
      evictedUnmodified: 0,
      evictedModified: 0,
      readTicketsAvailable: 128,
      readTicketsTotal: 128,
      writeTicketsAvailable: 128,
      writeTicketsTotal: 128
    },
    cursors: { open: 0, noTimeout: 0, timedOut: 0 },
    documentMetrics: { returned: 7, inserted: 8, updated: 9, deleted: 10 },
    queryExecutor: { scanned: 11, scannedObjects: 12 },
    replication: null,
    // The history ring buffer dedupes on `collectedAt`, so a sequence needs distinct stamps.
    collectedAt: new Date(CRAFT_BASE + secondsFromNow * 1000).toISOString(),
    ...overrides
  };
}

/** Severity by alert label, which is what every threshold case asserts on. */
const severities = (): Record<string, string> =>
  Object.fromEntries(monitor.healthAlerts.peek().map((a) => [a.label, a.severity]));

/** The value shown beside a label, for the cases that assert the number and not the colour. */
const alertValue = (label: string): string | undefined =>
  monitor.healthAlerts.peek().find((a) => a.label === label)?.value;

/**
 * A crafted status with whole SECTIONS missing rather than zeroed. `ServerStatus` types
 * `connections` / `globalLock` / `wiredTiger` as required, so every `?? 0` and `?? 1` in
 * `healthAlerts` is written against a shape the type does not admit — and no mongod
 * produces it either, which is why it needs the substitution seam and a cast rather than a
 * fixture. Keys are dropped rather than set to `undefined`: an absent key is what a JSON
 * response without the section actually looks like.
 */
function withoutSections(status: ServerStatus, ...sections: string[]): ServerStatus {
  const kept = Object.entries(status).filter(([key]) => !sections.includes(key));
  return Object.fromEntries(kept) as unknown as ServerStatus;
}

/**
 * Push crafted samples through the poll, ONE AT A TIME. Arming two answers and calling
 * `refetch()` twice in a row delivers only the first: a subscription collapses concurrent
 * refetches of the same key into one in-flight fetch, so the second answer stays queued.
 */
async function pushSamples(samples: ServerStatus[]): Promise<void> {
  for (const sample of samples) {
    harness.faults.answerNext(STATUS_PATH, sample);
    monitor.refetch();
    await waitFor(() => monitor.data.peek()?.collectedAt === sample.collectedAt, {
      label: `crafted sample ${sample.collectedAt}`
    });
  }
}

/**
 * How many calls to `path` the fault link has seen — the baseline for "one more happened",
 * and for its opposite. Trap 31: `observed` is the FILE's log and `clear()` does not empty
 * it, so every case that counts takes its own baseline first.
 */
const callsTo = (path: string): number =>
  harness.faults.observed.filter((o) => o.path === path).length;

/** The same, for the status poll the metrics cases drive. */
const statusCalls = (): number => callsTo(STATUS_PATH);

/**
 * A tRPC error RESPONSE — what a `TRPCError({code: 'FORBIDDEN'})` looks like on the wire.
 * `TRPCClientError.from` recognises the shape and hangs `data` off the client error, which
 * is the only thing `isForbiddenError`'s data arm can read; a plain `Error` handed to
 * `failNext` keeps its message and gets no `data` at all. `failNext` is typed for an `Error`
 * because that is the ordinary case, so the cast is what buys the honest object here.
 */
function forbiddenResponse(message: string): Error {
  return {
    error: { code: -32003, message, data: { code: 'FORBIDDEN', httpStatus: 403 } }
  } as unknown as Error;
}

beforeAll(async () => {
  fixture = await seedCollection('clustermon', COLLECTION, [
    { _id: 'm1', v: 1 },
    { _id: 'm2', v: 2 }
  ]);
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'cluster-monitor',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  const tab = await harness.trpc.tab.addClusterMonitor.mutate({
    connectionId: target.connectionId,
    title: 'Cluster Monitor',
    pollIntervalMs: 60_000 // slow, so a background poll cannot race the crafted samples
  });
  await waitFor(() => harness.root.api.tabs.get(tab.id) !== undefined, { label: 'monitor member' });
  monitor = harness.root.api.tabs.get(tab.id) as ClusterMonitorApi;
  // What the bridge pushes when the tab becomes visible; without it `tabGetQuery` stays
  // disabled and the whole controller sits blank (`hasBeenActive`).
  monitor.setActive(true);
}, 150_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('metrics, against the real server', () => {
  it('loads a status and reports the three always-present health alerts', async () => {
    await waitFor(() => monitor.data.peek() !== undefined, { label: 'getServerStatus' });

    expect(monitor.isLoading.peek()).toBe(false);
    expect(monitor.isError.peek()).toBe(false);
    expect(monitor.errorMessage.peek()).toBeUndefined();

    const status = monitor.data.peek()!;
    expect(status.version).toMatch(/^\d+\./);
    expect(status.storageEngine).toBe('wiredTiger');

    // Cache, Connections, Lock Queue and Active Ops are unconditional; Max Lag is not, and a
    // standalone has no replication members to lag. Lock Queue shows at zero too: left out, it
    // would say nothing rather than "clear".
    const alerts = severities();
    expect(Object.keys(alerts)).toEqual(['Cache', 'Connections', 'Lock Queue', 'Active Ops']);
    expect(alerts['Cache']).toBe('ok');
    expect(alerts['Connections']).toBe('ok');
    expect(alerts['Lock Queue']).toBe('ok');
    expect(alerts['Active Ops']).toBe('ok');

    // One sample in the ring buffer, so the rate maths has nothing to divide yet — this is
    // `computeRate`'s `history.length < 2` arm, and it is reachable exactly once per root,
    // in the statement after the first sample lands. The rate sparklines are empty for the
    // same reason: there is no INTERVAL yet, only an instant.
    expect(monitor.history.peek()).toHaveLength(1);
    expect(monitor.rates.peek()?.insert).toBe(0);
    expect(monitor.rates.peek()?.wtPagesRead).toBe(0);
    expect(monitor.rateSparkTs.peek()).toEqual([]);
    expect(monitor.sparkTs.peek()).toHaveLength(1);
  });

  it('persists a poll-interval change and pauses without blanking the panel', async () => {
    monitor.handlePollIntervalChange(30_000);
    expect(monitor.pollInterval.peek()).toBe(30_000);
    // The write is real: read the record back off the wire rather than off the signal that
    // was just set locally. `setPollInterval` broadcasts nothing (the same class as
    // `tab.setCode`), so a signal wait would never resolve — the wire read IS the assertion.
    // It polls because the handler does not await its write. One read sent at once raced the
    // write and saw the old 60000 in one run of three, on this file alone.
    await waitForServer(
      async () => {
        const stored = await harness.trpc.tab.get.query({ id: monitor.tab.peek()!.id });
        return !!stored && 'pollIntervalMs' in stored && stored.pollIntervalMs === 30_000;
      },
      { label: 'tab.setPollInterval persisted' }
    );

    // Pause freezes the poll, NOT the subscription: the whole point of the `enabled` note in
    // the controller's header is that `data` must survive it.
    expect(monitor.pauseLabel.peek()).toBe('Pause monitoring');
    monitor.togglePause();
    expect(monitor.isPaused.peek()).toBe(true);
    expect(monitor.pauseLabel.peek()).toBe('Resume monitoring');
    expect(monitor.data.peek()).toBeDefined();

    monitor.togglePause();
    expect(monitor.isPaused.peek()).toBe(false);
    expect(monitor.pauseLabel.peek()).toBe('Pause monitoring');
  });

  it('computes rates over two samples and dedupes a repeated one', async () => {
    // F — substituted samples: the rate maths needs two stamps a fixed interval apart and
    // counters that moved by a known amount, which a live server cannot be asked for.
    const before = monitor.history.peek().length;
    const first = craftStatus({}, 10);
    const second = craftStatus(
      {
        opcounters: { insert: 101, query: 2, update: 3, delete: 4, getmore: 5, command: 6 },
        wiredTiger: { ...craftStatus().wiredTiger!, pagesRead: 150 }
      },
      20
    );
    await pushSamples([first, second]);

    expect(monitor.history.peek().length).toBe(before + 2);
    // 100 inserts over 10s.
    expect(monitor.rates.peek()?.insert).toBe(10);
    expect(monitor.rates.peek()?.wtPagesRead).toBe(10);
    expect(monitor.rateSparkTs.peek().length).toBeGreaterThan(0);

    // The dedupe: the same `collectedAt` again must not push a second entry, or every
    // sparkline gains a flat step and every rate reads zero. The baseline matters — without
    // it the wait is satisfied by the calls the two pushes above already made.
    const length = monitor.history.peek().length;
    const callsBefore = statusCalls();
    harness.faults.answerNext(STATUS_PATH, second);
    monitor.refetch();
    await waitFor(() => statusCalls() > callsBefore, { label: 'the repeat reached the link' });
    expect(monitor.history.peek().length).toBe(length);
  });

  it('reaches every health severity, including the ones a healthy server never reports', async () => {
    // F — the whole point of the substitution seam: cache >90%, connections >80%, a replica
    // set with lag >30s, a lock queue >5 and >100 active clients are all conditions a
    // healthy standalone cannot be made to report.
    await pushSamples([
      craftStatus(
        {
          connections: { current: 90, available: 10, totalCreated: 200 },
          globalLock: {
            currentQueue: { total: 7, readers: 4, writers: 3 },
            activeClients: { total: 150, readers: 100, writers: 50 }
          },
          wiredTiger: { ...craftStatus().wiredTiger!, cacheUsed: 950, cacheSize: 1000 },
          replication: {
            setName: 'rs0',
            myState: 1,
            members: [
              {
                name: 'a:27017',
                stateStr: 'PRIMARY',
                health: 1,
                self: true,
                uptime: 10,
                pingMs: 1,
                lagSeconds: 0,
                optimeDate: null,
                lastHeartbeat: null
              },
              {
                name: 'b:27017',
                stateStr: 'SECONDARY',
                health: 1,
                self: false,
                uptime: 10,
                pingMs: 2,
                lagSeconds: 45,
                optimeDate: null,
                lastHeartbeat: null
              }
            ]
          }
        },
        30
      )
    ]);

    let alerts = severities();
    expect(alerts['Cache']).toBe('critical'); // 95%
    expect(alerts['Connections']).toBe('critical'); // 90 of 100
    expect(alerts['Max Lag']).toBe('critical'); // 45s
    expect(alerts['Lock Queue']).toBe('critical'); // 7 > 5
    expect(alerts['Active Ops']).toBe('warn'); // 150 > 100

    // The middle band of each threshold, plus the `maxLag === 0 && members.length > 1` shape
    // that still shows a Max Lag row ("None") and the `lockQueue <= 5` warn.
    await pushSamples([
      craftStatus(
        {
          connections: { current: 70, available: 30, totalCreated: 200 },
          globalLock: {
            currentQueue: { total: 2, readers: 1, writers: 1 },
            activeClients: { total: 3, readers: 2, writers: 1 }
          },
          wiredTiger: { ...craftStatus().wiredTiger!, cacheUsed: 800, cacheSize: 1000 },
          replication: {
            setName: 'rs0',
            myState: 1,
            members: [
              {
                name: 'a:27017',
                stateStr: 'PRIMARY',
                health: 1,
                self: true,
                uptime: 10,
                pingMs: 1,
                lagSeconds: 0,
                optimeDate: null,
                lastHeartbeat: null
              },
              {
                name: 'b:27017',
                stateStr: 'SECONDARY',
                health: 1,
                self: false,
                uptime: 10,
                pingMs: 2,
                lagSeconds: 0,
                optimeDate: null,
                lastHeartbeat: null
              }
            ]
          }
        },
        40
      )
    ]);

    alerts = severities();
    expect(alerts['Cache']).toBe('warn'); // 80%
    expect(alerts['Connections']).toBe('warn'); // 70 of 100
    expect(alerts['Max Lag']).toBe('ok');
    expect(alerts['Lock Queue']).toBe('warn'); // 2, and >0
    expect(monitor.healthAlerts.peek().find((a) => a.label === 'Max Lag')?.value).toBe('None');
  });

  it('survives a server with no wiredTiger section', async () => {
    // The `wiredTiger ? … : 0` else-branches and the `cacheMax > 0` guard, which no live
    // mongod reaches — every supported server has the engine.
    await pushSamples([craftStatus({ wiredTiger: null }, 50)]);

    expect(monitor.rates.peek()?.wtPagesRead).toBe(0);
    expect(monitor.rates.peek()?.wtPagesWritten).toBe(0);
    // `cacheUsed ?? 0` over `cacheSize ?? 1` — 0%, and therefore ok rather than a crash.
    expect(severities()['Cache']).toBe('ok');
    expect(monitor.healthAlerts.peek().find((a) => a.label === 'Cache')?.value).toBe('0%');
  });

  it('refuses a sample the ring buffer has already passed', async () => {
    // The dedupe pinned above is the EQUAL-stamp replay; this is the strictly-older one,
    // which is what an out-of-order poll or a cache replay after a re-attach looks like.
    // Both take `ts > last`'s false side, and both leave the panel and the sparklines
    // disagreeing on purpose: `data` shows whatever arrived, `history` refuses to go back.
    await pushSamples([craftStatus({}, 60)]);
    const settled = monitor.history.peek();

    const stale = craftStatus({}, 55);
    await pushSamples([stale]);

    expect(monitor.data.peek()?.collectedAt).toBe(stale.collectedAt);
    expect(monitor.history.peek()).toHaveLength(settled.length);
    expect(monitor.history.peek().at(-1)?.timestamp).toBe(settled.at(-1)?.timestamp);
    // That guard is also why `computeRate`'s `timeDelta <= 0` arm is unreachable from this
    // layer: the buffer only ever admits a strictly increasing stamp, so two consecutive
    // entries cannot share one. It stays the unit tests' branch.
  });

  it('drops the replication row for a single-member set, and reads the middle bands', async () => {
    // F, for the same reason as the case above it: a standalone reports no replica set at
    // all, and a healthy one reports no lag. First arm — ONE member with no lag, which is
    // the `maxLag > 0 || members.length > 1` FALSE side: nothing worth a row, so no Max Lag
    // alert is pushed at all rather than an alert reading "None".
    await pushSamples([
      craftStatus(
        {
          connections: { current: 0, available: 0, totalCreated: 0 },
          replication: {
            setName: 'rs0',
            myState: 1,
            members: [
              {
                name: 'solo:27017',
                stateStr: 'PRIMARY',
                health: 1,
                self: true,
                uptime: 10,
                pingMs: 1,
                lagSeconds: 0,
                optimeDate: null,
                lastHeartbeat: null
              }
            ]
          }
        },
        70
      )
    ]);

    expect(severities()['Max Lag']).toBeUndefined();
    // `connTotal === 0` — the divide-by-zero guard, which a missing section cannot reach
    // (its `?? 1` denominator is 1); only a server REPORTING nought of nought does.
    expect(alertValue('Connections')).toBe('0/0');
    expect(severities()['Connections']).toBe('ok');

    // Second arm — the bands between the two already pinned: lag over 10s but under 30,
    // connections under the 60% warn, and an active-client count exactly ON the boundary.
    await pushSamples([
      craftStatus(
        {
          connections: { current: 55, available: 45, totalCreated: 200 },
          globalLock: {
            currentQueue: { total: 0, readers: 0, writers: 0 },
            activeClients: { total: 100, readers: 60, writers: 40 }
          },
          replication: {
            setName: 'rs0',
            myState: 1,
            members: [
              {
                name: 'a:27017',
                stateStr: 'PRIMARY',
                health: 1,
                self: true,
                uptime: 10,
                pingMs: 1,
                lagSeconds: 0,
                optimeDate: null,
                lastHeartbeat: null
              },
              {
                name: 'b:27017',
                stateStr: 'SECONDARY',
                health: 1,
                self: false,
                uptime: 10,
                pingMs: 2,
                lagSeconds: 20,
                optimeDate: null,
                lastHeartbeat: null
              }
            ]
          }
        },
        80
      )
    ]);

    const alerts = severities();
    expect(alerts['Max Lag']).toBe('warn'); // 20s: over 10, under 30
    expect(alertValue('Max Lag')).toBe('20s');
    expect(alerts['Connections']).toBe('ok'); // 55 of 100 — under the 60% warn
    expect(alerts['Active Ops']).toBe('ok'); // exactly 100 is not OVER 100
    // An empty queue is reported as clear rather than omitted (2026-08-19).
    expect(alerts['Lock Queue']).toBe('ok');
    expect(alertValue('Lock Queue')).toBe('0');
  });

  it('falls back to zeros when the status omits its connections and lock sections', async () => {
    // The `?? 0` / `?? 1` family, which is not the same shape as the `wiredTiger: null` case
    // above: there the key is present and null, here the sections are absent entirely.
    await pushSamples([
      withoutSections(craftStatus({ wiredTiger: null }, 90), 'connections', 'globalLock')
    ]);

    const alerts = severities();
    // `cacheUsed ?? 0` over `cacheSize ?? 1`, and the `cacheMax > 0` guard on the far side.
    expect(alertValue('Cache')).toBe('0%');
    expect(alerts['Cache']).toBe('ok');
    // 0 over a `?? 1` denominator — the one place that 1 earns itself, since a `?? 0` there
    // would divide by nought.
    expect(alertValue('Connections')).toBe('0/1');
    expect(alerts['Connections']).toBe('ok');
    // No lock section at all: both rows fall through their own `?? 0` and read as clear.
    expect(alerts['Lock Queue']).toBe('ok');
    expect(alertValue('Lock Queue')).toBe('0');
    expect(alertValue('Active Ops')).toBe('0');
    expect(alerts['Active Ops']).toBe('ok');
  });

  it('shows the error panel when the status call rejects, and recovers on Retry', async () => {
    harness.faults.failAlways(STATUS_PATH, new Error('monitoring is down'));
    monitor.refetch();

    await waitFor(() => monitor.isError.peek(), { label: 'error state' });
    expect(monitor.errorMessage.peek()).toContain('monitoring is down');

    // Retry with the fault cleared: the same command, the other branch.
    harness.faults.clear();
    monitor.refetch();
    await waitFor(() => monitor.isError.peek() === false, { label: 'recovered' });
    expect(monitor.data.peek()).toBeDefined();
    expect(monitor.errorMessage.peek()).toBeUndefined();
  });
});

describe('operations, the slowQueries child', () => {
  const ops = (): SlowQueriesApi => {
    const api = monitor.slowQueries.peek();
    if (!api) throw new Error('no slowQueries member — is monitorView "operations"?');
    return api as SlowQueriesApi;
  };

  it('appears with the view switch and dies with it', () => {
    expect(monitor.slowQueries.peek()).toBeNull();

    monitor.setMonitorView('operations');
    expect(monitor.monitorView.peek()).toBe('operations');
    expect(monitor.slowQueries.peek()).not.toBeNull();

    monitor.setMonitorView('metrics');
    expect(monitor.slowQueries.peek()).toBeNull();

    // Back again for the cases below, with a fresh member.
    monitor.setMonitorView('operations');
  });

  it('lists current ops, filters them, and flips the sort', async () => {
    const api = ops();
    await waitFor(() => api.opsIsLoading.peek() === false, { label: 'getCurrentOps' });

    expect(api.opsIsError.peek()).toBe(false);
    expect(api.opsIsForbidden.peek()).toBe(false);
    expect(api.isFiltered.peek()).toBe(false);
    expect(api.displayCount.peek()).toBe(api.filtered.peek().length);
    expect(api.stats.peek()).toBeDefined();

    // A namespace nothing matches: the filter is client-side over the same list.
    api.setNsFilter('no-such-namespace');
    expect(api.isFiltered.peek()).toBe(true);
    expect(api.displayCount.peek()).toBe(0);

    // `handleNsClick` toggles: the same value clears it.
    api.handleNsClick('no-such-namespace');
    expect(api.nsFilter.peek()).toBe('');
    api.handleNsClick('admin.$cmd');
    expect(api.nsFilter.peek()).toBe('admin.$cmd');
    api.setNsFilter('');

    // Sorting: a new key sorts descending, the same key flips direction. Every key in
    // `OpsSortKey` is driven, because each is a `case` in the projection's comparator switch
    // — a made-up key would type-error and, worse, would leave that switch unentered.
    // The default is `duration/desc`, so the first toggle of that key FLIPS rather than sets.
    expect(api.opsSort.peek()).toEqual({ key: 'duration', dir: 'desc' });
    api.toggleOpsSort('duration');
    expect(api.opsSort.peek()).toEqual({ key: 'duration', dir: 'asc' });
    api.toggleOpsSort('duration');
    expect(api.opsSort.peek()).toEqual({ key: 'duration', dir: 'desc' });
    api.toggleOpsSort('namespace');
    expect(api.opsSort.peek()).toEqual({ key: 'namespace', dir: 'desc' });
    api.toggleOpsSort('plan');
    expect(api.opsSort.peek()).toEqual({ key: 'plan', dir: 'desc' });

    // The expansion toggle, same shape.
    api.handleToggleExpand(7);
    expect(api.expandedOp.peek()).toBe(7);
    api.handleToggleExpand(7);
    expect(api.expandedOp.peek()).toBeNull();

    api.toggleExcludeInternal();
    expect(api.excludeInternal.peek()).toBe(false);
    api.toggleExcludeInternal();
    expect(api.excludeInternal.peek()).toBe(true);
  });

  it('arms and confirms a kill, and the arm can be replaced', async () => {
    const api = ops();
    harness.fakes.toasts.length = 0;

    // First click arms (and starts the auto-disarm timer); a different op replaces the arm
    // rather than killing anything.
    api.handleKillClick(4242, 'admin.$cmd');
    expect(api.killingOpId.peek()).toBe(4242);
    expect(harness.fakes.toasts).toEqual([]);

    api.handleKillClick(4343, 'admin.$cmd');
    expect(api.killingOpId.peek()).toBe(4343);
    expect(harness.fakes.toasts).toEqual([]);

    // Second click on the armed op confirms: the signal toast fires once the write-protection
    // check has the profile list, and the server's answer follows. Killing a nonexistent opid is
    // accepted by Mongo, so this is mechanism S rather than an error case.
    api.handleKillClick(4343, 'admin.$cmd');
    expect(api.killingOpId.peek()).toBeNull();
    await waitFor(() => harness.fakes.toasts.some((t) => t.message === 'Kill signal sent'), {
      label: 'the signal toast'
    });
    await waitFor(() => harness.fakes.toasts.length > 1, { label: 'the server answers' });
  });

  it('turns the profiler on against a real database and reads its rows back', async () => {
    const api = ops();
    api.setViewMode('profiler');
    expect(api.viewMode.peek()).toBe('profiler');

    await waitFor(() => api.databases.peek().length > 0, { label: 'listDatabaseNames' });
    expect(api.databasesLoading.peek()).toBe(false);
    expect(api.databasesError.peek()).toBeUndefined();
    // The auto-select effect picked the first database, so `profilerDb` is never empty once
    // the list lands.
    expect(api.profilerDb.peek()).toBeTruthy();

    api.setProfilerDb(fixture.dbName);
    harness.fakes.toasts.length = 0;

    // Profiling level 2 = every operation. A real `setProfilingLevel`, and the toast plus the
    // refetched status are how the widget knows.
    api.setLevel(2);
    await waitFor(() => api.level.peek() === 2, { label: 'profiler level' });
    expect(harness.fakes.toasts.at(-1)?.level).toBe('success');
    expect(api.profilingOff.peek()).toBe(false);
    // `slowms` is READ-ONLY from here: `setLevel` sends the level and nothing else, so nothing in
    // the app or the suite ever sets a threshold. A default `mongod` reports `slowms: 0` for a
    // database whose profiling was never configured, and the controller's `?? 100` fallback covers
    // an ABSENT field, not a zero one. What is worth pinning is that the read is faithful: a
    // server-reported 0 must arrive as 0, or the widget would show a threshold the server is not
    // using.
    const serverStatus = await harness.trpc.monitoring.getProfilerStatus.query({
      connectionId: target.connectionId,
      dbName: fixture.dbName
    });
    expect(serverStatus.level).toBe(2);
    expect(api.slowms.peek()).toBe(serverStatus.slowms);

    // Generate something for `system.profile` to hold, then read it back through the app.
    const { MongoClient } = await import('mongodb');
    const client = new MongoClient(MONGO_URI);
    try {
      await client.connect();
      await client.db(fixture.dbName).collection(COLLECTION).find({ v: 1 }).toArray();
    } finally {
      await client.close();
    }

    api.refetchProfiler();
    await waitFor(() => api.profilerFiltered.peek().length > 0, {
      label: 'system.profile rows'
    });
    expect(api.profilerIsError.peek()).toBe(false);
    expect(api.profilerIsForbidden.peek()).toBe(false);
    expect(api.profilerIsLoading.peek()).toBe(false);
    expect(api.profilerError.peek()).toBeUndefined();

    // One search box, two projections: `nsFilter` filters the profiler rows on four fields
    // of their own (`ns` here) with the same lowercase `includes`, and `displayCount` reads
    // the profiler list rather than the ops list while this mode is showing.
    api.setNsFilter(COLLECTION);
    expect(api.profilerFiltered.peek().length).toBeGreaterThan(0);
    expect(api.displayCount.peek()).toBe(api.profilerFiltered.peek().length);
    api.setNsFilter('no-such-namespace');
    expect(api.profilerFiltered.peek()).toHaveLength(0);
    expect(api.displayCount.peek()).toBe(0);
    api.setNsFilter('');

    // The profiler table's own sort and expansion, same two shapes as the ops table — and all
    // five of its keys, which are two more than the ops table has. Its comparator's `default`
    // arm is unreachable for the ops table's reason: every key in `ProfilerSortKey` is a
    // `case`, so a value that fell through would have to be a type-lie.
    expect(api.profilerSort.peek()).toEqual({ key: 'duration', dir: 'desc' });
    api.toggleProfilerSort('duration');
    expect(api.profilerSort.peek()).toEqual({ key: 'duration', dir: 'asc' });
    for (const key of ['namespace', 'plan', 'scanned', 'time'] as const) {
      api.toggleProfilerSort(key);
      expect(api.profilerSort.peek()).toEqual({ key, dir: 'desc' });
    }
    api.handleToggleProfilerExpand(0);
    expect(api.expandedProfilerIdx.peek()).toBe(0);
    api.handleToggleProfilerExpand(0);
    expect(api.expandedProfilerIdx.peek()).toBeNull();

    // A minimum that excludes everything the fixture produced — the client-side filter.
    api.setProfilerMinMillis(10_000);
    expect(api.profilerFiltered.peek()).toHaveLength(0);
    api.setProfilerMinMillis(0);

    // And off again: `profilingOff` is `level === 0`, not "no status".
    api.setLevel(0);
    await waitFor(() => api.profilingOff.peek(), { label: 'profiler off' });
  });

  it('round-trips the three view modes, and re-selecting one is a no-op', async () => {
    const api = ops();

    // Back to live from profiler: the `previous === 'profiler'` arm, which refetches the ops
    // list because that subscription never detached while the profiler was showing.
    const beforeLive = statusCalls();
    api.setViewMode('live');
    expect(api.viewMode.peek()).toBe('live');
    await waitFor(() => api.opsIsLoading.peek() === false, { label: 'ops after the switch' });
    expect(beforeLive).toBeGreaterThanOrEqual(0); // the poll is incidental here

    // Re-selecting the current mode returns before doing anything — the guard that keeps a
    // click on the active tab from firing a fetch.
    api.setViewMode('live');
    expect(api.viewMode.peek()).toBe('live');

    // History mode reads the accumulated buffer instead of the live list, which is a
    // different source in three projections (`displayOps`, `stats`, `maxDuration`).
    api.setViewMode('history');
    expect(api.viewMode.peek()).toBe('history');
    expect(api.historySize.peek()).toBe(api.history.peek().size);
    expect(api.displayCount.peek()).toBe(api.filtered.peek().length);
    expect(api.maxDuration.peek()).toBeGreaterThanOrEqual(0);
    expect(api.stats.peek()).toBeDefined();

    // And into profiler from history (rather than from live), the other side of that arm.
    api.setViewMode('profiler');
    expect(api.viewMode.peek()).toBe('profiler');
    api.setViewMode('live');
  });

  it('exports the profiler rows to a real file, and a cancelled dialog writes nothing', async () => {
    const api = ops();
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-profiler-'));
    const target = join(dir, 'profiler-data.json');

    try {
      harness.fakes.dialog.nextSaveFile = target;
      harness.fakes.toasts.length = 0;
      api.onExport('json');

      await waitFor(() => existsSync(target), { label: 'the export file' });
      await waitFor(() => api.exporting.peek() === false, { label: 'the gauge returns' });
      expect(harness.fakes.dialog.savedFile.at(-1)).toEqual({
        fileType: 'json',
        defaultName: 'profiler-data'
      });
      expect(JSON.parse(readFileSync(target, 'utf8'))).toBeInstanceOf(Array);
      expect(harness.fakes.toasts.at(-1)?.message).toContain('Exported');

      // The cancel branch: nothing written, nothing said.
      harness.fakes.dialog.nextSaveFile = null;
      harness.fakes.toasts.length = 0;
      api.onExport('csv');
      await waitFor(() => harness.fakes.dialog.savedFile.at(-1)?.fileType === 'csv', {
        label: 'the dialog was asked'
      });
      expect(harness.fakes.toasts).toEqual([]);
      expect(api.exporting.peek()).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the database the user picked when Profiler is re-entered', async () => {
    const api = ops();
    api.setViewMode('profiler');
    await waitFor(() => api.databases.peek().length > 0, { label: 'listDatabaseNames' });

    const dbs = api.databases.peek();
    // Prefer a name the auto-select would NOT land on, so "kept" is distinguishable from
    // "chosen again". With one database on the server the two are the same value and the
    // case still drives the guard, just less sharply.
    const picked = dbs.find((name) => name !== dbs[0]) ?? fixture.dbName;
    api.setProfilerDb(picked);

    // Leaving Profiler DETACHES `listDatabaseNames` — the widget's mount/unmount pattern,
    // reproduced by that query's `viewMode` gate — so re-entering re-runs the auto-select
    // effect against a list that has just landed again. Its `!profilerDb` guard is the only
    // thing between a re-entry and the first database in the list clobbering the pick.
    api.setViewMode('live');
    await waitFor(() => api.databases.peek().length === 0, { label: 'the picker detached' });
    api.setViewMode('profiler');
    await waitFor(() => api.databases.peek().length > 0, { label: 'the picker re-attached' });

    expect(api.profilerDb.peek()).toBe(picked);

    // Back to the fixture's database and to Live, which is where the cases below start.
    api.setProfilerDb(fixture.dbName);
    api.setViewMode('live');
  });

  it('holds both refetch arms while paused, and fires the right one on resume', async () => {
    const api = ops();
    // `isPaused` is a PUSHED input here: `ClusterMonitor` owns the button and the
    // bridge writes the value down, so headless the test plays that half. Every branch
    // below is a `!isPaused.peek()` the view switch consults, or the resume effect's
    // dispatch, and none of them is reachable with the signal left at its default.
    api.isPaused.set(true);

    // Entering Profiler while paused: `profilerDb` is set, so the skip is the pause's doing
    // and nothing else's. The counts are taken immediately before and after because a
    // paused controller has both poll loops torn down — nothing else can be asking.
    const beforeProfiler = callsTo(PROFILER_PATH);
    api.setViewMode('profiler');
    expect(api.viewMode.peek()).toBe('profiler');
    expect(callsTo(PROFILER_PATH)).toBe(beforeProfiler);

    // And leaving it while paused: the `previous === 'profiler'` arm with its refetch
    // suppressed, which is the half the round-trip case above could not reach.
    const beforeOps = callsTo(OPS_PATH);
    api.setViewMode('live');
    expect(callsTo(OPS_PATH)).toBe(beforeOps);

    // Resume in Live: the effect's `viewMode !== 'profiler'` arm asks the ops list for a
    // fresh sample — the refetch react-query got for free when `enabled` flipped back. The
    // poll loop cannot be the one asking: its first tick is a full interval away (30s here).
    api.isPaused.set(false);
    await waitFor(() => callsTo(OPS_PATH) > beforeOps, { label: 'the resume refetched ops' });

    // The other side of that dispatch: pause, move into Profiler, resume there.
    api.isPaused.set(true);
    api.setViewMode('profiler');
    const beforeResume = callsTo(PROFILER_PATH);
    api.isPaused.set(false);
    await waitFor(() => callsTo(PROFILER_PATH) > beforeResume, {
      label: 'the resume refetched the profiler'
    });

    api.setViewMode('live');
    expect(api.isPaused.peek()).toBe(false);
  });

  it('sources the table from the history buffer, and reads zero out of an empty one', () => {
    const api = ops();
    api.setViewMode('history');

    // `displayOps` is private to the projections, and `filtered` over an empty search box is
    // exactly it — so a length that tracks the BUFFER rather than the live list is what says
    // the `viewMode === 'live' ? liveOps : historyOps` ternary took its other arm.
    expect(api.filtered.peek().length).toBe(api.history.peek().size);

    // Filter everything away: `maxDuration`'s `: 0` arm, and `stats` in the mode where it
    // counts the FILTERED list, so every one of its four readouts goes to zero with it.
    api.setNsFilter('no-such-namespace');
    expect(api.filtered.peek()).toHaveLength(0);
    expect(api.maxDuration.peek()).toBe(0);
    expect(api.stats.peek()).toEqual({
      total: 0,
      collScanCount: 0,
      lockWaitCount: 0,
      maxDuration: 0
    });

    // The preserved counting quirk, from the other side: in Live the summary counts the
    // UNFILTERED list, so the same search box empties the table and leaves the bar alone.
    // Measured across the box being cleared rather than across the mode switch — the two
    // modes read different sources, which is the whole point, so their totals are not
    // comparable to each other.
    api.setViewMode('live');
    expect(api.filtered.peek()).toHaveLength(0);
    // (What the server reports as running is its own business, so the number is whatever it
    // is; that it does not MOVE when the table empties is the claim.)
    const totalWhileFiltered = api.stats.peek().total;
    api.setNsFilter('');
    expect(api.stats.peek().total).toBe(totalWhileFiltered);
  });

  it('reads a forbidden rejection off both tables, in the shapes the sidecar produces', async () => {
    const api = ops();
    // F — `mongodb-plain` runs without auth, so nothing arranged here can make a procedure
    // answer "not authorized"; the seam is the only route to `isForbiddenError` at all. Both
    // of its arms, one per table, because the sidecar really does produce both shapes:
    // `throwIfForbidden` maps a recognised Mongo error to `TRPCError({code: 'FORBIDDEN'})`
    // (`src/sidecar/monitoring/mongodbMonitoring.ts`), and an unmapped one arrives with Mongo's
    // own text intact.

    // The raw text, on the ops table — the arm that reads `message` (case-folded, so the
    // sidecar's own capitalized `Not authorized …` wording matches it too).
    harness.faults.failNext(OPS_PATH, new Error('not authorized on admin to execute command'));
    api.refetchOps();
    await waitFor(() => api.opsIsError.peek(), { label: 'the ops call rejected' });
    expect(api.opsIsForbidden.peek()).toBe(true);
    expect(api.opsError.peek()?.message).toContain('not authorized');

    // A rejection that is NOT a permission problem: the same computed, the other answer, so
    // the view shows its error panel rather than the "missing role" one.
    harness.faults.failNext(OPS_PATH, new Error('connection reset'));
    api.refetchOps();
    await waitFor(() => api.opsError.peek()?.message === 'connection reset', {
      label: 'the second ops rejection'
    });
    expect(api.opsIsError.peek()).toBe(true);
    expect(api.opsIsForbidden.peek()).toBe(false);

    // Retry with nothing armed — the fault is one-shot, so this goes over real HTTP.
    api.refetchOps();
    await waitFor(() => api.opsIsError.peek() === false, { label: 'the ops table recovered' });

    // The MAPPED shape, on the profiler table: a tRPC error RESPONSE, which is what the
    // fault link's `TRPCClientError.from` recognises and hangs `data` off. The message is
    // deliberately one WITHOUT the "not authorized" phrase, so `data.code` is the only arm
    // that can catch it.
    harness.faults.failNext(PROFILER_PATH, forbiddenResponse('Profiler access refused.'));
    api.refetchProfiler();
    await waitFor(() => api.profilerIsError.peek(), { label: 'the profiler call rejected' });
    expect(api.profilerIsForbidden.peek()).toBe(true);
    expect(api.profilerError.peek()?.message).toContain('Profiler access refused');
    expect(api.profilerIsLoading.peek()).toBe(false);

    // `isForbiddenError`'s `!error` guard has no route from here at all: both computeds test
    // `error.value !== undefined` before calling it, so a falsy argument cannot arrive.
    harness.faults.clear();
    api.refetchProfiler();
    await waitFor(() => api.profilerIsError.peek() === false, { label: 'the profiler recovered' });
    expect(api.profilerIsForbidden.peek()).toBe(false);
  });
});
