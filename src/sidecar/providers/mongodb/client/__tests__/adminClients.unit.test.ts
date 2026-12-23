import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@shared/connectionTypes';
import { AdminClients, withAdminClient } from '@sidecar/providers/mongodb/client/adminClients';
import { rejection } from '@tests/helpers/rejection';

/**
 * The admin client role: one client per caller, opened for a current configuration, stopped by its
 * caller's signal and closed with the profile's generation.
 */

const connection = (id = 'p1', configRevision = 1) =>
  ({ id, name: id, uri: 'mongodb://h', databases: [], configRevision }) as ConnectionData;

interface FakeClient {
  id: number;
  connected: boolean;
  closed: boolean;
  connect(): Promise<void>;
}

function fakeFactory(options: { holdConnect?: boolean } = {}) {
  const clients: FakeClient[] = [];
  const closes: number[] = [];
  let releaseConnect: () => void = () => {};
  const factory = {
    createClient: async () => {
      const client: FakeClient = {
        id: clients.length + 1,
        connected: false,
        closed: false,
        connect: () =>
          options.holdConnect
            ? new Promise<void>((resolve) => {
                releaseConnect = () => {
                  client.connected = true;
                  resolve();
                };
              })
            : Promise.resolve().then(() => {
                client.connected = true;
              })
      };
      clients.push(client);
      return client;
    },
    closeClient: async (client: FakeClient) => {
      closes.push(client.id);
      client.closed = true;
    }
  };
  return { factory: factory as never, clients, closes, releaseConnect: () => releaseConnect() };
}

const current = () => {};
class StaleError extends Error {}

describe('AdminClients', () => {
  it('opens a client for the caller and closes it once on release', async () => {
    const { factory, clients, closes } = fakeFactory();
    const admin = new AdminClients(factory, current);
    const lease = await admin.acquire(connection(), new AbortController().signal);
    expect(clients[0]?.connected).toBe(true);
    expect(admin.size).toBe(1);
    await Promise.all([lease.release(), lease.release()]);
    await admin.closeProfile('p1');
    expect(clients[0]?.closed).toBe(true);
    expect(closes).toEqual([1]);
    expect(admin.size).toBe(0);
  });

  it('opens one client per caller, not a shared one', async () => {
    const { factory, clients } = fakeFactory();
    const admin = new AdminClients(factory, current);
    const a = await admin.acquire(connection(), new AbortController().signal);
    const b = await admin.acquire(connection(), new AbortController().signal);
    expect(clients).toHaveLength(2);
    await a.release();
    expect(clients[1]?.closed).toBe(false);
    await b.release();
  });

  it('refuses a configuration an edit ended, before it opens anything', async () => {
    const { factory, clients } = fakeFactory();
    const admin = new AdminClients(factory, () => {
      throw new StaleError('stale');
    });
    const error = await rejection(admin.acquire(connection(), new AbortController().signal));
    expect(error).toBeInstanceOf(StaleError);
    expect(clients).toHaveLength(0);
  });

  it('refuses a configuration an edit ended while it opened, and closes the client', async () => {
    const { factory, clients, releaseConnect } = fakeFactory({ holdConnect: true });
    let stale = false;
    const admin = new AdminClients(factory, () => {
      if (stale) throw new StaleError('stale');
    });
    const acquiring = admin.acquire(connection(), new AbortController().signal);
    await Bun.sleep(1);
    stale = true;
    releaseConnect();
    expect(await rejection(acquiring)).toBeInstanceOf(StaleError);
    expect(clients[0]?.closed).toBe(true);
    expect(admin.size).toBe(0);
  });

  it('a signal during the open stops it and closes the client', async () => {
    const { factory, clients } = fakeFactory({ holdConnect: true });
    const admin = new AdminClients(factory, current);
    const controller = new AbortController();
    const acquiring = admin.acquire(connection(), controller.signal);
    await Bun.sleep(1);
    controller.abort(new Error('Operation cancelled'));
    expect(((await rejection(acquiring)) as Error).message).toBe('Operation cancelled');
    expect(clients[0]?.closed).toBe(true);
    expect(admin.size).toBe(0);
  });

  it('an aborted signal opens nothing', async () => {
    const { factory, clients } = fakeFactory();
    const admin = new AdminClients(factory, current);
    const controller = new AbortController();
    controller.abort(new Error('Operation cancelled'));
    await rejection(admin.acquire(connection(), controller.signal));
    expect(clients).toHaveLength(0);
  });

  it('a signal after the open closes the held client', async () => {
    const { factory, clients } = fakeFactory();
    const admin = new AdminClients(factory, current);
    const controller = new AbortController();
    await admin.acquire(connection(), controller.signal);
    controller.abort(new Error('Operation cancelled'));
    await Bun.sleep(1);
    expect(clients[0]?.closed).toBe(true);
    expect(admin.size).toBe(0);
  });

  it("closeProfile closes that profile's clients only, and closeAll the rest", async () => {
    const { factory, clients } = fakeFactory();
    const admin = new AdminClients(factory, current);
    await admin.acquire(connection('p1'), new AbortController().signal);
    await admin.acquire(connection('p2'), new AbortController().signal);
    await admin.closeProfile('p1');
    expect(clients.map((c) => c.closed)).toEqual([true, false]);
    await admin.closeAll();
    expect(clients.map((c) => c.closed)).toEqual([true, true]);
    expect(admin.size).toBe(0);
  });

  it('withAdminClient closes the client when the work fails too', async () => {
    const { factory, clients } = fakeFactory();
    const admin = new AdminClients(factory, current);
    const error = await rejection(
      withAdminClient(admin, connection(), new AbortController().signal, async () => {
        throw new Error('the write failed');
      })
    );
    expect((error as Error).message).toBe('the write failed');
    expect(clients[0]?.closed).toBe(true);
  });

  it('an edit closes only the clients of older revisions', async () => {
    const { factory, clients } = fakeFactory();
    const admin = new AdminClients(factory, current);
    await admin.acquire(connection('p1', 1), new AbortController().signal);
    await admin.acquire(connection('p1', 2), new AbortController().signal);
    await admin.closeProfile('p1', 2);
    expect(clients.map((c) => c.closed)).toEqual([true, false]);
    await admin.closeProfile('p1');
    expect(clients.map((c) => c.closed)).toEqual([true, true]);
  });
});
