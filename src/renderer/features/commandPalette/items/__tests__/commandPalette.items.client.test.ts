import type {
  CommandCandidate,
  ConnectionTreeNode,
  FavoriteQueryRow,
  MongoCollectionCandidate,
  OpenTabCandidate,
  PaletteCategory,
  PaletteKind,
  PinnedCollectionRow,
  RedisKeyCandidate,
  SqlObjectCandidate
} from '@renderer/features/commandPalette/commandPalette.types';
import { buildSearchableItems } from '@renderer/features/commandPalette/items/commandPalette.items';
import type { MongoCachedResource } from '@shared/providers/mongodb/mongoCatalog';
import { asKind, rowsOf } from '@tests/helpers/client/paletteRows';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { cachedResourcesFrom } from '../../../../../../.storybook/fixtures/catalogFromTree';

/**
 * Favorites in Ctrl+K. A deleted connection keeps its favorites with no connection, and the
 * palette lists such a query as "No connection (was Prod)". A markdown note belongs to no
 * connection.
 */

const CONNECTION = {
  id: 'c1',
  name: 'Local',
  color: '#22c55e'
} as unknown as ConnectionTreeNode;

const favorite = (
  id: string,
  type: 'query' | 'markdown',
  connectionId?: string,
  formerConnectionName?: string
) =>
  ({
    id,
    type,
    name: id,
    connectionId,
    formerConnectionName,
    code: 'db.orders.find({})',
    createdAt: '2026-10-07T00:00:00.000Z'
  }) as FavoriteQueryRow;

const favoriteRows = (favoriteQueries: FavoriteQueryRow[]) =>
  buildSearchableItems({
    connections: [CONNECTION],
    resources: [],
    pinnedCollections: [],
    favoriteQueries,
    closedTabs: [],
    openTabs: [],
    placements: new Map()
  }).filter((item) => item.kind === 'favorite');

describe('command palette favorites', () => {
  it('lists a query with no connection as "No connection", with the one it lost', () => {
    const rows = favoriteRows([
      favorite('listed', 'query', 'c1'),
      favorite('no-connection', 'query'),
      favorite('lost-prod', 'query', undefined, 'Prod'),
      favorite('notes', 'markdown')
    ]);
    expect(rowsOf(rows, 'favorite').map((row) => [row.favorite.id, row.connectionName])).toEqual([
      ['listed', 'Local'],
      ['no-connection', 'No connection'],
      ['lost-prod', 'No connection (was Prod)'],
      ['notes', '']
    ]);
  });
});

/**
 * The database and collection rows come from the cached rows (`listCachedResources`), in their
 * order. A database with no cached collection says it was never loaded.
 */
describe('command palette catalog rows', () => {
  const resources = cachedResourcesFrom(
    [
      {
        id: 'c1',
        databases: [
          { name: 'shop', collections: [{ name: 'orders' }, { name: 'users' }] },
          { name: 'empty', collections: [] }
        ]
      },
      // A row of another profile the palette does not list is left out.
      { id: 'gone', databases: [{ name: 'other', collections: [{ name: 'x' }] }] }
    ],
    { pageSize: 500 }
  ).items as MongoCachedResource[];

  const items = (pinnedCollections: PinnedCollectionRow[] = []) =>
    buildSearchableItems({
      connections: [CONNECTION],
      resources,
      pinnedCollections,
      favoriteQueries: [],
      closedTabs: [],
      openTabs: [],
      placements: new Map()
    });

  it("lists each cached database and collection of a listed connection, in the rows' order", () => {
    expect(items().map((item) => item.id)).toEqual([
      'connection:c1',
      'db:c1:shop',
      'collection:c1:shop:orders',
      'collection:c1:shop:users',
      'db:c1:empty'
    ]);
  });

  it('marks a database with no cached collection as never synced, and only that one', () => {
    const byId = new Map(items().map((item) => [item.id, item]));
    expect(asKind(byId.get('db:c1:empty'), 'mongoDatabase').isUnsynced).toBe(true);
    expect(asKind(byId.get('db:c1:shop'), 'mongoDatabase').isUnsynced).toBe(false);
  });

  it('carries the pin flag of a pinned collection', () => {
    const byId = new Map(
      items([
        { connectionId: 'c1', dbName: 'shop', collectionName: 'users' } as PinnedCollectionRow
      ]).map((item) => [item.id, item])
    );
    expect(byId.get('collection:c1:shop:users')?.isPinned).toBe(true);
    expect(byId.get('collection:c1:shop:orders')?.isPinned).toBe(false);
  });
});

describe('SQL drafts and saved queries in Ctrl+K', () => {
  const SQL_DATA = {
    connectionId: 'pg1',
    providerId: 'postgresql',
    request: { database: 'warehouse', text: 'SELECT 1' }
  };
  const rows = (unavailable?: 'version') =>
    buildSearchableItems({
      connections: [CONNECTION],
      resources: [],
      pinnedCollections: [],
      favoriteQueries: [
        {
          ...favorite('sql-fav', 'query', 'pg1'),
          providerId: 'postgresql',
          dbName: 'warehouse',
          ...(unavailable ? { unavailable } : {})
        } as FavoriteQueryRow
      ],
      closedTabs: [
        {
          id: 'closed-draft',
          type: 'provider-query',
          title: 'closed',
          data: SQL_DATA,
          code: 'SELECT 1',
          closedAt: new Date('2026-10-22T00:00:00Z'),
          lastActiveAt: null,
          createdAt: new Date('2026-10-21T00:00:00Z')
        }
      ] as never,
      openTabs: [
        {
          id: 'open-draft',
          type: 'provider-query',
          title: 'open',
          data: SQL_DATA,
          code: 'SELECT 1',
          closedAt: null,
          lastActiveAt: null,
          createdAt: new Date('2026-10-21T00:00:00Z')
        }
      ] as never,
      placements: new Map(),
      profiles: [
        {
          id: 'pg1',
          providerId: 'postgresql',
          name: 'Analytics',
          color: '#3b82f6',
          sortOrder: 0,
          configRevision: 1,
          availability: 'available'
        }
      ]
    });

  it("names a draft's connection from every engine's summaries, and its database from its request", () => {
    const byId = new Map(rows().map((row) => [row.id, row]));
    for (const id of ['openTab:open-draft', 'closedTab:closed-draft', 'favorite:sql-fav']) {
      expect(byId.get(id)).toMatchObject({
        connectionName: 'Analytics',
        connectionColor: '#3b82f6',
        dbName: 'warehouse'
      });
    }
    expect(byId.get('openTab:open-draft')?.code).toBe('SELECT 1');
  });

  it('lists a saved query this build cannot read, with the reason', () => {
    const fav = rows('version').find((row) => row.id === 'favorite:sql-fav');
    expect(fav?.unavailableReason).toMatch(/newer version of Monghoul/);
    expect(rows().find((row) => row.id === 'favorite:sql-fav')?.unavailableReason).toBeUndefined();
  });
});

describe('SQL objects in Ctrl+K', () => {
  const PROFILES = [
    {
      id: 'pg1',
      providerId: 'postgresql',
      name: 'Analytics',
      color: '#3b82f6',
      sortOrder: 0,
      configRevision: 1,
      availability: 'available'
    },
    {
      id: 'ch1',
      providerId: 'clickhouse',
      name: 'Events',
      color: null,
      sortOrder: 1,
      configRevision: 1,
      availability: 'available'
    }
  ] as never;
  const ORDERS = {
    version: 1,
    providerId: 'postgresql',
    kind: 'table',
    database: 'warehouse',
    schema: 'sales',
    name: 'orders'
  } as const;
  const HITS = {
    version: 1,
    providerId: 'clickhouse',
    kind: 'table',
    database: 'events',
    name: 'hits'
  } as const;

  it('lists each SQL profile and its cached objects; an object is an Objects row Browse opens', () => {
    const rows = buildSearchableItems({
      connections: [CONNECTION],
      resources: [],
      pinnedCollections: [],
      favoriteQueries: [],
      closedTabs: [],
      openTabs: [],
      placements: new Map(),
      profiles: PROFILES,
      sqlIndex: {
        objects: [
          {
            connectionId: 'pg1',
            providerId: 'postgresql',
            locator: ORDERS,
            locatorKey: 'k-orders',
            name: 'orders',
            kind: 'table',
            database: 'warehouse',
            schema: 'sales',
            parentKey: 'sales',
            cachedAt: 5
          },
          {
            connectionId: 'ch1',
            providerId: 'clickhouse',
            locator: HITS,
            locatorKey: 'k-hits',
            name: 'hits',
            kind: 'table',
            database: 'events',
            schema: null,
            parentKey: 'events',
            cachedAt: 5
          }
        ],
        coverage: [],
        truncated: false
      }
    });
    const sql = rows.filter((row) => row.providerId !== undefined);
    // The profile rows first, then the objects (`commandPalette.cached.ts`).
    expect(
      sql.map((row) => [
        row.category,
        row.connectionName,
        row.kind === 'sqlObject' ? row.label : undefined
      ])
    ).toEqual([
      ['connection', 'Analytics', undefined],
      ['connection', 'Events', undefined],
      ['collection', 'Analytics', 'orders'],
      ['collection', 'Events', 'hits']
    ]);
    expect(sql[2]).toMatchObject({
      dbName: 'warehouse',
      schemaName: 'sales',
      object: { locator: ORDERS, kind: 'table' },
      connectionColor: '#3b82f6'
    });
    expect(sql[3]).toMatchObject({ dbName: 'events', object: { locator: HITS } });
    expect(asKind(sql[3], 'sqlObject').schemaName).toBeUndefined();
    // The MongoDB connection row is still there, with no engine field.
    expect(rows.find((row) => row.id === 'connection:c1')?.providerId).toBeUndefined();
  });

  it('a SQLite profile and its tables are rows too, with no schema', () => {
    const LOCAL = {
      id: 'sq1',
      providerId: 'sqlite',
      name: 'Local',
      color: null,
      sortOrder: 2,
      configRevision: 1,
      availability: 'available'
    };
    const ITEMS = { version: 1, providerId: 'sqlite', kind: 'table', name: 'items' } as const;
    const rows = buildSearchableItems({
      connections: [CONNECTION],
      resources: [],
      pinnedCollections: [],
      favoriteQueries: [],
      closedTabs: [],
      openTabs: [],
      placements: new Map(),
      profiles: [LOCAL] as never,
      sqlIndex: {
        objects: [
          {
            connectionId: 'sq1',
            providerId: 'sqlite',
            locator: ITEMS,
            locatorKey: 'k-items',
            name: 'items',
            kind: 'table',
            database: 'main',
            schema: null,
            parentKey: 'root',
            cachedAt: 5
          }
        ],
        coverage: [],
        truncated: false
      }
    });
    const sql = rows.filter((row) => row.providerId !== undefined);
    expect(
      sql.map((row) => [
        row.category,
        row.connectionName,
        row.kind === 'sqlObject' ? row.label : undefined
      ])
    ).toEqual([
      ['connection', 'Local', undefined],
      ['collection', 'Local', 'items']
    ]);
    expect(sql[1]).toMatchObject({
      providerId: 'sqlite',
      dbName: 'main',
      object: { locator: ITEMS }
    });
    expect(asKind(sql[1], 'sqlObject').schemaName).toBeUndefined();
  });
});

/**
 * The rows are a union on `kind`: each kind lists in one category, and a member carries its own
 * fields only.
 */
describe('the palette rows as a union on kind', () => {
  const CATEGORY_OF: Record<PaletteKind, PaletteCategory> = {
    openTab: 'openTab',
    closedTab: 'closedTab',
    favorite: 'favoriteQuery',
    connection: 'connection',
    mongoDatabase: 'database',
    mongoCollection: 'collection',
    sqlObject: 'collection',
    redisDatabase: 'database',
    redisKey: 'collection',
    command: 'command'
  };

  it('lists each built row in the category of its kind, and labels it with its own name', () => {
    const rows = buildSearchableItems({
      connections: [CONNECTION],
      resources: cachedResourcesFrom(
        [{ id: 'c1', databases: [{ name: 'shop', collections: [{ name: 'orders' }] }] }],
        { pageSize: 500 }
      ).items as MongoCachedResource[],
      pinnedCollections: [],
      favoriteQueries: [favorite('f1', 'query', 'c1')],
      closedTabs: [{ id: 'ct', type: 'query', title: '', data: null, closedAt: null }],
      openTabs: [{ id: 'ot', type: 'query', title: 'mine', data: { dbName: 'shop' } }],
      placements: new Map()
    });
    expect(rows.map((row) => row.kind).sort()).toEqual([
      'closedTab',
      'connection',
      'favorite',
      'mongoCollection',
      'mongoDatabase',
      'openTab'
    ]);
    for (const row of rows) expect(row.category).toBe(CATEGORY_OF[row.kind]);
    // A row with no title of its own shows its place.
    expect(rows.find((row) => row.kind === 'closedTab')?.label).toBe('');
    expect(rows.find((row) => row.kind === 'openTab')?.label).toBe('mine');
    expect(rows.find((row) => row.kind === 'mongoCollection')?.label).toBe('orders');
  });

  it('gives a member no field of another kind or engine', () => {
    expectTypeOf<CommandCandidate>().not.toHaveProperty('dbName');
    expectTypeOf<CommandCandidate>().not.toHaveProperty('object');
    expectTypeOf<MongoCollectionCandidate>().not.toHaveProperty('object');
    expectTypeOf<MongoCollectionCandidate>().not.toHaveProperty('key');
    expectTypeOf<SqlObjectCandidate>().not.toHaveProperty('collectionName');
    expectTypeOf<SqlObjectCandidate>().toHaveProperty('object');
    expectTypeOf<RedisKeyCandidate>().not.toHaveProperty('object');
    expectTypeOf<OpenTabCandidate>().not.toHaveProperty('favorite');
    expectTypeOf<OpenTabCandidate>().not.toHaveProperty('commandId');
  });
});
