import { describe, expect, it } from 'bun:test';
import type { PostgresqlLease } from '@sidecar/providers/postgresql/client/postgresqlLeases';
import type { RunIdentity } from '@sidecar/providers/postgresql/run/postgresqlRunIdentity';
import {
  RUN_STOPPED,
  StepTracker,
  type StopState,
  settleStop
} from '@sidecar/providers/postgresql/run/postgresqlStop';
import { rejection } from '@tests/helpers/rejection';
import type pg from 'pg';

/**
 * The stop of a read with no server: the step tracker and the settle's order, grace and
 * confirmations. The live cases are
 * `tests/integration/providers/postgresql/run/postgresqlStop.integration.test.ts`.
 */

const IDENTITY: RunIdentity = {
  pid: 42,
  backendStartMicros: '1',
  transactionStartMicros: '2',
  applicationName: 'monghoul-run-x',
  serverVersion: 180000
};

const never = () => new Promise<never>(() => {});

/** A lease whose control client answers what `control` does, and which records its release. */
function fakeLease(control: (command: string) => Promise<unknown>) {
  const released: boolean[] = [];
  const asked: string[] = [];
  const client = {
    query: async (text: string) => {
      asked.push(text);
      return control(text);
    }
  } as unknown as pg.Client;
  const lease = {
    client: {} as pg.Client,
    connectionId: 'c',
    database: 'd',
    control: (command: (c: pg.Client, s: AbortSignal) => Promise<unknown>) =>
      command(client, new AbortController().signal),
    release: (reuse: boolean) => released.push(reuse)
  } as unknown as PostgresqlLease;
  return { lease, released, asked };
}

function state(over: Partial<StopState> & Pick<StopState, 'lease' | 'tracker'>): StopState {
  return {
    identity: IDENTITY,
    dispatched: true,
    begun: true,
    cleanup: async () => true,
    graceMs: 300,
    ...over
  };
}

describe('the step tracker', () => {
  it('a stop rejects the step with RUN_STOPPED and keeps its query as the one in flight', async () => {
    const tracker = new StepTracker();
    const abort = new AbortController();
    let finish!: (value: string) => void;
    const query = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const stepped = tracker.step(query, abort.signal);
    abort.abort(new Error('stop'));
    expect(await rejection<unknown>(stepped)).toBe(RUN_STOPPED);
    expect(tracker.inFlight).toBe(query);
    finish('done');
    await query;
    await Bun.sleep(0);
    expect(tracker.inFlight).toBeNull();
  });

  it('a step after the stop is rejected at once, and its query still gets a handler', async () => {
    const tracker = new StepTracker();
    const abort = new AbortController();
    abort.abort(new Error('stop'));
    const failing = Promise.reject(new Error('late'));
    expect(await rejection<unknown>(tracker.step(failing, abort.signal))).toBe(RUN_STOPPED);
  });

  it('a step with no stop answers its own value or error', async () => {
    const tracker = new StepTracker();
    const signal = new AbortController().signal;
    expect(await tracker.step(Promise.resolve(7), signal)).toBe(7);
    const failure = new Error('server');
    expect(await rejection<unknown>(tracker.step(Promise.reject(failure), signal))).toBe(failure);
  });
});

describe('the settle', () => {
  it('cancels on the server in a transaction with its own timeout, waits, cleans up: server-confirmed', async () => {
    const tracker = new StepTracker();
    let finish!: () => void;
    tracker.inFlight = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const order: string[] = [];
    const { lease, released, asked } = fakeLease(async (text) => {
      if (/pg_cancel_backend/.test(text)) {
        order.push('cancel');
        setTimeout(finish, 10);
        return { rows: [{ sent: true }] };
      }
      return { rows: [] };
    });
    const confirmation = await settleStop(
      state({
        lease,
        tracker,
        cleanup: async () => {
          order.push('cleanup');
          return true;
        }
      })
    );
    expect(confirmation).toBe('server-confirmed');
    expect(order).toEqual(['cancel', 'cleanup']);
    expect(released).toEqual([true]);
    expect(asked[0]).toBe('BEGIN');
    expect(asked[1]).toContain("set_config('statement_timeout'");
    expect(asked.at(-1)).toBe('COMMIT');
  });

  it('a step that already settled needs no cancel', async () => {
    const tracker = new StepTracker();
    const { lease, released, asked } = fakeLease(async () => ({ rows: [] }));
    expect(await settleStop(state({ lease, tracker }))).toBe('server-confirmed');
    expect(asked).toEqual([]);
    expect(released).toEqual([true]);
  });

  it('a stop before the statement went out sends no cancel and says not-dispatched', async () => {
    const tracker = new StepTracker();
    tracker.inFlight = Promise.resolve();
    const { lease, released, asked } = fakeLease(async () => ({ rows: [] }));
    expect(await settleStop(state({ lease, tracker, dispatched: false }))).toBe('not-dispatched');
    expect(asked).toEqual([]);
    expect(released).toEqual([true]);
  });

  it('a control client that fails ends the client: client-disconnected', async () => {
    const tracker = new StepTracker();
    tracker.inFlight = never();
    const { lease, released } = fakeLease(async () => {
      throw new Error('control lost');
    });
    expect(await settleStop(state({ lease, tracker }))).toBe('client-disconnected');
    expect(released).toEqual([false]);
  });

  it('a failed cancel still gives the step the grace: a step that ends is server-confirmed', async () => {
    const tracker = new StepTracker();
    tracker.inFlight = Bun.sleep(80);
    const { lease, released } = fakeLease(async () => {
      throw new Error('control lost');
    });
    expect(await settleStop(state({ lease, tracker }))).toBe('server-confirmed');
    expect(released).toEqual([true]);
  });

  it('a control command still queued when the settle ends sends no SQL', async () => {
    const tracker = new StepTracker();
    tracker.inFlight = never();
    const { lease, asked } = fakeLease(async () => ({ rows: [{ sent: true }] }));
    // The command waits 500 ms behind other control work; the grace is 300 ms.
    const queued = {
      ...lease,
      control: async (command: (c: pg.Client, s: AbortSignal) => Promise<unknown>) => {
        await Bun.sleep(500);
        return lease.control(command);
      }
    } as unknown as PostgresqlLease;
    expect(await settleStop(state({ lease: queued, tracker }))).toBe('client-disconnected');
    await Bun.sleep(400);
    expect(asked).toEqual([]);
  });

  it('a step that ends while its cancel waits gets no cancel signal', async () => {
    const tracker = new StepTracker();
    const step = Bun.sleep(50);
    tracker.inFlight = step;
    step.then(() => {
      if (tracker.inFlight === step) tracker.inFlight = null;
    });
    const { lease, asked } = fakeLease(async () => ({ rows: [{ sent: true }] }));
    const queued = {
      ...lease,
      control: async (command: (c: pg.Client, s: AbortSignal) => Promise<unknown>) => {
        await Bun.sleep(150);
        return lease.control(command);
      }
    } as unknown as PostgresqlLease;
    expect(await settleStop(state({ lease: queued, tracker }))).toBe('server-confirmed');
    expect(asked.some((text) => /pg_cancel_backend/.test(text))).toBe(false);
  });

  it('a step that ends inside the cancel transaction, before the signal, gets none', async () => {
    const tracker = new StepTracker();
    const step = never();
    tracker.inFlight = step;
    // The step ends while the cancel transaction sets its timeout, after the turn's check.
    const { lease, asked } = fakeLease(async (text) => {
      if (/statement_timeout/.test(text)) tracker.inFlight = null;
      return { rows: [{ sent: true }] };
    });
    await settleStop(state({ lease, tracker, graceMs: 100 }));
    expect(asked.some((text) => /statement_timeout/.test(text))).toBe(true);
    expect(asked.some((text) => /pg_cancel_backend/.test(text))).toBe(false);
  });

  it('a step that does not end within the grace ends the client, in time', async () => {
    const tracker = new StepTracker();
    tracker.inFlight = never();
    const { lease, released } = fakeLease(async (text) =>
      /pg_cancel_backend/.test(text) ? { rows: [{ sent: true }] } : { rows: [] }
    );
    const started = Date.now();
    expect(await settleStop(state({ lease, tracker }))).toBe('client-disconnected');
    expect(Date.now() - started).toBeLessThan(800);
    expect(released).toEqual([false]);
  });

  it('a cleanup that fails or stalls ends the client', async () => {
    for (const cleanup of [async () => false, () => never()]) {
      const tracker = new StepTracker();
      const { lease, released } = fakeLease(async () => ({ rows: [] }));
      expect(await settleStop(state({ lease, tracker, cleanup }))).toBe('client-disconnected');
      expect(released).toEqual([false]);
    }
  });

  it('an open portal closes after the step and before the cleanup', async () => {
    const tracker = new StepTracker();
    const order: string[] = [];
    tracker.portal = {
      close: async () => {
        order.push('close');
      }
    };
    const { lease } = fakeLease(async () => ({ rows: [] }));
    await settleStop(
      state({
        lease,
        tracker,
        cleanup: async () => {
          order.push('cleanup');
          return true;
        }
      })
    );
    expect(order).toEqual(['close', 'cleanup']);
  });

  it('no BEGIN went out: no cleanup runs', async () => {
    const tracker = new StepTracker();
    let cleaned = false;
    const { lease } = fakeLease(async () => ({ rows: [] }));
    await settleStop(
      state({
        lease,
        tracker,
        begun: false,
        dispatched: false,
        cleanup: async () => {
          cleaned = true;
          return true;
        }
      })
    );
    expect(cleaned).toBe(false);
  });
});
