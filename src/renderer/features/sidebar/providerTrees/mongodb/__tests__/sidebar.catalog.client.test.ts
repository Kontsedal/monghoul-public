import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  createSidebarCatalog,
  indexListKeyOf,
  isListed,
  listingKeyOf,
  treeConnectionsOf
} from '@renderer/features/sidebar/providerTrees/mongodb/sidebar.catalog';
import { encodeTreeId } from '@renderer/utils/treeIds';
import type {
  CatalogListingState,
  MongoCachedResource,
  MongoCatalogPage,
  MongoDescriptionsPage
} from '@shared/providers/mongodb/mongoCatalog';
import { describe, expect, it, vi } from 'vitest';

/** The sidebar's catalog listings, their keys and the tree they give. */

const page = (
  names: string[],
  kind: 'database' | 'collection',
  state: CatalogListingState = 'complete'
): MongoCatalogPage =>
  ({
    items: names.map((name) =>
      kind === 'database'
        ? { name, kind: 'database' }
        : { name, kind: 'collection', metadata: { collectionType: 'view' } }
    ),
    nextToken: null,
    observedAt: 1,
    complete: true,
    listing: { state, listedAt: state === 'never' ? null : 1 }
  }) as MongoCatalogPage;

describe('listingKeyOf', () => {
  it('names the listing of a connection row and of a database row', () => {
    expect(listingKeyOf(encodeTreeId('connection', 'c1'))).toEqual({
      listId: 'connection:c1',
      connectionId: 'c1',
      database: null
    });
    const db = encodeTreeId('db', 'c1', 'a:b.c');
    expect(listingKeyOf(db)).toEqual({ listId: db, connectionId: 'c1', database: 'a:b.c' });
  });

  it('names nothing for any other row', () => {
    for (const id of [
      encodeTreeId('collection', 'c1', 'shop', 'orders'),
      `indexes:${encodeTreeId('collection', 'c1', 'shop', 'orders')}`,
      'folder:f1',
      'status:connection:c1',
      'connection:',
      'db:c1'
    ]) {
      expect([id, listingKeyOf(id)]).toEqual([id, undefined]);
    }
  });
});

describe('isListed', () => {
  it('shows the rows of a complete or stale listing only', () => {
    expect(isListed(page([], 'database', 'complete'))).toBe(true);
    expect(isListed(page([], 'database', 'stale'))).toBe(true);
    expect(isListed(page([], 'database', 'never'))).toBe(false);
    expect(isListed(page([], 'database', 'unverified'))).toBe(false);
    expect(isListed(undefined)).toBe(false);
  });
});

describe('indexListKeyOf', () => {
  it("names the collection of an indexes row's list, and nothing for any other row", () => {
    const orders = encodeTreeId('collection', 'c1', 'a:b', 'x:indexes');
    expect(indexListKeyOf(`indexes:${orders}`)).toEqual({
      listId: `indexes:${orders}`,
      connectionId: 'c1',
      database: 'a:b',
      collection: 'x:indexes'
    });
    for (const id of [orders, `schema:${orders}`, `index:_id_:${orders}`, 'connection:c1']) {
      expect([id, indexListKeyOf(id)]).toEqual([id, undefined]);
    }
  });
});

/** Descriptions of a database's collections: each collection's details. */
const collectionDetails = (database: string): MongoDescriptionsPage =>
  ({
    listing: { state: 'complete', listedAt: 1 },
    items: [
      {
        kind: 'collection',
        locator: {
          providerId: 'mongodb',
          version: 1,
          kind: 'collection',
          database,
          collection: 'orders'
        },
        collectionType: 'collection',
        listing: { state: 'complete', listedAt: 2 },
        indexes: [{ name: '_id_', key: { _id: 1 } }],
        validation: { hasValidator: true, level: 'strict', action: 'error' },
        stats: { documentCount: 3 },
        hasSchema: true,
        schema: { fieldCount: 1, sampleSize: 10, analyzedAt: 'then' }
      }
    ]
  }) as unknown as MongoDescriptionsPage;

const databaseDetails: MongoDescriptionsPage = {
  listing: { state: 'complete', listedAt: 1 },
  items: [
    {
      kind: 'database',
      locator: { providerId: 'mongodb', version: 1, kind: 'database', database: 'shop' },
      listing: { state: 'complete', listedAt: 1 },
      stats: { dataSize: 5 } as never,
      collectionCount: 2
    }
  ]
};

const cachedRow = (connectionId: string, database: string, collection?: string) =>
  ({
    connectionId,
    listing: { state: 'complete', listedAt: 1 },
    item: collection
      ? {
          kind: 'collection',
          name: collection,
          locator: { providerId: 'mongodb', version: 1, kind: 'collection', database, collection },
          metadata: { collectionType: 'timeseries' }
        }
      : {
          kind: 'database',
          name: database,
          locator: { providerId: 'mongodb', version: 1, kind: 'database', database }
        }
  }) as MongoCachedResource;

const PROFILES = [
  { id: 'c1', name: 'Local' },
  { id: 'c2', name: 'Other' }
];

describe('treeConnectionsOf', () => {
  it("an open list shows its page's rows, each with its details from the list's descriptions", () => {
    const pages = new Map([
      [encodeTreeId('connection', 'c1'), page(['shop', 'new'], 'database')],
      [encodeTreeId('db', 'c1', 'shop'), page(['orders', 'fresh'], 'collection')]
    ]);
    const descriptions = new Map([
      [encodeTreeId('connection', 'c1'), databaseDetails],
      [encodeTreeId('db', 'c1', 'shop'), collectionDetails('shop')]
    ]);
    const [local] = treeConnectionsOf(PROFILES, pages, descriptions, undefined);

    expect(local?.databases.map((db) => db.name)).toEqual(['shop', 'new']);
    expect(local?.databases[0]).toMatchObject({ sizeStats: { dataSize: 5 }, collectionCount: 2 });
    // A row its list's descriptions do not hold yet shows with none.
    expect(local?.databases[1]).toEqual({ name: 'new', collections: [] });
    const [orders, fresh] = local?.databases[0]?.collections ?? [];
    expect(orders).toEqual({
      name: 'orders',
      type: 'view',
      sizeStats: { documentCount: 3 },
      indexes: [{ name: '_id_', key: { _id: 1 } }],
      schema: { fieldCount: 1, sampleSize: 10, analyzedAt: 'then' },
      validation: { hasValidator: true, level: 'strict', action: 'error' },
      indexListing: { state: 'complete', listedAt: 2 }
    });
    expect(fresh).toEqual({ name: 'fresh', type: 'view' });
  });

  it('a closed list with no cached rows read shows none', () => {
    const [local, other] = treeConnectionsOf(PROFILES, new Map(), new Map(), undefined);
    expect(local?.databases).toEqual([]);
    expect(other?.databases).toEqual([]);
  });

  it('a closed list shows its cached rows, with no details, each under its own connection', () => {
    const cached = [
      cachedRow('c1', 'shop'),
      cachedRow('c1', 'shop', 'metrics'),
      cachedRow('c1', 'old'),
      cachedRow('c2', 'x')
    ];
    const [local, other] = treeConnectionsOf(PROFILES, new Map(), new Map(), cached);

    expect(local?.databases).toEqual([
      { name: 'shop', collections: [{ name: 'metrics', type: 'timeseries' }] },
      { name: 'old', collections: [] }
    ]);
    expect(other?.databases).toEqual([{ name: 'x', collections: [] }]);
  });

  it("an open list's page wins over the cached rows", () => {
    const pages = new Map([[encodeTreeId('db', 'c1', 'shop'), page(['orders'], 'collection')]]);
    const cached = [cachedRow('c1', 'shop'), cachedRow('c1', 'shop', 'gone')];
    const [local] = treeConnectionsOf(PROFILES, pages, new Map(), cached);
    expect(local?.databases[0]?.collections.map((c) => c.name)).toEqual(['orders']);
  });

  it('an open list whose listing shows no rows (unverified) shows none', () => {
    const pages = new Map([[encodeTreeId('connection', 'c1'), page([], 'database', 'unverified')]]);
    const cached = [cachedRow('c1', 'shop')];
    expect(treeConnectionsOf(PROFILES, pages, new Map(), cached)[0]?.databases).toEqual([]);
  });
});

describe('refreshIndexes', () => {
  /** A catalog over a fake `describe` whose answers the case holds and settles one by one. */
  function catalogWithHeldDescribe() {
    const held: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
    const describeQuery = vi.fn(
      () => new Promise((resolve, reject) => held.push({ resolve, reject }))
    );
    const describeChildren = vi.fn(async () => ({ listing: {}, items: [] }));
    const host = defineController((ctx) =>
      createSidebarCatalog(ctx, {
        navigation: { members: signal([]), member: () => undefined, isSuspended: () => false }
      })
    );
    const c = createTestController(host, {
      deps: {
        trpc: {
          providerCatalog: {
            describe: { query: describeQuery },
            describeChildren: { query: describeChildren },
            listCachedResources: { query: vi.fn(async () => ({ items: [], nextCursor: null })) }
          }
        }
      } as never,
      props: undefined as never
    });
    return { c, held, describeQuery, describeChildren };
  }
  const LIST = `indexes:${encodeTreeId('collection', 'c1', 'shop', 'orders')}`;

  it("an older refresh's answer is 'replaced' once a newer one started, and re-reads nothing", async () => {
    const { c, held, describeQuery, describeChildren } = catalogWithHeldDescribe();
    const first = c.api.refreshIndexes(LIST);
    const second = c.api.refreshIndexes(LIST);
    await vi.waitFor(() => expect(describeQuery).toHaveBeenCalledTimes(2));
    expect(describeQuery).toHaveBeenCalledWith({
      connectionId: 'c1',
      locator: {
        providerId: 'mongodb',
        version: 1,
        kind: 'collection',
        database: 'shop',
        collection: 'orders'
      },
      refresh: true
    });

    held[1]!.resolve({});
    await expect(second).resolves.toBe('applied');
    held[0]!.resolve({});
    await expect(first).resolves.toBe('replaced');
    // The caller re-reads the details; the refresh itself reads nothing more.
    expect(describeChildren).not.toHaveBeenCalled();
    c.dispose();
  });

  it("an older refresh's failure answers 'replaced'; the newest one's failure rejects", async () => {
    const { c, held, describeQuery } = catalogWithHeldDescribe();
    const first = c.api.refreshIndexes(LIST);
    const second = c.api.refreshIndexes(LIST);
    await vi.waitFor(() => expect(describeQuery).toHaveBeenCalledTimes(2));

    held[0]!.reject(new Error('old'));
    await expect(first).resolves.toBe('replaced');
    held[1]!.reject(new Error('new'));
    await expect(second).rejects.toThrow('new');
    c.dispose();
  });

  it("answers 'replaced' at once for a row that owns no indexes list", async () => {
    const { c, describeQuery } = catalogWithHeldDescribe();
    await expect(c.api.refreshIndexes(encodeTreeId('db', 'c1', 'shop'))).resolves.toBe('replaced');
    expect(describeQuery).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('the catalog over the navigation members', () => {
  it("folds only MongoDB's members: a member of another provider adds no page", () => {
    const pageOf = new Map([[encodeTreeId('connection', 'c1'), page(['shop'], 'database')]]);
    const host = defineController((ctx) =>
      createSidebarCatalog(ctx, {
        navigation: {
          members: signal([
            { connectionId: 'k1', providerId: 'keys', mode: 'entry-points' },
            {
              connectionId: 'c1',
              providerId: 'mongodb',
              mode: 'tree',
              pages: signal(pageOf),
              descriptions: signal(new Map())
            }
          ] as never),
          member: () => undefined,
          isSuspended: () => false
        }
      })
    );
    const c = createTestController(host, {
      deps: {
        trpc: {
          providerCatalog: {
            listCachedResources: { query: vi.fn(async () => ({ items: [], nextCursor: null })) }
          }
        }
      } as never,
      props: undefined as never
    });

    expect([...c.api.pages.value.keys()]).toEqual([encodeTreeId('connection', 'c1')]);
    expect(c.api.descriptions.value.size).toBe(0);
    c.dispose();
  });
});
