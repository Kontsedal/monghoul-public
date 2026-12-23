/**
 * The PostgreSQL Operations view: the sessions as table rows, the notice of a role that sees its
 * own sessions only, and the operations controller over `monitoring.operations`: the filters as the
 * query's key, the blocked-only switch, the sort by duration, the blocked-by link, and History,
 * which records a pid's next statement as a new row.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  OWN_SESSIONS_NOTICE,
  postgresqlOperations,
  TRUNCATED_NOTICE,
  toList,
  toOperation
} from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorOperations';
import { slowQueriesController } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.controller';
import type {
  PostgresqlOperations,
  PostgresqlSession
} from '@shared/providers/monitor/monitorWire';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function session(pid: number, patch: Partial<PostgresqlSession> = {}): PostgresqlSession {
  return {
    pid,
    database: 'warehouse',
    user: 'app',
    application: 'api',
    client: '10.0.0.7',
    backendStart: '2026-10-28T08:00:00.000Z',
    transactionStart: '2026-10-28T09:00:00.000Z',
    queryStart: `2026-10-28T09:00:0${pid % 10}.000Z`,
    state: 'active',
    waitEventType: null,
    waitEvent: null,
    durationSeconds: 2,
    transactionSeconds: 3,
    blockedBy: [],
    query: `SELECT ${pid}`,
    ...patch
  };
}

function list(sessions: PostgresqlSession[], patch: Partial<PostgresqlOperations> = {}) {
  return {
    provider: 'postgresql' as const,
    collectedAt: '2026-10-28T09:14:00.000Z',
    durationMs: 3,
    sessions,
    truncated: false,
    hidden: 0,
    seesAllSessions: true,
    ...patch
  };
}

describe('the sessions as rows', () => {
  it('a session waiting for a lock: the pid, the state, the database, the wait, the blockers', () => {
    const op = toOperation(
      session(7, { waitEventType: 'Lock', waitEvent: 'relation', blockedBy: [8, 9] })
    );
    expect(op).toMatchObject({
      opid: 7,
      key: '7@2026-10-28T09:00:07.000Z:run',
      type: 'active',
      namespace: 'warehouse',
      durationSecs: 2,
      commandShape: 'SELECT 7',
      rawCommand: null,
      waitingForLock: true,
      blockedBy: [8, 9],
      fields: { user: 'app', wait: 'Lock: relation', transaction: '3.0s', blockedBy: '8, 9' }
    });
    // Nothing reported is null, never 0 or an empty text.
    expect(toOperation(session(1, { transactionSeconds: null })).fields).toMatchObject({
      wait: null,
      transaction: null,
      blockedBy: null
    });
  });

  it('the notice: own sessions only, a cut list, or none', () => {
    expect(toList(list([])).notice).toBeNull();
    expect(toList(list([], { seesAllSessions: false })).notice).toBe(OWN_SESSIONS_NOTICE);
    expect(toList(list([], { seesAllSessions: false, truncated: true })).notice).toBe(
      `${OWN_SESSIONS_NOTICE} ${TRUNCATED_NOTICE}`
    );
  });

  it('the words: Live and History, no Statements yet, Cancel and Terminate, SQL in the detail', () => {
    expect(postgresqlOperations.modes).toEqual({
      live: 'Live',
      history: 'History',
      log: 'Statements'
    });
    expect(postgresqlOperations.kill?.verb).toBe('Cancel');
    expect(postgresqlOperations.kill?.when?.({ type: 'active' })).toBe(true);
    expect(postgresqlOperations.kill?.when?.({ type: 'idle in transaction' })).toBe(false);
    expect(postgresqlOperations.terminate?.label).toBe('Terminate session');
    expect(postgresqlOperations.columns.map((c) => [c.key, c.sortKey])).toEqual([
      ['target', 'namespace'],
      ['duration', 'duration'],
      ['field:wait', 'field:wait'],
      ['blockedBy', 'field:blockedBy']
    ]);
    expect(postgresqlOperations.detail).toMatchObject({ idLabel: 'PID', language: 'sql' });
  });
});

function makeDeps() {
  const calls: unknown[] = [];
  let respond: () => PostgresqlOperations = () => list([]);
  const deps = {
    trpc: {
      monitoring: {
        operations: {
          query: async (input: unknown) => {
            calls.push(input);
            return respond();
          }
        },
        getCurrentOps: {
          query: async () => {
            throw new Error('getCurrentOps must not run for PostgreSQL');
          }
        }
      },
      providerProfiles: { list: { query: async () => [] }, get: { query: async () => null } }
    },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => Date.now()
  } as unknown as Record<string, unknown>;
  return {
    deps,
    calls,
    setResponse: (fn: () => PostgresqlOperations) => {
      respond = fn;
    }
  };
}

function build(deps: Record<string, unknown>) {
  return createTestController(slowQueriesController, {
    deps: deps as never,
    props: {
      connectionId: 'pg-1',
      initialPollInterval: 1000,
      initialIsPaused: false,
      operations: postgresqlOperations
    }
  });
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const BLOCKED = list([
  session(7, { waitEventType: 'Lock', waitEvent: 'relation', blockedBy: [8], durationSeconds: 4 }),
  session(8, { state: 'idle in transaction', durationSeconds: 40 }),
  session(9, { durationSeconds: 1 })
]);

describe('the operations controller over monitoring.operations', () => {
  it('reads the Live list with the filters as its key, longest first', async () => {
    const h = makeDeps();
    h.setResponse(() => BLOCKED);
    const c = build(h.deps);
    await settle();
    expect(h.calls.at(-1)).toEqual({
      connectionId: 'pg-1',
      minDurationSecs: 0,
      includeIdleInTransaction: true
    });
    expect(c.api.filtered.value.map((op) => op.opid)).toEqual([8, 7, 9]);
    // The duration filter and the idle in transaction switch go to the server.
    c.api.setMinDurationSecs(5);
    await settle();
    expect(h.calls.at(-1)).toMatchObject({ minDurationSecs: 5 });
    c.api.toggleExcludeInternal();
    await settle();
    expect(h.calls.at(-1)).toMatchObject({ includeIdleInTransaction: false });
    c.dispose();
  });

  it('the blocked-only switch keeps the rows another session blocks', async () => {
    const h = makeDeps();
    h.setResponse(() => BLOCKED);
    const c = build(h.deps);
    await settle();
    c.api.toggleBlockedOnly();
    expect(c.api.filtered.value.map((op) => op.opid)).toEqual([7]);
    expect(c.api.isFiltered.value).toBe(true);
    c.api.toggleBlockedOnly();
    expect(c.api.filtered.value).toHaveLength(3);
    c.dispose();
  });

  it('sorts by the wait and by the blockers, a row with none last', async () => {
    const h = makeDeps();
    h.setResponse(() => BLOCKED);
    const c = build(h.deps);
    await settle();
    c.api.toggleOpsSort('field:wait');
    expect(c.api.filtered.value[0]?.opid).toBe(7);
    c.api.toggleOpsSort('duration');
    c.api.toggleOpsSort('duration');
    expect(c.api.filtered.value.map((op) => op.opid)).toEqual([9, 7, 8]);
    c.dispose();
  });

  it('the blocked-by link opens the blocker, clearing a filter that hides it', async () => {
    const h = makeDeps();
    h.setResponse(() => BLOCKED);
    const c = build(h.deps);
    await settle();
    c.api.toggleBlockedOnly();
    c.api.setNsFilter('nothing');
    c.api.handleShowOperation(8);
    // The row's key, which names its statement and phase.
    expect(c.api.expandedOp.value).toBe('8@2026-10-28T09:00:08.000Z:idle');
    expect(c.api.blockedOnly.value).toBe(false);
    expect(c.api.nsFilter.value).toBe('');
    expect(c.api.filtered.value.some((op) => op.opid === 8)).toBe(true);
    c.dispose();
  });

  it('the own-sessions notice comes with the answer', async () => {
    const h = makeDeps();
    h.setResponse(() => list([session(1)], { seesAllSessions: false, hidden: 4 }));
    const c = build(h.deps);
    await settle();
    expect(c.api.opsNotice.value).toBe(OWN_SESSIONS_NOTICE);
    c.dispose();
  });

  it("History records a pid's next statement as a new row", async () => {
    const h = makeDeps();
    h.setResponse(() => list([session(5, { durationSeconds: 3 })]));
    const c = build(h.deps);
    await settle();
    // The statement ends; the same pid runs another one.
    h.setResponse(() => list([]));
    await vi.advanceTimersByTimeAsync(1000);
    h.setResponse(() =>
      list([session(5, { durationSeconds: 2, queryStart: '2026-10-28T09:10:00.000Z' })])
    );
    await vi.advanceTimersByTimeAsync(1000);
    const rows = [...c.api.history.value.values()];
    expect(rows.map((row) => [row.opid, row.completedAt === null])).toEqual([
      [5, false],
      [5, true]
    ]);
    c.dispose();
  });
});
