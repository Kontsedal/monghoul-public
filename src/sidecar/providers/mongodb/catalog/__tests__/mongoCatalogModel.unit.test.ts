import { afterEach, describe, expect, it } from 'bun:test';
import { subscribe } from '@sidecar/platform/eventBus';
import { MongoCatalogModel } from '@sidecar/providers/mongodb/catalog/mongoCatalogModel';
import { MongoCatalogRepository } from '@sidecar/providers/mongodb/catalog/mongoCatalogRepository';
import { createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';
import { readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';

/**
 * The one writer of the MongoDB catalog cache. Every listing write commits its rows and its
 * listing row in one transaction.
 */

const open: { close: () => void }[] = [];
afterEach(() => {
  for (const sqlite of open.splice(0)) sqlite.close();
});

let clock = 1_000;
function setup() {
  const created = createTestDatabase('mongo-catalog');
  open.push(created.sqlite);
  created.sqlite
    .query(
      "INSERT INTO connections (id, provider_id, name, uri, created_at, updated_at) VALUES ('c1', 'mongodb', 'Local', 'mongodb://h', 5, 5)"
    )
    .run();
  const repository = new MongoCatalogRepository(created.db);
  const model = new MongoCatalogModel(repository, () => clock);
  return { ...created, repository, model };
}

const names = (rows: { name: string }[]) => rows.map((row) => row.name).sort();

describe('the databases listing', () => {
  it('two reconciles of one connection both succeed and leave one row per name', async () => {
    const { model } = setup();
    await Promise.all([
      model.syncDatabases({ connectionId: 'c1', databases: ['shop', 'logs'] }),
      model.syncDatabases({ connectionId: 'c1', databases: ['shop', 'logs'] })
    ]);
    expect(names(await model.getDatabases('c1'))).toEqual(['logs', 'shop']);
    expect(model.getListing('c1', 'databases')).toEqual({ state: 'complete', listedAt: clock });
  });

  it('writes the server version and changes no revision and no updated_at', async () => {
    const { model, sqlite } = setup();
    const before = sqlite
      .query("SELECT config_revision, updated_at FROM connections WHERE id = 'c1'")
      .get();
    await model.syncDatabases({ connectionId: 'c1', databases: ['shop'], serverVersion: '8.0.1' });
    expect(
      sqlite
        .query(
          "SELECT config_revision, updated_at, server_version FROM connections WHERE id = 'c1'"
        )
        .get()
    ).toEqual({ ...(before as object), server_version: '8.0.1' });
  });

  it('a dropped then re-created database loads its collections', async () => {
    const { model } = setup();
    await model.syncDatabases({ connectionId: 'c1', databases: ['shop'] });
    await model.syncCollections({ connectionId: 'c1', dbName: 'shop', collections: [] });
    expect(model.getListing('c1', 'collections', 'shop').state).toBe('complete');

    await model.syncDatabases({ connectionId: 'c1', databases: [] });
    expect(model.getListing('c1', 'collections', 'shop')).toEqual({
      state: 'never',
      listedAt: null
    });
    await model.syncDatabases({ connectionId: 'c1', databases: ['shop'] });
    // Never listed again, so its empty list is not known to be empty: it loads on expand.
    expect(model.getListing('c1', 'collections', 'shop').state).toBe('never');
  });

  it('a deleted profile writes nothing', async () => {
    const { model, repository, sqlite } = setup();
    sqlite.query("DELETE FROM connections WHERE id = 'c1'").run();
    expect(repository.reconcileDatabases('c1', ['shop'], '8.0.1', clock)).toBe(false);
    await model.syncCollections({ connectionId: 'c1', dbName: 'shop', collections: [] });
    expect(sqlite.query('SELECT count(*) AS n FROM databases').get()).toEqual({ n: 0 });
    expect(sqlite.query('SELECT count(*) AS n FROM mongodb_catalog_listings').get()).toEqual({
      n: 0
    });
  });
});

describe('the collections listing', () => {
  it('a view and a time-series collection keep their type', async () => {
    const { model } = setup();
    await model.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [
        { name: 'orders', type: 'collection' },
        { name: 'orders_view', type: 'view' },
        { name: 'metrics', type: 'timeseries' }
      ]
    });
    const types = Object.fromEntries(
      (await model.getCollections('c1', 'shop')).map((c) => [c.name, c.type])
    );
    expect(types).toEqual({ orders: 'collection', orders_view: 'view', metrics: 'timeseries' });

    // A later listing updates the type of a row that is already cached.
    await model.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [{ name: 'orders', type: 'view' }]
    });
    expect((await model.getCollections('c1', 'shop')).map((c) => [c.name, c.type])).toEqual([
      ['orders', 'view']
    ]);
  });

  it('adds the database row when the cache has none, where v1 threw', async () => {
    const { model } = setup();
    expect(
      await model.syncCollections({
        connectionId: 'c1',
        dbName: 'fresh',
        collections: [{ name: 'a' }]
      })
    ).toEqual({ addedDatabase: true });
    expect(
      await model.syncCollections({
        connectionId: 'c1',
        dbName: 'fresh',
        collections: [{ name: 'a' }]
      })
    ).toEqual({ addedDatabase: false });
    expect(names(await model.getDatabases('c1'))).toEqual(['fresh']);
    expect(names(await model.getCollections('c1', 'fresh'))).toEqual(['a']);
    // The databases listing itself was not listed.
    expect(model.getListing('c1', 'databases').state).toBe('never');
  });

  it('keeps the stored schema and the stats of a collection a listing keeps', async () => {
    const { model } = setup();
    await model.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [{ name: 'a' }]
    });
    await model.setCollectionSizeStats({
      connectionId: 'c1',
      dbName: 'shop',
      collectionName: 'a',
      sizeStats: {
        dataSize: 1,
        storageSize: 2,
        documentCount: 3,
        avgDocumentSize: 4,
        indexCount: 5,
        totalIndexSize: 6
      } as never
    });
    await model.schemaStore.commitAnalysis(
      { connectionId: 'c1', dbName: 'shop', collectionName: 'a' },
      { fields: [], sampleSize: 10, analyzedAt: '2026-10-08T00:00:00.000Z' } as never
    );
    await model.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [{ name: 'a', hasValidator: true }]
    });
    const [row] = await model.getCollections('c1', 'shop');
    expect(row?.sizeStats?.documentCount).toBe(3);
    expect(row?.schema?.sampleSize).toBe(10);
    expect(row?.validation).toEqual({ hasValidator: true, level: 'strict', action: 'error' });
  });

  it('a removed collection takes its indexes listing with it', async () => {
    const { model } = setup();
    await model.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [{ name: 'a' }]
    });
    await model.syncIndexes({
      connectionId: 'c1',
      dbName: 'shop',
      collectionName: 'a',
      indexes: []
    });
    expect(model.getListing('c1', 'indexes', 'shop', 'a').state).toBe('complete');
    await model.syncCollections({ connectionId: 'c1', dbName: 'shop', collections: [] });
    expect(model.getListing('c1', 'indexes', 'shop', 'a').state).toBe('never');
  });

  it("keeps an index's hidden flag and collation, which decide whether it serves a query", async () => {
    // The plan view hides an index offer only for an index that serves the same purpose: a hidden
    // index serves none, and another collation no string order.
    const { model } = setup();
    await model.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [{ name: 'a' }]
    });
    await model.syncIndexes({
      connectionId: 'c1',
      dbName: 'shop',
      collectionName: 'a',
      indexes: [
        { name: 'b_1', key: { b: 1 }, hidden: true },
        { name: 'c_1', key: { c: 1 }, collation: { locale: 'en', strength: 2 } }
      ]
    });
    const [hidden, collated] = await model.getIndexes('c1', 'shop', 'a');
    expect(hidden).toMatchObject({ name: 'b_1', hidden: true });
    expect(collated).toMatchObject({ name: 'c_1', collation: { locale: 'en', strength: 2 } });
  });

  it('an empty listing of a database the cache lacks writes nothing and throws', async () => {
    const { model, sqlite } = setup();
    const failed = await rejection(
      model.syncCollections({ connectionId: 'c1', dbName: 'typo_db', collections: [] })
    );
    expect(failed?.message).toBe('Database typo_db not found for connection c1');
    expect(sqlite.query('SELECT count(*) AS n FROM databases').get()).toEqual({ n: 0 });
    expect(model.getListing('c1', 'collections', 'typo_db').state).toBe('never');
  });
});

describe('a write touches its own parent only', () => {
  /** c1 and c2 each hold shop.a, shop.b and logs.a, each collection with one index. */
  async function twoConnections() {
    const env = setup();
    env.sqlite
      .query(
        "INSERT INTO connections (id, provider_id, name, uri, created_at, updated_at) VALUES ('c2', 'mongodb', 'Other', 'mongodb://o', 5, 5)"
      )
      .run();
    for (const connectionId of ['c1', 'c2']) {
      await env.model.syncDatabases({ connectionId, databases: ['shop', 'logs'] });
      await env.model.syncCollections({
        connectionId,
        dbName: 'shop',
        collections: [{ name: 'a' }, { name: 'b' }]
      });
      await env.model.syncCollections({
        connectionId,
        dbName: 'logs',
        collections: [{ name: 'a' }]
      });
      for (const [dbName, collectionName] of [
        ['shop', 'a'],
        ['shop', 'b'],
        ['logs', 'a']
      ] as const) {
        await env.model.syncIndexes({
          connectionId,
          dbName,
          collectionName,
          indexes: [{ name: `${dbName}_${collectionName}_1`, key: { x: 1 } }]
        });
      }
    }
    return env;
  }

  const listings = (sqlite: { query: (sql: string) => { all: () => unknown[] } }) =>
    sqlite
      .query(
        'SELECT connection_id, listing, database, collection, listed_at FROM mongodb_catalog_listings ORDER BY 1, 2, 3, 4'
      )
      .all() as {
      connection_id: string;
      listing: string;
      database: string;
      collection: string;
      listed_at: number;
    }[];

  it('removing a database removes the listings under it in that connection only', async () => {
    const { model, sqlite } = await twoConnections();
    await model.syncDatabases({ connectionId: 'c1', databases: ['logs'] });
    const keys = listings(sqlite).map(
      (r) => `${r.connection_id}|${r.listing}|${r.database}|${r.collection}`
    );
    expect(keys.filter((k) => k.startsWith('c1|') && k.includes('|shop|'))).toEqual([]);
    expect(keys).toContain('c1|collections|logs|');
    expect(keys).toContain('c1|indexes|logs|a');
    expect(keys.filter((k) => k.startsWith('c2|'))).toHaveLength(6);
  });

  it('removing a collection removes its indexes listing only', async () => {
    const { model, sqlite } = await twoConnections();
    await model.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [{ name: 'b' }]
    });
    const keys = listings(sqlite).map(
      (r) => `${r.connection_id}|${r.listing}|${r.database}|${r.collection}`
    );
    expect(keys).not.toContain('c1|indexes|shop|a');
    expect(keys).toContain('c1|indexes|shop|b');
    expect(keys).toContain('c1|indexes|logs|a');
    expect(keys).toContain('c2|indexes|shop|a');
  });

  it("an index listing replaces that collection's indexes only", async () => {
    const { model } = await twoConnections();
    await model.syncIndexes({
      connectionId: 'c1',
      dbName: 'shop',
      collectionName: 'a',
      indexes: [{ name: 'new_1', key: { y: 1 } }]
    });
    const names = async (connectionId: string, dbName: string, collectionName: string) =>
      (await model.getIndexes(connectionId, dbName, collectionName)).map((i) => i.name);
    expect(await names('c1', 'shop', 'a')).toEqual(['new_1']);
    expect(await names('c1', 'shop', 'b')).toEqual(['shop_b_1']);
    expect(await names('c1', 'logs', 'a')).toEqual(['logs_a_1']);
    expect(await names('c2', 'shop', 'a')).toEqual(['shop_a_1']);
  });

  it('the server version goes to its own profile only', async () => {
    const { model, sqlite } = await twoConnections();
    await model.syncDatabases({ connectionId: 'c1', databases: ['shop'], serverVersion: '8.0.1' });
    expect(sqlite.query('SELECT id, server_version FROM connections ORDER BY id').all()).toEqual([
      { id: 'c1', server_version: '8.0.1' },
      { id: 'c2', server_version: null }
    ]);
  });

  it('each listing row records the clock of its own write', async () => {
    const { model, sqlite } = await twoConnections();
    clock = 4_000;
    await model.syncCollections({
      connectionId: 'c1',
      dbName: 'logs',
      collections: [{ name: 'a' }]
    });
    await model.syncIndexes({
      connectionId: 'c1',
      dbName: 'logs',
      collectionName: 'a',
      indexes: []
    });
    await model.syncDatabases({ connectionId: 'c1', databases: ['shop', 'logs'] });
    const at = (listing: string, database: string, collection: string) =>
      listings(sqlite).find(
        (r) =>
          r.connection_id === 'c1' &&
          r.listing === listing &&
          r.database === database &&
          r.collection === collection
      )?.listed_at;
    expect([
      at('collections', 'logs', ''),
      at('indexes', 'logs', 'a'),
      at('databases', '', '')
    ]).toEqual([4_000, 4_000, 4_000]);
    expect(at('collections', 'shop', '')).toBe(1_000);
    clock = 1_000;
  });
});

describe('the indexes listing', () => {
  async function withIndex() {
    const env = setup();
    await env.model.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [{ name: 'a' }]
    });
    await env.model.syncIndexes({
      connectionId: 'c1',
      dbName: 'shop',
      collectionName: 'a',
      indexes: [{ name: '_id_', key: { _id: 1 } }]
    });
    return env;
  }

  it('a reconcile that fails leaves the old indexes and the listing row', async () => {
    const { model } = await withIndex();
    clock = 2_000;
    const failed = await rejection(
      model.syncIndexes({
        connectionId: 'c1',
        dbName: 'shop',
        collectionName: 'a',
        // `keys` is NOT NULL, so this insert fails after the delete, inside the transaction.
        indexes: [{ name: 'broken', key: undefined as never }]
      })
    );
    expect(failed).toBeInstanceOf(Error);
    expect((await model.getIndexes('c1', 'shop', 'a')).map((i) => i.name)).toEqual(['_id_']);
    expect(model.getListing('c1', 'indexes', 'shop', 'a')).toEqual({
      state: 'complete',
      listedAt: 1_000
    });
    clock = 1_000;
  });

  it('two reconciles of one collection both succeed', async () => {
    const { model } = await withIndex();
    const indexes: { name: string; key: Record<string, 1 | -1> }[] = [
      { name: '_id_', key: { _id: 1 } },
      { name: 'b_1', key: { b: 1 } }
    ];
    await Promise.all([
      model.syncIndexes({ connectionId: 'c1', dbName: 'shop', collectionName: 'a', indexes }),
      model.syncIndexes({ connectionId: 'c1', dbName: 'shop', collectionName: 'a', indexes })
    ]);
    expect((await model.getIndexes('c1', 'shop', 'a')).map((i) => i.name).sort()).toEqual([
      '_id_',
      'b_1'
    ]);
  });

  it('an uncached collection writes nothing, and the model throws as v1 did', async () => {
    const { model, repository } = setup();
    expect(repository.replaceIndexes('c1', 'shop', 'missing', [], clock)).toBe(false);
    expect(
      (
        await rejection(
          model.syncIndexes({
            connectionId: 'c1',
            dbName: 'shop',
            collectionName: 'missing',
            indexes: []
          })
        )
      )?.message
    ).toBe('Collection missing not found');
    expect(model.getListing('c1', 'indexes', 'shop', 'missing').state).toBe('never');
  });
});

describe('the reads the schema tools and the Database Map use', () => {
  it('getDbSchemas lists each collection with its schema and its indexes, unique included', async () => {
    const { model } = setup();
    await model.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [{ name: 'a' }, { name: 'b' }]
    });
    await model.syncIndexes({
      connectionId: 'c1',
      dbName: 'shop',
      collectionName: 'a',
      indexes: [{ name: 'sku_1', key: { sku: 1 }, unique: true }]
    });
    const schemas = await model.getDbSchemas({ connectionId: 'c1', dbName: 'shop' });
    expect(schemas.map((s) => s.collectionName).sort()).toEqual(['a', 'b']);
    const a = schemas.find((s) => s.collectionName === 'a');
    expect(a?.indexes).toEqual([{ name: 'sku_1', keys: { sku: 1 }, unique: true }]);
    expect(a?.schema).toEqual({ fields: [], sampleSize: 0, analyzedAt: '0' });
    expect(await model.getDbSchemas({ connectionId: 'c1', dbName: 'none' })).toEqual([]);
  });

  it('a database stats write lands on that database only', async () => {
    const { model } = setup();
    await model.syncDatabases({ connectionId: 'c1', databases: ['shop', 'logs'] });
    await model.setDbSizeStats({
      connectionId: 'c1',
      dbName: 'shop',
      sizeStats: { dataSize: 1, storageSize: 2, indexSize: 3 } as never
    });
    const stats = Object.fromEntries(
      (await model.getDatabases('c1')).map((d) => [d.name, d.sizeStats?.dataSize ?? null])
    );
    expect(stats).toEqual({ shop: 1, logs: null });
  });
});

describe('a written collection', () => {
  it('turns a complete collections listing stale and announces it, and nothing else', async () => {
    const { model, sqlite } = setup();
    const events: unknown[] = [];
    const stop = subscribe((event) => {
      events.push(event);
    });
    try {
      await model.syncCollections({
        connectionId: 'c1',
        dbName: 'shop',
        collections: [{ name: 'a' }]
      });
      events.length = 0;
      await model.collectionWritten({ connectionId: 'c1', dbName: 'shop', collectionName: 'a' });
      expect(model.getListing('c1', 'collections', 'shop').state).toBe('stale');
      expect(events).toContainEqual({
        type: 'providerCatalog:invalidate',
        payload: { connectionId: 'c1', listing: 'collections', database: 'shop' }
      });
      // A listing never made, or one an edit made unverified, stays as it is.
      events.length = 0;
      await model.collectionWritten({ connectionId: 'c1', dbName: 'logs', collectionName: 'x' });
      expect(model.getListing('c1', 'collections', 'logs').state).toBe('never');
      sqlite
        .query("UPDATE mongodb_catalog_listings SET state = 'unverified' WHERE database = 'shop'")
        .run();
      await model.collectionWritten({ connectionId: 'c1', dbName: 'shop', collectionName: 'a' });
      expect(model.getListing('c1', 'collections', 'shop').state).toBe('unverified');
      expect(events).toEqual([]);
    } finally {
      stop();
    }
  });

  it('a stats write announces its list, in the new and the v1 event', async () => {
    const { model } = setup();
    await model.syncDatabases({ connectionId: 'c1', databases: ['shop'] });
    await model.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [{ name: 'a' }]
    });
    const events: unknown[] = [];
    const stop = subscribe((event) => {
      events.push(event);
    });
    try {
      await model.setDbSizeStats({
        connectionId: 'c1',
        dbName: 'shop',
        sizeStats: { dataSize: 1, storageSize: 2, indexSize: 3 } as never
      });
      await model.setCollectionSizeStats({
        connectionId: 'c1',
        dbName: 'shop',
        collectionName: 'a',
        sizeStats: {
          dataSize: 1,
          storageSize: 2,
          documentCount: 3,
          avgDocumentSize: 4,
          indexCount: 5,
          totalIndexSize: 6
        } as never
      });
    } finally {
      stop();
    }
    expect(events).toEqual([
      { type: 'providerCatalog:invalidate', payload: { connectionId: 'c1', listing: 'databases' } },
      {
        type: 'providerCatalog:invalidate',
        payload: { connectionId: 'c1', listing: 'collections', database: 'shop' }
      }
    ]);
  });

  it('forgetProfile drops the schema store write times of that profile only', async () => {
    const { model } = setup();
    await model.collectionWritten({ connectionId: 'c1', dbName: 'shop', collectionName: 'a' });
    await model.collectionWritten({ connectionId: 'c10', dbName: 'shop', collectionName: 'a' });
    const lastWrite = (model.schemaStore as unknown as { lastWrite: Map<string, string> })
      .lastWrite;
    expect(lastWrite.size).toBe(2);
    model.forgetProfile('c1');
    expect([...lastWrite.keys()]).toEqual([JSON.stringify(['c10', 'shop', 'a'])]);
  });
});

describe('the unverified rule in every read', () => {
  async function cached() {
    const env = setup();
    await env.model.syncDatabases({ connectionId: 'c1', databases: ['shop'] });
    await env.model.syncCollections({
      connectionId: 'c1',
      dbName: 'shop',
      collections: [{ name: 'a' }]
    });
    await env.model.syncIndexes({
      connectionId: 'c1',
      dbName: 'shop',
      collectionName: 'a',
      indexes: [{ name: 'x_1', key: { x: 1 } }]
    });
    return env;
  }
  const unverify = (sqlite: { query: (s: string) => { run: () => unknown } }, where: string) =>
    sqlite.query(`UPDATE mongodb_catalog_listings SET state = 'unverified' WHERE ${where}`).run();

  it('getDbSchemas leaves out an unverified collections listing and unverified indexes', async () => {
    const { model, sqlite } = await cached();
    unverify(sqlite, "listing = 'indexes'");
    expect((await model.getDbSchemas({ connectionId: 'c1', dbName: 'shop' }))[0]?.indexes).toEqual(
      []
    );
    unverify(sqlite, "listing = 'collections'");
    expect(await model.getDbSchemas({ connectionId: 'c1', dbName: 'shop' })).toEqual([]);
  });

  it('the edit mark also covers a cached parent that has no listing row', async () => {
    const { model, sqlite, db } = setup();
    // A collections listing adds the database row, with no databases listing.
    await model.syncCollections({
      connectionId: 'c1',
      dbName: 'secret_db',
      collections: [{ name: 'a' }]
    });
    sqlite.query("DELETE FROM mongodb_catalog_listings WHERE listing = 'collections'").run();
    db.transaction((tx) => model.markUnverifiedIn(tx, 'c1'));
    expect(await model.getDatabases('c1')).toEqual([]);
    expect(await model.getCollections('c1', 'secret_db')).toEqual([]);
    expect(model.getListing('c1', 'databases').state).toBe('unverified');
  });
});

describe('getListing', () => {
  it('reads a stale and an unverified row as they are', () => {
    const { model, sqlite } = setup();
    sqlite
      .query(
        "INSERT INTO mongodb_catalog_listings (connection_id, listing, database, state, listed_at) VALUES ('c1', 'collections', 'shop', 'stale', 7), ('c1', 'collections', 'logs', 'unverified', 8)"
      )
      .run();
    expect(model.getListing('c1', 'collections', 'shop')).toEqual({ state: 'stale', listedAt: 7 });
    expect(model.getListing('c1', 'collections', 'logs')).toEqual({
      state: 'unverified',
      listedAt: 8
    });
  });
});

describe('one writer', () => {
  /** A write of a catalog cache table, by Drizzle or by raw SQL in a string. */
  const WRITES =
    /(insert|update|delete)\(schema\.(databases|collections|indexes|mongodbCatalogListings)\)|(INSERT INTO|UPDATE|DELETE FROM)\s+(databases|collections|indexes|mongodb_catalog_listings)\b/;
  const writes = (file: SourceFile) => WRITES.test(file.code);

  it('only the catalog repository writes the cache tables', () => {
    const writers = readSources('src/sidecar')
      .filter(writes)
      .map((file) => file.name.slice('src/sidecar/'.length))
      .sort();
    // The stages write the cache tables as migrations do; nothing else does.
    expect(writers.filter((file) => !file.startsWith('platform/storage/stages/'))).toEqual([
      'providers/mongodb/catalog/mongoCatalogRepository.ts'
    ]);
  });

  it('the check sees a Drizzle and a SQL write, and skips a read and a comment', () => {
    const planted = (text: string) => writes(sampleSource('src/sidecar/x.ts', text));
    expect(planted('db.insert(schema.collections).values(rows);')).toBe(true);
    expect(planted("sqlite.run('DELETE FROM indexes WHERE id = ?');")).toBe(true);
    expect(planted('db.select().from(schema.databases);')).toBe(false);
    expect(planted('// db.delete(schema.databases)\nexport {};')).toBe(false);
  });
});
