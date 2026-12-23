import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { withAttemptScope } from '@sidecar/operations/attemptScope';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { subscribe } from '@sidecar/platform/eventBus';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { ConnectionPool } from '@sidecar/providers/mongodb/client/connectionPool';
import { createAttemptLog } from '@tests/helpers/app/attemptLog';

/**
 * Cancelling a connection attempt, end to end through the real driver.
 *
 * No container is needed: RFC 5737 TEST-NET-1 is reserved and routes nowhere, so
 * `MongoClient.connect()` sits in server selection until something aborts it — which is precisely
 * the hang a user cancels. The 30s `timeout` keeps the driver's own deadline far away, so every
 * assertion here is about the abort path and not about a timeout that happened to fire: a case
 * that takes 30 seconds is a case where the cancel did nothing.
 */
const BLACKHOLE: ConnectionData = {
  id: 'blackhole',
  name: 'Blackhole',
  uri: 'mongodb://192.0.2.1:27017',
  timeout: 30000
};

const OPERATION_ID = 'connect:blackhole';

/**
 * Settle a waiter into its outcome as a plain string, attached the moment the waiter exists.
 * De-duped waiters all reject on the same beat, and a handler attached one `await` later would
 * leave the other rejection briefly unhandled — which the runner reports as a failure.
 */
const outcome = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => 'resolved',
    (error) => (error as Error).message
  );

describe('ConnectionPool — cancelling a connect attempt', () => {
  let pool: ConnectionPool;
  let model: OperationsModel;
  let events: any[];
  let unsub: () => void;

  const row = () => model.getAll().find((op) => op.id === OPERATION_ID);

  beforeEach(() => {
    model = new OperationsModel();
    pool = new ConnectionPool(new SSHTunnelService(), model);
    events = [];
    unsub = subscribe((e) => events.push(e));
  });

  afterEach(async () => {
    unsub();
    await pool.closeAll();
  });

  it('registers a cancellable, quiet row for the attempt', async () => {
    const attempt = outcome(pool.getOrCreate(BLACKHOLE));

    expect(row()).toMatchObject({
      id: OPERATION_ID,
      kind: 'connect',
      status: 'running',
      progress: null,
      title: 'Connecting to Blackhole',
      connectionId: 'blackhole',
      cancellable: true
    });

    model.stop(OPERATION_ID);
    expect(await attempt).toBe('Connection cancelled');
  });

  it('rejects every de-duped waiter — cancel means cancel, not re-attach', async () => {
    const first = outcome(pool.getOrCreate(BLACKHOLE));
    const second = outcome(pool.getOrCreate(BLACKHOLE));

    expect(model.stop(OPERATION_ID)).toBe(true);

    expect(await first).toBe('Connection cancelled');
    expect(await second).toBe('Connection cancelled');
    expect(row()).toMatchObject({ status: 'cancelled' });
    // `quiet` — the mutation the user is awaiting reports the cancel, the registry does not.
    expect(events.filter((e) => e.type === 'toast:show')).toHaveLength(0);
    expect(pool.has('blackhole')).toBe(false);
  });

  it('clears the attempt so the next connect starts a fresh one', async () => {
    const first = outcome(pool.getOrCreate(BLACKHOLE));
    model.stop(OPERATION_ID);
    expect(await first).toBe('Connection cancelled');

    // The cancelled row is still lingering on the same deterministic id; re-registering over it
    // is legal, and the second attempt must be a genuinely new one.
    const second = outcome(pool.getOrCreate(BLACKHOLE));
    expect(row()).toMatchObject({ status: 'running' });
    expect(events.filter((e) => e.type === 'operation:started')).toHaveLength(2);

    model.stop(OPERATION_ID);
    expect(await second).toBe('Connection cancelled');
  });

  it('detaches a caller whose signal fires during the liveness ping', async () => {
    // The pooled-connection path, which has no attempt to wait on: `getOrCreate` pings the client
    // it already holds, and that ping blocks for the driver's whole server-selection timeout when
    // the server has gone away. The signal is passed inward, so a query's timeout, or the Stop
    // button behind it, must still settle the awaiter while that ping blocks.
    const pinging = { db: () => ({ command: () => new Promise(() => {}) }), close: async () => {} };
    (pool as any).connections.set('blackhole', {
      client: pinging,
      connectionId: 'blackhole',
      createdAt: new Date(),
      lastUsedAt: new Date()
    });

    const caller = new AbortController();
    const waiter = outcome(pool.getOrCreate(BLACKHOLE, caller.signal));
    caller.abort(new Error('Query cancelled'));

    expect(await waiter).toBe('Query cancelled');
    // And the pooled client survives: one caller giving up is not evidence the connection is
    // dead, so closing it here would punish everyone else for this caller's timeout.
    expect(pool.has('blackhole')).toBe(true);
  });

  it('detaches a caller with its own signal without touching the shared attempt', async () => {
    const caller = new AbortController();
    const detaching = outcome(pool.getOrCreate(BLACKHOLE, caller.signal));
    const sharing = outcome(pool.getOrCreate(BLACKHOLE));

    caller.abort(new Error('Query cancelled'));

    expect(await detaching).toBe('Query cancelled');
    // The attempt itself is untouched: it is still warming the pool for the other waiter.
    expect(row()).toMatchObject({ status: 'running' });

    model.stop(OPERATION_ID);
    expect(await sharing).toBe('Connection cancelled');
  });
});

describe('ConnectionPool — the log row of a cancelled connect', () => {
  let log: ReturnType<typeof createAttemptLog>;
  let model: OperationsModel;
  let pool: ConnectionPool;

  beforeEach(() => {
    log = createAttemptLog(`pool-abort-log-${Math.random().toString(36).slice(2, 8)}`);
    model = new OperationsModel();
    pool = new ConnectionPool(new SSHTunnelService(), model, { attempts: log.attempts });
  });

  afterEach(async () => {
    await pool.closeAll();
    log.close();
  });

  it('a stop of the registry row ends the one log row cancelled, its waiters with it', async () => {
    const first = outcome(
      withAttemptScope({ parentOperationId: 'q1', origin: 'user', source: 'editor' }, () =>
        pool.getOrCreate(BLACKHOLE)
      )
    );
    const second = outcome(pool.getOrCreate(BLACKHOLE));
    await Bun.sleep(50);
    // The registry key is the same for every attempt; the log row has its own ID.
    expect(model.stop(OPERATION_ID)).toBe(true);
    expect(await first).toBe('Connection cancelled');
    expect(await second).toBe('Connection cancelled');
    const [operationId, ...more] = log.rowsOf('connection');
    expect(more).toEqual([]);
    expect(operationId).toMatch(/^connect:blackhole:/);
    expect(log.activity(operationId ?? '')).toMatchObject({
      action: 'open',
      state: 'cancelled',
      parentOperationId: 'q1'
    });
    expect(log.steps(operationId ?? '')).toEqual([{ phase: 'connect', outcome: 'cancelled' }]);
  });
});
