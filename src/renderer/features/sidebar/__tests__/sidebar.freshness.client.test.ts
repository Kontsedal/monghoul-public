/**
 * `createSidebarFreshness`: when each list was checked, its last failure, and the one refresh
 * behind the row's button, F5, the menu's Refresh and the background re-check.
 *
 * `sidebar.controller.client.test.ts` drives it through the controller. This file pins the rules that
 * are only visible one list at a time: the quiet spinner's delay, a second request joining the
 * first, the password rules for a quiet and an asked-for refresh, and loading-key ownership.
 */

import { signal } from '@kontsedal/olas-core';
import { listingKeyOf } from '@renderer/features/sidebar/providerTrees/mongodb/sidebar.catalog';
import {
  createSidebarFreshness,
  QUIET_SPINNER_DELAY_MS,
  STALE_AFTER_MS
} from '@renderer/features/sidebar/sidebar.freshness';
import type { ConnectOutcome } from '@renderer/features/sidebar/sidebar.types';
import { decodeTreeId, encodeTreeId } from '@renderer/utils/treeIds';
import type {
  CatalogListingState,
  MongoCatalogPage,
  MongoDescriptionsPage
} from '@shared/providers/mongodb/mongoCatalog';
import { afterEach, describe, expect, it, vi } from 'vitest';

const CONN_ID = encodeTreeId('connection', 'c1');
const DB_ID = encodeTreeId('db', 'c1', 'shop');
const INDEXES_ID = `indexes:${encodeTreeId('collection', 'c1', 'shop', 'orders')}`;

/** The descriptions of `shop`'s collections, `orders`' indexes listing in `state`. */
const shopDetails = (state: CatalogListingState, listedAt: number | null): MongoDescriptionsPage =>
  ({
    listing: { state: 'complete', listedAt: 1 },
    items: [
      {
        kind: 'collection',
        locator: {
          providerId: 'mongodb',
          version: 1,
          kind: 'collection',
          database: 'shop',
          collection: 'orders'
        },
        listing: { state, listedAt },
        indexes: []
      }
    ]
  }) as unknown as MongoDescriptionsPage;

/** A sync that waits until the test releases it. */
function heldSync() {
  let release: () => void = () => {};
  let fail: (error: Error) => void = () => {};
  const run = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        release = resolve;
        fail = reject;
      })
  );
  return { run, release: () => release(), fail: (error: Error) => fail(error) };
}

function setup(options: { expanded?: string[]; online?: boolean } = {}) {
  const loading = new Set<string>();
  const toast = { error: vi.fn(), success: vi.fn() };
  const refreshDatabases = vi.fn(async (_vars: { connectionId: string }) => {});
  const refreshCollections = vi.fn(async (_vars: { connectionId: string; dbName: string }) => {});
  const refreshIndexes = vi.fn(
    async (_vars: { connectionId: string; dbName: string; collectionName: string }) => {}
  );
  /**
   * The listings (`sidebar.catalog.ts`): a refresh calls the spy of its listing, whose rejection is
   * the refresh's failure, then holds a `complete` page listed now.
   */
  const pages = signal<ReadonlyMap<string, MongoCatalogPage>>(new Map());
  const catalog = {
    pages,
    readListing: vi.fn(async (listId: string) => pages.peek().get(listId)),
    refreshListing: vi.fn(async (listId: string): Promise<'applied' | 'replaced'> => {
      const key = listingKeyOf(listId);
      if (!key) return 'replaced';
      if (key.database === null) await refreshDatabases({ connectionId: key.connectionId });
      else await refreshCollections({ connectionId: key.connectionId, dbName: key.database });
      const page = {
        items: [],
        nextToken: null,
        observedAt: Date.now(),
        complete: true,
        listing: { state: 'complete' as const, listedAt: Date.now() }
      };
      // The real `catalog.pages` holds the open lists only.
      if (expandedItems.peek().includes(listId)) {
        pages.set(new Map(pages.peek()).set(listId, page));
      }
      return 'applied';
    }),
    /** Each open database's descriptions: a case sets one to give an indexes list. */
    descriptions: signal<ReadonlyMap<string, MongoDescriptionsPage>>(new Map()),
    cachedResources: signal(undefined),
    readIndexList: vi.fn(async () => undefined),
    /** An indexes list's refresh calls the spy, whose rejection is its failure. */
    refreshIndexes: vi.fn(async (listId: string): Promise<'applied' | 'replaced'> => {
      const [connectionId, dbName, collectionName] = decodeTreeId(
        listId.slice('indexes:'.length),
        'collection'
      );
      await refreshIndexes({
        connectionId: connectionId ?? '',
        dbName: dbName ?? '',
        collectionName: collectionName ?? ''
      });
      return 'applied';
    }),
    rereadDetails: vi.fn(async (_listId: string) => {})
  };
  const connectWithPrompts = vi.fn(async (): Promise<ConnectOutcome> => 'connected');
  const connect = vi.fn(async () => {});
  const expandedItems = signal<string[]>(options.expanded ?? []);
  const freshness = createSidebarFreshness({ deps: { toast } } as any, {
    connections: signal<any[]>([{ id: 'c1', name: 'Local', databases: [{ name: 'shop' }] }]),
    expandedItems,
    connectionStatuses: signal<Record<string, 'online' | 'offline'>>(
      options.online === false ? {} : { c1: 'online' }
    ),
    addLoadingKey: (key) => loading.add(key),
    removeLoadingKey: (key) => loading.delete(key),
    catalog: catalog as never,
    connectMutation: { run: connect },
    needsConnectPrompt: (error) => error instanceof Error && error.message === 'PASSWORD_REQUIRED',
    connectWithPrompts
  });
  return {
    freshness,
    loading,
    toast,
    refreshDatabases,
    refreshCollections,
    catalog,
    refreshIndexes,
    connectWithPrompts,
    connect,
    expandedItems
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('sidebar freshness — the spinner', () => {
  it('a background check shows its spinner only after the delay', async () => {
    vi.useFakeTimers();
    const h = setup();
    const sync = heldSync();
    h.refreshCollections.mockImplementation(sync.run);

    const done = h.freshness.refreshList(DB_ID, { quiet: true });
    vi.advanceTimersByTime(QUIET_SPINNER_DELAY_MS - 1);
    expect(h.loading.has(DB_ID)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(h.loading.has(DB_ID)).toBe(true);

    sync.release();
    await done;
    expect(h.loading.has(DB_ID)).toBe(false);
  });

  it('a fast background check never shows one, and never removes a key it did not add', async () => {
    const h = setup();
    // Another action on the same row, such as Calculate Size, holds the key.
    h.loading.add(DB_ID);

    await h.freshness.refreshList(DB_ID, { quiet: true });

    expect(h.loading.has(DB_ID)).toBe(true);
  });

  it('a refresh the user asked for shows its spinner at once', () => {
    const h = setup();
    h.refreshCollections.mockImplementation(heldSync().run);

    void h.freshness.refreshList(DB_ID);

    expect(h.loading.has(DB_ID)).toBe(true);
  });
});

describe('sidebar freshness — one fetch per list', () => {
  it('a request during a background check joins it, shows the spinner and reports it', async () => {
    const h = setup();
    const sync = heldSync();
    h.refreshCollections.mockImplementation(sync.run);

    const quiet = h.freshness.refreshList(DB_ID, { quiet: true });
    const asked = h.freshness.refreshList(DB_ID);
    expect(h.loading.has(DB_ID)).toBe(true);
    sync.fail(new Error('timed out'));
    await Promise.all([quiet, asked]);

    expect(h.refreshCollections).toHaveBeenCalledTimes(1);
    // The database row is closed, so there is no status line to carry the failure.
    expect(h.toast.error).toHaveBeenCalledWith('Failed to refresh database', {
      detail: 'timed out'
    });
  });

  it('an open list stays fresh for the stale window, then a re-check fetches it again', async () => {
    vi.useFakeTimers();
    const h = setup({ expanded: [DB_ID] });
    await h.freshness.refreshList(DB_ID);
    expect(h.freshness.isFresh(DB_ID)).toBe(true);

    h.freshness.revalidateIfStale(DB_ID);
    expect(h.refreshCollections).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(STALE_AFTER_MS);
    expect(h.freshness.isFresh(DB_ID)).toBe(false);
    h.freshness.revalidateIfStale(DB_ID);
    expect(h.refreshCollections).toHaveBeenCalledTimes(2);
  });
});

describe('sidebar freshness — failures', () => {
  it('a background check never toasts and never asks for a password', async () => {
    const h = setup();
    h.refreshCollections.mockRejectedValueOnce(new Error('timed out'));
    h.refreshDatabases.mockRejectedValueOnce(new Error('PASSWORD_REQUIRED'));

    await h.freshness.refreshList(DB_ID, { quiet: true });
    await h.freshness.refreshList(CONN_ID, { quiet: true });

    expect(h.toast.error).not.toHaveBeenCalled();
    expect(h.connectWithPrompts).not.toHaveBeenCalled();
    expect(h.freshness.problems.value[DB_ID]?.message).toBe('timed out');
  });

  it('a refresh the user asked for asks for the password, and runs again once connected', async () => {
    const h = setup();
    h.refreshDatabases.mockRejectedValueOnce(new Error('PASSWORD_REQUIRED'));

    await h.freshness.refreshList(CONN_ID);

    expect(h.connectWithPrompts).toHaveBeenCalledWith('c1', 'Local', CONN_ID, expect.any(Error));
    expect(h.refreshDatabases).toHaveBeenCalledTimes(2);
    expect(h.loading.size).toBe(0);
  });

  it("an indexes row asks for its connection's password, and runs again", async () => {
    const h = setup();
    h.refreshIndexes.mockRejectedValueOnce(new Error('PASSWORD_REQUIRED'));

    await h.freshness.refreshList(INDEXES_ID);

    expect(h.connectWithPrompts).toHaveBeenCalledWith('c1', 'Local', CONN_ID, expect.any(Error));
    expect(h.refreshIndexes).toHaveBeenCalledTimes(2);
    expect(h.refreshIndexes).toHaveBeenLastCalledWith({
      connectionId: 'c1',
      dbName: 'shop',
      collectionName: 'orders'
    });
  });

  it('a success clears the last failure', async () => {
    const h = setup();
    h.refreshCollections.mockRejectedValueOnce(new Error('timed out'));
    await h.freshness.refreshList(DB_ID);
    expect(h.freshness.problems.value[DB_ID]).toBeDefined();

    await h.freshness.refreshList(DB_ID);

    expect(h.freshness.problems.value[DB_ID]).toBeUndefined();
  });

  it('an open indexes row still toasts, because it has no status line', async () => {
    const h = setup({ expanded: [INDEXES_ID] });
    h.refreshIndexes.mockRejectedValueOnce(new Error('not authorized'));

    await h.freshness.refreshList(INDEXES_ID);

    expect(h.toast.error).toHaveBeenCalledWith('Failed to refresh indexes', {
      detail: 'not authorized'
    });
  });

  it('an open database named foo:indexes shows its status line, as any database', async () => {
    const dbId = encodeTreeId('db', 'c1', 'foo:indexes');
    const h = setup({ expanded: [dbId] });
    h.refreshCollections.mockRejectedValueOnce(new Error('not authorized'));

    await h.freshness.refreshList(dbId);

    expect(h.refreshCollections).toHaveBeenCalledWith({
      connectionId: 'c1',
      dbName: 'foo:indexes'
    });
    expect(h.refreshIndexes).not.toHaveBeenCalled();
    expect(h.freshness.problems.value[dbId]).toBeDefined();
    expect(h.toast.error).not.toHaveBeenCalled();
  });
});

describe('sidebar freshness — after connect', () => {
  it('re-checks an open connection, and leaves a closed one alone', async () => {
    const h = setup();
    h.freshness.recheckAfterConnect('c1');
    expect(h.refreshDatabases).not.toHaveBeenCalled();

    h.expandedItems.set([CONN_ID]);
    h.freshness.recheckAfterConnect('c1');
    expect(h.refreshDatabases).toHaveBeenCalledTimes(1);
  });
});

describe('sidebar freshness — a connection with no pooled client', () => {
  it('a refresh the user asked for connects first, then fetches', async () => {
    // The syncs use a short-lived client and never join the pool, so without the connect the
    // row and its hover card still said "not connected" after the refresh.
    const h = setup({ online: false });
    const order: string[] = [];
    h.connect.mockImplementation(async () => {
      order.push('connect');
    });
    h.refreshDatabases.mockImplementation(async () => {
      order.push('refreshDatabases');
    });

    await h.freshness.refreshList(CONN_ID);

    expect(order).toEqual(['connect', 'refreshDatabases']);
  });

  it('a cancelled password prompt stops the refresh before it fetches', async () => {
    const h = setup({ online: false });
    h.connect.mockRejectedValueOnce(new Error('PASSWORD_REQUIRED'));
    h.connectWithPrompts.mockResolvedValueOnce('password-cancelled');

    await h.freshness.refreshList(CONN_ID);

    expect(h.connectWithPrompts).toHaveBeenCalledWith('c1', 'Local', CONN_ID, expect.any(Error));
    expect(h.refreshDatabases).not.toHaveBeenCalled();
    expect(h.loading.size).toBe(0);
  });

  it('a failed connect is the refresh’s failure', async () => {
    const h = setup({ online: false });
    h.connect.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

    await h.freshness.refreshList(CONN_ID);

    expect(h.refreshDatabases).not.toHaveBeenCalled();
    expect(h.freshness.problems.value[CONN_ID]?.message).toBe('connect ECONNREFUSED');
  });

  it('a background check never connects', async () => {
    const h = setup({ online: false });

    await h.freshness.refreshList(CONN_ID, { quiet: true });

    expect(h.connect).not.toHaveBeenCalled();
    expect(h.refreshDatabases).toHaveBeenCalledTimes(1);
  });

  it('a connected connection is not connected again', async () => {
    const h = setup();

    await h.freshness.refreshList(CONN_ID);

    expect(h.connect).not.toHaveBeenCalled();
  });
});

describe('sidebar freshness — a closed list', () => {
  it('is never fresh: it has no listing page, so a re-check fetches it', async () => {
    const h = setup();
    await h.freshness.refreshList(DB_ID);
    expect(h.freshness.isFresh(DB_ID)).toBe(false);
  });
});

describe('sidebar freshness — an indexes list', () => {
  it("takes its time from its collection's indexes listing, fresh while complete and young", () => {
    const h = setup();
    const listedAt = Date.now() - 60_000;
    h.catalog.descriptions.set(new Map([[DB_ID, shopDetails('complete', listedAt)]]));
    expect(h.freshness.checkedAt.value[INDEXES_ID]).toBe(listedAt);
    expect(h.freshness.isFresh(INDEXES_ID)).toBe(true);

    h.catalog.descriptions.set(
      new Map([[DB_ID, shopDetails('complete', Date.now() - STALE_AFTER_MS - 1)]])
    );
    expect(h.freshness.isFresh(INDEXES_ID)).toBe(false);
  });

  it('is not fresh while stale, and has no time while unverified or never listed', () => {
    const h = setup();
    h.catalog.descriptions.set(new Map([[DB_ID, shopDetails('stale', Date.now())]]));
    expect(h.freshness.isFresh(INDEXES_ID)).toBe(false);
    expect(h.freshness.checkedAt.value[INDEXES_ID]).toBeDefined();

    for (const state of ['unverified', 'never'] as const) {
      h.catalog.descriptions.set(new Map([[DB_ID, shopDetails(state, null)]]));
      expect(h.freshness.checkedAt.value[INDEXES_ID]).toBeUndefined();
      expect(h.freshness.isFresh(INDEXES_ID)).toBe(false);
    }
  });

  it("a refresh lists it through the catalog, then re-reads its database's details", async () => {
    const h = setup();
    const order: string[] = [];
    h.refreshIndexes.mockImplementation(async () => {
      order.push('refresh');
    });
    h.catalog.rereadDetails.mockImplementation(async (listId: string) => {
      order.push(`reread ${listId}`);
    });

    await h.freshness.refreshList(INDEXES_ID);

    expect(order).toEqual(['refresh', `reread ${INDEXES_ID}`]);
  });

  it('a refresh a newer one replaced marks nothing and re-reads nothing', async () => {
    const h = setup();
    h.catalog.refreshIndexes.mockResolvedValueOnce('replaced');

    await h.freshness.refreshList(INDEXES_ID);

    expect(h.catalog.rereadDetails).not.toHaveBeenCalled();
    expect(h.freshness.checkedAt.value[INDEXES_ID]).toBeUndefined();
  });
});
