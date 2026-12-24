/**
 * The Operations view of a ClickHouse tab: the two-click Kill by query ID with the protected
 * confirm on a write-protected profile, and the query log mode (the read on entry, the order the
 * server reads by, the direction, the search, the 10-second floor, the step when the log is off).
 * MongoDB's profiler procedures stay unread.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { clickhouseOperations } from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorOperations';
import { QUERY_LOG_TRUNCATED_NOTICE } from '@renderer/features/clusterMonitor/slowQueries/queryLog/slowQueries.queryLog';
import { slowQueriesController } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.controller';
import type {
  ClickhouseLoggedQuery,
  ClickhouseOperations,
  ClickhouseQueryLog
} from '@shared/providers/monitor/monitorWire';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
});

const entry = (patch: Partial<ClickhouseLoggedQuery> = {}): ClickhouseLoggedQuery => ({
  host: 'ch-a',
  queryId: 'q-1',
  type: 'QueryFinish',
  eventTime: '2026-10-29T09:00:00.000Z',
  durationMs: 120,
  user: 'app',
  database: 'shop',
  readRows: 1_000,
  readBytes: 8_000,
  resultRows: 10,
  memoryBytes: 4_096,
  exceptionCode: null,
  exception: null,
  query: 'SELECT count() FROM orders',
  ...patch
});

const LOG: ClickhouseQueryLog = {
  provider: 'clickhouse',
  collectedAt: '2026-10-29T10:00:00.000Z',
  durationMs: 5,
  truncated: false,
  unavailable: null,
  entries: [
    entry(),
    entry({
      queryId: 'q-2',
      durationMs: 9_000,
      readRows: 10,
      memoryBytes: 900_000,
      query: 'INSERT INTO events SELECT 1'
    }),
    entry({
      host: 'ch-b',
      queryId: 'q-3',
      durationMs: 40,
      exceptionCode: 60,
      exception: 'Unknown table'
    })
  ]
};

const OPERATIONS: ClickhouseOperations = {
  provider: 'clickhouse',
  collectedAt: '2026-10-29T10:00:00.000Z',
  durationMs: 2,
  hostName: 'ch-a',
  cluster: 'events',
  truncated: false,
  processes: [
    {
      host: 'ch-a',
      queryId: 'q-live',
      user: 'app',
      database: 'shop',
      kind: 'Select',
      elapsedSeconds: 12,
      readRows: 1,
      readBytes: 1,
      memoryBytes: 1,
      address: null,
      isCancelled: false,
      query: 'SELECT sleepEachRow(1) FROM numbers(30)'
    }
  ]
};

function harness(
  options: { log?: () => ClickhouseQueryLog; writeProtection?: boolean; pollInterval?: number } = {}
) {
  vi.useFakeTimers();
  const reads: Array<{ sort: string }> = [];
  const signals: unknown[] = [];
  const asks: Array<Record<string, unknown>> = [];
  const mongo: string[] = [];
  const refuse = (name: string) => ({
    query: async () => {
      mongo.push(name);
      throw new Error(`${name} must not be read`);
    }
  });
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const c = createTestController(slowQueriesController, {
    props: {
      connectionId: 'ch-1',
      initialPollInterval: options.pollInterval ?? 1_000,
      initialIsPaused: false,
      operations: clickhouseOperations
    },
    deps: {
      trpc: {
        monitoring: {
          operations: { query: async () => OPERATIONS },
          statements: {
            query: async (input: { sort: string }) => {
              reads.push({ sort: input.sort });
              return (options.log ?? (() => LOG))();
            }
          },
          cancelOperation: {
            mutate: async (input: unknown) => {
              signals.push(input);
              return { outcome: 'requested' as const };
            }
          },
          listDatabaseNames: refuse('listDatabaseNames'),
          getProfilerStatus: refuse('getProfilerStatus'),
          getProfilerData: refuse('getProfilerData')
        },
        providerProfiles: {
          list: { query: async () => [] },
          get: {
            query: async () => ({
              name: 'Events',
              settings: { writeProtection: options.writeProtection ?? false }
            })
          }
        }
      },
      toast,
      confirm: {
        ask: vi.fn(async (props: Record<string, unknown>) => {
          asks.push(props);
          return true;
        })
      },
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      now: () => Date.now()
    } as never
  });
  const queryLog = c.api.queryLog;
  if (!queryLog) throw new Error('a ClickHouse tab has the query log mode');
  return { c, queryLog, reads, signals, asks, toast, mongo };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe('Kill', () => {
  it('two clicks send the query ID; the toast says requested', async () => {
    const h = harness();
    try {
      await settle();
      h.c.api.handleKillClick('q-live', 'shop');
      h.c.api.handleKillClick('q-live', 'shop');
      await settle();
      expect(h.signals).toEqual([
        { connectionId: 'ch-1', queryId: 'q-live', action: 'kill', host: 'ch-a' }
      ]);
      expect(h.asks).toEqual([]);
      expect(h.toast.success).toHaveBeenCalledWith('Kill requested for query q-live');
    } finally {
      h.c.dispose();
    }
  });

  it('a write-protected profile asks the protected confirm and sends the flag', async () => {
    const h = harness({ writeProtection: true });
    try {
      await settle();
      h.c.api.handleKillClick('q-live', 'shop');
      h.c.api.handleKillClick('q-live', 'shop');
      await settle();
      expect(h.asks[0]).toMatchObject({
        title: 'Kill Query',
        confirmLabel: 'Kill Query Anyway',
        protection: { connectionName: 'Events', dbName: 'shop' }
      });
      expect(h.signals[0]).toMatchObject({
        queryId: 'q-live',
        action: 'kill',
        bypassWriteProtection: true
      });
    } finally {
      h.c.dispose();
    }
  });
});

describe('the query log mode', () => {
  it('reads nothing before the mode opens, then by duration; no MongoDB profiler read', async () => {
    const h = harness();
    try {
      await settle();
      expect(h.reads).toEqual([]);
      h.c.api.setViewMode('profiler');
      await settle();
      expect(h.reads).toEqual([{ sort: 'duration' }]);
      expect(h.queryLog.rows.value.map((row) => row.queryId)).toEqual(['q-2', 'q-1', 'q-3']);
      expect(h.c.api.displayCount.value).toBe(3);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.mongo).toEqual([]);
      // Polled at most every 10 seconds, though the interval is 1 second.
      expect(h.reads.length).toBeLessThanOrEqual(4);
    } finally {
      h.c.dispose();
    }
  });

  it('another column reads by it; the same column turns the direction; the search filters', async () => {
    const h = harness();
    try {
      h.c.api.setViewMode('profiler');
      await settle();
      h.queryLog.toggleSort('memory');
      await settle();
      expect(h.reads.at(-1)).toEqual({ sort: 'memory' });
      expect(h.queryLog.rows.value[0]?.queryId).toBe('q-2');
      h.queryLog.toggleSort('memory');
      expect(h.queryLog.rows.value.at(-1)?.queryId).toBe('q-2');
      h.c.api.setNsFilter('ch-b');
      expect(h.queryLog.rows.value.map((row) => row.queryId)).toEqual(['q-3']);
    } finally {
      h.c.dispose();
    }
  });

  it('the log is off: the step, no rows; a cut list says so', async () => {
    const off = harness({
      log: () => ({
        ...LOG,
        entries: [],
        unavailable: {
          section: 'queryLog',
          reason: 'missing',
          hint: 'The server keeps no query log.'
        }
      })
    });
    try {
      off.c.api.setViewMode('profiler');
      await settle();
      expect(off.queryLog.unavailable.value?.reason).toBe('missing');
      expect(off.queryLog.rows.value).toEqual([]);
    } finally {
      off.c.dispose();
    }
    const cut = harness({ log: () => ({ ...LOG, truncated: true }) });
    try {
      cut.c.api.setViewMode('profiler');
      await settle();
      expect(cut.queryLog.notice.value).toBe(QUERY_LOG_TRUNCATED_NOTICE);
    } finally {
      cut.c.dispose();
    }
  });

  it('a query ID sent twice is two rows with their own keys', async () => {
    const h = harness({
      log: () => ({
        ...LOG,
        entries: [
          entry({ queryId: 'job-1', eventTime: '2026-10-29T09:00:00.000Z' }),
          entry({ queryId: 'job-1', eventTime: '2026-10-29T09:30:00.000Z' }),
          entry({ queryId: 'job-1', eventTime: '2026-10-29T09:30:00.000Z' })
        ]
      })
    });
    try {
      h.c.api.setViewMode('profiler');
      await settle();
      const keys = h.queryLog.rows.value.map((row) => row.key);
      expect(new Set(keys).size).toBe(3);
    } finally {
      h.c.dispose();
    }
  });
});
