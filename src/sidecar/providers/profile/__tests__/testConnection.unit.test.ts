/**
 * Test Connection's ways out: an outside abort, the deadline and a server that answers. The abort
 * listener closes the client at once, while the connect is still pending. The `finally` closes it
 * again and clears the deadline timer on every path.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { ConnectionService } from '@sidecar/providers/mongodb/catalog/connectionService';
import { mongoConnectionSecrets } from '@sidecar/providers/profile/connectionSecrets';
import { createAttemptLog } from '@tests/helpers/app/attemptLog';
import { rejection } from '@tests/helpers/rejection';

/**
 * A fake client factory. `events` records each connect and close in order. `connecting` resolves
 * when the run calls `connect`, so a case can abort at that point.
 */
function fakeFactory(answers = false) {
  const events: string[] = [];
  let connectCalled!: () => void;
  const connecting = new Promise<void>((resolve) => {
    connectCalled = resolve;
  });
  const client = {
    connect: () => {
      events.push('connect');
      connectCalled();
      // A server that never answers, unless the case says it does.
      return answers ? Promise.resolve() : new Promise(() => {});
    },
    db: () => ({ command: async () => ({ ok: 1 }) })
  };
  return {
    events,
    connecting,
    factory: {
      createClient: async () => client,
      closeClient: async (closed: unknown) => {
        events.push(closed === client ? 'close' : 'close other');
      }
    }
  };
}

const INPUT = { name: 'probe', uri: 'mongodb://localhost:1' };
// An odd delay, so the spy can tell the deadline timer from any other timer.
const DEADLINE = 37;

/** The deadline timers the run started, and the handles it cleared. */
let deadlines: unknown[];
let cleared: unknown[];
const spies: Array<{ mockRestore: () => void }> = [];

beforeEach(() => {
  deadlines = [];
  cleared = [];
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  spies.push(
    spyOn(globalThis, 'setTimeout').mockImplementation(((
      handler: () => void,
      delay?: number,
      ...rest: unknown[]
    ) => {
      const handle = realSetTimeout(handler, delay, ...rest);
      if (delay === DEADLINE) deadlines.push(handle);
      return handle;
    }) as typeof setTimeout),
    spyOn(globalThis, 'clearTimeout').mockImplementation(((handle: unknown) => {
      cleared.push(handle);
      realClearTimeout(handle as ReturnType<typeof setTimeout>);
    }) as typeof clearTimeout)
  );
});

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

function expectDeadlineCleared(): void {
  expect(deadlines).toHaveLength(1);
  expect(cleared).toContain(deadlines[0]);
}

describe('Test Connection', () => {
  it('an outside abort closes the client at once, and the run rejects', async () => {
    const { events, connecting, factory } = fakeFactory();
    const service = new ConnectionService({} as never, {} as never, factory as never);
    const controller = new AbortController();
    const run = service.testConnection({ ...INPUT, timeout: DEADLINE } as never, controller.signal);
    await connecting;
    controller.abort(new Error('stopped'));
    // The abort listener closed the client synchronously. The connect is still pending and the
    // run has not settled yet.
    expect(events).toEqual(['connect', 'close']);
    expect((await rejection(run)).message).toBe('stopped');
    // The `finally` closes the client again.
    expect(events).toEqual(['connect', 'close', 'close']);
    expectDeadlineCleared();
  });

  it('the deadline closes the client and rejects', async () => {
    const { events, factory } = fakeFactory();
    const service = new ConnectionService({} as never, {} as never, factory as never);
    const error = await rejection(service.testConnection({ ...INPUT, timeout: DEADLINE } as never));
    expect(error.message).toBe('Connection timeout');
    // The abort listener's close, then the `finally`'s close.
    expect(events).toEqual(['connect', 'close', 'close']);
    expectDeadlineCleared();
  });

  it('a server that answers: the `finally` closes the client and clears the deadline', async () => {
    const { events, factory } = fakeFactory(true);
    const service = new ConnectionService({} as never, {} as never, factory as never);
    await service.testConnection({ ...INPUT, timeout: DEADLINE } as never);
    expect(events).toEqual(['connect', 'close']);
    expectDeadlineCleared();
  });
});

describe('the log row of a MongoDB test', () => {
  const log = createAttemptLog('mongodb-test-log');
  afterAll(() => log.close());
  const URI = 'mongodb://app_user:fake-mongo-pass-3@db.internal.example:27017/shop';
  const SSH = {
    enabled: true,
    host: 'bastion.example',
    port: 22,
    username: 'jumper',
    authMethod: 'password' as const,
    password: 'fake-ssh-pass-3'
  };
  const input = (over: Record<string, unknown> = {}) =>
    ({ name: 'probe', uri: URI, timeout: DEADLINE, ...over }) as never;
  const record = (
    factory: unknown,
    payload: ReturnType<typeof input>,
    signal = new AbortController().signal
  ) =>
    log.test(
      'mongodb',
      mongoConnectionSecrets({ uri: URI, name: 'probe', sshConfig: SSH }),
      (steps) =>
        new ConnectionService({} as never, {} as never, factory as never).testConnection(
          payload,
          signal,
          steps
        ),
      signal
    );

  it('a good test is one connect step; a profile with SSH has the tunnel step first', async () => {
    const direct = await record(fakeFactory(true).factory, input());
    expect(log.activity(direct)).toMatchObject({ state: 'success', providerId: 'mongodb' });
    expect(log.steps(direct)).toEqual([{ phase: 'connect', outcome: 'success' }]);
    const tunneled = await record(fakeFactory(true).factory, input({ sshConfig: SSH }));
    expect(log.steps(tunneled)).toEqual([
      { phase: 'tunnel', outcome: 'success', metadata: { transport: 'ssh' } },
      { phase: 'connect', outcome: 'success' }
    ]);
  });

  it('a refused login is the auth stage, and the row keeps no URI, host or password', async () => {
    const { factory } = fakeFactory(true);
    const refused = Object.assign(
      new Error(`Authentication failed. ${URI} for app_user at db.internal.example:27017`),
      { name: 'MongoServerError', code: 18 }
    );
    const client = await factory.createClient();
    const failing = {
      ...factory,
      createClient: async () => ({
        ...client,
        connect: async () => {
          throw refused;
        }
      })
    };
    const id = await record(failing, input());
    expect(log.activity(id).error).toMatchObject({ phase: 'auth', code: 'AUTH_FAILED' });
    for (const secret of ['fake-mongo-pass-3', 'app_user', 'db.internal.example', ':27017']) {
      expect(log.text(id)).not.toContain(secret);
    }
  });

  it('a tunnel that fails is the tunnel stage, and there is no connect step', async () => {
    const failing = {
      createClient: async () => {
        throw new Error('SSH tunnel creation failed: All configured authentication methods failed');
      },
      closeClient: async () => {}
    };
    const id = await record(failing, input({ sshConfig: SSH }));
    expect(log.activity(id).error).toMatchObject({ phase: 'tunnel', code: 'SSH_TUNNEL_FAILED' });
    expect(log.steps(id).map((step) => [step.phase, step.outcome])).toEqual([['tunnel', 'error']]);
  });

  it('the deadline is a connect that timed out; a Cancel is cancelled', async () => {
    const late = await record(fakeFactory().factory, input());
    expect(log.activity(late).error).toMatchObject({ phase: 'connect', code: 'TIMED_OUT' });
    expect(log.steps(late).map((step) => step.outcome)).toEqual(['error']);

    const stop = new AbortController();
    const { factory, connecting } = fakeFactory();
    void connecting.then(() => stop.abort(new Error('stopped')));
    const stopped = await record(factory, input({ timeout: 5000 }), stop.signal);
    expect(log.activity(stopped).state).toBe('cancelled');
    expect(log.steps(stopped).map((step) => step.outcome)).toEqual(['cancelled']);
  });
});
