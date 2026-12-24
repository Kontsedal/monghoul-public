import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { type AttemptScope, withAttemptScope } from '@sidecar/operations/attemptScope';
import { ConnectionAttemptLog } from '@sidecar/operations/connectionAttempts';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { ConnectionPool } from '@sidecar/providers/mongodb/client/connectionPool';
import { createAttemptLog, settledWithin, stalledAttemptLog } from '@tests/helpers/app/attemptLog';
import { rejection } from '@tests/helpers/rejection';

/**
 * The pool's attempt rows: a new connect is one `connection.open` row under the caller's scope,
 * waiters and a reuse make none, a failure names its stage, a cancel ends `cancelled`, and a dead
 * ping makes the next connect a `connection.reconnect` from the `system` origin with the parent
 * kept. The driver's client is a fake through `newClient`.
 */

interface FakeClient {
  connects: number;
  commands: unknown[];
  ping: () => Promise<unknown>;
  connect: () => Promise<unknown>;
  db: (name: string) => { command: (command: unknown) => Promise<unknown> };
  close: () => Promise<void>;
  on: () => void;
}

/** A client whose connect waits for `release`, or fails with `failWith`. */
function fakeClient(options: { failWith?: unknown; gate?: Promise<void> } = {}): FakeClient {
  const client: FakeClient = {
    connects: 0,
    commands: [],
    ping: async () => ({ ok: 1 }),
    connect: async () => {
      client.connects++;
      await options.gate;
      if (options.failWith) throw options.failWith;
      return client;
    },
    db: () => ({
      command: (command: unknown) => {
        client.commands.push(command);
        return client.ping();
      }
    }),
    close: async () => {},
    on: () => {}
  };
  return client;
}

const CONNECTION: ConnectionData = {
  id: 'conn1',
  name: 'Orders',
  uri: 'mongodb://orders-user:secret-pass-77@db.example.internal:27017',
  timeout: 1000,
  configRevision: 3
};

const editor = (parentOperationId: string): AttemptScope => ({
  parentOperationId,
  origin: 'user',
  source: 'editor'
});

let log: ReturnType<typeof createAttemptLog>;
let clients: FakeClient[];
let nextClient: () => FakeClient;
let pool: ConnectionPool;

beforeEach(() => {
  log = createAttemptLog(`pool-attempts-${Math.random().toString(36).slice(2, 8)}`);
  clients = [];
  nextClient = () => fakeClient();
  pool = new ConnectionPool(new SSHTunnelService(), null, {
    attempts: log.attempts,
    newClient: () => {
      const client = nextClient();
      clients.push(client);
      return client as never;
    }
  });
});
afterEach(() => log.close());

/** The connection rows, oldest first. */
function rows() {
  return log
    .rowsOf('connection')
    .map((operationId) => ({ ...log.activity(operationId), steps: log.steps(operationId) }));
}

describe('ConnectionPool attempt rows', () => {
  it('a new connect is one open row under the scope, with its connect step', async () => {
    await withAttemptScope(editor('q1'), () => pool.getOrCreate(CONNECTION));
    const [row, ...more] = rows();
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      providerId: 'mongodb',
      category: 'connection',
      action: 'open',
      state: 'success',
      origin: 'user',
      source: 'editor',
      parentOperationId: 'q1',
      // The store links a profile it holds; this one holds none, so the target names it.
      targetSnapshot: { kind: 'saved', profileId: 'conn1', configRevision: 3, label: 'Orders' }
    });
    expect(row?.operationId).toMatch(/^connect:conn1:.+/);
    expect(row?.steps).toEqual([{ phase: 'connect', outcome: 'success' }]);
  });

  it('two waiters share one connect: one row, the first caller its owner', async () => {
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    nextClient = () => fakeClient({ gate });
    const first = withAttemptScope(editor('q1'), () => pool.getOrCreate(CONNECTION));
    const second = withAttemptScope(editor('q2'), () => pool.getOrCreate(CONNECTION));
    release();
    expect(await first).toBe((await second) as never);
    expect(clients).toHaveLength(1);
    expect(rows().map((row) => row.parentOperationId)).toEqual(['q1']);
  });

  it('a reuse makes no row', async () => {
    await withAttemptScope(editor('q1'), () => pool.getOrCreate(CONNECTION));
    await withAttemptScope(editor('q2'), () => pool.getOrCreate(CONNECTION));
    expect(rows()).toHaveLength(1);
    expect(clients[0]?.commands).toEqual([{ ping: 1 }]);
  });

  it('a failed connect ends error with its stage, and no credential or host', async () => {
    nextClient = () =>
      fakeClient({
        failWith: Object.assign(
          new Error('Authentication failed for orders-user at db.example.internal:27017'),
          { name: 'MongoServerError', code: 18 }
        )
      });
    await rejection(withAttemptScope(editor('q1'), () => pool.getOrCreate(CONNECTION)));
    const [row] = rows();
    expect(row).toMatchObject({
      action: 'open',
      state: 'error',
      error: { phase: 'auth', code: 'AUTH_FAILED' }
    });
    expect(row?.steps).toEqual([
      { phase: 'connect', outcome: 'error', metadata: { code: 'AUTH_FAILED' } }
    ]);
    const text = log.text(row?.operationId ?? '');
    for (const secret of ['orders-user', 'secret-pass-77', 'db.example.internal', '27017']) {
      expect(text).not.toContain(secret);
    }
  });

  it('a cancel during the connect ends the row cancelled', async () => {
    nextClient = () => fakeClient({ gate: new Promise(() => {}) });
    const running = rejection(withAttemptScope(editor('q1'), () => pool.getOrCreate(CONNECTION)));
    await Bun.sleep(10);
    await pool.close('conn1');
    await running;
    const [row] = rows();
    expect(row).toMatchObject({ action: 'open', state: 'cancelled' });
    expect(row?.error).toBeUndefined();
    expect(row?.steps).toEqual([{ phase: 'connect', outcome: 'cancelled' }]);
  });

  it('a dead ping makes the next connect a reconnect: system origin, parent kept, no replay', async () => {
    await withAttemptScope(editor('q1'), () => pool.getOrCreate(CONNECTION));
    const lost = clients[0] as FakeClient;
    lost.ping = async () => {
      throw new Error('server selection timed out');
    };
    await withAttemptScope(editor('q2'), () => pool.getOrCreate(CONNECTION));
    const [, reconnect] = rows();
    expect(reconnect).toMatchObject({
      action: 'reconnect',
      state: 'success',
      origin: 'system',
      source: 'editor',
      parentOperationId: 'q2',
      reason: 'connection-lost',
      attempt: 1
    });
    // The lost client got its ping and nothing else; the new client connected once.
    expect(lost.commands).toEqual([{ ping: 1 }]);
    expect(clients[1]?.connects).toBe(1);
  });

  it("the dead ping's wait is the reconnect's first step, and the row starts with it", async () => {
    await withAttemptScope(editor('q1'), () => pool.getOrCreate(CONNECTION));
    const lost = clients[0] as FakeClient;
    let pingedAt = 0;
    lost.ping = async () => {
      pingedAt = Date.now();
      await Bun.sleep(60);
      throw Object.assign(new Error('Server selection timed out after 60 ms'), {
        name: 'MongoServerSelectionError'
      });
    };
    await withAttemptScope(editor('q2'), () => pool.getOrCreate(CONNECTION));
    const [, reconnect] = rows();
    expect(reconnect?.action).toBe('reconnect');
    expect(reconnect?.steps.map((step) => [step.phase, step.outcome])).toEqual([
      ['identity', 'error'],
      ['connect', 'success']
    ]);
    expect(reconnect?.steps[0]?.metadata?.['code']).toMatch(/^[A-Z_]+$/);
    // The row starts at the ping, so its time holds the wait (the store keeps whole seconds).
    expect(Date.parse(reconnect?.startedAt ?? '')).toBeLessThanOrEqual(pingedAt);
    expect(reconnect?.durationMs).toBeGreaterThanOrEqual(55);
  });

  it('a reconnect that fails counts on; one that works ends the run of losses', async () => {
    await withAttemptScope(editor('q1'), () => pool.getOrCreate(CONNECTION));
    (clients[0] as FakeClient).ping = async () => {
      throw new Error('gone');
    };
    nextClient = () =>
      fakeClient({
        failWith: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
      });
    await rejection(withAttemptScope(editor('q2'), () => pool.getOrCreate(CONNECTION)));
    nextClient = () => fakeClient();
    await withAttemptScope(editor('q3'), () => pool.getOrCreate(CONNECTION));
    (clients[2] as FakeClient).ping = async () => {
      throw new Error('gone again');
    };
    await withAttemptScope(editor('q4'), () => pool.getOrCreate(CONNECTION));
    expect(
      rows().map((row) => [row.action, row.state, row.attempt, row.parentOperationId])
    ).toEqual([
      ['open', 'success', undefined, 'q1'],
      ['reconnect', 'error', 1, 'q2'],
      ['reconnect', 'success', 2, 'q3'],
      ['reconnect', 'success', 1, 'q4']
    ]);
  });

  it('a disconnect after a loss makes the next connect an open', async () => {
    await withAttemptScope(editor('q1'), () => pool.getOrCreate(CONNECTION));
    (clients[0] as FakeClient).ping = async () => {
      throw new Error('gone');
    };
    nextClient = () => fakeClient({ failWith: new Error('refused') });
    await rejection(pool.getOrCreate(CONNECTION));
    await pool.close('conn1');
    nextClient = () => fakeClient();
    await pool.getOrCreate(CONNECTION);
    expect(rows().map((row) => row.action)).toEqual(['open', 'reconnect', 'open']);
  });

  it('a connect with no scope is the system origin from the background', async () => {
    await pool.getOrCreate(CONNECTION);
    expect(rows()[0]).toMatchObject({
      action: 'open',
      origin: 'system',
      source: 'background',
      parentOperationId: null
    });
  });

  it('a connect that needs a password nobody gave ends its operation and its row', async () => {
    const operations = new OperationsModel();
    const needs = new ConnectionPool(new SSHTunnelService(), operations, {
      attempts: log.attempts,
      newClient: () => {
        throw new Error('no client is made before the password');
      }
    });
    const noPassword = {
      ...CONNECTION,
      id: 'nopw',
      uri: 'mongodb://alice@db.example.internal:27017'
    };
    const error = await rejection(needs.getOrCreate(noPassword));
    expect(error.name).toBe('PasswordRequiredError');
    expect(operations.getAll().find((info) => info.id === 'connect:nopw')?.status).not.toBe(
      'running'
    );
    expect(rows().map((row) => [row.action, row.state])).toEqual([['open', 'error']]);
  });

  it('an attempt cancelled as its connect lands closes its client and ends its row cancelled', async () => {
    const operations = new OperationsModel();
    // The stop reports success and the abort comes later, so the connect lands first and the
    // pool's guard is the one thing that keeps the attempt from publishing.
    const stop = operations.stop.bind(operations);
    operations.stop = (id, reason) => {
      setTimeout(() => stop(id, reason), 20);
      return true;
    };
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    let closes = 0;
    const late = new ConnectionPool(new SSHTunnelService(), operations, {
      attempts: log.attempts,
      newClient: () => {
        const client = fakeClient({ gate });
        client.close = async () => {
          closes++;
        };
        return client as never;
      }
    });
    const running = rejection(withAttemptScope(editor('q1'), () => late.getOrCreate(CONNECTION)));
    await Bun.sleep(5);
    await late.close('conn1');
    release();
    expect((await running).message).toBe('Connection cancelled');
    expect(late.has('conn1')).toBe(false);
    expect(closes).toBe(1);
    expect(rows().map((row) => [row.action, row.state])).toEqual([['open', 'cancelled']]);
    await Bun.sleep(30);
  });

  it('a connect does not wait for its row to end: a slow log store slows no caller', async () => {
    const slow = new ConnectionPool(new SSHTunnelService(), null, {
      attempts: stalledAttemptLog(),
      newClient: () => fakeClient() as never
    });
    expect(await settledWithin(slow.getOrCreate(CONNECTION))).toMatchObject({
      value: expect.anything()
    });
    const failing = new ConnectionPool(new SSHTunnelService(), null, {
      attempts: stalledAttemptLog(),
      newClient: () => fakeClient({ failWith: new Error('connect ECONNREFUSED') }) as never
    });
    expect(await settledWithin(failing.getOrCreate(CONNECTION))).toMatchObject({
      error: expect.any(Error)
    });
  });

  it('a log store that fails changes nothing for the caller', async () => {
    const fail = () => {
      throw new Error('disk full');
    };
    const broken = new ConnectionPool(new SSHTunnelService(), null, {
      attempts: new ConnectionAttemptLog({ begin: fail, phase: fail, finish: fail } as never),
      newClient: () => fakeClient() as never
    });
    expect(await broken.getOrCreate(CONNECTION)).toBeDefined();
  });
});
