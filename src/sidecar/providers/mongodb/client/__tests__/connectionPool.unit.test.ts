import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { ConnectionPool } from '@sidecar/providers/mongodb/client/connectionPool';
import { TelemetryEvents } from '@sidecar/telemetry';
import { rejection } from '@tests/helpers/rejection';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';

/**
 * The pool's reuse half: what happens once a connection is already in the pool. That is the
 * liveness ping, the reconnect a dead one triggers, and the teardown. These decide whether one
 * query's timeout can tear the shared client out from under every other query.
 * `tests/integration/connectionPoolAbort.integration.test.ts` covers the other half, a real
 * `MongoClient.connect()` against a blackhole address, cancelled.
 *
 * The pooled entry is seeded directly into the private map with a fake client. The pool
 * constructs its own `MongoClient`, and mocking the whole `mongodb` module would reach every
 * other module in the graph that imports a BSON type.
 */

type Pinger = () => Promise<unknown>;

interface FakeClient {
  pings: number;
  closes: number;
  closeError?: Error;
  db: (name: string) => { command: (command: unknown) => Promise<unknown> };
  close: () => Promise<void>;
}

function fakeClient(ping: Pinger = async () => ({ ok: 1 })): FakeClient {
  const client: FakeClient = {
    pings: 0,
    closes: 0,
    db: (_name: string) => ({
      command: (_command: unknown) => {
        client.pings++;
        return ping() as Promise<unknown>;
      }
    }),
    close: async () => {
      client.closes++;
      if (client.closeError) throw client.closeError;
    }
  };
  return client;
}

function fakeTunnel() {
  const tunnel = { closes: 0, closeError: undefined as Error | undefined, localPort: 27100 };
  return {
    tunnel,
    info: {
      localPort: tunnel.localPort,
      close: async () => {
        tunnel.closes++;
        if (tunnel.closeError) throw tunnel.closeError;
      }
    }
  };
}

/**
 * Seed a live entry. `createdAt` is backdated so a `lastUsedAt` bump is visible without
 * depending on the clock ticking between two statements.
 */
function seed(
  pool: ConnectionPool,
  connectionId: string,
  client: FakeClient,
  tunnel?: { localPort: number; close: () => Promise<void> }
) {
  const entry = {
    client,
    tunnel,
    connectionId,
    createdAt: new Date(0),
    lastUsedAt: new Date(0)
  };
  (pool as unknown as { connections: Map<string, unknown> }).connections.set(connectionId, entry);
  return entry;
}

/** A connection whose URI cannot even be parsed, so a real connect attempt fails immediately. */
const UNCONNECTABLE: ConnectionData = {
  id: 'conn1',
  name: 'Broken',
  uri: 'definitely-not-a-mongodb-uri',
  timeout: 1000
};

describe('ConnectionPool — bookkeeping', () => {
  it('reports an empty pool', () => {
    const pool = new ConnectionPool(new SSHTunnelService());
    expect(pool.size).toBe(0);
    expect(pool.has('conn1')).toBe(false);
    expect(pool.getStats()).toEqual([]);
  });

  it('reports a pooled connection in has / size / getStats', () => {
    const pool = new ConnectionPool(new SSHTunnelService());
    seed(pool, 'conn1', fakeClient());
    seed(pool, 'conn2', fakeClient());

    expect(pool.size).toBe(2);
    expect(pool.has('conn1')).toBe(true);
    expect(pool.has('conn3')).toBe(false);
    expect(
      pool
        .getStats()
        .map((s) => s.connectionId)
        .sort()
    ).toEqual(['conn1', 'conn2']);
    expect(pool.getStats()[0]).toMatchObject({ createdAt: new Date(0), lastUsedAt: new Date(0) });
  });
});

describe('ConnectionPool — reusing a live connection', () => {
  it('pings the pooled client and hands it back', async () => {
    const pool = new ConnectionPool(new SSHTunnelService());
    const client = fakeClient();
    const entry = seed(pool, 'conn1', client);

    const got = await pool.getOrCreate(UNCONNECTABLE);

    expect(got).toBe(client as never);
    expect(client.pings).toBe(1);
    expect(client.closes).toBe(0);
    expect(entry.lastUsedAt.getTime()).toBeGreaterThan(0);
    expect(pool.size).toBe(1);
  });

  it('pings on the caller signal, so a cancel settles the awaiter', async () => {
    const pool = new ConnectionPool(new SSHTunnelService());
    // A pooled client whose server went away: the ping never answers.
    const client = fakeClient(() => new Promise(() => {}));
    seed(pool, 'conn1', client);
    const controller = new AbortController();

    const pending = pool.getOrCreate(UNCONNECTABLE, controller.signal);
    controller.abort(new Error('query stopped'));
    const error = await rejection(pending);

    expect(error.message).toBe('query stopped');
  });

  it('does NOT tear the shared client down because one caller gave up', async () => {
    // The rule the branch exists for: one caller timing out is not evidence the connection is
    // dead, and closing it here would kill every other query using the same client.
    const pool = new ConnectionPool(new SSHTunnelService());
    const client = fakeClient(() => new Promise(() => {}));
    seed(pool, 'conn1', client);
    const controller = new AbortController();

    const pending = pool.getOrCreate(UNCONNECTABLE, controller.signal);
    controller.abort(new Error('query stopped'));
    await rejection(pending);

    expect(pool.has('conn1')).toBe(true);
    expect(client.closes).toBe(0);
  });

  it('a connect that fails sends connection:opened with the engine as `provider`', async () => {
    const telemetry = spyTelemetry();
    try {
      await rejection(new ConnectionPool(new SSHTunnelService()).getOrCreate(UNCONNECTABLE));
      expect(await telemetry.next(TelemetryEvents.CONNECTION_OPENED)).toMatchObject({
        provider: 'mongodb',
        success: false
      });
    } finally {
      telemetry.restore();
    }
  });

  it('evicts and closes a client whose ping actually fails, then reconnects', async () => {
    const pool = new ConnectionPool(new SSHTunnelService());
    const client = fakeClient(async () => {
      throw new Error('connection closed by peer');
    });
    const { tunnel, info } = fakeTunnel();
    seed(pool, 'conn1', client, info);

    // The reconnect that follows uses a URI the driver refuses, so the call rejects — but only
    // AFTER the dead entry has been closed and dropped, which is what this asserts.
    const error = await rejection(pool.getOrCreate(UNCONNECTABLE));

    expect(error).toBeInstanceOf(Error);
    expect(client.closes).toBe(1);
    expect(tunnel.closes).toBe(1);
    expect(pool.has('conn1')).toBe(false);
    expect(pool.size).toBe(0);
  });
});

describe('ConnectionPool — closing', () => {
  it('is a no-op for an id that is not pooled', async () => {
    const pool = new ConnectionPool(new SSHTunnelService());
    await pool.close('nope');
    expect(pool.size).toBe(0);
  });

  it('closes the client and its tunnel, and drops the entry', async () => {
    const pool = new ConnectionPool(new SSHTunnelService());
    const client = fakeClient();
    const { tunnel, info } = fakeTunnel();
    seed(pool, 'conn1', client, info);

    await pool.close('conn1');

    expect(client.closes).toBe(1);
    expect(tunnel.closes).toBe(1);
    expect(pool.has('conn1')).toBe(false);
  });

  it('drops the entry even when the client refuses to close', async () => {
    // A throwing `close()` must not leave a dead entry in the map for the next caller to ping.
    const pool = new ConnectionPool(new SSHTunnelService());
    const client = fakeClient();
    client.closeError = new Error('socket already gone');
    const { tunnel, info } = fakeTunnel();
    tunnel.closeError = new Error('tunnel already gone');
    seed(pool, 'conn1', client, info);

    await pool.close('conn1');

    expect(pool.has('conn1')).toBe(false);
    expect(client.closes).toBe(1);
    expect(tunnel.closes).toBe(1);
  });

  it('closeAll empties the pool', async () => {
    const pool = new ConnectionPool(new SSHTunnelService());
    const a = fakeClient();
    const b = fakeClient();
    seed(pool, 'conn1', a);
    seed(pool, 'conn2', b);

    await pool.closeAll();

    expect(pool.size).toBe(0);
    expect(a.closes).toBe(1);
    expect(b.closes).toBe(1);
  });

  it('closeAll on an empty pool resolves', async () => {
    const pool = new ConnectionPool(new SSHTunnelService());
    await pool.closeAll();
    expect(pool.size).toBe(0);
  });
});
