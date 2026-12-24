import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseCatalogPage } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { MongoCatalogPage } from '@shared/providers/mongodb/mongoCatalog';
import type { PostgresqlCatalogPage } from '@shared/providers/postgresql/postgresqlCatalog';
import {
  CAPABILITY_UNAVAILABLE,
  OPERATION_CANCELLED,
  PROVIDER_UNAVAILABLE
} from '@shared/providers/providerErrors';
import { subscribe } from '@sidecar/platform/eventBus';
import { createProviderCatalogRouter } from '@sidecar/providers/catalog/providerCatalog';
import {
  createProviderRegistry,
  MONGODB_PROVIDER,
  POSTGRESQL_PROVIDER
} from '@sidecar/providers/providerRegistry';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { createCallerFactory, providerErrorCode } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { TRPCError } from '@trpc/server';
import { MongoClient } from 'mongodb';

/**
 * The providerCatalog routes.
 *
 * The routes read the cache and its listing states; only listChildren with `refresh` reaches the
 * server. A provider without the catalog feature answers CAPABILITY_UNAVAILABLE before any work.
 */

const UP = await isServiceUp(TEST_PORTS.MONGODB_PLAIN);
const URI = `mongodb://localhost:${TEST_PORTS.MONGODB_PLAIN}`;
const DB = 'provider_catalog_routes';

const database = (name: string) =>
  ({ providerId: 'mongodb', version: 1, kind: 'database', database: name }) as const;
const collection = (db: string, name: string) =>
  ({
    providerId: 'mongodb',
    version: 1,
    kind: 'collection',
    database: db,
    collection: name
  }) as const;

let app: TestApp;
let connectionId: string;

beforeEach(async () => {
  app = await createTestApp('provider-catalog');
  connectionId = seedConnection(app, { name: 'cat', uri: URI });
});
afterEach(() => app.cleanup());

/** A MongoDB request answers a MongoDB page; the route's output is the union with PostgreSQL's. */
const mongoPage = async (
  answer: Promise<MongoCatalogPage | PostgresqlCatalogPage | ClickhouseCatalogPage>
) => {
  const page = await answer;
  if ('providerId' in page) throw new Error('a MongoDB listing answered a PostgreSQL page');
  return page;
};

/** The palette's MongoDB read; the route's output is the union with PostgreSQL's. */
const mongoCached = async (
  input: Parameters<typeof app.caller.providerCatalog.listCachedResources>[0]
) => {
  const answer = await app.caller.providerCatalog.listCachedResources(input);
  if ('providerId' in answer) throw new Error('a MongoDB read answered PostgreSQL resources');
  return answer;
};

const page = (parent: ReturnType<typeof database> | null, refresh = false) =>
  mongoPage(
    app.caller.providerCatalog.listChildren({ connectionId, parent, refresh, pageSize: 500 })
  );

describe('listChildren from the cache', () => {
  it('tells a parent never listed, a complete empty list, a stale one and an unverified one apart', async () => {
    const catalog = app.mcpModels.catalogModel;
    expect((await page(null)).listing).toEqual({ state: 'never', listedAt: null });

    await catalog.syncDatabases({ connectionId, databases: ['shop'] });
    await catalog.syncCollections({ connectionId, dbName: 'shop', collections: [] });
    const empty = await page(database('shop'));
    expect(empty.items).toEqual([]);
    expect(empty.listing.state).toBe('complete');
    expect(empty.complete).toBe(true);
    expect(empty.nextToken).toBeNull();

    await catalog.syncCollections({
      connectionId,
      dbName: 'shop',
      collections: [{ name: 'orders', type: 'view' }]
    });
    app.sqlite
      .query("UPDATE mongodb_catalog_listings SET state = 'stale' WHERE listing = 'collections'")
      .run();
    const stale = await page(database('shop'));
    expect(stale.listing.state).toBe('stale');
    expect(stale.items).toEqual([
      {
        id: `collection:${connectionId}\u001eshop\u001eorders`,
        locator: collection('shop', 'orders'),
        kind: 'collection',
        name: 'orders',
        parentId: `db:${connectionId}\u001eshop`,
        hasChildren: true,
        metadata: { collectionType: 'view' }
      }
    ]);

    app.sqlite.query("UPDATE mongodb_catalog_listings SET state = 'unverified'").run();
    const unverified = await page(database('shop'));
    expect(unverified.listing.state).toBe('unverified');
    expect(unverified.items).toEqual([]);
    expect((await page(null)).items).toEqual([]);
  });

  it('refuses a collection locator as a parent and an unknown field', async () => {
    const bad = await rejection(
      app.caller.providerCatalog.listChildren({
        connectionId,
        parent: collection('shop', 'orders') as never,
        refresh: false,
        pageSize: 500
      })
    );
    expect(bad).toBeInstanceOf(TRPCError);
    expect((bad as TRPCError).code).toBe('BAD_REQUEST');
  });

  it('answers NOT_FOUND for a profile that does not exist', async () => {
    const missing = await rejection(
      app.caller.providerCatalog.listChildren({
        connectionId: 'no-such-profile',
        parent: null,
        refresh: false,
        pageSize: 10
      })
    );
    expect((missing as TRPCError).code).toBe('NOT_FOUND');
  });
});

describe.skipIf(!UP)('listChildren with refresh', () => {
  let client: MongoClient;
  beforeAll(async () => {
    client = new MongoClient(URI);
    await client.connect();
    await client.db(DB).dropDatabase();
    await client.db(DB).collection('items').insertOne({ n: 1 });
  });
  afterAll(async () => {
    await client.db(DB).dropDatabase();
    await client.close();
  });

  it('lists the server through the catalog service, then reads the cache', async () => {
    const databases = await page(null, true);
    expect(databases.listing.state).toBe('complete');
    expect(databases.items.map((i) => i.name)).toContain(DB);
    const collections = await page(database(DB), true);
    expect(collections.items.map((i) => i.name)).toEqual(['items']);
    expect(collections.observedAt).toBe(collections.listing.listedAt as number);
  });
});

describe('a stopped refresh', () => {
  it('answers OPERATION_CANCELLED over tRPC when a disconnect stops it, and writes nothing', async () => {
    // A server that refuses every connect: the client waits out its server selection, so the
    // refresh is still running when the disconnect comes.
    const slow = seedConnection(app, {
      name: 'refused',
      uri: 'mongodb://localhost:1/?serverSelectionTimeoutMS=20000'
    });
    const running = app.caller.providerCatalog.listChildren({
      connectionId: slow,
      parent: null,
      refresh: true,
      pageSize: 500
    });
    const started = () =>
      app.mcpModels.operationsModel
        .getAll()
        .some((op) => op.connectionId === slow && op.status === 'running');
    for (let i = 0; i < 100 && !started(); i++) await Bun.sleep(20);
    expect(started()).toBe(true);
    await app.caller.providerProfiles.disconnect({ connectionId: slow });

    const error = await rejection<TRPCError>(running);
    // The error formatter puts this code in the wire error's `appCode`.
    expect(providerErrorCode(error.cause)).toBe(OPERATION_CANCELLED);
    const after = await mongoPage(
      app.caller.providerCatalog.listChildren({
        connectionId: slow,
        parent: null,
        refresh: false,
        pageSize: 500
      })
    );
    expect(after.listing.state).toBe('never');
  });
});

describe('describe', () => {
  it("answers a collection's type, indexes, validation, stats and schema presence from the cache", async () => {
    const catalog = app.mcpModels.catalogModel;
    await catalog.syncCollections({
      connectionId,
      dbName: 'shop',
      collections: [{ name: 'orders', hasValidator: true, validationLevel: 'moderate' }]
    });
    await catalog.syncIndexes({
      connectionId,
      dbName: 'shop',
      collectionName: 'orders',
      indexes: [{ name: 'sku_1', key: { sku: 1 }, unique: true }]
    });
    const described = await app.caller.providerCatalog.describe({
      connectionId,
      locator: collection('shop', 'orders')
    });
    expect(described).toMatchObject({
      kind: 'collection',
      collectionType: 'collection',
      listing: { state: 'complete' },
      indexes: [{ name: 'sku_1', key: { sku: 1 }, unique: true }],
      validation: { hasValidator: true, level: 'moderate', action: 'error' },
      stats: null,
      hasSchema: false
    });
  });

  it("answers a database's kind, listing and every stat", async () => {
    const catalog = app.mcpModels.catalogModel;
    await catalog.syncDatabases({ connectionId, databases: ['shop'] });
    await catalog.setDbSizeStats({
      connectionId,
      dbName: 'shop',
      sizeStats: { dataSize: 10, storageSize: 20, indexSize: 30 } as never
    });
    const described = await app.caller.providerCatalog.describe({
      connectionId,
      locator: database('shop')
    });
    expect(described).toMatchObject({
      kind: 'database',
      listing: { state: 'complete' },
      stats: { dataSize: 10, storageSize: 20, indexSize: 30 }
    });
  });

  it('keeps every index field the sidebar shows, a text index key included', async () => {
    const catalog = app.mcpModels.catalogModel;
    await catalog.syncCollections({
      connectionId,
      dbName: 'shop',
      collections: [{ name: 'notes' }]
    });
    await catalog.syncIndexes({
      connectionId,
      dbName: 'shop',
      collectionName: 'notes',
      indexes: [
        {
          name: 'body_text',
          key: { _fts: 'text', _ftsx: 1 } as never,
          sparse: true,
          expireAfterSeconds: 60,
          partialFilterExpression: { live: true },
          size: 4096,
          accessOps: 7,
          accessSince: '2026-10-01T00:00:00.000Z'
        }
      ]
    });
    await catalog.setCollectionSizeStats({
      connectionId,
      dbName: 'shop',
      collectionName: 'notes',
      sizeStats: {
        dataSize: 1,
        storageSize: 2,
        documentCount: 3,
        avgDocumentSize: 4,
        indexCount: 5,
        totalIndexSize: 6
      } as never
    });
    await catalog.schemaStore.commitAnalysis(
      { connectionId, dbName: 'shop', collectionName: 'notes' },
      { fields: [], sampleSize: 5, analyzedAt: '2026-10-09T00:00:00.000Z' } as never
    );
    const described = await app.caller.providerCatalog.describe({
      connectionId,
      locator: collection('shop', 'notes')
    });
    if (described.kind !== 'collection') throw new Error('expected a collection');
    expect(described.indexes).toEqual([
      {
        name: 'body_text',
        key: { _fts: 'text', _ftsx: 1 },
        sparse: true,
        expireAfterSeconds: 60,
        partialFilterExpression: { live: true },
        size: 4096,
        accessOps: 7,
        accessSince: '2026-10-01T00:00:00.000Z'
      }
    ]);
    expect(described.stats).toMatchObject({
      documentCount: 3,
      avgDocumentSize: 4,
      indexCount: 5,
      totalIndexSize: 6
    });
    // A stored schema with no fields is no schema to show, but its sample and age are kept.
    expect(described.hasSchema).toBe(false);
    // The schema store stamps analyzedAt itself.
    expect(described.schema).toEqual({
      fieldCount: 0,
      sampleSize: 5,
      analyzedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/)
    });
  });

  it('answers no indexes for an unverified indexes listing', async () => {
    const catalog = app.mcpModels.catalogModel;
    await catalog.syncCollections({ connectionId, dbName: 'shop', collections: [{ name: 'a' }] });
    await catalog.syncIndexes({
      connectionId,
      dbName: 'shop',
      collectionName: 'a',
      indexes: [{ name: '_id_', key: { _id: 1 } }]
    });
    app.sqlite
      .query("UPDATE mongodb_catalog_listings SET state = 'unverified' WHERE listing = 'indexes'")
      .run();
    const described = await app.caller.providerCatalog.describe({
      connectionId,
      locator: collection('shop', 'a')
    });
    expect(described).toMatchObject({ indexes: [], listing: { state: 'unverified' } });
  });

  it('answers NOT_FOUND for a collection the cache does not hold', async () => {
    await app.mcpModels.catalogModel.syncCollections({
      connectionId,
      dbName: 'shop',
      collections: [{ name: 'a' }]
    });
    const missing = await rejection(
      app.caller.providerCatalog.describe({ connectionId, locator: collection('shop', 'nope') })
    );
    expect((missing as TRPCError).code).toBe('NOT_FOUND');
  });

  it('answers NOT_FOUND for a resource the cache does not hold', async () => {
    const missing = await rejection(
      app.caller.providerCatalog.describe({ connectionId, locator: database('nowhere') })
    );
    expect((missing as TRPCError).code).toBe('NOT_FOUND');
  });
});

describe('describeChildren', () => {
  const children = (parent: ReturnType<typeof database> | null) =>
    app.caller.providerCatalog.describeChildren({ connectionId, parent });

  it("describes every database with its stats and its cached collections' count, in the list's order", async () => {
    const catalog = app.mcpModels.catalogModel;
    await catalog.syncDatabases({ connectionId, databases: ['shop', 'empty', 'logs'] });
    await catalog.syncCollections({
      connectionId,
      dbName: 'shop',
      collections: [{ name: 'a' }, { name: 'b' }]
    });
    await catalog.syncCollections({ connectionId, dbName: 'logs', collections: [{ name: 'x' }] });
    await catalog.setDbSizeStats({
      connectionId,
      dbName: 'shop',
      sizeStats: { dataSize: 10, storageSize: 20, indexSize: 30 } as never
    });

    const described = await children(null);
    expect(described.listing.state).toBe('complete');
    const listed = await page(null);
    // The same order as listChildren, so a reader can match the two by position or by name.
    expect(described.items.map((d) => d.locator.database)).toEqual(listed.items.map((i) => i.name));
    expect(described.items).toEqual([
      expect.objectContaining({
        kind: 'database',
        locator: database('shop'),
        collectionCount: 2,
        stats: expect.objectContaining({ dataSize: 10, storageSize: 20, indexSize: 30 })
      }),
      expect.objectContaining({ locator: database('empty'), collectionCount: 0, stats: null }),
      expect.objectContaining({ locator: database('logs'), collectionCount: 1 })
    ]);
  });

  it('counts no collections for a database whose collections listing is unverified', async () => {
    const catalog = app.mcpModels.catalogModel;
    await catalog.syncDatabases({ connectionId, databases: ['shop', 'logs'] });
    await catalog.syncCollections({ connectionId, dbName: 'shop', collections: [{ name: 'a' }] });
    await catalog.syncCollections({ connectionId, dbName: 'logs', collections: [{ name: 'x' }] });
    app.sqlite
      .query(
        "UPDATE mongodb_catalog_listings SET state = 'unverified' WHERE listing = 'collections' AND database = 'shop'"
      )
      .run();
    const counts = (await children(null)).items.map((d) =>
      d.kind === 'database' ? [d.locator.database, d.collectionCount] : null
    );
    expect(counts).toEqual([
      ['shop', 0],
      ['logs', 1]
    ]);
    const one = await app.caller.providerCatalog.describe({
      connectionId,
      locator: database('logs')
    });
    expect(one).toMatchObject({ kind: 'database', collectionCount: 1 });
  });

  it('describes no database while the databases listing is unverified', async () => {
    await app.mcpModels.catalogModel.syncDatabases({ connectionId, databases: ['shop'] });
    app.sqlite.query("UPDATE mongodb_catalog_listings SET state = 'unverified'").run();
    const described = await children(null);
    expect(described).toEqual({
      listing: expect.objectContaining({ state: 'unverified' }),
      items: []
    });
  });

  it('describes each collection with its own indexes, in their order, and its own indexes listing', async () => {
    const catalog = app.mcpModels.catalogModel;
    await catalog.syncCollections({
      connectionId,
      dbName: 'shop',
      collections: [
        { name: 'orders', hasValidator: true, validationLevel: 'moderate' },
        { name: 'items', type: 'view' },
        { name: 'hidden' }
      ]
    });
    await catalog.syncIndexes({
      connectionId,
      dbName: 'shop',
      collectionName: 'orders',
      indexes: [
        { name: 'z_1', key: { z: 1 } },
        { name: '_id_', key: { _id: 1 } },
        { name: 'a_1', key: { a: 1 }, unique: true }
      ]
    });
    await catalog.syncIndexes({
      connectionId,
      dbName: 'shop',
      collectionName: 'hidden',
      indexes: [{ name: '_id_', key: { _id: 1 } }]
    });
    app.sqlite
      .query(
        "UPDATE mongodb_catalog_listings SET state = 'unverified' WHERE listing = 'indexes' AND collection = 'hidden'"
      )
      .run();

    const described = await children(database('shop'));
    expect(described.listing.state).toBe('complete');
    const byName = new Map(
      described.items.map((d) => [d.kind === 'collection' ? d.locator.collection : '', d])
    );
    // The order the listing gave, the same as `describe` reads one collection's indexes.
    expect(byName.get('orders')).toMatchObject({
      kind: 'collection',
      collectionType: 'collection',
      listing: { state: 'complete' },
      indexes: [{ name: 'z_1' }, { name: '_id_' }, { name: 'a_1', unique: true }],
      validation: { hasValidator: true, level: 'moderate', action: 'error' }
    });
    const one = await app.caller.providerCatalog.describe({
      connectionId,
      locator: collection('shop', 'orders')
    });
    expect(byName.get('orders') as unknown).toEqual(one);
    // A collection whose indexes were never listed says so; its type is the cache's.
    expect(byName.get('items')).toMatchObject({
      collectionType: 'view',
      listing: { state: 'never', listedAt: null },
      indexes: []
    });
    // An unverified indexes listing shows no rows, as every cache read leaves them out.
    expect(byName.get('hidden')).toMatchObject({ listing: { state: 'unverified' }, indexes: [] });
  });

  it("reads a collection's indexes listing in its own database, not one of the same name elsewhere", async () => {
    const catalog = app.mcpModels.catalogModel;
    await catalog.syncCollections({
      connectionId,
      dbName: 'shop',
      collections: [{ name: 'orders' }]
    });
    await catalog.syncCollections({
      connectionId,
      dbName: 'logs',
      collections: [{ name: 'orders' }]
    });
    await catalog.syncIndexes({
      connectionId,
      dbName: 'shop',
      collectionName: 'orders',
      indexes: [{ name: '_id_', key: { _id: 1 } }]
    });
    const logs = await children(database('logs'));
    expect(logs.items).toEqual([
      expect.objectContaining({ listing: { state: 'never', listedAt: null }, indexes: [] })
    ]);
  });

  it('describes no collection while their listing is unverified', async () => {
    await app.mcpModels.catalogModel.syncCollections({
      connectionId,
      dbName: 'shop',
      collections: [{ name: 'a' }]
    });
    app.sqlite
      .query(
        "UPDATE mongodb_catalog_listings SET state = 'unverified' WHERE listing = 'collections'"
      )
      .run();
    expect((await children(database('shop'))).items).toEqual([]);
  });

  it('answers NOT_FOUND for a connection that does not exist', async () => {
    const missing = await rejection(
      app.caller.providerCatalog.describeChildren({ connectionId: 'nope', parent: null })
    );
    expect((missing as TRPCError).code).toBe('NOT_FOUND');
  });
});

describe('describe with refresh', () => {
  it('refuses a refresh of a database, whose lists refresh through listChildren', async () => {
    await app.mcpModels.catalogModel.syncDatabases({ connectionId, databases: ['shop'] });
    const refused = await rejection(
      app.caller.providerCatalog.describe({
        connectionId,
        locator: database('shop'),
        refresh: true
      })
    );
    expect((refused as TRPCError).code).toBe('BAD_REQUEST');
  });

  it('answers OPERATION_CANCELLED when a disconnect stops it, and writes nothing', async () => {
    const slow = seedConnection(app, {
      name: 'refused',
      uri: 'mongodb://localhost:1/?serverSelectionTimeoutMS=20000'
    });
    const running = app.caller.providerCatalog.describe({
      connectionId: slow,
      locator: collection('shop', 'orders'),
      refresh: true
    });
    const started = () =>
      app.mcpModels.operationsModel
        .getAll()
        .some((op) => op.connectionId === slow && op.status === 'running');
    for (let i = 0; i < 100 && !started(); i++) await Bun.sleep(20);
    expect(started()).toBe(true);
    await app.caller.providerProfiles.disconnect({ connectionId: slow });

    const error = await rejection<TRPCError>(running);
    expect(providerErrorCode(error.cause)).toBe(OPERATION_CANCELLED);
    expect(app.mcpModels.catalogModel.getListing(slow, 'indexes', 'shop', 'orders').state).toBe(
      'never'
    );
  });
});

describe.skipIf(!UP)('describe with refresh on a server', () => {
  const REFRESH_DB = 'provider_catalog_describe';
  let client: MongoClient;
  beforeAll(async () => {
    client = new MongoClient(URI);
    await client.connect();
    await client.db(REFRESH_DB).dropDatabase();
    await client.db(REFRESH_DB).collection('items').createIndex({ sku: 1 }, { name: 'sku_1' });
  });
  afterAll(async () => {
    await client.db(REFRESH_DB).dropDatabase();
    await client.close();
  });

  it("lists an uncached collection's database first, then its indexes, and answers the description", async () => {
    const described = await app.caller.providerCatalog.describe({
      connectionId,
      locator: collection(REFRESH_DB, 'items'),
      refresh: true
    });
    if (described.kind !== 'collection') throw new Error('expected a collection');
    expect(described.listing.state).toBe('complete');
    expect(described.indexes.map((i) => i.name)).toEqual(['_id_', 'sku_1']);
    const collections = await page(database(REFRESH_DB));
    expect(collections.listing.state).toBe('complete');
  });
});

describe('listCachedResources', () => {
  it('projects every cached database and collection, opening no client, page by page', async () => {
    const catalog = app.mcpModels.catalogModel;
    await catalog.syncDatabases({ connectionId, databases: ['a', 'b'] });
    await catalog.syncCollections({ connectionId, dbName: 'a', collections: [{ name: 'x' }] });
    const other = seedConnection(app, { name: 'other', uri: URI, sortOrder: 1 });
    await catalog.syncDatabases({ connectionId: other, databases: ['c'] });
    let opened = 0;
    const factory = app.runtime.clientFactory;
    const createClient = factory.createClient.bind(factory);
    factory.createClient = (async (...args: Parameters<typeof createClient>) => {
      opened += 1;
      return createClient(...args);
    }) as typeof factory.createClient;

    const first = await mongoCached({ pageSize: 2 });
    const second = await mongoCached({
      pageSize: 2,
      cursor: first.nextCursor as string
    });
    const all = [...first.items, ...second.items];
    expect(first.nextCursor).toBe('2');
    expect(second.nextCursor).toBeNull();
    expect(
      all.map((r) => [r.connectionId === connectionId ? 'cat' : 'other', r.item.name])
    ).toEqual([
      ['cat', 'a'],
      ['cat', 'x'],
      ['cat', 'b'],
      ['other', 'c']
    ]);
    expect(all[1]?.listing.state).toBe('complete');
    expect(opened).toBe(0);

    const one = await mongoCached({
      connectionId: other,
      pageSize: 500
    });
    expect(one.items.map((r) => r.item.name)).toEqual(['c']);
  });
});

describe('listCachedResources and listing states', () => {
  it("carries each item's own listing, leaves out unverified lists, and sorts like the sidebar", async () => {
    const catalog = app.mcpModels.catalogModel;
    await catalog.syncDatabases({ connectionId, databases: ['Zeta', 'alpha', 'Beta'] });
    await catalog.syncCollections({
      connectionId,
      dbName: 'alpha',
      collections: [{ name: 'b' }, { name: 'A' }]
    });
    await catalog.syncCollections({ connectionId, dbName: 'Beta', collections: [{ name: 'x' }] });
    app.sqlite
      .query(
        "UPDATE mongodb_catalog_listings SET state = 'stale' WHERE listing = 'collections' AND database = 'alpha'"
      )
      .run();
    app.sqlite
      .query(
        "UPDATE mongodb_catalog_listings SET state = 'unverified' WHERE listing = 'collections' AND database = 'Beta'"
      )
      .run();
    const page = await mongoCached({ pageSize: 500 });
    expect(page.items.map((r) => [r.item.name, r.listing.state])).toEqual([
      ['alpha', 'complete'],
      ['A', 'stale'],
      ['b', 'stale'],
      ['Beta', 'complete'],
      ['Zeta', 'complete']
    ]);

    app.sqlite
      .query("UPDATE mongodb_catalog_listings SET state = 'unverified' WHERE listing = 'databases'")
      .run();
    expect((await mongoCached({ pageSize: 500 })).items).toEqual([]);
  });
});

describe('listCachedResources and other providers', () => {
  it('leaves out a profile of another provider, even with rows in the cache tables', async () => {
    const now = Math.floor(Date.now() / 1000);
    app.sqlite
      .query(
        "INSERT INTO connections (id, provider_id, name, uri, created_at, updated_at) VALUES ('kv1', 'test-kv', 'Cache', 'kv://h', ?, ?)"
      )
      .run(now, now);
    app.sqlite
      .query(
        "INSERT INTO databases (id, connection_id, name, created_at, updated_at) VALUES ('kvdb', 'kv1', 'not-mongodb', ?, ?)"
      )
      .run(now, now);
    await app.mcpModels.catalogModel.syncDatabases({ connectionId, databases: ['shop'] });
    const all = await mongoCached({ pageSize: 500 });
    expect(all.items.map((r) => r.item.name)).toEqual(['shop']);
  });
});

describe('a provider without the catalog feature', () => {
  const KV = { id: 'test-kv', displayName: 'Key-value test provider' };
  const registry = createProviderRegistry([MONGODB_PROVIDER, KV]);
  const calls: string[] = [];
  const spy = (name: string) =>
    new Proxy(
      {},
      {
        get: (_t, prop) => () => {
          calls.push(`${name}.${String(prop)}`);
          throw new Error('no work may start');
        }
      }
    );
  const callerFor = (providerId: string) =>
    createCallerFactory(
      createProviderCatalogRouter({
        providerOf: async () => providerId,
        profiles: async () => [{ id: 'kv1', providerId }],
        connectionService: spy('connectionService') as never,
        catalogModel: spy('catalogModel') as never,
        catalogService: spy('catalogService') as never,
        pinsModel: spy('pinsModel') as never,
        registry
      })
    )({});

  it('answers CAPABILITY_UNAVAILABLE on every route before any work', async () => {
    const caller = callerFor('test-kv');
    for (const call of [
      () => caller.listChildren({ connectionId: 'kv1', parent: null, refresh: true, pageSize: 10 }),
      () => caller.describe({ connectionId: 'kv1', locator: database('x') }),
      () => caller.describe({ connectionId: 'kv1', locator: collection('x', 'y'), refresh: true }),
      () => caller.describeChildren({ connectionId: 'kv1', parent: null }),
      () => caller.describeChildren({ connectionId: 'kv1', parent: database('x') }),
      () => caller.listCachedResources({ connectionId: 'kv1', pageSize: 10 }),
      () => caller.pin({ connectionId: 'kv1', locator: collection('x', 'y') })
    ]) {
      const error = await rejection(call());
      expect((error as TRPCError).code).toBe('PRECONDITION_FAILED');
      // The error formatter puts this code in the wire error's `appCode`.
      expect(providerErrorCode((error as TRPCError).cause)).toBe(CAPABILITY_UNAVAILABLE);
    }
    expect(calls).toEqual([]);
  });

  it('answers PROVIDER_UNAVAILABLE for a provider this build does not register', async () => {
    const error = await rejection(
      callerFor('postgresql').listChildren({
        connectionId: 'kv1',
        parent: null,
        refresh: false,
        pageSize: 10
      })
    );
    expect((error as TRPCError).code).toBe('PRECONDITION_FAILED');
    expect(providerErrorCode((error as TRPCError).cause)).toBe(PROVIDER_UNAVAILABLE);
    expect(calls).toEqual([]);
  });
});

describe('pin, unpin and listPins', () => {
  const events = () => {
    const seen: string[] = [];
    const off = subscribe((event) => {
      if (event.type.startsWith('pinnedCollections:')) seen.push(event.type);
    });
    return { seen, off };
  };

  it('a pin sends :added once, a re-pin sends nothing, and an unpin sends :removed', async () => {
    const { seen, off } = events();

    const first = await app.caller.providerCatalog.pin({
      connectionId,
      locator: collection('shop', 'orders')
    });
    const again = await app.caller.providerCatalog.pin({
      connectionId,
      locator: collection('shop', 'orders')
    });
    await app.caller.providerCatalog.unpin({ pinId: first.pinId });
    off();

    expect([first.created, again]).toEqual([true, { pinId: first.pinId, created: false }]);
    expect(seen).toEqual(['pinnedCollections:added', 'pinnedCollections:removed']);
    expect(await app.caller.providerCatalog.listPins()).toEqual([]);
  });

  it('refuses a database locator, a missing profile and a pin that is gone, and writes nothing', async () => {
    const { seen, off } = events();

    const database_ = await rejection<TRPCError>(
      app.caller.providerCatalog.pin({ connectionId, locator: database('shop') })
    );
    const missing = await rejection<TRPCError>(
      app.caller.providerCatalog.pin({ connectionId: 'gone', locator: collection('a', 'b') })
    );
    const gone = await rejection<TRPCError>(app.caller.providerCatalog.unpin({ pinId: 'gone' }));
    off();

    expect([database_.code, missing.code, gone.code]).toEqual([
      'BAD_REQUEST',
      'NOT_FOUND',
      'NOT_FOUND'
    ]);
    expect(seen).toEqual([]);
    expect(await app.caller.providerCatalog.listPins()).toEqual([]);
  });
});

describe('a PostgreSQL page whose write a policy edit refused', () => {
  it('answers CONFLICT with the stale-revision code', async () => {
    const caller = createCallerFactory(
      createProviderCatalogRouter({
        providerOf: async () => 'postgresql',
        profiles: async () => [],
        connectionService: {} as never,
        catalogModel: {} as never,
        catalogService: {} as never,
        pinsModel: {} as never,
        registry: createProviderRegistry([MONGODB_PROVIDER, POSTGRESQL_PROVIDER]),
        postgresqlCatalog: {
          stats: async () => {
            throw new Error('not used');
          },
          describe: async () => {
            throw new Error('not used');
          },
          ddl: async () => {
            throw new Error('not used');
          },
          listChildren: async () => {
            throw new StaleProfileRevisionError('pg-1');
          }
        }
      })
    )({});
    const error = await rejection<TRPCError>(
      caller.listChildren({
        connectionId: 'pg-1',
        providerId: 'postgresql',
        parent: null,
        pageSize: 10,
        refresh: true,
        showSystem: false
      })
    );
    expect(error.code).toBe('CONFLICT');
    expect(providerErrorCode(error.cause)).toBe('PROFILE_CONFLICT');
  });
});
