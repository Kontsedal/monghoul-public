/**
 * Cancel and Terminate of a PostgreSQL session from the Operations view: the row's two-click
 * Cancel, Terminate behind the destructive confirm, the protected confirm and its flag on a
 * write-protected profile, and the server's answers as toasts.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { postgresqlOperations } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorOperations';
import { slowQueriesController } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.controller';
import type { PostgresqlSession } from '@shared/providers/monitor/monitorWire';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
});

const session = (patch: Partial<PostgresqlSession> = {}): PostgresqlSession => ({
  pid: 52_114,
  database: 'warehouse',
  user: 'app',
  application: 'api',
  client: 'local',
  backendStart: '2026-10-28T08:00:00.123Z',
  transactionStart: '2026-10-28T09:00:00.000Z',
  queryStart: '2026-10-28T09:01:00.000Z',
  state: 'active',
  waitEventType: null,
  waitEvent: null,
  durationSeconds: 12,
  transactionSeconds: 13,
  blockedBy: [],
  query: 'select pg_sleep(30)',
  ...patch
});

function harness(
  options: {
    writeProtection?: boolean;
    confirm?: boolean;
    answer?: () => Promise<{ outcome: 'requested' | 'ended' }>;
    /** The sessions each read answers; the two of `session()` when absent. */
    sessions?: () => PostgresqlSession[];
    pollInterval?: number;
  } = {}
) {
  vi.useFakeTimers();
  const signals: unknown[] = [];
  const asks: Array<Record<string, unknown>> = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const c = createTestController(slowQueriesController, {
    props: {
      connectionId: 'pg-1',
      initialPollInterval: options.pollInterval ?? 60_000,
      initialIsPaused: false,
      operations: postgresqlOperations
    },
    deps: {
      trpc: {
        monitoring: {
          operations: {
            query: async () => ({
              provider: 'postgresql',
              sessions: options.sessions?.() ?? [
                session(),
                session({ pid: 51_907, state: 'idle in transaction' })
              ],
              seesAllSessions: true,
              hidden: 0,
              truncated: false,
              durationMs: 1,
              collectedAt: new Date().toISOString()
            })
          },
          cancelOperation: {
            mutate: async (input: unknown) => {
              signals.push(input);
              return options.answer ? options.answer() : { outcome: 'requested' as const };
            }
          }
        },
        providerProfiles: {
          list: { query: async () => [] },
          get: {
            query: async () => ({
              name: 'Analytics',
              settings: { writeProtection: options.writeProtection ?? false }
            })
          }
        }
      },
      toast,
      confirm: {
        ask: vi.fn(async (props: Record<string, unknown>) => {
          asks.push(props);
          return options.confirm ?? true;
        })
      },
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      now: () => Date.now()
    } as never
  });
  return { c, signals, asks, toast };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe('Cancel', () => {
  it('two clicks send the pid and its start; the toast says requested', async () => {
    const h = harness();
    try {
      await settle();
      h.c.api.handleKillClick(52_114, 'warehouse');
      expect(h.signals).toEqual([]);
      h.c.api.handleKillClick(52_114, 'warehouse');
      await settle();
      expect(h.signals).toEqual([
        {
          connectionId: 'pg-1',
          pid: 52_114,
          backendStart: '2026-10-28T08:00:00.123Z',
          action: 'cancel'
        }
      ]);
      // No confirm on an unprotected profile: the second click is the confirm.
      expect(h.asks).toEqual([]);
      expect(h.toast.success).toHaveBeenCalledWith('Cancel requested for session 52114');
    } finally {
      h.c.dispose();
    }
  });

  it('the second click sends the session of the first: a reused pid is not cancelled', async () => {
    let start = '2026-10-28T08:00:00.123Z';
    let reads = 0;
    const h = harness({
      pollInterval: 1_000,
      sessions: () => {
        reads += 1;
        return [session({ backendStart: start })];
      }
    });
    try {
      await settle();
      h.c.api.handleKillClick(52_114, 'warehouse');
      // A new session takes pid 52114 before the second click, and a poll shows it.
      start = '2026-10-28T09:30:00.456Z';
      const before = reads;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(reads).toBeGreaterThan(before);
      h.c.api.handleKillClick(52_114, 'warehouse');
      await settle();
      expect(h.signals).toEqual([
        {
          connectionId: 'pg-1',
          pid: 52_114,
          backendStart: '2026-10-28T08:00:00.123Z',
          action: 'cancel'
        }
      ]);
    } finally {
      h.c.dispose();
    }
  });

  it('a write-protected profile asks the protected confirm and sends the flag', async () => {
    const h = harness({ writeProtection: true });
    try {
      await settle();
      h.c.api.handleKillClick(52_114, 'warehouse');
      h.c.api.handleKillClick(52_114, 'warehouse');
      await settle();
      expect(h.asks[0]).toMatchObject({
        title: 'Cancel Query',
        cancelLabel: 'Keep Running',
        variant: 'danger',
        protection: { connectionName: 'Analytics', dbName: 'warehouse' }
      });
      expect(h.signals[0]).toMatchObject({ action: 'cancel', bypassWriteProtection: true });
    } finally {
      h.c.dispose();
    }
  });

  it('a declined protected confirm sends nothing', async () => {
    const h = harness({ writeProtection: true, confirm: false });
    try {
      await settle();
      h.c.api.handleKillClick(52_114, 'warehouse');
      h.c.api.handleKillClick(52_114, 'warehouse');
      await settle();
      expect(h.signals).toEqual([]);
    } finally {
      h.c.dispose();
    }
  });
});

describe('Terminate', () => {
  it('always asks the destructive confirm, then sends terminate', async () => {
    const h = harness();
    try {
      await settle();
      h.c.api.handleTerminate(51_907);
      await settle();
      expect(h.asks[0]).toMatchObject({
        title: 'Terminate Session',
        confirmLabel: 'Terminate Session',
        cancelLabel: 'Keep Session',
        variant: 'danger'
      });
      expect(String(h.asks[0]?.['message'])).toContain('rolls back its open transaction');
      expect(h.signals).toEqual([
        {
          connectionId: 'pg-1',
          pid: 51_907,
          backendStart: '2026-10-28T08:00:00.123Z',
          action: 'terminate'
        }
      ]);
      expect(h.toast.success).toHaveBeenCalledWith('Terminate requested for session 51907');
    } finally {
      h.c.dispose();
    }
  });

  it("the server's answers: ended is news, a refusal is the error in its words", async () => {
    const ended = harness({ answer: async () => ({ outcome: 'ended' }) });
    try {
      await settle();
      ended.c.api.handleTerminate(51_907);
      await settle();
      expect(ended.toast.info).toHaveBeenCalledWith('Session 51907 had already ended');
    } finally {
      ended.c.dispose();
    }
    const denied = harness({
      answer: async () => {
        throw new Error(
          'The connected role cannot signal session 51907. It needs pg_signal_backend'
        );
      }
    });
    try {
      await settle();
      denied.c.api.handleTerminate(51_907);
      await settle();
      expect(denied.toast.error).toHaveBeenCalledWith('Failed to terminate the session', {
        detail: 'The connected role cannot signal session 51907. It needs pg_signal_backend'
      });
    } finally {
      denied.c.dispose();
    }
  });

  it('a session no longer in the list says so and sends nothing', async () => {
    const h = harness();
    try {
      await settle();
      h.c.api.handleTerminate(99);
      await settle();
      expect(h.signals).toEqual([]);
      expect(h.toast.info).toHaveBeenCalledWith('Session 99 is not in the list any more');
    } finally {
      h.c.dispose();
    }
  });
});
