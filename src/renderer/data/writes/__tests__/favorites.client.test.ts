/**
 * The favourites writes, asserted against the functions.
 *
 * These three bodies are the **only** refresh path every consumer gets. `Sidebar.controller`'s
 * `onRemoveFavorite`, `QueryToolbar`'s three favourite buttons and `MarkdownViewer`'s all call one
 * of these and then toast; none refreshes anything itself, so a dropped invalidation here shows
 * only in this file.
 *
 * Two orderings are load-bearing rather than incidental, and both are asserted: the favourites
 * list is refreshed **before** the tree section (the tree's auto-sync reconciles against the list
 * it just read), and the optimistic patches land before either.
 *
 * Each function also **rejects** after its error handling. Every caller awaits and then toasts
 * success, so a swallowed rejection would report a failed save as a saved one.
 */
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import * as sidebarTree from '@renderer/data/queries/sidebarTree';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { getShellQuery } from '@renderer/data/queries/workspace';
import {
  addFavoriteFromTab,
  noConnectionLabel,
  openFavorite,
  openFavoriteOn,
  removeFavorite,
  syncFavoriteFromTab
} from '@renderer/data/writes/favorites';
import {
  __resetServicesForTest,
  registerModalService,
  registerToastService
} from '@renderer/platform/services';
import { consumeFreshTab, unmarkFreshTab } from '@renderer/utils/freshTabs';
import type { Tab } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

const favorite = { id: 'fav-1', name: 'Pending orders' };

/** Every cache touch, in the order it happened. */
const order: string[] = [];

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
const openRegistry = vi.fn();

const titleMutate = vi.fn(async (_input: { id: string; title: string }) => {
  order.push('mutate:tab.updateTitle');
  return {};
});

/** The tRPC client the caller passes in — a controller would pass `ctx.deps.trpc`. */
function makeTrpc(
  overrides: {
    add?: (input: unknown) => Promise<{ id: string; name: string }>;
    sync?: (input: unknown) => Promise<unknown>;
    remove?: (input: unknown) => Promise<unknown>;
  } = {}
) {
  return {
    favoriteQueries: {
      addFromTab: { mutate: vi.fn(overrides.add ?? (async () => favorite)) },
      syncFromTab: {
        mutate: vi.fn(overrides.sync ?? (async () => ({ containsCredential: false })))
      },
      remove: { mutate: vi.fn(overrides.remove ?? (async () => ({ tabIds: [] }))) }
    },
    tab: { updateTitle: { mutate: titleMutate } }
  } as never;
}

let refreshSection: MockInstance;
let favInvalidate: MockInstance;
let tabWrite: MockInstance;
let tabInvalidateAll: MockInstance;
/** The keyed sibling — what a sidecar that reports its cleared tab ids gets instead. */
let tabInvalidate: MockInstance;
let shellWrite: MockInstance;
let shellPeek: MockInstance;

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  registerToastService(toast);
  registerModalService({ close: vi.fn(), closeAll: vi.fn(), openRegistry });

  refreshSection = vi
    .spyOn(sidebarTree, 'refreshSidebarSection')
    .mockImplementation(async (_trpc, section) => {
      order.push(`refresh:sidebarTree.${section}`);
    });
  favInvalidate = vi.spyOn(favoriteQueriesQuery, 'invalidate').mockImplementation(async () => {
    order.push('invalidate:favoriteQueries.getAll');
  });
  // olas 0.6.0: the body stamp is a canonical `write` — it runs after the server confirmed
  // the favourite, so there is nothing to roll back.
  tabWrite = vi.spyOn(tabGetQuery, 'write').mockImplementation((() => {
    order.push('write:tab.get');
  }) as never);
  tabInvalidateAll = vi
    .spyOn(tabGetQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
  tabInvalidate = vi.spyOn(tabGetQuery, 'invalidate').mockImplementation(() => Promise.resolve());
  shellWrite = vi.spyOn(getShellQuery, 'write').mockImplementation((() => {
    order.push('write:getShell');
  }) as never);
  // A favourite is saved FROM a tab, so the workspace it belongs to has loaded. `writeShell`
  // checks that (it must not supersede the very first `getShell` read — see
  // `serverPush.staleFetchRace.client.test.ts`), so a fixture with nothing cached would model a state
  // this call cannot be reached from.
  shellPeek = vi.spyOn(getShellQuery, 'peek').mockReturnValue({
    panels: { 'panel-1': { id: 'panel-1', tabIds: ['tab-1'], activeTabId: 'tab-1' } },
    layout: { type: 'panel', panelId: 'panel-1' },
    activePanelId: 'panel-1',
    tabMeta: { 'tab-1': { id: 'tab-1', type: 'query', title: 'Untitled' } },
    detachedWindows: {}
  } as never);
});

afterEach(() => {
  refreshSection.mockRestore();
  favInvalidate.mockRestore();
  tabWrite.mockRestore();
  tabInvalidateAll.mockRestore();
  shellWrite.mockRestore();
  shellPeek.mockRestore();
  __resetServicesForTest();
});

describe('addFavoriteFromTab', () => {
  it('refreshes the favourites list before the tree section', async () => {
    // The write's own comment made checkable: the tree's auto-sync reconciles against the
    // list, so a tree refresh that lands first sees the old set and drops the new item.
    await addFavoriteFromTab(makeTrpc(), { tabId: 'tab-1', name: 'Untitled' });

    expect(order).toEqual([
      'write:tab.get',
      'write:getShell',
      'mutate:tab.updateTitle',
      'invalidate:favoriteQueries.getAll',
      'refresh:sidebarTree.favorites'
    ]);
    expect(refreshSection).toHaveBeenCalledWith(expect.anything(), 'favorites');
  });

  it('persists the server-derived name as the tab title', async () => {
    await addFavoriteFromTab(makeTrpc(), { tabId: 'tab-1', name: 'Untitled' });

    expect(titleMutate).toHaveBeenCalledWith({ id: 'tab-1', title: 'Pending orders' });
  });

  it('stamps favoriteId + title onto the tab.get record, and the title onto the strip', async () => {
    await addFavoriteFromTab(makeTrpc(), { tabId: 'tab-1', name: 'Untitled' });

    // Body: the editor/toolbar read favoriteId + title off the SAME tab.get entry.
    expect(tabWrite).toHaveBeenCalledWith('tab-1', expect.any(Function));
    const updater = tabWrite.mock.calls[0]![1] as (prev: Tab | undefined) => Tab;
    const patched = updater({ id: 'tab-1', type: 'query', title: 'Untitled' } as Tab);
    expect(patched).toMatchObject({ favoriteId: 'fav-1', title: 'Pending orders' });
    // Strip: the title patch also went through the structure (getShell).
    expect(shellWrite).toHaveBeenCalled();
  });

  it('leaves an absent tab body alone rather than inventing one', async () => {
    await addFavoriteFromTab(makeTrpc(), { tabId: 'tab-1', name: 'Untitled' });

    const updater = tabWrite.mock.calls[0]![1] as (prev: Tab | undefined) => Tab | undefined;
    expect(updater(undefined)).toBeUndefined();
  });

  it('toasts a FORBIDDEN like any other failure and opens no modal', async () => {
    const trpc = makeTrpc({
      add: async () => {
        throw { data: { code: 'FORBIDDEN' }, message: 'Forbidden' };
      }
    });

    await expect(addFavoriteFromTab(trpc, { tabId: 'tab-1', name: 'x' })).rejects.toBeTruthy();

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error.mock.calls[0]?.[0]).toBe('Failed to save favorite');
    expect(openRegistry).not.toHaveBeenCalled();
    // And nothing downstream ran: no title persist, no refresh.
    expect(order).toEqual([]);
  });

  it('toasts any other failure, and still rejects', async () => {
    const trpc = makeTrpc({
      add: async () => {
        throw new Error('sidecar down');
      }
    });

    await expect(addFavoriteFromTab(trpc, { tabId: 'tab-1', name: 'x' })).rejects.toThrow(
      'sidecar down'
    );

    // The trailing `undefined` is `ToastService.error(message, duration?)`'s forwarding
    // shape, not a value this write chooses.
    expect(toast.error).toHaveBeenCalledWith(
      'Failed to save favorite',
      { detail: 'sidecar down' },
      undefined
    );
    expect(openRegistry).not.toHaveBeenCalled();
  });

  it('swallows a failed title persist — the favourite is already saved', async () => {
    // Verbatim from the wrapper, which used a bare react-query `.mutate()`: the title write
    // is fire-and-forget, and its failure must not turn a successful save into a rejection.
    titleMutate.mockRejectedValueOnce(new Error('title write failed'));

    await expect(
      addFavoriteFromTab(makeTrpc(), { tabId: 'tab-1', name: 'Untitled' })
    ).resolves.toEqual(favorite);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('syncFavoriteFromTab', () => {
  it('invalidates the list then the tree section', async () => {
    await syncFavoriteFromTab(makeTrpc(), { favoriteId: 'fav-1', tabId: 'tab-1' });

    expect(order).toEqual(['invalidate:favoriteQueries.getAll', 'refresh:sidebarTree.favorites']);
    expect(refreshSection).toHaveBeenCalledWith(expect.anything(), 'favorites');
  });

  it('has no error handling at all — a failed sync is silent, as found', async () => {
    // Pinned rather than fixed: the "Update favourite from tab" action reports nothing when
    // the write fails, which is a UX bug and not a migration concern. The rejection reaches
    // the caller, which does not catch it either.
    const trpc = makeTrpc({
      sync: async () => {
        throw new Error('sidecar down');
      }
    });

    await expect(
      syncFavoriteFromTab(trpc, { favoriteId: 'fav-1', tabId: 'tab-1' })
    ).rejects.toThrow('sidecar down');
    expect(toast.error).not.toHaveBeenCalled();
    expect(order).toEqual([]);
  });
});

describe('removeFavorite', () => {
  it('invalidates both caches, in order — the only refresh its three consumers get', async () => {
    await removeFavorite(makeTrpc(), { id: 'fav-1' });

    expect(order).toEqual(['invalidate:favoriteQueries.getAll', 'refresh:sidebarTree.favorites']);
    expect(refreshSection).toHaveBeenCalledWith(expect.anything(), 'favorites');
  });

  it('refetches exactly the tab bodies the sidecar says it unlinked', async () => {
    // The sidecar ran the `UPDATE`, so it reports the rows it touched (2026-08-21) and the
    // renderer stops guessing. Red if this reverts to `invalidateAll()`.
    const trpc = makeTrpc({ remove: async () => ({ tabIds: ['tab-1', 'tab-9'] }) });

    await removeFavorite(trpc, { id: 'fav-1' });

    expect(tabInvalidate.mock.calls).toEqual([['tab-1'], ['tab-9']]);
    expect(tabInvalidateAll).not.toHaveBeenCalled();
  });

  it('refetches NOTHING when the favourite had no linked tabs', async () => {
    // The distinction the fallback has to preserve: an EMPTY list is an answer, and
    // treating it as "the sidecar did not say" would put the whole-cache refetch back on
    // the common path — every favourite deleted from the sidebar reaches this arm.
    const trpc = makeTrpc({ remove: async () => ({ tabIds: [] }) });

    await removeFavorite(trpc, { id: 'fav-1' });

    expect(tabInvalidate).not.toHaveBeenCalled();
    expect(tabInvalidateAll).not.toHaveBeenCalled();
  });

  it('toasts a failed removal, and still rejects', async () => {
    const trpc = makeTrpc({
      remove: async () => {
        throw new Error('sidecar down');
      }
    });

    await expect(removeFavorite(trpc, { id: 'fav-1' })).rejects.toThrow('sidecar down');

    expect(toast.error).toHaveBeenCalledWith(
      'Failed to remove favorite',
      { detail: 'sidecar down' },
      undefined
    );
    // Nothing was invalidated: the favourite is still there.
    expect(order).toEqual([]);
    expect(tabInvalidateAll).not.toHaveBeenCalled();
  });
});

/**
 * The saved-query credential warning. `shared/query/queryRedaction.ts` redacts the operation log and
 * leaves a favourite alone on purpose, because one that comes back holding `[redacted]` is broken
 * rather than safe. It was also silent, so a connection string pasted into a query and forgotten
 * sat on disk with nothing said.
 *
 * The two paths answer the question from different ends, and that is the point of testing both:
 * an add reads the `code` the sidecar handed back, while a sync sends two ids and never sees the
 * text, so the sidecar computes the flag and returns it.
 */
describe('a saved favourite that holds a credential', () => {
  it('warns after an add, reading the code the sidecar saved', async () => {
    const trpc = makeTrpc({
      add: async () =>
        ({
          id: 'fav-1',
          name: 'Pending orders',
          code: "db.createUser({ user: 'svc', pwd: 'hunter2' })"
        }) as never
    });

    await addFavoriteFromTab(trpc, { tabId: 'tab-1', name: 'Pending orders' });

    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(String(toast.warning.mock.calls[0]?.[0])).toContain('saved exactly as you wrote it');
    // The save itself still succeeded, and says so.
    expect(order).toContain('invalidate:favoriteQueries.getAll');
  });

  it('says nothing when the saved code holds no credential', async () => {
    const trpc = makeTrpc({
      add: async () =>
        ({
          id: 'fav-1',
          name: 'Pending orders',
          code: "db.orders.find({ status: 'paid' })"
        }) as never
    });

    await addFavoriteFromTab(trpc, { tabId: 'tab-1', name: 'Pending orders' });

    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('warns after a sync, on the flag the sidecar returns', async () => {
    const trpc = makeTrpc({ sync: async () => ({ containsCredential: true }) });

    await syncFavoriteFromTab(trpc, { favoriteId: 'fav-1', tabId: 'tab-1' });

    expect(toast.warning).toHaveBeenCalledTimes(1);
  });
});

/**
 * Opening a saved query. One with no connection opens the connection picker and no tab; the
 * picker's open never runs the query, with auto-run on or off, while a saved query with a
 * connection still opens ready to auto-run.
 */
describe('openFavorite and openFavoriteOn', () => {
  const query = {
    id: 'fav-q',
    type: 'query',
    name: 'Orders',
    code: 'db.orders.find({})',
    connectionId: 'c1',
    dbName: 'shop'
  } as never;

  function openTrpc(tabs: Record<string, unknown> = {}) {
    return {
      workspace: { get: { query: vi.fn(async () => ({ tabs })) } },
      tab: {
        addQuery: { mutate: vi.fn(async () => ({ id: 'tab-new' })) },
        activate: { mutate: vi.fn(async () => ({})) }
      },
      favoriteQueries: { updateLastUsed: { mutate: vi.fn(async () => ({})) } }
    };
  }

  let tabReplace: MockInstance;
  beforeEach(() => {
    tabReplace = vi.spyOn(tabGetQuery, 'replace').mockImplementation((() => {}) as never);
  });
  afterEach(() => {
    tabReplace.mockRestore();
    unmarkFreshTab('tab-new');
  });

  it('opens the picker for a saved query with no connection, and no tab', async () => {
    const trpc = openTrpc();
    await openFavorite(trpc as never, { ...(query as object), connectionId: undefined } as never);
    expect(openRegistry).toHaveBeenCalledWith('pick-connection', {
      purpose: 'open',
      favoriteId: 'fav-q'
    });
    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    expect(trpc.favoriteQueries.updateLastUsed.mutate).not.toHaveBeenCalled();
  });

  it('reuses an open tab of the saved query, with or without a connection', async () => {
    const trpc = openTrpc({ t1: { id: 't1', favoriteId: 'fav-q' } });
    await openFavorite(trpc as never, { ...(query as object), connectionId: undefined } as never);
    expect(openRegistry).not.toHaveBeenCalled();
    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    expect(trpc.tab.activate.mutate).toHaveBeenCalledWith({ id: 't1' });
  });

  it('opens a saved query with a connection ready to auto-run', async () => {
    const trpc = openTrpc();
    await openFavorite(trpc as never, query);
    expect(trpc.tab.addQuery.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: 'c1', dbName: 'shop', favoriteId: 'fav-q' })
    );
    expect(consumeFreshTab('tab-new')).toBe(true);
  });

  it('the picker opens the query on the pick, never ready to auto-run', async () => {
    const trpc = openTrpc();
    await openFavoriteOn(trpc as never, query, 'c2', 'sales');
    expect(trpc.tab.addQuery.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: 'c2', dbName: 'sales', favoriteId: 'fav-q' })
    );
    expect(consumeFreshTab('tab-new')).toBe(false);
    expect(trpc.favoriteQueries.updateLastUsed.mutate).toHaveBeenCalledWith({ id: 'fav-q' });
  });

  const sqlQuery = {
    id: 'fav-pg',
    type: 'query',
    name: 'Orders SQL',
    code: 'SELECT 1',
    connectionId: 'pg1',
    dbName: 'shop',
    providerId: 'postgresql',
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: 'shop',
      schema: 'sales',
      text: 'SELECT 1',
      parameters: []
    },
    providerView: {
      view: 'raw',
      table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 50 }
    }
  } as never;

  function sqlTrpc() {
    return {
      ...openTrpc(),
      providerTabs: { create: { mutate: vi.fn(async () => ({ id: 'draft-new' })) } }
    };
  }

  it('opens a PostgreSQL favorite as a draft with its request, link and view', async () => {
    const trpc = sqlTrpc();
    await openFavorite(trpc as never, sqlQuery);
    expect(trpc.providerTabs.create.mutate).toHaveBeenCalledWith({
      connectionId: 'pg1',
      format: true,
      request: expect.objectContaining({ database: 'shop', schema: 'sales', text: 'SELECT 1' }),
      title: 'Orders SQL',
      favoriteId: 'fav-pg',
      view: 'raw',
      table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 50 }
    });
    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    expect(trpc.favoriteQueries.updateLastUsed.mutate).toHaveBeenCalledWith({ id: 'fav-pg' });
  });

  it('in a detached window, asks the main window to run the query or the draft, and marks nothing here', async () => {
    // A case above leaves the draft's mark; this one starts with none.
    unmarkFreshTab('draft-new');
    const trpc = sqlTrpc();
    await openFavorite(trpc as never, query, { inMainWindow: true });
    expect(trpc.tab.addQuery.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ autorun: true })
    );
    expect(consumeFreshTab('tab-new')).toBe(false);
    await openFavorite(trpc as never, sqlQuery, { inMainWindow: true });
    expect(trpc.providerTabs.create.mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ autorun: true })
    );
    expect(consumeFreshTab('draft-new')).toBe(false);
    // In the main window the draft is marked here, and the route gets no autorun.
    await openFavorite(trpc as never, sqlQuery);
    expect(trpc.providerTabs.create.mutate).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ autorun: true })
    );
    expect(consumeFreshTab('draft-new')).toBe(true);
  });

  it('opens a favorite an assistant saved, and runs nothing in either window', async () => {
    unmarkFreshTab('tab-new');
    unmarkFreshTab('draft-new');
    for (const inMainWindow of [false, true]) {
      const trpc = sqlTrpc();
      const saved = (favorite: object) => ({ ...favorite, savedBy: 'assistant' }) as never;
      await openFavorite(trpc as never, saved(query), { inMainWindow });
      await openFavorite(trpc as never, saved(sqlQuery), { inMainWindow });
      expect(trpc.tab.addQuery.mutate).toHaveBeenCalledWith(
        expect.not.objectContaining({ autorun: true })
      );
      expect(trpc.providerTabs.create.mutate).toHaveBeenCalledWith(
        expect.not.objectContaining({ autorun: true })
      );
      expect(consumeFreshTab('tab-new')).toBe(false);
      expect(consumeFreshTab('draft-new')).toBe(false);
    }
  });

  it('opens a ClickHouse favorite as a ClickHouse draft with no schema', async () => {
    const trpc = sqlTrpc();
    const clickhouse = {
      ...(sqlQuery as object),
      id: 'fav-ch',
      connectionId: 'ch1',
      providerId: 'clickhouse',
      request: {
        version: 1,
        providerId: 'clickhouse',
        kind: 'sql',
        database: 'events',
        schema: null,
        text: 'SELECT * FROM `events`.`hits` LIMIT 100',
        parameters: []
      }
    } as never;
    await openFavorite(trpc as never, clickhouse);
    expect(trpc.providerTabs.create.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: 'ch1',
        request: expect.objectContaining({
          providerId: 'clickhouse',
          database: 'events',
          schema: null
        }),
        favoriteId: 'fav-ch'
      })
    );
    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
  });

  it('a favorite that holds a write opens as a draft and runs nothing', async () => {
    const run = vi.fn();
    const trpc = {
      ...openTrpc(),
      providerTabs: {
        create: { mutate: vi.fn(async () => ({ id: 'draft-new' })) },
        run: { mutate: run }
      }
    };
    const write = {
      ...(sqlQuery as object),
      request: { ...(sqlQuery as { request: object }).request, text: 'DELETE FROM orders' }
    } as never;
    await openFavorite(trpc as never, write);
    expect(trpc.providerTabs.create.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ request: expect.objectContaining({ text: 'DELETE FROM orders' }) })
    );
    expect(run).not.toHaveBeenCalled();
    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
  });

  it("a favorite's chart opens with its draft", async () => {
    const trpc = sqlTrpc();
    const chart = { chartType: 'bar', xAxisField: 'region', aggregation: 'count' };
    const favorite = {
      ...(sqlQuery as object),
      providerView: { ...(sqlQuery as { providerView: object }).providerView, view: 'chart', chart }
    } as never;
    await openFavorite(trpc as never, favorite);
    expect(trpc.providerTabs.create.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ view: 'chart', chart })
    );
  });

  it("the picker opens a PostgreSQL favorite on the pick's database", async () => {
    const trpc = sqlTrpc();
    await openFavoriteOn(trpc as never, sqlQuery, 'pg2', 'analytics');
    expect(trpc.providerTabs.create.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: 'pg2',
        request: expect.objectContaining({ database: 'analytics' })
      })
    );
  });

  it('opens nothing of a favorite this build cannot read, and says so', async () => {
    const trpc = sqlTrpc();
    await openFavorite(
      trpc as never,
      {
        ...(sqlQuery as object),
        request: undefined,
        unavailable: 'version'
      } as never
    );
    expect(trpc.providerTabs.create.mutate).not.toHaveBeenCalled();
    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    expect(String(toast.error.mock.calls[0]?.[0])).toContain('newer version');
  });

  const redisFavorite = {
    id: 'fav-rd',
    type: 'query',
    name: 'Session lookup',
    code: 'HGETALL session:7',
    connectionId: 'rd1',
    dbName: '3',
    providerId: 'redis',
    request: {
      version: 1,
      providerId: 'redis',
      kind: 'command',
      database: '3',
      text: 'HGETALL session:7'
    }
  } as never;

  function redisTrpc(tabs: Record<string, unknown> = {}) {
    return {
      ...openTrpc(tabs),
      redisTabs: {
        openConsole: { mutate: vi.fn(async () => ({ tab: { id: 'tab-new' } })) },
        execute: { mutate: vi.fn() }
      }
    };
  }

  it('a Redis favorite opens a console with its text and link, and never runs', async () => {
    const trpc = redisTrpc();
    await openFavorite(trpc as never, redisFavorite);
    expect(trpc.redisTabs.openConsole.mutate).toHaveBeenCalledWith({
      connectionId: 'rd1',
      database: 3,
      text: 'HGETALL session:7',
      title: 'Session lookup',
      favoriteId: 'fav-rd'
    });
    expect(trpc.redisTabs.execute.mutate).not.toHaveBeenCalled();
    expect(consumeFreshTab('tab-new')).toBe(false);
    expect(trpc.favoriteQueries.updateLastUsed.mutate).toHaveBeenCalledWith({ id: 'fav-rd' });
  });

  it('a Redis favorite that fails to open names a saved command', async () => {
    const trpc = redisTrpc();
    trpc.redisTabs.openConsole.mutate.mockRejectedValueOnce(
      new Error('The saved command was not found for this connection.')
    );
    const failed = await openFavorite(trpc as never, redisFavorite).catch((err: unknown) => err);
    expect(failed).toBeInstanceOf(Error);
    expect(toast.error.mock.calls.at(-1)).toEqual([
      'Failed to open the saved command',
      { detail: 'The saved command was not found for this connection.' },
      undefined
    ]);
  });

  it('a Redis favorite with an open console shows that console', async () => {
    const trpc = redisTrpc({ t9: { id: 't9', favoriteId: 'fav-rd' } });
    await openFavorite(trpc as never, redisFavorite);
    expect(trpc.redisTabs.openConsole.mutate).not.toHaveBeenCalled();
    expect(trpc.tab.activate.mutate).toHaveBeenCalledWith({ id: 't9' });
  });

  it('the picker opens a Redis favorite on its own connection linked, and on another unlinked', async () => {
    const own = redisTrpc();
    await openFavoriteOn(own as never, redisFavorite, 'rd1', '5');
    expect(own.redisTabs.openConsole.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: 'rd1', database: 5, favoriteId: 'fav-rd' })
    );
    const other = redisTrpc();
    await openFavoriteOn(other as never, redisFavorite, 'rd2', '0');
    const sent = other.redisTabs.openConsole.mutate.mock.calls[0] as unknown as [object];
    expect(sent[0]).toEqual({
      connectionId: 'rd2',
      database: 0,
      text: 'HGETALL session:7',
      title: 'Session lookup'
    });
  });

  it('labels a saved query with no connection by the one it lost', () => {
    expect(noConnectionLabel({ formerConnectionName: 'Prod' })).toBe('No connection (was Prod)');
    expect(noConnectionLabel({})).toBe('No connection');
  });
});
