import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { startTransportGeneration } from '@sidecar/mcp/transport/transportGeneration';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { type OuterOutcome, runOuterOperation } from '@sidecar/operations/outerOperation';
import { FAILURE_LINGER_MS } from '@sidecar/operations/withOperation';
import { subscribe } from '@sidecar/platform/eventBus';
import { recordingOwner } from '@tests/helpers/app/logRows';
import { rejection } from '@tests/helpers/rejection';

/**
 * The outer operation a feature borrows: one registration, one outcome to the entry's log hook, and
 * every cleanup on each exit.
 */

const user = { kind: 'user' } as const;

function setup() {
  const model = new OperationsModel();
  const outcomes: OuterOutcome[] = [];
  const log = (outcome: OuterOutcome) => {
    outcomes.push(outcome);
  };
  return { model, outcomes, log };
}

describe('runOuterOperation', () => {
  it('registers once with the connection, the revision, the target and the owner, and completes', async () => {
    const { model, outcomes, log } = setup();
    let seen: unknown;
    const result = await runOuterOperation(
      model,
      {
        id: 'op-1',
        kind: 'admin',
        title: 'Drop orders',
        connectionId: 'p1',
        targetConnectionId: 'p2',
        configRevision: 3,
        owner: user,
        log
      },
      async (context) => {
        seen = model.getAll().find((op) => op.id === context.operationId);
        expect(context.owner).toEqual(user);
        expect(context.signal.aborted).toBe(false);
        return 42;
      }
    );
    expect(result).toBe(42);
    expect(seen).toMatchObject({
      id: 'op-1',
      kind: 'admin',
      connectionId: 'p1',
      status: 'running'
    });
    expect(model.getAll().find((op) => op.id === 'op-1')?.status).toBe('completed');
    expect(outcomes.map((o) => o.status)).toEqual(['completed']);
  });

  it('a failure marks the row failed, reports one failed outcome and rethrows', async () => {
    const { model, outcomes, log } = setup();
    const error = await rejection(
      runOuterOperation(model, { id: 'op-2', kind: 'stats', title: 't', owner: user, log }, () =>
        Promise.reject(new Error('the read failed'))
      )
    );
    expect((error as Error).message).toBe('the read failed');
    expect(model.getAll().find((op) => op.id === 'op-2')?.status).toBe('failed');
    expect(outcomes).toEqual([
      expect.objectContaining({ status: 'failed', error: expect.any(Error) })
    ]);
  });

  it('a stop aborts the signal, reports one cancelled outcome and rejects with the reason', async () => {
    const { model, outcomes, log } = setup();
    const running = runOuterOperation(
      model,
      { id: 'op-3', kind: 'admin', title: 't', connectionId: 'p1', owner: user, log },
      (context) =>
        new Promise((_resolve, reject) => {
          context.signal.addEventListener('abort', () => reject(context.signal.reason));
        })
    );
    await Bun.sleep(1);
    model.stop('op-3');
    const error = await rejection(running);
    expect((error as Error).message).toBe('Operation cancelled');
    expect(model.getAll().find((op) => op.id === 'op-3')?.status).toBe('cancelled');
    expect(outcomes.map((o) => o.status)).toEqual(['cancelled']);
  });

  it('work that ends after a stop still counts as cancelled, once', async () => {
    const { model, outcomes, log } = setup();
    const running = runOuterOperation(
      model,
      { id: 'op-4', kind: 'admin', title: 't', owner: user, log },
      async () => {
        await Bun.sleep(5);
        return 'done anyway';
      }
    );
    model.stop('op-4');
    await rejection(running);
    expect(outcomes.map((o) => o.status)).toEqual(['cancelled']);
  });

  it('runs every cleanup on each exit, last registered first, and a failing one changes nothing', async () => {
    for (const ending of ['completes', 'fails'] as const) {
      const { model, outcomes, log } = setup();
      const ran: string[] = [];
      const run = runOuterOperation(
        model,
        { kind: 'admin', title: 't', owner: user, log },
        async (context) => {
          context.registerResourceCleanup(() => {
            ran.push('first');
          });
          context.registerResourceCleanup(() => {
            ran.push('second');
            throw new Error('the cleanup failed');
          });
          if (ending === 'fails') throw new Error('the work failed');
          return 'ok';
        }
      );
      if (ending === 'fails') await rejection(run);
      else expect(await run).toBe('ok');
      expect(ran).toEqual(['second', 'first']);
      expect(outcomes.map((o) => o.status)).toEqual([ending === 'fails' ? 'failed' : 'completed']);
    }
  });

  it('a log hook that fails changes no outcome', async () => {
    const { model } = setup();
    const result = await runOuterOperation(
      model,
      {
        kind: 'stats',
        title: 't',
        owner: user,
        log: () => {
          throw new Error('the log store is down');
        }
      },
      async () => 'ok'
    );
    expect(result).toBe('ok');
  });

  it('a disconnect of the connection stops it through the registry', async () => {
    const { model, outcomes, log } = setup();
    const running = runOuterOperation(
      model,
      { kind: 'admin', title: 't', connectionId: 'p1', owner: user, log },
      (context) =>
        new Promise((_resolve, reject) => {
          context.signal.addEventListener('abort', () => reject(context.signal.reason));
        })
    );
    await Bun.sleep(1);
    expect(model.stopProfileWork('p1', 'user')).toBe(1);
    await rejection(running);
    expect(outcomes.map((o) => o.status)).toEqual(['cancelled']);
  });

  it("an MCP owner's operation stops with its transport generation, a user's does not", async () => {
    const { model, outcomes, log } = setup();
    const wait = (id: string, owner: Parameters<typeof runOuterOperation>[1]['owner']) =>
      runOuterOperation(
        model,
        { id, kind: 'stats', title: 't', owner, log },
        (context) =>
          new Promise((_resolve, reject) => {
            context.signal.addEventListener('abort', () => reject(context.signal.reason));
          })
      );
    // A fresh generation: an earlier file in the same process may have ended a fixed one.
    const generation = startTransportGeneration();
    const mcp = wait('mcp-op', { kind: 'mcp', transportGeneration: generation, sessionId: null });
    const userRun = wait('user-op', user);
    await Bun.sleep(1);
    expect(model.stopByTransportGeneration(generation)).toBe(1);
    await rejection(mcp);
    expect(model.getAll().find((op) => op.id === 'user-op')?.status).toBe('running');
    model.stop('user-op');
    await rejection(userRun);
    expect(outcomes.map((o) => o.status)).toEqual(['cancelled', 'cancelled']);
  });

  it('a registration that stops at once does not call the work', async () => {
    const { model, outcomes, log } = setup();
    model.closeConnection('p1');
    let called = false;
    const error = await rejection(
      runOuterOperation(
        model,
        { kind: 'admin', title: 't', connectionId: 'p1', owner: user, log },
        async () => {
          called = true;
          return 'ran';
        }
      )
    );
    expect((error as Error).message).toBe('Operation cancelled');
    expect(called).toBe(false);
    expect(outcomes.map((o) => o.status)).toEqual(['cancelled']);
  });

  it('a cleanup registered after the end runs at once', async () => {
    const { model, log } = setup();
    let register: ((cleanup: () => void) => void) | undefined;
    const running = runOuterOperation(
      model,
      { id: 'op-late', kind: 'admin', title: 't', owner: user, log },
      (context) => {
        register = context.registerResourceCleanup;
        return new Promise((_resolve, reject) => {
          context.signal.addEventListener('abort', () => reject(context.signal.reason));
        });
      }
    );
    await Bun.sleep(1);
    model.stop('op-late');
    await rejection(running);
    let closed = false;
    register?.(() => {
      closed = true;
    });
    await Bun.sleep(1);
    expect(closed).toBe(true);
  });
});

describe('runOuterOperation settles the row as withOperation does', () => {
  let events: { type: string }[];
  let unsubscribe: () => void;

  beforeEach(() => {
    jest.useFakeTimers();
    events = [];
    unsubscribe = subscribe((event) => events.push(event));
  });

  afterEach(() => {
    unsubscribe();
    jest.useRealTimers();
  });

  it('removes a failed row after the failure linger', async () => {
    const model = new OperationsModel();
    await rejection(
      runOuterOperation(model, { id: 'op-f', kind: 'stats', title: 't', owner: user }, () =>
        Promise.reject(new Error('the read failed'))
      )
    );
    jest.advanceTimersByTime(FAILURE_LINGER_MS - 1);
    expect(model.has('op-f')).toBe(true);
    jest.advanceTimersByTime(1);
    expect(model.has('op-f')).toBe(false);
  });

  it('is quiet by default: a cancel and a failure show no toast', async () => {
    const model = new OperationsModel();
    const running = runOuterOperation(
      model,
      { id: 'op-c', kind: 'admin', title: 't', owner: user },
      (context) =>
        new Promise((_resolve, reject) => {
          context.signal.addEventListener('abort', () => reject(context.signal.reason));
        })
    );
    model.stop('op-c');
    await rejection(running);
    await rejection(
      runOuterOperation(model, { kind: 'stats', title: 't', owner: user }, () =>
        Promise.reject(new Error('the read failed'))
      )
    );
    expect(events.filter((event) => event.type === 'toast:show')).toEqual([]);
  });
});

/**
 * The outer operation's one log row: it begins when the operation registers and ends once with the
 * outcome, and a log store that fails changes no outcome.
 */
describe('runOuterOperation activity', () => {
  const begin = {
    providerId: 'mongodb',
    category: 'administration',
    action: 'drop',
    origin: 'user',
    source: 'sidebar',
    connectionId: 'p1',
    target: { kind: 'app', version: 1 }
  } as const;

  it('begins the row running before the work, and ends it once with the outcome', async () => {
    const { model } = setup();
    const { owner, logs } = recordingOwner();
    let during: unknown;
    const result = await runOuterOperation(
      model,
      { id: 'op-a', kind: 'admin', title: 't', owner: user, activity: { logs: owner, begin } },
      async () => {
        during = structuredClone(logs);
        return 'ok';
      }
    );
    expect(result).toBe('ok');
    expect(during).toEqual([{ ...begin, operationId: 'op-a', state: 'running' }]);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.end).toEqual({ state: 'success', durationMs: expect.any(Number) });
    expect(logs[0]?.end?.durationMs).toBeGreaterThanOrEqual(0);
    // One monotonic clock for the start and the end: a mixed pair is huge.
    expect(logs[0]?.end?.durationMs).toBeLessThan(60_000);
  });

  it('a failure ends the row as an error with the message; a stop ends it cancelled with no error', async () => {
    const { model } = setup();
    const { owner, logs } = recordingOwner();
    await rejection(
      runOuterOperation(
        model,
        { id: 'op-f', kind: 'admin', title: 't', owner: user, activity: { logs: owner, begin } },
        () => Promise.reject(new Error('ns not found'))
      )
    );
    const running = runOuterOperation(
      model,
      { id: 'op-c', kind: 'admin', title: 't', owner: user, activity: { logs: owner, begin } },
      (context) =>
        new Promise((_resolve, reject) => {
          context.signal.addEventListener('abort', () => reject(context.signal.reason));
        })
    );
    await Bun.sleep(1);
    model.stop('op-c');
    await rejection(running);
    expect(logs.map((log) => [log.operationId, log.end?.state, log.end?.error?.code])).toEqual([
      ['op-f', 'error', 'OPERATION_FAILED'],
      ['op-c', 'cancelled', undefined]
    ]);
    // A cancelled row keeps a NULL error.
    expect(logs[1]?.end?.error).toBeUndefined();
    expect(logs[0]?.end?.error?.message).toBe('ns not found');
  });

  it("the entry's finish fields go into the end, and may change its state", async () => {
    const { model } = setup();
    const { owner, logs } = recordingOwner();
    await runOuterOperation(
      model,
      {
        id: 'op-e',
        kind: 'export',
        title: 't',
        owner: user,
        activity: {
          logs: owner,
          begin,
          finish: (outcome) => ({
            counts: { returned: '3' },
            ...(outcome.status === 'completed' ? { state: 'unknown' as const } : {})
          })
        }
      },
      async () => 'ok'
    );
    expect(logs[0]?.end).toMatchObject({ state: 'unknown', counts: { returned: '3' } });
  });

  it('a begin that fails ends nothing, and a failed end changes no outcome', async () => {
    const { model, outcomes, log } = setup();
    let ends = 0;
    const broken = {
      begin: () => {
        throw new Error('database is locked');
      },
      finish: async () => {
        ends += 1;
        return true;
      }
    };
    expect(
      await runOuterOperation(
        model,
        { kind: 'stats', title: 't', owner: user, log, activity: { logs: broken, begin } },
        async () => 'first'
      )
    ).toBe('first');
    expect(ends).toBe(0);

    const { owner } = recordingOwner({ failFinish: () => true });
    expect(
      await runOuterOperation(
        model,
        { kind: 'stats', title: 't', owner: user, log, activity: { logs: owner, begin } },
        async () => 'second'
      )
    ).toBe('second');
    // The entry's own hook still runs after a failed end.
    expect(outcomes.map((o) => o.status)).toEqual(['completed', 'completed']);
  });

  it("an end that fails, or an entry's finish that throws, still ends the row with the outcome", async () => {
    const { model } = setup();
    let fails = 1;
    const { owner, logs } = recordingOwner({ failFinish: () => fails-- > 0 });
    await rejection(
      runOuterOperation(
        model,
        { id: 'op-b', kind: 'export', title: 't', owner: user, activity: { logs: owner, begin } },
        () => Promise.reject(new Error('disk full'))
      )
    );
    const thrown = recordingOwner();
    expect(
      await runOuterOperation(
        model,
        {
          id: 'op-t',
          kind: 'export',
          title: 't',
          owner: user,
          activity: {
            logs: thrown.owner,
            begin,
            finish: () => {
              throw new Error('a bad field');
            }
          }
        },
        async () => 'written'
      )
    ).toBe('written');
    expect(logs[0]?.end).toMatchObject({
      state: 'error',
      error: { code: 'OPERATION_FAILED', message: 'disk full' }
    });
    expect(thrown.logs[0]?.end).toMatchObject({ state: 'success' });
  });

  it('a registration that stops at once begins the row and ends it cancelled', async () => {
    const { model } = setup();
    model.closeConnection('p1');
    const { owner, logs } = recordingOwner();
    await rejection(
      runOuterOperation(
        model,
        {
          id: 'op-r',
          kind: 'admin',
          title: 't',
          connectionId: 'p1',
          owner: user,
          activity: { logs: owner, begin }
        },
        async () => 'ran'
      )
    );
    expect(logs.map((log) => [log.operationId, log.state, log.end?.state])).toEqual([
      ['op-r', 'running', 'cancelled']
    ]);
  });
});
