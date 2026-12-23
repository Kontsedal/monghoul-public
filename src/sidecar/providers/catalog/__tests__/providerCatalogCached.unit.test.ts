import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { CATALOG_TOKEN_INVALID } from '@shared/providers/providerErrors';
import {
  DEFAULT_POSTGRESQL_TREE,
  type PostgresqlTreeOptions
} from '@shared/providers/providerUiState';
import { createProviderCatalogRouter } from '@sidecar/providers/catalog/providerCatalog';
import {
  decodeCachedCursor,
  encodeCachedCursor,
  type SqlCachedPage
} from '@sidecar/providers/catalog/providerCatalogCached';
import { ClickhouseCatalogCache } from '@sidecar/providers/clickhouse/catalog/clickhouseCatalogCache';
import { PostgresqlCatalogCache } from '@sidecar/providers/postgresql/contract/postgresqlCatalogCache';
import {
  locatorKey,
  parentKey,
  providerResourceId
} from '@sidecar/providers/postgresql/contract/postgresqlLocator';
import { CatalogTokenError } from '@sidecar/providers/providerUnavailable';
import { RedisCatalogCache } from '@sidecar/providers/redis/catalog/redisCatalogCache';
import type {
  CachedRow,
  CatalogScope,
  SqlCatalogItem
} from '@sidecar/providers/sql/catalog/sqlCatalogCache';
import { SqliteCatalogCache } from '@sidecar/providers/sqlite/catalog/sqliteCatalogCache';
import { createCallerFactory, providerErrorCode } from '@sidecar/trpc';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';
import type { TRPCError } from '@trpc/server';

/**
 * The palette's route, `providerCatalog.listCachedResources`: every engine through one input, the
 * coverage on the first page, the opaque cursor and its refusal, the system objects a profile's
 * tree hides, and no context opened on any engine.
 */

let store: ReturnType<typeof createTestDatabase>;
let clock = 1000;
let pg: PostgresqlCatalogCache;
let sqlite: SqliteCatalogCache;
let redis: RedisCatalogCache;
let profiles: { id: string; providerId: string; configRevision: number }[];
let trees: Map<string, PostgresqlTreeOptions>;
let ownDatabases: Map<string, string>;
const calls: string[] = [];

/** A dependency that holds a provider context: any use of it fails the test. */
const spy = (name: string) =>
  new Proxy(
    {},
    {
      get: (_t, prop) => () => {
        calls.push(`${name}.${String(prop)}`);
        throw new Error('the palette read may open nothing');
      }
    }
  );

function addProfile(id: string, providerId: string) {
  store.sqlite
    .query(
      `INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, created_at, updated_at) VALUES ('${id}', '${providerId}', 1, 1, '{}', '${id}', NULL, 0, 0)`
    )
    .run();
  profiles.push({ id, providerId, configRevision: 1 });
}

beforeEach(() => {
  store = createTestDatabase('provider-catalog-cached');
  clock = 1000;
  calls.length = 0;
  profiles = [];
  trees = new Map();
  ownDatabases = new Map();
  addProfile('pg-1', 'postgresql');
  addProfile('ch-1', 'clickhouse');
  addProfile('lite-1', 'sqlite');
  addProfile('rd-1', 'redis');
  addProfile('mongo-1', 'mongodb');
  pg = new PostgresqlCatalogCache(store.db, () => clock);
  sqlite = new SqliteCatalogCache(store.db, () => clock);
  redis = new RedisCatalogCache(store.db, () => clock);
});
afterEach(() => {
  store.sqlite.close();
  cleanupTestDatabase(store.path);
});

function caller() {
  return createCallerFactory(
    createProviderCatalogRouter({
      providerOf: async (id) => profiles.find((p) => p.id === id)?.providerId,
      profiles: async () => profiles,
      providerTree: (id) => trees.get(id) ?? DEFAULT_POSTGRESQL_TREE,
      databaseOf: async (id) => ownDatabases.get(id),
      connectionService: spy('connectionService') as never,
      catalogService: spy('catalogService') as never,
      pinsModel: spy('pinsModel') as never,
      // MongoDB's palette read is the one local read of its model.
      catalogModel: { cachedResources: () => [] } as never,
      postgresqlCache: pg,
      clickhouseCache: new ClickhouseCatalogCache(store.db, () => clock),
      sqliteCache: sqlite,
      redisCache: redis,
      postgresqlCatalog: spy('postgresqlCatalog') as never,
      clickhouseCatalog: spy('clickhouseCatalog') as never,
      sqliteCatalog: spy('sqliteCatalog') as never,
      redisCatalog: spy('redisCatalog') as never
    })
  )({});
}

const schema = (name: string): PostgresqlLocator => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'schema',
  database: 'shop',
  schema: name
});

function pgRow(locator: PostgresqlLocator, oid: string): CachedRow<SqlCatalogItem> {
  const key = locatorKey(locator);
  return {
    item: {
      id: providerResourceId('pg-1', key),
      locator,
      kind: locator.kind,
      name: 'name' in locator ? locator.name : locator.kind === 'schema' ? locator.schema : '',
      parentKey: parentKey(locator),
      hasChildren: locator.kind === 'schema',
      metadata:
        locator.kind === 'schema'
          ? { kind: 'schema', system: locator.schema.startsWith('pg_') }
          : { kind: 'table', estimatedRows: null, partitioned: false, canSelectTable: true }
    },
    locatorKey: key,
    oid
  };
}

const table = (inSchema: string, name: string): PostgresqlLocator => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: inSchema,
  name
});

/** One complete listing of `rows` under `parent`. */
function listPg(parent: PostgresqlLocator, kinds: string[], rows: CachedRow<SqlCatalogItem>[]) {
  clock += 10;
  const scope: CatalogScope = {
    connectionId: 'pg-1',
    parentKey: locatorKey(parent),
    kinds,
    showSystem: true
  };
  const listing = pg.beginListing(scope, 1);
  pg.writePage(scope, 1, listing, rows as never, true);
}

/** The `sales` schema with three tables, and `pg_catalog` with one. */
function seedPg() {
  listPg(
    { version: 1, providerId: 'postgresql', kind: 'database', database: 'shop' },
    ['schema'],
    [pgRow(schema('sales'), '1'), pgRow(schema('pg_catalog'), '2')]
  );
  listPg(
    schema('sales'),
    ['table'],
    [
      pgRow(table('sales', 'a'), '10'),
      pgRow(table('sales', 'b'), '11'),
      pgRow(table('sales', 'c'), '12')
    ]
  );
  // The tree lists each relation kind of an open schema on its own.
  for (const kind of ['view', 'materialized-view', 'foreign-table']) {
    listPg(schema('sales'), [kind], []);
  }
  listPg(schema('pg_catalog'), ['table'], [pgRow(table('pg_catalog', 'pg_class'), '20')]);
}

const tokenCode = (error: TRPCError) => providerErrorCode(error.cause);

describe('listCachedResources for a SQL engine', () => {
  it('pages with an opaque cursor and gives the coverage on the first page only', async () => {
    seedPg();
    const api = caller();
    const first = await api.listCachedResources({
      providerId: 'postgresql',
      kinds: ['table'],
      pageSize: 2
    });
    if (!('providerId' in first) || first.providerId !== 'postgresql')
      throw new Error('expected PostgreSQL');
    expect(first.items.map((r) => r.item.name)).toEqual(['a', 'b']);
    expect(first.nextCursor).not.toMatch(/^\d+$/);
    expect(first.snapshot).toBe(pg.snapshot());
    expect(first.coverage?.find((c) => c.parentKey === locatorKey(schema('sales')))?.state).toBe(
      'complete'
    );
    const second = await api.listCachedResources({
      providerId: 'postgresql',
      kinds: ['table'],
      pageSize: 2,
      cursor: first.nextCursor as string
    });
    if (!('providerId' in second) || second.providerId !== 'postgresql')
      throw new Error('expected PostgreSQL');
    expect(second.items.map((r) => r.item.name)).toEqual(['c']);
    expect(second.nextCursor).toBeNull();
    expect(second.coverage).toBeUndefined();
  });

  it('refuses a cursor after a listing wrote, after a profile edit, and a cursor that is not one', async () => {
    seedPg();
    const api = caller();
    const ask = { providerId: 'postgresql' as const, kinds: ['table'], pageSize: 1 };
    const first = await api.listCachedResources(ask);
    // A listing writes between two pages: the page the cursor names is not the same any more.
    pg.markProfileStale('pg-1');
    const moved = await rejection<TRPCError>(
      api.listCachedResources({ ...ask, cursor: first.nextCursor as string })
    );
    expect(moved.code).toBe('BAD_REQUEST');
    expect(tokenCode(moved)).toBe(CATALOG_TOKEN_INVALID);
    expect(moved.message).toBe('The cached catalog changed. Read it again.');

    const again = await api.listCachedResources(ask);
    const edited = profiles.find((p) => p.id === 'pg-1');
    if (edited) edited.configRevision = 2;
    const stale = await rejection<TRPCError>(
      api.listCachedResources({ ...ask, cursor: again.nextCursor as string })
    );
    expect(tokenCode(stale)).toBe(CATALOG_TOKEN_INVALID);

    const garbage = await rejection<TRPCError>(api.listCachedResources({ ...ask, cursor: '%%' }));
    expect(tokenCode(garbage)).toBe(CATALOG_TOKEN_INVALID);
  });

  it("reads the coverage of each kind the profile's tree lists, so a tree options change changes it", async () => {
    seedPg();
    const api = caller();
    const sales = async () => {
      const page = await api.listCachedResources({ providerId: 'postgresql', pageSize: 10 });
      if (!('providerId' in page)) throw new Error('expected a SQL page');
      return page.coverage?.find((c) => c.parentKey === locatorKey(schema('sales')));
    };
    // Tables and views only: the four relation kinds were listed.
    expect(await sales()).toMatchObject({ state: 'complete' });
    expect((await sales())?.missing).toBeUndefined();
    // Show all object types: the other four kinds were never listed, and the entry names them.
    trees.set('pg-1', { ...DEFAULT_POSTGRESQL_TREE, showAllKinds: true });
    expect(await sales()).toMatchObject({
      state: 'never',
      missing: ['sequence', 'function', 'procedure', 'type']
    });
    listPg(schema('sales'), ['sequence'], []);
    listPg(schema('sales'), ['function'], []);
    expect((await sales())?.missing).toEqual(['procedure', 'type']);
    listPg(schema('sales'), ['procedure'], []);
    listPg(schema('sales'), ['type'], []);
    expect(await sales()).toMatchObject({ state: 'complete' });
    expect((await sales())?.missing).toBeUndefined();
  });

  it("follows each profile's tree: system schemas only when it shows them", async () => {
    seedPg();
    const api = caller();
    const names = async () => {
      const page = await api.listCachedResources({
        providerId: 'postgresql',
        kinds: ['table'],
        pageSize: 50
      });
      return page.items.map((r) => (r.item as { name: string }).name);
    };
    expect(await names()).toEqual(['a', 'b', 'c']);
    trees.set('pg-1', { ...DEFAULT_POSTGRESQL_TREE, showSystemSchemas: true });
    expect(await names()).toEqual(['a', 'b', 'c', 'pg_class']);
  });

  it("leaves out what the tree's database filter hides, except the profile's own database", async () => {
    // The root listing cached two databases; `postgres` is the maintenance database the default
    // tree hides, and nothing ever lists it, so its coverage would stay `never`.
    clock += 10;
    const root: CatalogScope = {
      connectionId: 'pg-1',
      parentKey: 'root',
      kinds: ['database'],
      showSystem: false
    };
    const listing = pg.beginListing(root, 1);
    const database = (name: string) =>
      ({ version: 1, providerId: 'postgresql', kind: 'database', database: name }) as const;
    pg.writePage(
      root,
      1,
      listing,
      [pgRow(database('shop'), '1'), pgRow(database('postgres'), '2')] as never,
      true
    );
    const hiddenTable = {
      ...table('public', 'pg_hba_like'),
      database: 'postgres'
    } as PostgresqlLocator;
    listPg(
      { ...schema('public'), database: 'postgres' } as PostgresqlLocator,
      ['table'],
      [pgRow(hiddenTable, '30')]
    );
    const api = caller();
    const read = () =>
      api.listCachedResources({ providerId: 'postgresql', pageSize: 50 }) as Promise<SqlCachedPage>;
    const keysOf = (page: SqlCachedPage) => (page.coverage ?? []).map((c) => c.parentKey);
    // The default tree (`filteredDatabases: ['postgres']`, ignore) hides it.
    let page = await read();
    expect(keysOf(page)).not.toContain(locatorKey(database('postgres')));
    expect(keysOf(page)).toContain(locatorKey(database('shop')));
    expect(page.items.map((r) => (r.item as { name: string }).name)).not.toContain('pg_hba_like');
    // The profile's own database always shows, as the tree draws it.
    ownDatabases.set('pg-1', 'postgres');
    page = await read();
    expect(keysOf(page)).toContain(locatorKey(database('postgres')));
    expect(page.items.map((r) => (r.item as { name: string }).name)).toContain('pg_hba_like');
    // An `unfiltered` read, the connection form's, gives every place.
    ownDatabases.clear();
    const all = (await api.listCachedResources({
      providerId: 'postgresql',
      pageSize: 50,
      unfiltered: true
    })) as SqlCachedPage;
    expect(all.items.map((r) => (r.item as { name: string }).name)).toContain('pg_hba_like');
  });

  it('lists the databases the tree shows when the palette asks for them filtered', async () => {
    const root: CatalogScope = {
      connectionId: 'pg-1',
      parentKey: 'root',
      kinds: ['database'],
      showSystem: false
    };
    clock += 10;
    const listing = pg.beginListing(root, 1);
    const database = (name: string) =>
      ({ version: 1, providerId: 'postgresql', kind: 'database', database: name }) as const;
    // A database row's stored name is the database, as the listing writes it.
    const named = (name: string, oid: string) => {
      const row = pgRow(database(name), oid);
      return { ...row, item: { ...row.item, name } };
    };
    pg.writePage(root, 1, listing, [named('shop', '1'), named('postgres', '2')] as never, true);
    const api = caller();
    const names = async (filtered: boolean) =>
      (
        await api.listCachedDatabases({
          providerId: 'postgresql',
          ...(filtered ? { filtered: true as const } : {})
        })
      ).map((d) => d.name);
    // The default tree hides `postgres`; the AI Access scope picker's plain read lists it.
    expect(await names(true)).toEqual(['shop']);
    expect(await names(false)).toEqual(['postgres', 'shop']);
    // The profile's own database always shows.
    ownDatabases.set('pg-1', 'postgres');
    expect(await names(true)).toEqual(['postgres', 'shop']);
  });

  it("reads SQLite and Redis through the same input, and refuses another engine's profile", async () => {
    const liteScope: CatalogScope = {
      connectionId: 'lite-1',
      parentKey: 'root',
      kinds: ['index', 'table', 'trigger', 'view'],
      showSystem: false
    };
    let listing = sqlite.beginListing(liteScope, 1);
    sqlite.writePage(
      liteScope,
      1,
      listing,
      [
        {
          item: {
            id: 'sq-1',
            locator: { version: 1, providerId: 'sqlite', kind: 'table', name: 'notes' },
            kind: 'table',
            name: 'notes',
            parentKey: 'root',
            hasChildren: false,
            metadata: {
              kind: 'table',
              tableType: 'table',
              columnCount: 2,
              withoutRowid: false
            } as never
          },
          locatorKey: 'sq-key',
          oid: '0'
        }
      ],
      true
    );
    const redisScope: CatalogScope = {
      connectionId: 'rd-1',
      parentKey: 'root',
      kinds: ['database'],
      showSystem: false
    };
    listing = redis.beginListing(redisScope, 1);
    redis.writePage(
      redisScope,
      1,
      listing,
      [
        {
          item: {
            id: 'rd-db0',
            locator: { version: 1, providerId: 'redis', kind: 'database', database: 0 },
            kind: 'database',
            name: '0',
            parentKey: 'root',
            hasChildren: true,
            metadata: { keys: 3, expires: 0, source: 'info' }
          },
          locatorKey: 'rd-key',
          oid: '0'
        }
      ] as never,
      true
    );
    const api = caller();
    const lite = await api.listCachedResources({ providerId: 'sqlite', pageSize: 10 });
    expect(lite.items.map((r) => (r.item as { name: string }).name)).toEqual(['notes']);
    expect((lite as SqlCachedPage).coverage).toEqual([
      { connectionId: 'lite-1', parentKey: 'root', state: 'complete', listedAt: expect.any(Number) }
    ]);
    const rd = await api.listCachedResources({ providerId: 'redis', pageSize: 10 });
    expect(rd.items.map((r) => (r.item as { name: string }).name)).toEqual(['0']);
    const crossed = await rejection<TRPCError>(
      api.listCachedResources({ providerId: 'sqlite', connectionId: 'pg-1', pageSize: 10 })
    );
    expect(crossed.code).toBe('BAD_REQUEST');
    expect(crossed.message).toBe('Connection pg-1 is not a SQLite connection');
  });

  it('a profile with no listing has its root never listed, and no rows', async () => {
    const page = await caller().listCachedResources({ providerId: 'clickhouse', pageSize: 10 });
    expect(page.items).toEqual([]);
    expect((page as SqlCachedPage).coverage).toEqual([
      { connectionId: 'ch-1', parentKey: 'root', state: 'never', listedAt: null }
    ]);
  });

  it('keeps the MongoDB read as it was: a row offset, and no kinds', async () => {
    const api = caller();
    expect(await api.listCachedResources({ pageSize: 10 })).toEqual({
      items: [],
      nextCursor: null
    });
    const kinds = await rejection<TRPCError>(
      api.listCachedResources({ pageSize: 10, kinds: ['collection'] })
    );
    expect(kinds.code).toBe('BAD_REQUEST');
  });

  it('opens no provider context on any engine', async () => {
    seedPg();
    const api = caller();
    for (const providerId of ['postgresql', 'clickhouse', 'sqlite', 'redis', 'mongodb'] as const) {
      await api.listCachedResources({ providerId, pageSize: 500 });
    }
    await api.listCachedResources({ pageSize: 500 });
    expect(calls).toEqual([]);
  });
});

describe('the cursor codec', () => {
  it('gives the offset back for the same snapshot and request', () => {
    expect(decodeCachedCursor(encodeCachedCursor(500, 'm:3', 'f1'), 'm:3', 'f1')).toBe(500);
  });

  it('refuses another snapshot or request as `snapshot`, and a broken one as `malformed`', () => {
    const reason = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        return (error as CatalogTokenError).reason;
      }
      return 'none';
    };
    const cursor = encodeCachedCursor(500, 'm:3', 'f1');
    expect(reason(() => decodeCachedCursor(cursor, 'm:4', 'f1'))).toBe('snapshot');
    expect(reason(() => decodeCachedCursor(cursor, 'm:3', 'f2'))).toBe('snapshot');
    expect(reason(() => decodeCachedCursor('not-a-cursor', 'm:3', 'f1'))).toBe('malformed');
    const negative = Buffer.from(JSON.stringify({ v: 1, o: -1, s: 'm:3', f: 'f1' })).toString(
      'base64url'
    );
    expect(reason(() => decodeCachedCursor(negative, 'm:3', 'f1'))).toBe('malformed');
    expect(new CatalogTokenError('snapshot').message).toBe(
      'The cached catalog changed. Read it again.'
    );
  });
});
