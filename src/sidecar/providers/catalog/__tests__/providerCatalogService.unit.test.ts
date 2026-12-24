/**
 * The catalog service. A refresh reads the server, then commits through the catalog model with no
 * `await` between its checks and its write. These cases drive it with a fake client whose reads
 * the test releases, a real catalog model over a test store, and a real operations model.
 *
 * An optional read (`$indexStats`, the server version) must rethrow an abort rather than degrade,
 * or the write lands with cached values overwritten by undefined for a refresh the user
 * cancelled. A listing the driver takes no signal for must not hang the cancel.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { AtomicEvent } from '@shared/events';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { runWithMCPActivityContext } from '@sidecar/mcp/activity/mcpActivityContext';
import { startTransportGeneration } from '@sidecar/mcp/transport/transportGeneration';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { ProviderCatalogService } from '@sidecar/providers/catalog/providerCatalogService';
import { MongoCatalogModel } from '@sidecar/providers/mongodb/catalog/mongoCatalogModel';
import { MongoCatalogRepository } from '@sidecar/providers/mongodb/catalog/mongoCatalogRepository';
import { CatalogClients } from '@sidecar/providers/mongodb/client/catalogClients';
import { createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';

const CONNECTION: ConnectionData = {
  id: 'c1',
  name: 'Local',
  uri: 'mongodb://localhost:27017',
  timeout: 30000,
  configRevision: 1
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Rejects the way the driver does when the passed signal aborts. */
const onAbort = (signal: AbortSignal | undefined): Promise<never> =>
  new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(new Error('The operation was aborted')), {
      once: true
    });
  });

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const open: { close: () => void }[] = [];
afterEach(() => {
  for (const sqlite of open.splice(0)) sqlite.close();
});

/**
 * The service over a fake server. `listings` hands out the database listings in call order;
 * an optional read either answers (`optional: 'answer'`) or waits for the abort.
 */
function setup(options: { optional?: 'answer' | 'abort'; assertCurrent?: () => void } = {}) {
  const created = createTestDatabase('catalog-service');
  open.push(created.sqlite);
  created.sqlite
    .query(
      "INSERT INTO connections (id, provider_id, name, uri, created_at, updated_at) VALUES ('c1', 'mongodb', 'Local', 'mongodb://h', 5, 5)"
    )
    .run();
  const catalogModel = new MongoCatalogModel(new MongoCatalogRepository(created.db), () => 1_000);
  const operationsModel = new OperationsModel();
  const events: AtomicEvent[] = [];
  const counts = { created: 0, closed: 0 };
  const databaseListings: Deferred<{ databases: { name: string }[] }>[] = [];
  const collectionListings: Deferred<{ name: string }[]>[] = [];
  const indexListings: Deferred<{ name: string; key: Record<string, number> }[]>[] = [];
  const optional = (signal: AbortSignal | undefined, answer: unknown) =>
    options.optional === 'answer' ? Promise.resolve(answer) : onAbort(signal);

  const next = <T>(queue: Deferred<T>[]) => {
    const d = deferred<T>();
    queue.push(d);
    return d.promise;
  };
  const client = {
    connect: async () => client,
    db: (_name?: string) => ({
      admin: () => ({
        listDatabases: () => next(databaseListings),
        command: (_c: unknown, o: { signal?: AbortSignal }) =>
          optional(o.signal, { version: '8.0.1' })
      }),
      listCollections: () => ({ toArray: () => next(collectionListings) }),
      collection: () => ({
        listIndexes: () => ({ toArray: () => next(indexListings) }),
        aggregate: (_p: unknown, o: { signal?: AbortSignal }) => ({
          toArray: () => optional(o.signal, [])
        })
      }),
      command: (_c: unknown, o: { signal?: AbortSignal }) => optional(o.signal, null)
    })
  };
  const factory = {
    createClient: async () => {
      counts.created += 1;
      return client;
    },
    closeClient: async () => {
      counts.closed += 1;
    }
  };
  const catalogClients = new CatalogClients(factory as never);
  const service = new ProviderCatalogService({
    catalogModel,
    operationsModel,
    catalogClients,
    assertCurrent: options.assertCurrent ?? (() => {}),
    broadcast: (event) => {
      events.push(event);
    }
  });
  const databaseNames = async () => (await catalogModel.getDatabases('c1')).map((d) => d.name);
  return {
    ...created,
    service,
    catalogModel,
    operationsModel,
    catalogClients,
    events,
    counts,
    databaseListings,
    collectionListings,
    indexListings,
    databaseNames
  };
}

/** Waits until the fake has handed out `n` listings of a kind. */
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await tick();
  if (!check()) throw new Error('the refresh never reached its read');
}

describe('a cancelled refresh writes nothing (from v1 SyncService)', () => {
  it('rejects an index refresh rather than writing undefined enrichment', async () => {
    const env = setup();
    await env.catalogModel.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [{ name: 'orders' }]
    });
    const run = env.service.refreshIndexes(CONNECTION, 'shop', 'orders');
    await until(() => env.indexListings.length === 1);
    env.indexListings[0]?.resolve([{ name: '_id_', key: { _id: 1 } }]);
    await tick();
    env.operationsModel.stopProfileWork('c1', 'user');
    await rejection(run);
    expect(env.catalogModel.getListing('c1', 'indexes', 'shop', 'orders').state).toBe('never');
  });

  it('settles an index refresh while listIndexes still hangs', async () => {
    const env = setup();
    await env.catalogModel.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [{ name: 'orders' }]
    });
    const run = env.service.refreshIndexes(CONNECTION, 'shop', 'orders');
    await until(() => env.indexListings.length === 1);
    env.operationsModel.stopProfileWork('c1', 'user');
    await rejection(run);
    expect(env.catalogModel.getListing('c1', 'indexes', 'shop', 'orders').state).toBe('never');
  });

  it('rejects a databases refresh rather than writing an undefined server version', async () => {
    const env = setup();
    const run = env.service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 1);
    env.databaseListings[0]?.resolve({ databases: [{ name: 'shop' }] });
    await tick();
    env.operationsModel.stopProfileWork('c1', 'user');
    await rejection(run);
    expect(await env.databaseNames()).toEqual([]);
  });

  it('settles a databases refresh while listDatabases still hangs, and closes the client', async () => {
    const env = setup();
    const run = env.service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 1);
    env.operationsModel.stopProfileWork('c1', 'user');
    await rejection(run);
    expect(await env.databaseNames()).toEqual([]);
    expect(env.counts).toEqual({ created: 1, closed: 1 });
    expect(env.catalogClients.size).toBe(0);
  });
});

describe('generations', () => {
  it('an older refresh that ends after a newer one writes nothing and sends nothing', async () => {
    const env = setup({ optional: 'answer' });
    const older = env.service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 1);
    const newer = env.service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 2);
    env.databaseListings[1]?.resolve({ databases: [{ name: 'new' }] });
    await newer;
    // The older read answers late, with a list from before the newer one.
    env.databaseListings[0]?.resolve({ databases: [{ name: 'old' }] });
    await older;
    expect(await env.databaseNames()).toEqual(['new']);
    expect(env.events.filter((e) => e.type === 'providerCatalog:invalidate')).toHaveLength(1);
  });

  it('a superseded caller answers the newer refresh outcome, a failure included', async () => {
    const env = setup({ optional: 'answer' });
    const older = env.service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 1);
    const newer = env.service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 2);
    env.databaseListings[1]?.reject(new Error('not authorized on admin'));
    const failures = [await rejection(newer), await rejection(older)];
    expect(failures.map((error) => error?.message)).toEqual([
      'not authorized on admin',
      'not authorized on admin'
    ]);
    // A failure is not a stop: it carries no OPERATION_CANCELLED code.
    expect(failures.map((error) => (error as { code?: string }).code)).toEqual([
      undefined,
      undefined
    ]);
    // Both callers get the newer refresh's error, and nothing is written.
    expect(await env.databaseNames()).toEqual([]);
  });

  it('refreshes of different listings do not replace each other', async () => {
    const env = setup({ optional: 'answer' });
    const databases = env.service.refreshDatabases(CONNECTION);
    const collections = env.service.refreshCollections(CONNECTION, 'shop');
    await until(() => env.databaseListings.length === 1 && env.collectionListings.length === 1);
    env.collectionListings[0]?.resolve([{ name: 'orders' }]);
    env.databaseListings[0]?.resolve({ databases: [{ name: 'shop' }] });
    await Promise.all([databases, collections]);
    expect(env.catalogModel.getListing('c1', 'databases').state).toBe('complete');
    expect(env.catalogModel.getListing('c1', 'collections', 'shop').state).toBe('complete');
  });
});

describe('the commit checks', () => {
  it('a refresh whose revision an edit ended writes nothing', async () => {
    let stale = false;
    const env = setup({
      optional: 'answer',
      assertCurrent: () => {
        if (stale) throw new Error('The connection settings changed while this was starting.');
      }
    });
    const run = env.service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 1);
    stale = true;
    env.databaseListings[0]?.resolve({ databases: [{ name: 'shop' }] });
    await rejection(run);
    expect(await env.databaseNames()).toEqual([]);
    expect(env.events).toEqual([]);
  });

  it('the events go out after the commit, once each', async () => {
    const env = setup({ optional: 'answer' });
    const seen: string[][] = [];
    const service = new ProviderCatalogService({
      catalogModel: env.catalogModel,
      operationsModel: env.operationsModel,
      catalogClients: env.catalogClients,
      assertCurrent: () => {},
      broadcast: (event) => {
        // The rows are in the store when the event goes out.
        void env.catalogModel.getDatabases('c1').then((rows) => seen.push(rows.map((r) => r.name)));
        env.events.push(event);
      }
    });
    const run = service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 1);
    env.databaseListings[0]?.resolve({ databases: [{ name: 'shop' }] });
    await run;
    await tick();
    // One event for the refresh, not one per list.
    expect(env.events.map((e) => e.type)).toEqual(['providerCatalog:invalidate']);
    expect(seen).toEqual([['shop']]);
    expect(env.events[0]).toEqual({
      type: 'providerCatalog:invalidate',
      payload: { connectionId: 'c1', listing: 'databases' }
    });
  });

  it('a collections refresh that added the database row announces the databases list too', async () => {
    const env = setup({ optional: 'answer' });
    const run = env.service.refreshCollections(CONNECTION, 'fresh');
    await until(() => env.collectionListings.length === 1);
    env.collectionListings[0]?.resolve([{ name: 'a' }]);
    await run;
    expect(
      env.events.filter((e) => e.type === 'providerCatalog:invalidate').map((e) => e.payload)
    ).toEqual([
      { connectionId: 'c1', listing: 'databases' },
      { connectionId: 'c1', listing: 'collections', database: 'fresh' }
    ]);
  });
});

describe('the catalog client', () => {
  it('two overlapping refreshes share one client, which closes after the last one', async () => {
    const env = setup({ optional: 'answer' });
    const databases = env.service.refreshDatabases(CONNECTION);
    const collections = env.service.refreshCollections(CONNECTION, 'shop');
    await until(() => env.databaseListings.length === 1 && env.collectionListings.length === 1);
    expect(env.counts).toEqual({ created: 1, closed: 0 });
    env.databaseListings[0]?.resolve({ databases: [{ name: 'shop' }] });
    await databases;
    expect(env.counts.closed).toBe(0);
    env.collectionListings[0]?.resolve([]);
    await collections;
    expect(env.counts).toEqual({ created: 1, closed: 1 });
    expect(env.catalogClients.size).toBe(0);
  });

  it('closeProfile closes the client a running refresh holds', async () => {
    const env = setup({ optional: 'answer' });
    const run = env.service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 1);
    env.operationsModel.stopProfileWork('c1', 'profile-changed');
    await env.catalogClients.closeProfile('c1');
    expect(env.counts.closed).toBe(1);
    await rejection(run);
    expect(env.counts.closed).toBe(1);
  });
});

describe('operations', () => {
  it('registers one sync operation per refresh, with the connection', async () => {
    const env = setup({ optional: 'answer' });
    const run = env.service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 1);
    const running = env.operationsModel.getAll().filter((op) => op.status === 'running');
    expect(running.map((op) => [op.kind, op.connectionId, op.title])).toEqual([
      ['sync', 'c1', 'Syncing databases: Local']
    ]);
    env.databaseListings[0]?.resolve({ databases: [] });
    await run;
  });

  it('an MCP stop cancels an MCP-started refresh', async () => {
    const env = setup({ optional: 'answer' });
    // A generation of this test's own: generations are process-wide, and an ended one stops a
    // registration at once.
    const generation = startTransportGeneration();
    const run = runWithMCPActivityContext({ transportGeneration: generation } as never, () =>
      env.service.refreshDatabases(CONNECTION)
    );
    await until(() => env.databaseListings.length === 1);
    expect(env.operationsModel.stopByTransportGeneration(generation)).toBe(1);
    const error = await rejection<{ code?: string; message: string }>(run);
    // A stop answers its code, with the usual message of a stopped operation.
    expect([error.code, error.message]).toEqual(['OPERATION_CANCELLED', 'Operation cancelled']);
    expect(await env.databaseNames()).toEqual([]);
  });
});

describe('the index listing of an uncached collection', () => {
  it('lists the collections first and leaves no failed row', async () => {
    const env = setup({ optional: 'answer' });
    const run = env.service.refreshIndexes(CONNECTION, 'shop', 'orders');
    await until(() => env.collectionListings.length === 1);
    expect(env.indexListings).toHaveLength(0);
    env.collectionListings[0]?.resolve([{ name: 'orders' }]);
    await until(() => env.indexListings.length === 1);
    env.indexListings[0]?.resolve([{ name: '_id_', key: { _id: 1 } }]);
    await run;
    expect((await env.catalogModel.getIndexes('c1', 'shop', 'orders')).map((i) => i.name)).toEqual([
      '_id_'
    ]);
    expect(env.operationsModel.getAll().map((op) => op.status)).not.toContain('failed');
  });
});

describe('the refresh after a write', () => {
  it('a refresh that fails does not fail the write: the list turns stale and is announced', async () => {
    const env = setup({ optional: 'answer' });
    await env.catalogModel.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [{ name: 'orders' }]
    });
    const run = env.service.refreshAfterWrite(CONNECTION, {
      listing: 'collections',
      database: 'shop'
    });
    await until(() => env.collectionListings.length === 1);
    env.collectionListings[0]?.reject(new Error('not authorized on shop'));
    await run;
    expect(env.catalogModel.getListing('c1', 'collections', 'shop').state).toBe('stale');
    expect(env.events).toContainEqual({
      type: 'providerCatalog:invalidate',
      payload: { connectionId: 'c1', listing: 'collections', database: 'shop' }
    });
  });

  it('a stopped refresh after a write does not fail it either', async () => {
    const env = setup({ optional: 'answer' });
    const run = env.service.refreshAfterWrite(CONNECTION, { listing: 'databases' });
    await until(() => env.databaseListings.length === 1);
    env.operationsModel.stopProfileWork('c1', 'user');
    await run;
    expect(await env.databaseNames()).toEqual([]);
  });
});

describe('a superseded caller and stops', () => {
  const runningIds = (env: ReturnType<typeof setup>) =>
    env.operationsModel
      .getAll()
      .filter((op) => op.status === 'running')
      .map((op) => op.id);

  it('when the newer refresh is stopped, the older caller ends cancelled, not failed', async () => {
    const env = setup({ optional: 'answer' });
    const older = env.service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 1);
    const [olderId] = runningIds(env);
    const newer = env.service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 2);
    const newerId = runningIds(env).find((id) => id !== olderId) as string;
    env.operationsModel.stop(newerId);
    const codes = [await rejection(newer), await rejection(older)].map(
      (error) => (error as { code?: string }).code
    );
    expect(codes).toEqual(['OPERATION_CANCELLED', 'OPERATION_CANCELLED']);
    const status = (id: string) => env.operationsModel.getAll().find((op) => op.id === id)?.status;
    expect(status(newerId)).toBe('cancelled');
    expect(status(olderId as string)).toBe('cancelled');
  });

  it('a stop of the older caller ends its wait at once; the newer one goes on', async () => {
    const env = setup({ optional: 'answer' });
    const older = env.service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 1);
    const [olderId] = runningIds(env);
    const newer = env.service.refreshDatabases(CONNECTION);
    await until(() => env.databaseListings.length === 2);
    env.operationsModel.stop(olderId as string);
    expect((await rejection<{ code?: string }>(older)).code).toBe('OPERATION_CANCELLED');
    env.databaseListings[1]?.resolve({ databases: [{ name: 'shop' }] });
    await newer;
    expect(await env.databaseNames()).toEqual(['shop']);
  });
});

describe('CatalogClients', () => {
  it('a holder that stops while the client opens lets go of it, and the open stops', async () => {
    let openSignal: AbortSignal | undefined;
    const pending = deferred<unknown>();
    const counts = { closed: 0 };
    const clients = new CatalogClients({
      createClient: async (_c: unknown, _o: unknown, signal: AbortSignal) => {
        openSignal = signal;
        return { connect: () => pending.promise } as never;
      },
      closeClient: async () => {
        counts.closed += 1;
      }
    } as never);
    const stop = new AbortController();
    const acquired = clients.acquire(CONNECTION, stop.signal);
    await tick();
    stop.abort(new Error('stopped'));
    await rejection(acquired);
    expect(clients.size).toBe(0);
    expect(openSignal?.aborted).toBe(true);
  });

  it('an edit closes only the clients of older revisions; the new one stays', async () => {
    const env = setup({ optional: 'answer' });
    // The edit changed the endpoint, so the new revision's refresh opened a client of its own.
    const edited = { ...CONNECTION, uri: 'mongodb://elsewhere:27017', configRevision: 2 };
    const older = await env.catalogClients.acquire(CONNECTION, new AbortController().signal);
    const newer = await env.catalogClients.acquire(edited, new AbortController().signal);
    expect(env.catalogClients.size).toBe(2);
    await env.catalogClients.closeProfile('c1', 2);
    expect(env.catalogClients.size).toBe(1);
    // The new revision's lease is still open: its release is the one that closes it.
    await newer.release();
    expect(env.catalogClients.size).toBe(0);
    await older.release();
    // With no revision, a disconnect or a delete closes every client of the profile.
    await env.catalogClients.acquire(CONNECTION, new AbortController().signal);
    await env.catalogClients.acquire(edited, new AbortController().signal);
    await env.catalogClients.closeProfile('c1');
    expect(env.catalogClients.size).toBe(0);
  });

  it("an old client's close never removes the newer client of the same configuration", async () => {
    const env = setup({ optional: 'answer' });
    const first = await env.catalogClients.acquire(CONNECTION, new AbortController().signal);
    await env.catalogClients.closeProfile('c1');
    const second = await env.catalogClients.acquire(CONNECTION, new AbortController().signal);
    await first.release();
    expect(env.catalogClients.size).toBe(1);
    await second.release();
    expect(env.catalogClients.size).toBe(0);
  });
});
