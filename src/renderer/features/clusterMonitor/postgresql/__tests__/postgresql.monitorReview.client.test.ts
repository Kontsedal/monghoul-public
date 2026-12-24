/**
 * Fixes to the PostgreSQL Cluster Monitor: rates across counter generations, the Operations
 * history and the child controllers. Each case pins one fix.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { clusterMonitorController } from '@renderer/features/clusterMonitor/clusterMonitor.controller';
import { toModelSamples } from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import type {
  MetricCardSpec,
  MetricItemSpec,
  MonitorRates
} from '@renderer/features/clusterMonitor/monitorModel';
import { postgresqlMonitorAdapter as adapter } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorAdapter';
import { NOT_REPORTED } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorCardParts';
import {
  postgresqlOperations,
  toOperation
} from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorOperations';
import { slowQueriesController } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.controller';
import {
  formatDuration,
  formatSessionDuration,
  statementPreview
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesFormat';
import { createAppEvents } from '@renderer/platform/events';
import type { PostgresqlSession, PostgresqlSnapshot } from '@shared/providers/monitor/monitorWire';
import type { ClusterMonitorTab } from '@shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PG_SNAPSHOT,
  PG_SNAPSHOT_PLAIN_STANDBY
} from '../../../../../../.storybook/fixtures/monitoringPostgresql';

afterEach(() => {
  vi.useRealTimers();
});

const at = (seconds: number, patch: Partial<PostgresqlSnapshot> = {}): PostgresqlSnapshot => ({
  ...PG_SNAPSHOT,
  collectedAt: new Date(Date.parse(PG_SNAPSHOT.collectedAt) + seconds * 1000).toISOString(),
  ...patch
});
const db = (patch: Partial<NonNullable<PostgresqlSnapshot['database']>>) => ({
  ...PG_SNAPSHOT.database!,
  ...patch
});

function ratesOf(wires: PostgresqlSnapshot[]): MonitorRates {
  const samples = toModelSamples(
    wires.map((data) => ({ data, timestamp: Date.parse(data.collectedAt) })),
    adapter.toModel
  );
  return adapter.computeRates!(samples.at(-1)!.data, samples);
}

function cardsOf(wires: PostgresqlSnapshot[]) {
  const samples = toModelSamples(
    wires.map((data) => ({ data, timestamp: Date.parse(data.collectedAt) })),
    adapter.toModel
  );
  const model = samples.at(-1)!.data;
  return adapter.cards({
    model,
    samples,
    sparkTs: [],
    rateSparkTs: [],
    rates: adapter.computeRates!(model, samples)
  });
}
const card = (cards: { flow: MetricCardSpec[] }, key: string) =>
  cards.flow.find((c) => c.key === key)!;
const item = (c: MetricCardSpec, key: string) =>
  c.items.find((i: MetricItemSpec) => i.key === key) as Record<string, unknown> | undefined;

describe('a rate needs two counters of one generation', () => {
  it('no rate after a missing section, on the first sample, after a reset, or a drop', () => {
    const missing = at(0, { database: null });
    const recovered = at(5, { database: db({ xactCommit: 1_000_000 }) });
    expect(ratesOf([missing, recovered])['xactCommit']).toBeUndefined();
    const first = at(0, { database: db({ xactCommit: 1000 }) });
    expect(ratesOf([first])['xactCommit']).toBeUndefined();
    const reset = at(5, { database: db({ xactCommit: 20, statsReset: at(3).collectedAt }) });
    expect(ratesOf([first, reset])['xactCommit']).toBeUndefined();
    const dropped = at(5, { database: db({ xactCommit: 500 }) });
    expect(ratesOf([first, dropped])['xactCommit']).toBeUndefined();
    // A restart is a new generation too.
    const restarted = at(5, {
      database: db({ xactCommit: 1500 }),
      server: { ...PG_SNAPSHOT.server!, startedAt: at(4).collectedAt }
    });
    expect(ratesOf([first, restarted])['xactCommit']).toBeUndefined();
    // Two counters of one generation give the rate.
    const next = at(5, { database: db({ xactCommit: 1500 }) });
    expect(ratesOf([first, next])['xactCommit']).toBe(100);
    // A WAL reset leaves the database counters' rates alone.
    const walReset = at(5, {
      database: db({ xactCommit: 1500 }),
      wal: { ...PG_SNAPSHOT.wal!, bytes: 0, statsReset: at(4).collectedAt }
    });
    const rates = ratesOf([first, walReset]);
    expect(rates['xactCommit']).toBe(100);
    expect(rates['walBytes']).toBeUndefined();
  });

  it('the card prints a dash for no rate, and the line starts again after a gap', () => {
    const a = at(0, { database: db({ xactCommit: 1000 }) });
    const gap = at(5, { database: null, unavailable: [] });
    const b = at(10, { database: db({ xactCommit: 1100 }) });
    const c = at(15, { database: db({ xactCommit: 1300 }) });
    const d = at(20, { database: db({ xactCommit: 1600 }) });
    expect(item(card(cardsOf([a]), 'transactions'), 'commits')?.['value']).toBe(NOT_REPORTED);
    const commits = item(card(cardsOf([a, gap, b, c, d]), 'transactions'), 'commits')!;
    expect(commits['value']).toBe('60.0');
    // Only the intervals after the gap: b-c and c-d.
    expect(commits['sparkData']).toEqual([40, 60]);
    expect(commits['sparkTimestamps']).toEqual([
      Date.parse(c.collectedAt),
      Date.parse(d.collectedAt)
    ]);
  });
});

describe('a quiet standby is no lag', () => {
  const standby = (backlog: number | null, delay: number | null) =>
    at(0, {
      replication: {
        ...PG_SNAPSHOT.replication!,
        role: 'standby',
        senders: [],
        slots: [],
        replayDelaySeconds: delay,
        replayBacklogBytes: backlog,
        receiver: {
          status: 'streaming',
          senderHost: 'primary',
          senderPort: 5432,
          lastMessageSeconds: 0.1
        }
      }
    });
  const lag = (wire: PostgresqlSnapshot) =>
    adapter.health(adapter.toModel(wire), null).find((a) => a.label === 'Max Lag');

  it('caught up: None, whatever the time since the last transaction', () => {
    expect(lag(standby(0, 120))).toMatchObject({ value: 'None', severity: 'ok' });
  });

  it('a backlog: the time since the last replayed transaction, with its severity', () => {
    expect(lag(standby(4096, 45))).toMatchObject({ value: '45s', severity: 'critical' });
    expect(lag(standby(4096, 5))).toMatchObject({ severity: 'ok' });
  });

  it('no WAL stream to compare: unknown, with no severity', () => {
    expect(lag(standby(null, 120))).toMatchObject({ value: 'Unknown', severity: 'ok' });
  });

  it('the member row names the time as the last replayed transaction, toned only with a backlog', () => {
    const quiet = cardsOf([standby(0, 120)]).members!.rows![0]!;
    expect(quiet.facts).toEqual([
      { text: 'caught up' },
      { text: 'last transaction replayed 2m 0s ago' }
    ]);
    const behind = cardsOf([standby(18_874_368, 42.5)]).members!.rows![0]!;
    expect(behind.facts[0]).toEqual({ text: '18.0 MB to replay', tone: 'critical' });
  });
});

describe('the ordinary roles slots and the bar thresholds', () => {
  const wire = (backends: number) =>
    at(0, {
      settings: {
        ...PG_SNAPSHOT.settings!,
        maxConnections: 100,
        reservedConnections: 3,
        roleReservedConnections: 20
      },
      database: db({ backends })
    });

  it('max_connections less both reserves', () => {
    const chip = adapter
      .health(adapter.toModel(wire(77)), null)
      .find((a) => a.label === 'Connections');
    expect(chip).toMatchObject({ value: '77/77', severity: 'critical' });
    const bar = item(card(cardsOf([wire(77)]), 'connections'), 'usage');
    expect(bar).toMatchObject({
      label: 'Usage of 77 ordinary slots',
      thresholds: { warn: 60, critical: 80 }
    });
  });

  it('a server before 16 has no reserved_connections', () => {
    const old = at(0, {
      settings: { ...PG_SNAPSHOT.settings!, roleReservedConnections: null },
      database: db({ backends: 88 })
    });
    expect(
      adapter.health(adapter.toModel(old), null).find((a) => a.label === 'Connections')?.value
    ).toBe('88/197');
  });
});

describe('an unknown duration is a dash', () => {
  it('a waiter with no wait start yet, and a connections read that failed', () => {
    const waiting = at(0, {
      locks: { waiting: 1, longestWaitSeconds: null, blocked: [] }
    });
    expect(item(card(cardsOf([waiting]), 'locks'), 'longestWait')?.['value']).toBe(NOT_REPORTED);
    const quiet = at(0, { locks: { waiting: 0, longestWaitSeconds: null, blocked: [] } });
    expect(item(card(cardsOf([quiet]), 'locks'), 'longestWait')?.['value']).toBe('None');
    const failed = at(0, {
      connections: null,
      unavailable: [{ section: 'connections', reason: 'failed' }]
    });
    const transactions = card(cardsOf([failed]), 'transactions');
    expect(item(transactions, 'longestQuery')?.['value']).toBe(NOT_REPORTED);
    expect(item(transactions, 'longestTransaction')?.['value']).toBe(NOT_REPORTED);
    // Read, with no running statement: None.
    expect(
      item(card(cardsOf([PG_SNAPSHOT_PLAIN_STANDBY]), 'transactions'), 'longestQuery')?.['value']
    ).toBe('None');
  });
});

const session = (patch: Partial<PostgresqlSession> = {}): PostgresqlSession => ({
  pid: 7,
  database: 'db',
  user: 'app',
  application: 'api',
  client: 'local',
  backendStart: '2026-10-28T08:00:00.000Z',
  transactionStart: '2026-10-28T09:00:00.000Z',
  queryStart: '2026-10-28T09:01:00.000Z',
  state: 'active',
  waitEventType: null,
  waitEvent: null,
  durationSeconds: 2,
  transactionSeconds: 62,
  blockedBy: [],
  query: 'select 1',
  ...patch
});

describe('PostgreSQL durations keep their fraction', () => {
  it('milliseconds, rounded minutes, and a dash for none', () => {
    expect(formatSessionDuration(0.75)).toBe('750ms');
    expect(formatSessionDuration(12.46)).toBe('12.5s');
    expect(formatSessionDuration(61.123456)).toBe('1m 1s');
    expect(formatSessionDuration(7384.2)).toBe('2h 3m');
    expect(postgresqlOperations.formatDuration).toBe(formatSessionDuration);
    expect(toOperation(session({ durationSeconds: null })).durationUnknown).toBe(true);
    expect('durationUnknown' in toOperation(session())).toBe(false);
    // MongoDB's text is unchanged.
    expect(formatDuration(61, 0)).toBe('1m 1s');
    expect(formatDuration(0.75, 0)).toBe('< 1ms');
  });
});

describe('the collapsed statement', () => {
  it('one line, its spaces joined, cut with an ellipsis', () => {
    expect(statementPreview('SELECT a,\n   b\tFROM  t')).toBe('SELECT a, b FROM t');
    expect(statementPreview('x'.repeat(100))).toBe(`${'x'.repeat(79)}…`);
    expect(postgresqlOperations.preview).toBe(true);
  });
});

function operationsController(initial: PostgresqlSession[]) {
  vi.useFakeTimers();
  let rows = initial;
  const calls: unknown[] = [];
  const c = createTestController(slowQueriesController, {
    props: {
      connectionId: 'review',
      initialPollInterval: 1000,
      initialIsPaused: false,
      operations: postgresqlOperations
    },
    deps: {
      trpc: {
        monitoring: {
          operations: {
            query: async (input: unknown) => {
              calls.push(input);
              return {
                provider: 'postgresql',
                sessions: rows,
                seesAllSessions: true,
                hidden: 0,
                truncated: false,
                durationMs: 1,
                collectedAt: new Date().toISOString()
              };
            }
          }
        },
        providerProfiles: { list: { query: async () => [] }, get: { query: async () => null } }
      },
      toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
      confirm: { ask: vi.fn() },
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      now: () => Date.now()
    } as never
  });
  return {
    c,
    calls,
    set: (next: PostgresqlSession[]) => {
      rows = next;
    }
  };
}

describe('History follows the session', () => {
  it('a blocked statement that goes idle in its transaction is a new row; a phase refreshes its fields', async () => {
    const h = operationsController([
      session({ waitEventType: 'Lock', waitEvent: 'relation', blockedBy: [8], durationSeconds: 2 })
    ]);
    try {
      await vi.advanceTimersByTimeAsync(0);
      // The same statement, still running, no longer waits.
      h.set([session({ durationSeconds: 3 })]);
      await vi.advanceTimersByTimeAsync(1000);
      h.set([
        session({
          state: 'idle in transaction',
          durationSeconds: 5,
          waitEventType: 'Client',
          waitEvent: 'ClientRead'
        })
      ]);
      await vi.advanceTimersByTimeAsync(1000);
      h.c.api.setViewMode('history');
      await vi.advanceTimersByTimeAsync(0);
      const rows = [...h.c.api.history.value.values()];
      expect(
        rows.map((r) => [r.type, r.waitingForLock, r.blockedBy, r.completedAt === null])
      ).toEqual([
        // The running phase: its wait and blocker refreshed, then ended.
        ['active', false, [], false],
        ['idle in transaction', false, [], true]
      ]);
    } finally {
      h.c.dispose();
    }
  });
});

describe('a blocker link always answers', () => {
  it('a blocker the server filters left out: the filters go, it is read again, and its row opens', async () => {
    const waiter = session({ waitEventType: 'Lock', blockedBy: [8], durationSeconds: 90 });
    const blocker = session({
      pid: 8,
      state: 'idle in transaction',
      durationSeconds: 3,
      queryStart: '2026-10-28T09:00:30.000Z'
    });
    const h = operationsController([waiter]);
    try {
      await vi.advanceTimersByTimeAsync(0);
      h.c.api.setMinDurationSecs(60);
      h.c.api.toggleExcludeInternal();
      await vi.advanceTimersByTimeAsync(0);
      h.set([waiter, blocker]);
      h.c.api.handleShowOperation(8);
      await vi.advanceTimersByTimeAsync(0);
      expect(h.c.api.minDurationSecs.value).toBe(0);
      expect(h.c.api.excludeInternal.value).toBe(true);
      expect(h.calls.at(-1)).toMatchObject({ minDurationSecs: 0, includeIdleInTransaction: true });
      expect(h.c.api.expandedOp.value).toBe('8@2026-10-28T09:00:30.000Z:idle');
      expect(h.c.api.opsNotice.value).toBeNull();
    } finally {
      h.c.dispose();
    }
  });

  it('a blocker that is not there: the list says why', async () => {
    const h = operationsController([session({ waitEventType: 'Lock', blockedBy: [9] })]);
    try {
      await vi.advanceTimersByTimeAsync(0);
      const before = h.calls.length;
      h.c.api.handleShowOperation(9);
      await vi.advanceTimersByTimeAsync(0);
      // The filters were already open: one read again.
      expect(h.calls.length).toBe(before + 1);
      expect(h.c.api.expandedOp.value).toBeNull();
      expect(h.c.api.opsNotice.value).toContain('Session 9 is not in the list');
    } finally {
      h.c.dispose();
    }
  });
});

describe('the provider of a stale tab body', () => {
  it('a body with no provider keeps the one the tab named; a new engine builds a new child', async () => {
    vi.useFakeTimers();
    const tab: ClusterMonitorTab = {
      id: 'review-tab',
      type: 'cluster-monitor',
      title: 'Monitor',
      connectionId: 'review-pg',
      providerId: 'postgresql',
      pollIntervalMs: 60_000,
      active: true,
      order: 0
    };
    const mongoCalls = vi.fn(async () => {
      throw new Error('wrong provider');
    });
    const c = createTestController(clusterMonitorController, {
      props: { tabId: tab.id, initialActive: true },
      deps: {
        trpc: {
          tab: { get: { query: async () => tab } },
          monitoring: {
            snapshot: { query: async () => PG_SNAPSHOT },
            listMonitorDatabases: { query: async () => ({ databases: ['postgres'] }) },
            getServerStatus: { query: mongoCalls },
            getCurrentOps: { query: async () => ({ operations: [] }) },
            operations: {
              query: async () => ({ provider: 'postgresql', sessions: [], seesAllSessions: true })
            }
          },
          providerProfiles: { list: { query: async () => [] }, get: { query: async () => null } }
        },
        events: createAppEvents(),
        now: () => Date.now(),
        toast: { success: vi.fn(), error: vi.fn() },
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
      } as never
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(c.api.adapter.value.providerId).toBe('postgresql');
      c.api.setMonitorView('operations');
      await vi.advanceTimersByTimeAsync(0);
      const child = c.api.slowQueries.value;
      expect(child?.operations.sessions).toBeDefined();
      // A stale push with no provider.
      tabGetQuery.setData(tab.id, () => ({ ...tab, providerId: undefined }) as never);
      await vi.advanceTimersByTimeAsync(0);
      expect(c.api.adapter.value.providerId).toBe('postgresql');
      expect(mongoCalls).not.toHaveBeenCalled();
      expect(c.api.slowQueries.value).toBe(child);
      // A body that names another engine for the connection: a new child with its spec.
      tabGetQuery.setData(
        tab.id,
        () => ({ ...tab, connectionId: 'review-mongo', providerId: undefined }) as never
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(c.api.adapter.value.providerId).toBe('mongodb');
      expect(c.api.slowQueries.value).not.toBe(child);
      expect(c.api.slowQueries.value?.operations.sessions).toBeUndefined();
      expect(c.api.history.value).toEqual([]);
    } finally {
      c.dispose();
    }
  });
});
