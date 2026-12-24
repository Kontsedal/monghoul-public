/**
 * The Cluster Monitor controller on a PostgreSQL connection.
 *
 * The provider comes from the tab record (`providerId`): a PostgreSQL tab polls
 * `monitoring.snapshot` with the slow sections, never MongoDB's `getServerStatus`. The picker
 * re-keys the sample by the database and keeps the cards on screen. The rates, the health strip,
 * the history dedupe, the pause and the stop on error are the MongoDB tab's, and the MongoDB suite
 * pins them there.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { clusterMonitorController } from '@renderer/features/clusterMonitor/clusterMonitor.controller';
import { postgresqlMonitorAdapter } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorAdapter';
import { createAppEvents } from '@renderer/platform/events';
import type {
  PostgresqlOperations,
  PostgresqlSnapshot
} from '@shared/providers/monitor/monitorWire';
import type { ClusterMonitorTab } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PG_MONITOR_DATABASES,
  PG_SNAPSHOT
} from '../../../../../.storybook/fixtures/monitoringPostgresql';

const TAB: ClusterMonitorTab = {
  id: 'tab-pg',
  type: 'cluster-monitor',
  title: 'Monitor: Analytics',
  order: 0,
  active: true,
  connectionId: 'pg-1',
  pollIntervalMs: 5000,
  // `tab.get` names the provider of a connection that is not MongoDB.
  providerId: 'postgresql'
};

const at = (seconds: number, patch: Partial<PostgresqlSnapshot> = {}): PostgresqlSnapshot => ({
  ...PG_SNAPSHOT,
  collectedAt: new Date(Date.parse(PG_SNAPSHOT.collectedAt) + seconds * 1000).toISOString(),
  ...patch
});
const S0 = at(0);

/** One Live list: a session that waits for a lock, as `monitoring.operations` answers. */
const OPERATIONS: PostgresqlOperations = {
  provider: 'postgresql',
  collectedAt: PG_SNAPSHOT.collectedAt,
  durationMs: 4,
  sessions: [
    {
      pid: 7,
      database: 'warehouse',
      user: 'app',
      application: 'api',
      client: '10.0.0.7',
      backendStart: '2026-10-28T08:00:00.000Z',
      transactionStart: '2026-10-28T09:13:50.000Z',
      queryStart: '2026-10-28T09:13:51.000Z',
      state: 'active',
      waitEventType: 'Lock',
      waitEvent: 'relation',
      durationSeconds: 9,
      transactionSeconds: 10,
      blockedBy: [8],
      query: 'UPDATE orders SET status = $1'
    }
  ],
  truncated: false,
  hidden: 0,
  seesAllSessions: true
};
const S5 = at(5, {
  database: { ...PG_SNAPSHOT.database!, xactCommit: PG_SNAPSHOT.database!.xactCommit + 1000 }
});

function makeDeps() {
  const snapshotCalls: unknown[] = [];
  const statusCalls: unknown[] = [];
  const databaseCalls: unknown[] = [];
  const operationsCalls: unknown[] = [];
  let respond: () => PostgresqlSnapshot = () => S0;
  const deps = {
    trpc: {
      monitoring: {
        getServerStatus: {
          query: async (input: unknown) => {
            statusCalls.push(input);
            throw new Error('getServerStatus must not run for PostgreSQL');
          }
        },
        snapshot: {
          query: async (input: unknown) => {
            snapshotCalls.push(input);
            return respond();
          }
        },
        operations: {
          query: async (input: unknown) => {
            operationsCalls.push(input);
            return OPERATIONS;
          }
        },
        getCurrentOps: {
          query: async () => {
            throw new Error('getCurrentOps must not run for PostgreSQL');
          }
        },
        listMonitorDatabases: {
          query: async (input: unknown) => {
            databaseCalls.push(input);
            return PG_MONITOR_DATABASES;
          }
        }
      },
      tab: {
        get: { query: async () => TAB },
        setPollInterval: { mutate: async () => ({ ok: true }) }
      }
    },
    queryClient: {} as never,
    events: createAppEvents(),
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => Date.now()
  } as unknown as Record<string, unknown>;
  return {
    deps,
    snapshotCalls,
    statusCalls,
    databaseCalls,
    operationsCalls,
    setResponse: (fn: () => PostgresqlSnapshot) => {
      respond = fn;
    }
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

async function build(h: ReturnType<typeof makeDeps>) {
  const c = createTestController(clusterMonitorController, {
    deps: h.deps as never,
    props: { tabId: 'tab-pg', initialActive: true }
  });
  tabGetQuery.invalidate('tab-pg');
  await settle();
  await settle();
  return c;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('clusterMonitorController on PostgreSQL', () => {
  it('polls monitoring.snapshot with the slow sections, never getServerStatus', async () => {
    const h = makeDeps();
    const c = await build(h);
    expect(c.api.adapter.value).toBe(postgresqlMonitorAdapter);
    expect(h.snapshotCalls.at(-1)).toEqual({ connectionId: 'pg-1', sections: 'slow' });
    // The tab names its provider, so MongoDB's procedure is never asked.
    expect(h.statusCalls).toEqual([]);
    expect(c.api.data.value).toBeUndefined();
    expect(c.api.snapshot.value).toBe(S0);
    expect(c.api.isLoading.value).toBe(false);
    expect(c.api.isError.value).toBe(false);
    // The picker's list, once a sample landed.
    expect(h.databaseCalls).toEqual([{ connectionId: 'pg-1' }]);
    expect(c.api.cardContext.value).toEqual({
      database: null,
      databases: PG_MONITOR_DATABASES.databases
    });
    // The next poll is a snapshot too.
    const before = h.snapshotCalls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.snapshotCalls.length).toBe(before + 1);
    expect(h.statusCalls).toEqual([]);
    c.dispose();
  });

  it('turns two samples into rates and the health strip of the PostgreSQL adapter', async () => {
    const h = makeDeps();
    const c = await build(h);
    h.setResponse(() => S5);
    await vi.advanceTimersByTimeAsync(5000);
    expect(c.api.history.value.map((entry) => entry.data)).toEqual([S0, S5]);
    expect(c.api.rates.value?.xactCommit).toBe(200);
    expect(c.api.healthAlerts.value.map((a) => a.label)).toEqual([
      'Cache Hit',
      'Connections',
      'Max Lag',
      'Blocked',
      'Idle in Transaction'
    ]);
    c.dispose();
  });

  it('a picked database re-keys the sample and keeps the last one on screen', async () => {
    const h = makeDeps();
    const c = await build(h);
    let release: () => void = () => {};
    h.setResponse(
      () =>
        new Promise<PostgresqlSnapshot>((resolve) => {
          release = () =>
            resolve(at(5, { tables: { ...PG_SNAPSHOT.tables!, database: 'staging' } }));
        }) as unknown as PostgresqlSnapshot
    );
    c.api.pickDatabase('staging');
    await settle();
    expect(h.snapshotCalls.at(-1)).toEqual({
      connectionId: 'pg-1',
      database: 'staging',
      sections: 'slow'
    });
    // `keepPreviousData`: the cards stay while the new key loads.
    expect(c.api.snapshot.value).toBe(S0);
    expect(c.api.isLoading.value).toBe(false);
    expect(c.api.cardContext.value.database).toBe('staging');
    release();
    await settle();
    expect((c.api.snapshot.value as PostgresqlSnapshot | undefined)?.tables?.database).toBe(
      'staging'
    );
    c.dispose();
  });

  it('a failed sample shows the error and stops the poll until Retry', async () => {
    const h = makeDeps();
    const c = await build(h);
    h.setResponse(() => {
      throw new Error('The monitor sample took longer than 5 seconds.');
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(c.api.isError.value).toBe(true);
    expect(c.api.errorMessage.value).toBe('The monitor sample took longer than 5 seconds.');
    const calls = h.snapshotCalls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.snapshotCalls.length).toBe(calls);
    h.setResponse(() => S5);
    c.api.refetch();
    await settle();
    expect(c.api.isError.value).toBe(false);
    c.dispose();
  });

  it('Operations reads monitoring.operations, never getCurrentOps', async () => {
    const h = makeDeps();
    const c = await build(h);
    c.api.setMonitorView('operations');
    await settle();
    await settle();
    const ops = c.api.slowQueries.value;
    expect(ops).not.toBeNull();
    expect(ops?.operations.modes.log).toBe('Statements');
    expect(h.operationsCalls.at(-1)).toEqual({
      connectionId: 'pg-1',
      minDurationSecs: 0,
      includeIdleInTransaction: true
    });
    expect(ops?.filtered.value.map((op) => op.opid)).toEqual([7]);
    expect(ops?.opsNotice.value).toBeNull();
    c.dispose();
  });
});
