import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import type { ClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import {
  isTopologyError,
  MonitoringClientPool
} from '@sidecar/providers/mongodb/client/monitoringClientPool';
import { rejection } from '@tests/helpers/rejection';
import type { MongoClient } from 'mongodb';

/**
 * The Cluster Monitor's own client pool. It exists so a monitor tab polling every few seconds
 * does not open a client per poll. The part that matters most is the idle sweep: a monitor tab
 * left open on a connection nobody is looking at holds a MongoDB connection, and an `appName` a
 * DBA reads in `currentOp`, until something closes it. The sweep is the something.
 *
 * `ClientFactory` is an injected interface here, so the whole class is testable without a
 * server: the bookkeeping is under test, not the driver.
 */

const CONNECTION = {
  id: 'conn1',
  name: 'Local',
  uri: 'mongodb://x',
  databases: []
} as ConnectionData;
const IDLE_TIMEOUT_MS = 120_000;

interface FakeClient extends MongoClient {
  readonly id: number;
}

function fakeFactory(options: { failCloseOn?: number } = {}) {
  let nextId = 0;
  const created: number[] = [];
  const closed: number[] = [];
  const factory: ClientFactory = {
    createClient: (async (_connection: ConnectionData, _opts?: unknown) => {
      const id = ++nextId;
      created.push(id);
      return { id, connect: async () => {} } as unknown as FakeClient;
    }) as ClientFactory['createClient'],
    closeClient: (async (client: MongoClient) => {
      const id = (client as FakeClient).id;
      closed.push(id);
      if (options.failCloseOn === id) throw new Error('socket already gone');
    }) as ClientFactory['closeClient']
  } as ClientFactory;
  return { factory, created, closed };
}

const idOf = (client: MongoClient) => (client as FakeClient).id;

afterEach(() => {
  setSystemTime();
});

describe('isTopologyError', () => {
  it('recognises the driver errors that mean the client is no longer usable', () => {
    for (const name of [
      'MongoTopologyClosedError',
      'MongoNotConnectedError',
      'MongoServerSelectionError',
      'MongoNetworkError',
      'MongoNetworkTimeoutError'
    ]) {
      expect(isTopologyError({ name })).toBe(true);
    }
  });

  it('recognises the unreachable-host server codes', () => {
    // 6 HostUnreachable, 7 HostNotFound, 89 NetworkTimeout, 9001 SocketException.
    for (const code of [6, 7, 89, 9001]) {
      expect(isTopologyError({ code })).toBe(true);
    }
  });

  it('leaves an ordinary error alone, so a real failure is not retried as a reconnect', () => {
    expect(isTopologyError({ name: 'MongoServerError', code: 13 })).toBe(false);
    expect(isTopologyError(new Error('not authorized'))).toBe(false);
    expect(isTopologyError({ code: 11000 })).toBe(false);
  });

  it('answers false for anything that is not an object', () => {
    expect(isTopologyError(null)).toBe(false);
    expect(isTopologyError(undefined)).toBe(false);
    expect(isTopologyError('MongoNetworkError')).toBe(false);
    expect(isTopologyError(6)).toBe(false);
  });
});

describe('MonitoringClientPool — reuse', () => {
  it('creates a client once and hands the same one back', async () => {
    const { factory, created } = fakeFactory();
    const pool = new MonitoringClientPool(factory, () => {});

    const first = await pool.getClient('conn1', CONNECTION);
    const second = await pool.getClient('conn1', CONNECTION);

    expect(idOf(second)).toBe(idOf(first));
    expect(created).toEqual([1]);
    await pool.closeAll();
  });

  it('keeps one client per connection', async () => {
    const { factory, created } = fakeFactory();
    const pool = new MonitoringClientPool(factory, () => {});

    const a = await pool.getClient('conn1', CONNECTION);
    const b = await pool.getClient('conn2', { ...CONNECTION, id: 'conn2' } as ConnectionData);

    expect(idOf(a)).not.toBe(idOf(b));
    expect(created).toEqual([1, 2]);
    await pool.closeAll();
  });

  it('tags the client so a DBA can tell a monitor connection apart in currentOp', async () => {
    const seen: unknown[] = [];
    const { factory } = fakeFactory();
    const wrapped = {
      ...factory,
      createClient: (async (connection: ConnectionData, opts?: unknown) => {
        seen.push(opts);
        return factory.createClient(connection, opts as never);
      }) as ClientFactory['createClient']
    } as ClientFactory;

    const pool = new MonitoringClientPool(wrapped, () => {});
    await pool.getClient('conn1', CONNECTION);

    expect(seen).toEqual([{ appName: 'Monghoul Monitor' }]);
    await pool.closeAll();
  });

  it('does not pool a client whose connect failed', async () => {
    const { factory, created } = fakeFactory();
    const failing = {
      ...factory,
      createClient: (async () =>
        ({
          id: 99,
          connect: async () => {
            throw new Error('server selection timed out');
          }
        }) as unknown as MongoClient) as ClientFactory['createClient']
    } as ClientFactory;

    const pool = new MonitoringClientPool(failing, () => {});
    const error = await rejection(pool.getClient('conn1', CONNECTION));
    expect(error.message).toContain('server selection');

    // The next poll must try again rather than find a client that never connected.
    const retryable = await rejection(pool.getClient('conn1', CONNECTION));
    expect(retryable.message).toContain('server selection');
    expect(created).toEqual([]);
    await pool.closeAll();
  });
});

describe('MonitoringClientPool — one profile generation', () => {
  /** A factory whose connect waits for `release`, so a test can act while it connects. */
  function gatedFactory() {
    const { factory, created, closed } = fakeFactory();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gated = {
      ...factory,
      createClient: (async (connection: ConnectionData, opts?: unknown) => {
        const client = await factory.createClient(connection, opts as never);
        (client as unknown as { connect: () => Promise<void> }).connect = () => gate;
        return client;
      }) as ClientFactory['createClient']
    } as ClientFactory;
    return { factory: gated, created, closed, release: () => release() };
  }

  it('two concurrent opens of one profile share one client', async () => {
    const { factory, created, release } = gatedFactory();
    const pool = new MonitoringClientPool(factory, () => {});

    const first = pool.getClient('conn1', CONNECTION);
    const second = pool.getClient('conn1', CONNECTION);
    release();

    expect(idOf(await first)).toBe(idOf(await second));
    expect(created).toEqual([1]);
    await pool.closeAll();
  });

  it('a client whose connect failed is closed, with its tunnel', async () => {
    const { factory, closed } = fakeFactory();
    const failing = {
      ...factory,
      createClient: (async () =>
        ({
          id: 7,
          connect: async () => {
            throw new Error('server selection timed out');
          }
        }) as unknown as MongoClient) as ClientFactory['createClient']
    } as ClientFactory;
    const pool = new MonitoringClientPool(failing, () => {});

    await rejection(pool.getClient('conn1', CONNECTION));

    expect(closed).toEqual([7]);
    await pool.closeAll();
  });

  it('a close during an open publishes nothing and closes the new client', async () => {
    const { factory, closed, release } = gatedFactory();
    const pool = new MonitoringClientPool(factory, () => {});

    const opening = pool.getClient('conn1', CONNECTION);
    await Bun.sleep(5);
    await pool.invalidate('conn1');
    release();

    const error = await rejection(opening);
    expect(error.message).toBe('The connection was closed while its monitor connected.');
    expect(closed).toEqual([1]);
    // The next poll on the same pool opens a fresh client.
    expect(idOf(await pool.getClient('conn1', CONNECTION))).toBe(2);
    await pool.closeAll();
  });

  it('a poll after a close does not join the open the close ended', async () => {
    const { factory, created, release } = gatedFactory();
    const pool = new MonitoringClientPool(factory, () => {});

    const doomed = pool.getClient('conn1', CONNECTION);
    await Bun.sleep(5);
    await pool.invalidate('conn1');
    const next = pool.getClient('conn1', CONNECTION);
    release();

    await rejection(doomed);
    expect(idOf(await next)).toBe(2);
    expect(created).toEqual([1, 2]);
    await pool.closeAll();
  });

  it('a close while the client is created publishes nothing', async () => {
    const { factory, closed } = fakeFactory();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = {
      ...factory,
      createClient: (async (connection: ConnectionData, opts?: unknown) => {
        await gate;
        return factory.createClient(connection, opts as never);
      }) as ClientFactory['createClient']
    } as ClientFactory;
    const pool = new MonitoringClientPool(slow, () => {});

    const opening = pool.getClient('conn1', CONNECTION);
    await Bun.sleep(5);
    await pool.invalidate('conn1');
    release();

    await rejection(opening);
    expect(closed).toEqual([1]);
    await pool.closeAll();
  });

  it('a superseded open that ends first leaves the newer open joinable', async () => {
    const { factory, created } = fakeFactory();
    const gates = new Map<number, () => void>();
    const perClient = {
      ...factory,
      createClient: (async (connection: ConnectionData, opts?: unknown) => {
        const client = await factory.createClient(connection, opts as never);
        const gate = new Promise<void>((resolve) => gates.set(idOf(client), resolve));
        (client as unknown as { connect: () => Promise<void> }).connect = () => gate;
        return client;
      }) as ClientFactory['createClient']
    } as ClientFactory;
    const pool = new MonitoringClientPool(perClient, () => {});
    const NEWER = { ...CONNECTION, configRevision: 2, timeout: 9000 };

    const older = pool.getClient('conn1', { ...CONNECTION, configRevision: 1 });
    await Bun.sleep(5);
    const newer = pool.getClient('conn1', NEWER);
    await Bun.sleep(5);
    gates.get(1)?.();
    await rejection(older);

    const third = pool.getClient('conn1', NEWER);
    gates.get(2)?.();
    expect(idOf(await third)).toBe(idOf(await newer));
    expect(created).toEqual([1, 2]);
    await pool.closeAll();
  });

  it('a newer revision that opens the same client keeps it and raises its revision', async () => {
    const { factory, created, closed } = fakeFactory();
    const pool = new MonitoringClientPool(factory, () => {});
    const client = await pool.getClient('conn1', { ...CONNECTION, configRevision: 1 });

    // A run policy edit: the revision rises, the client configuration does not change.
    const again = await pool.getClient('conn1', {
      ...CONNECTION,
      configRevision: 2,
      resultCap: 50,
      writeProtection: { enabled: true }
    });

    expect(idOf(again)).toBe(idOf(client));
    expect(created).toEqual([1]);
    // It now serves revision 2: an edit's close below 2 keeps it, below 3 closes it.
    await pool.invalidate('conn1', 2);
    expect(closed).toEqual([]);
    await pool.invalidate('conn1', 3);
    expect(closed).toEqual([1]);
    await pool.closeAll();
  });

  it("an edit's close keeps an open for its own revision", async () => {
    const { factory, closed, release } = gatedFactory();
    const pool = new MonitoringClientPool(factory, () => {});

    const opening = pool.getClient('conn1', { ...CONNECTION, configRevision: 3 });
    await Bun.sleep(5);
    await pool.invalidate('conn1', 3);
    release();

    expect(idOf(await opening)).toBe(1);
    expect(closed).toEqual([]);
    await pool.closeAll();
  });

  it('a newer revision during an older open replaces it, and the older client is closed', async () => {
    const { factory, closed, release } = gatedFactory();
    const pool = new MonitoringClientPool(factory, () => {});

    const older = pool.getClient('conn1', { ...CONNECTION, configRevision: 1 });
    await Bun.sleep(5);
    const newer = pool.getClient('conn1', { ...CONNECTION, configRevision: 2, timeout: 9000 });
    const alsoNewer = pool.getClient('conn1', { ...CONNECTION, configRevision: 2, timeout: 9000 });
    release();

    expect((await rejection(older)).message).toBe(
      'The connection was closed while its monitor connected.'
    );
    const client = await newer;
    // Two newer callers share one open, so one client is left and none leaks.
    expect(idOf(await alsoNewer)).toBe(idOf(client));
    expect(closed).toEqual([1]);
    expect(
      idOf(await pool.getClient('conn1', { ...CONNECTION, configRevision: 2, timeout: 9000 }))
    ).toBe(idOf(client));
    await pool.closeAll();
    expect(closed.sort()).toEqual([1, idOf(client)].sort());
  });

  it('closeAll during an open publishes nothing and closes the new client', async () => {
    const { factory, closed, release } = gatedFactory();
    const pool = new MonitoringClientPool(factory, () => {});

    const opening = pool.getClient('conn1', CONNECTION);
    await Bun.sleep(5);
    await pool.closeAll();
    release();

    expect((await rejection(opening)).message).toBe(
      'The connection was closed while its monitor connected.'
    );
    expect(closed).toEqual([1]);
  });

  it('a profile read at a newer revision replaces the client of an older one', async () => {
    const { factory, closed } = fakeFactory();
    const pool = new MonitoringClientPool(factory, () => {});
    const older = await pool.getClient('conn1', { ...CONNECTION, configRevision: 1 });

    const newer = await pool.getClient('conn1', {
      ...CONNECTION,
      configRevision: 2,
      timeout: 9000
    });

    expect(idOf(newer)).not.toBe(idOf(older));
    expect(closed).toEqual([idOf(older)]);
    // An older caller gets the newer client and closes nothing.
    expect(idOf(await pool.getClient('conn1', { ...CONNECTION, configRevision: 1 }))).toBe(
      idOf(newer)
    );
    await pool.closeAll();
  });
});

describe('MonitoringClientPool — invalidate', () => {
  it('closes the client and drops it, so the next poll reconnects', async () => {
    const { factory, closed, created } = fakeFactory();
    const pool = new MonitoringClientPool(factory, () => {});

    await pool.getClient('conn1', CONNECTION);
    await pool.invalidate('conn1');
    await pool.getClient('conn1', CONNECTION);

    expect(closed).toEqual([1]);
    expect(created).toEqual([1, 2]);
    await pool.closeAll();
  });

  it('is a no-op for a connection that was never pooled', async () => {
    const { factory, closed } = fakeFactory();
    const pool = new MonitoringClientPool(factory, () => {});
    await pool.invalidate('never-pooled');
    expect(closed).toEqual([]);
  });

  it('drops the entry even when closing throws', async () => {
    // A client that refuses to close must not stay in the pool — the next poll would reuse a
    // dead one, and the tab would show "Failed to fetch server status" forever.
    const { factory, created } = fakeFactory({ failCloseOn: 1 });
    const pool = new MonitoringClientPool(factory, () => {});

    await pool.getClient('conn1', CONNECTION);
    await pool.invalidate('conn1');
    await pool.getClient('conn1', CONNECTION);

    expect(created).toEqual([1, 2]);
    await pool.closeAll();
  });
});

describe('MonitoringClientPool — the idle sweep', () => {
  /** The sweep runs on a 60s interval; the case calls it directly with the clock moved on. */
  const sweep = (pool: MonitoringClientPool) => (pool as unknown as { sweep: () => void }).sweep();

  it('closes a client nobody has polled for longer than the idle timeout', async () => {
    const { factory, closed } = fakeFactory();
    const pool = new MonitoringClientPool(factory, () => {});
    setSystemTime(new Date(1_000_000));
    await pool.getClient('conn1', CONNECTION);

    setSystemTime(new Date(1_000_000 + IDLE_TIMEOUT_MS + 1));
    sweep(pool);

    expect(closed).toEqual([1]);
    // And the entry is gone, so the next poll opens a fresh client.
    await pool.getClient('conn1', CONNECTION);
    expect(closed).toEqual([1]);
    await pool.closeAll();
  });

  it('leaves a client alone right up to the timeout', async () => {
    const { factory, closed } = fakeFactory();
    const pool = new MonitoringClientPool(factory, () => {});
    setSystemTime(new Date(1_000_000));
    await pool.getClient('conn1', CONNECTION);

    setSystemTime(new Date(1_000_000 + IDLE_TIMEOUT_MS));
    sweep(pool);

    expect(closed).toEqual([]);
    await pool.closeAll();
  });

  it('counts idleness from the last poll, not from creation', async () => {
    // An open monitor tab polls every few seconds; it must never be swept out from under itself.
    const { factory, closed } = fakeFactory();
    const pool = new MonitoringClientPool(factory, () => {});
    setSystemTime(new Date(1_000_000));
    await pool.getClient('conn1', CONNECTION);

    setSystemTime(new Date(1_000_000 + IDLE_TIMEOUT_MS - 1));
    await pool.getClient('conn1', CONNECTION); // a poll bumps lastUsed
    setSystemTime(new Date(1_000_000 + IDLE_TIMEOUT_MS + 10));
    sweep(pool);

    expect(closed).toEqual([]);
    await pool.closeAll();
  });

  it('sweeps only the idle connections, leaving the active one pooled', async () => {
    const { factory, closed } = fakeFactory();
    const pool = new MonitoringClientPool(factory, () => {});
    setSystemTime(new Date(1_000_000));
    await pool.getClient('idle', CONNECTION);
    await pool.getClient('active', { ...CONNECTION, id: 'active' } as ConnectionData);

    setSystemTime(new Date(1_000_000 + IDLE_TIMEOUT_MS - 1));
    await pool.getClient('active', { ...CONNECTION, id: 'active' } as ConnectionData);
    setSystemTime(new Date(1_000_000 + IDLE_TIMEOUT_MS + 10));
    sweep(pool);

    expect(closed).toEqual([1]);
    await pool.closeAll();
    expect(closed).toEqual([1, 2]);
  });

  it('swallows a close failure during the sweep rather than raising it into the timer', async () => {
    // The sweep runs off `setInterval`, where a rejection has nowhere to go but the process.
    const { factory } = fakeFactory({ failCloseOn: 1 });
    const pool = new MonitoringClientPool(factory, () => {});
    setSystemTime(new Date(1_000_000));
    await pool.getClient('conn1', CONNECTION);

    setSystemTime(new Date(1_000_000 + IDLE_TIMEOUT_MS + 1));
    sweep(pool);
    await Promise.resolve();

    await pool.closeAll();
  });
});

describe('MonitoringClientPool — closeAll', () => {
  it('closes every pooled client and empties the pool', async () => {
    const { factory, closed, created } = fakeFactory();
    const pool = new MonitoringClientPool(factory, () => {});
    await pool.getClient('a', CONNECTION);
    await pool.getClient('b', { ...CONNECTION, id: 'b' } as ConnectionData);

    await pool.closeAll();

    expect(closed.sort()).toEqual([1, 2]);
    // A poll after shutdown builds a new client rather than handing back a closed one.
    await pool.getClient('a', CONNECTION);
    expect(created).toEqual([1, 2, 3]);
  });

  it('closes the rest even when one client fails to close', async () => {
    const { factory, closed } = fakeFactory({ failCloseOn: 1 });
    const pool = new MonitoringClientPool(factory, () => {});
    await pool.getClient('a', CONNECTION);
    await pool.getClient('b', { ...CONNECTION, id: 'b' } as ConnectionData);

    await pool.closeAll();

    expect(closed.sort()).toEqual([1, 2]);
  });

  it('resolves on an empty pool', async () => {
    const { factory } = fakeFactory();
    await new MonitoringClientPool(factory, () => {}).closeAll();
  });
});

describe('MonitoringClientPool — the floor', () => {
  it('refuses a configuration an edit ended before it serves or opens anything', async () => {
    const { factory, created } = fakeFactory();
    let stale = false;
    const pool = new MonitoringClientPool(factory, () => {
      if (stale) throw new Error('stale configuration');
    });
    await pool.getClient('conn1', CONNECTION);
    expect(created).toEqual([1]);

    stale = true;
    expect(((await rejection(pool.getClient('conn1', CONNECTION))) as Error).message).toBe(
      'stale configuration'
    );
    await pool.invalidate('conn1');
    expect(((await rejection(pool.getClient('conn1', CONNECTION))) as Error).message).toBe(
      'stale configuration'
    );
    expect(created).toEqual([1]);
  });
});

describe('MonitoringClientPool.dropClient', () => {
  it('closes the pooled client only while the pool still holds the one that failed', async () => {
    const { factory, created } = fakeFactory();
    const pool = new MonitoringClientPool(factory, () => {});
    const first = await pool.getClient('conn1', CONNECTION);
    await pool.dropClient('conn1', {} as never);
    expect(idOf(await pool.getClient('conn1', CONNECTION))).toBe(idOf(first));
    await pool.dropClient('conn1', first);
    await pool.getClient('conn1', CONNECTION);
    expect(created).toEqual([1, 2]);
  });
});
