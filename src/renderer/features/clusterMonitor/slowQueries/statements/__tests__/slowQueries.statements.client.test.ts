/**
 * The Statements mode of a PostgreSQL tab: the read on entry, the order the server cuts by, the
 * direction on the same rows, the search, the 10-second floor of the poll, the pause, the notices,
 * and the steps when the extension is not ready. It never reads MongoDB's profiler procedures.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { postgresqlOperations } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorOperations';
import { slowQueriesController } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.controller';
import {
  hiddenTextNotice,
  STATEMENTS_TRUNCATED_NOTICE
} from '@renderer/features/clusterMonitor/slowQueries/statements/slowQueries.statements';
import type {
  MonitorStatementList,
  PostgresqlStatement
} from '@shared/providers/monitor/monitorWire';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
});

const statement = (patch: Partial<PostgresqlStatement> = {}): PostgresqlStatement => ({
  queryId: '101',
  databaseId: '16384',
  userId: '10',
  toplevel: true,
  database: 'warehouse',
  user: 'app',
  calls: 10,
  totalTimeMs: 100,
  meanTimeMs: 10,
  minTimeMs: 1,
  maxTimeMs: 40,
  rows: 10,
  sharedBlocksHit: 90,
  sharedBlocksRead: 10,
  tempBlocksWritten: 0,
  blockReadTimeMs: 0,
  blockWriteTimeMs: 0,
  query: 'SELECT * FROM orders WHERE id = $1',
  ...patch
});

const READY: MonitorStatementList = {
  provider: 'postgresql',
  collectedAt: '2026-10-28T10:00:00.000Z',
  durationMs: 4,
  extension: { collectedAt: '2026-10-28T10:00:00.000Z', version: '1.12', schema: 'public' },
  statements: [
    statement(),
    statement({ queryId: '202', calls: 500, totalTimeMs: 50, query: 'UPDATE stock SET n = $1' }),
    statement({ queryId: null, user: 'other', calls: 3, totalTimeMs: 400, query: null })
  ],
  truncated: false,
  hidden: 1,
  unavailable: null
};

function harness(answer: () => MonitorStatementList = () => READY, pollInterval = 1_000) {
  vi.useFakeTimers();
  const reads: Array<{ sort: string }> = [];
  const mongo: string[] = [];
  const refuse = (name: string) => ({
    query: async () => {
      mongo.push(name);
      throw new Error(`${name} must not be read`);
    }
  });
  const c = createTestController(slowQueriesController, {
    props: {
      connectionId: 'pg-1',
      initialPollInterval: pollInterval,
      initialIsPaused: false,
      operations: postgresqlOperations
    },
    deps: {
      trpc: {
        monitoring: {
          operations: {
            query: async () => ({
              provider: 'postgresql',
              sessions: [],
              seesAllSessions: true,
              hidden: 0,
              truncated: false,
              durationMs: 1,
              collectedAt: new Date().toISOString()
            })
          },
          statements: {
            query: async (input: { sort: string }) => {
              reads.push({ sort: input.sort });
              return answer();
            }
          },
          listDatabaseNames: refuse('listDatabaseNames'),
          getProfilerStatus: refuse('getProfilerStatus'),
          getProfilerData: refuse('getProfilerData')
        }
      },
      toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
      confirm: { ask: vi.fn(async () => true) },
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      now: () => Date.now()
    } as never
  });
  const statements = c.api.statements;
  if (!statements) throw new Error('a PostgreSQL tab has the Statements mode');
  return { c, statements, reads, mongo };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe('the Statements mode', () => {
  it('reads nothing before the mode opens, then the first 200 by total time', async () => {
    const h = harness();
    try {
      await settle();
      expect(h.reads).toEqual([]);
      h.c.api.setViewMode('profiler');
      await settle();
      expect(h.reads).toEqual([{ sort: 'totalTime' }]);
      expect(h.statements.rows.value.map((row) => row.queryId)).toEqual([null, '101', '202']);
      expect(h.c.api.displayCount.value).toBe(3);
      expect(h.statements.notice.value).toBe(hiddenTextNotice(1));
      expect(h.statements.version.value).toBe('1.12');
      // MongoDB's profiler procedures refuse a PostgreSQL profile: none is read.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.mongo).toEqual([]);
    } finally {
      h.c.dispose();
    }
  });

  it('another column reads the list by it; the same column turns the direction over', async () => {
    const h = harness();
    try {
      h.c.api.setViewMode('profiler');
      await settle();
      h.statements.toggleSort('calls');
      await settle();
      expect(h.reads.at(-1)).toEqual({ sort: 'calls' });
      expect(h.statements.rows.value.map((row) => row.calls)).toEqual([500, 10, 3]);
      const count = h.reads.length;
      h.statements.toggleSort('calls');
      await settle();
      expect(h.reads.length).toBe(count);
      expect(h.statements.sort.value).toEqual({ key: 'calls', dir: 'asc' });
      expect(h.statements.rows.value.map((row) => row.calls)).toEqual([3, 10, 500]);
    } finally {
      h.c.dispose();
    }
  });

  it('the search filters by the text, the database and the user', async () => {
    const h = harness();
    try {
      h.c.api.setViewMode('profiler');
      await settle();
      h.c.api.setNsFilter('stock');
      expect(h.statements.rows.value.map((row) => row.queryId)).toEqual(['202']);
      h.c.api.setNsFilter('OTHER');
      expect(h.statements.rows.value.map((row) => row.queryId)).toEqual([null]);
      expect(h.c.api.isFiltered.value).toBe(true);
    } finally {
      h.c.dispose();
    }
  });

  it('polls every 10 seconds at most, and not while paused or in another mode', async () => {
    const h = harness();
    try {
      h.c.api.setViewMode('profiler');
      await settle();
      await vi.advanceTimersByTimeAsync(9_000);
      expect(h.reads).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.reads).toHaveLength(2);
      h.c.api.isPaused.set(true);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.reads).toHaveLength(2);
      // The resume reads at once.
      h.c.api.isPaused.set(false);
      await settle();
      expect(h.reads).toHaveLength(3);
      h.c.api.setViewMode('live');
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.reads).toHaveLength(3);
      // The return shows the kept rows and reads once.
      h.c.api.setViewMode('profiler');
      expect(h.statements.rows.value).toHaveLength(3);
      await settle();
      expect(h.reads).toHaveLength(4);
    } finally {
      h.c.dispose();
    }
  });

  it('not ready: the steps, no rows and no notice', async () => {
    const steps = 'pg_stat_statements is not enabled. Add pg_stat_statements to ...';
    const h = harness(() => ({
      ...READY,
      extension: null,
      statements: [],
      hidden: 0,
      unavailable: { section: 'statements', reason: 'missing', hint: steps }
    }));
    try {
      h.c.api.setViewMode('profiler');
      await settle();
      expect(h.statements.unavailable.value).toEqual({
        section: 'statements',
        reason: 'missing',
        hint: steps
      });
      expect(h.statements.rows.value).toEqual([]);
      expect(h.statements.notice.value).toBeNull();
    } finally {
      h.c.dispose();
    }
  });

  it('a cut list says so, and a row expands by its key', async () => {
    const h = harness(() => ({ ...READY, hidden: 0, truncated: true }));
    try {
      h.c.api.setViewMode('profiler');
      await settle();
      expect(h.statements.notice.value).toBe(STATEMENTS_TRUNCATED_NOTICE);
      const key = h.statements.rows.value[1]?.key ?? '';
      expect(key).toBe('101:16384:10:top');
      h.statements.toggleExpand(key);
      expect(h.statements.expanded.value).toBe(key);
      h.statements.toggleExpand(key);
      expect(h.statements.expanded.value).toBeNull();
    } finally {
      h.c.dispose();
    }
  });

  it('the same query at the top level and in a function are two rows with their own keys', async () => {
    const h = harness(() => ({
      ...READY,
      hidden: 0,
      statements: [statement(), statement({ toplevel: false, calls: 4, totalTimeMs: 40 })]
    }));
    try {
      h.c.api.setViewMode('profiler');
      await settle();
      const keys = h.statements.rows.value.map((row) => row.key);
      expect(keys).toEqual(['101:16384:10:top', '101:16384:10:nested']);
      h.statements.toggleExpand(keys[0] ?? '');
      expect(h.statements.expanded.value).toBe('101:16384:10:top');
    } finally {
      h.c.dispose();
    }
  });
});
