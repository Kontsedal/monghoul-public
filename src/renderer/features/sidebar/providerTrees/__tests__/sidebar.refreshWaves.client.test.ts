import { defineQuery } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { clickhouseRefreshWave } from '@renderer/features/sidebar/providerTrees/clickhouse/sidebar.clickhouseNavigation';
import { postgresqlRefreshWave } from '@renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlNavigation';
import {
  createSqlListingMember,
  MAX_REFRESH_WAVES,
  refreshInWaves,
  type SqlListingApi
} from '@renderer/features/sidebar/providerTrees/sidebar.sqlListing';
import { describe, expect, it, vi } from 'vitest';

/**
 * Refresh All's top-level-first order (2.1.0): the engines' own wave functions, run through
 * `refreshInWaves` over open listings of every level, list the connection first, then its
 * databases, then schemas and groups, each level after the one above it ends.
 */

/** Open listings of each level; each records its start and ends on the next microtask. */
function listings(rows: Array<[string, string | undefined]>, order: string[]) {
  return new Map(
    rows.map(([rowId]) => [
      rowId,
      {
        refresh: async () => {
          order.push(rowId);
          await Promise.resolve();
        }
      }
    ])
  );
}

describe('PostgreSQL waves', () => {
  it('the connection, then databases, then schemas, then groups', async () => {
    const rows: Array<[string, string | undefined]> = [
      ['nav:pg1:shop:sales:tables', undefined],
      ['pr:pg1:shop', 'database'],
      ['connection:pg1', undefined],
      ['pr:pg1:shop:sales', 'schema']
    ];
    const kinds = new Map(rows);
    const order: string[] = [];
    await refreshInWaves(
      () => listings(rows, order),
      (rowId) => postgresqlRefreshWave(rowId, kinds.get(rowId))
    );
    expect(order).toEqual([
      'connection:pg1',
      'pr:pg1:shop',
      'pr:pg1:shop:sales',
      'nav:pg1:shop:sales:tables'
    ]);
  });
});

describe('a wave over real listings (2.2.0)', () => {
  it("the next level starts after the level above shows the server's rows, not the old cache", async () => {
    const order: string[] = [];
    let holdRoot = false;
    let releaseRoot: () => void = () => {};
    const cachedQuery = defineQuery({
      id: 'test.refreshWaves.cache',
      key: (request: { id: string }, pages: number) => [request.id, pages],
      fetcher: async (_ctx: unknown, request: { id: string }) => {
        if (request.id === 'root' && holdRoot) {
          order.push('root:cache-read');
          await new Promise<void>((resolve) => {
            releaseRoot = resolve;
          });
        }
        return { items: [], hasMore: false, coverage: 'complete' as const, listedAt: 1 };
      }
    });
    const refreshPage = vi.fn(async (_trpc: unknown, request: { id: string }) => {
      order.push(`${request.id}:page`);
      return { items: [], nextToken: null };
    });
    const member = createSqlListingMember({ query: cachedQuery, refreshPage } as never);
    const listing = (id: string) =>
      createTestController(member, {
        deps: { trpc: {} } as never,
        props: { rowId: id, request: { id } } as never
      });
    const root = listing('root');
    const database = listing('db');
    await vi.waitFor(() => expect(root.api.view.peek().listing).toBeDefined());
    await vi.waitFor(() => expect(database.api.view.peek().listing).toBeDefined());
    holdRoot = true;
    const run = refreshInWaves(
      () =>
        new Map([
          ['root', root.api],
          ['db', database.api]
        ]),
      (rowId) => (rowId === 'root' ? 0 : 1),
      true
    );
    await vi.waitFor(() => expect(order).toContain('root:cache-read'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The root's rows still read the cache: the databases wait for them.
    expect(order).toEqual(['root:page', 'root:cache-read']);
    releaseRoot();
    await run;
    expect(order).toEqual(['root:page', 'root:cache-read', 'db:page']);
    root.dispose();
    database.dispose();
  });
});

/**
 * A PostgreSQL tree whose open rows the test changes while a run goes. `when(rowId, step)` runs
 * `step` as that row's refresh starts, which is where a user opens or closes a row mid-run. Each
 * row keeps one api, as the listing collection does.
 */
function changingTree(initial: string[]) {
  const kinds = new Map<string, string | undefined>([
    ['pr:pg1:shop', 'database'],
    ['pr:pg1:crm', 'database'],
    ['pr:pg1:shop:sales', 'schema']
  ]);
  const open = new Set(initial);
  const order: string[] = [];
  const steps = new Map<string, () => void>();
  const apis = new Map<string, { refresh: () => Promise<void> }>();
  const apiOf = (rowId: string) => {
    let api = apis.get(rowId);
    if (!api) {
      api = {
        refresh: async () => {
          order.push(rowId);
          steps.get(rowId)?.();
          await Promise.resolve();
        }
      };
      apis.set(rowId, api);
    }
    return api;
  };
  return {
    open,
    order,
    when: (rowId: string, step: () => void) => steps.set(rowId, step),
    run: () =>
      refreshInWaves(
        () => new Map([...open].map((rowId) => [rowId, apiOf(rowId)])),
        (rowId) => postgresqlRefreshWave(rowId, kinds.get(rowId))
      )
  };
}

const CONNECTION = 'connection:pg1';
const SHOP = 'pr:pg1:shop';
const CRM = 'pr:pg1:crm';
const SALES_TABLES = 'nav:pg1:shop:sales:tables';

describe('Refresh All while the user opens and closes rows (2.2.0)', () => {
  it('lists a row opened under a level already refreshed, after its wave passed', async () => {
    const tree = changingTree([CONNECTION, SHOP, SALES_TABLES]);
    // The connection's level listed in wave 0; the user opens crm while the groups list.
    tree.when(SALES_TABLES, () => tree.open.add(CRM));

    await tree.run();

    expect(tree.order).toEqual([CONNECTION, SHOP, SALES_TABLES, CRM]);
  });

  it('lists a row opened during its own wave before the waves below it', async () => {
    const tree = changingTree([CONNECTION, SHOP, SALES_TABLES]);
    tree.when(SHOP, () => tree.open.add(CRM));

    await tree.run();

    expect(tree.order).toEqual([CONNECTION, SHOP, CRM, SALES_TABLES]);
  });

  it('lists a row opened under a level not yet refreshed in its own wave, as before', async () => {
    const tree = changingTree([CONNECTION, SHOP, SALES_TABLES]);
    tree.when(CONNECTION, () => tree.open.add(CRM));

    await tree.run();

    expect(tree.order).toEqual([CONNECTION, SHOP, CRM, SALES_TABLES]);
  });

  it('lists a row whose wave no row open at the start had', async () => {
    const tree = changingTree([CONNECTION]);
    tree.when(CONNECTION, () => tree.open.add(SHOP));

    await tree.run();

    expect(tree.order).toEqual([CONNECTION, SHOP]);
  });

  it('skips a row closed before its wave, and ends when a row closes in its own wave', async () => {
    const tree = changingTree([CONNECTION, SHOP, CRM, SALES_TABLES]);
    tree.when(CONNECTION, () => tree.open.delete(CRM));
    tree.when(SHOP, () => tree.open.delete(SHOP));

    await tree.run();

    expect(tree.order).toEqual([CONNECTION, SHOP, SALES_TABLES]);
  });

  it('ends after MAX_REFRESH_WAVES waves when a new row opens at every wave', async () => {
    let next = 0;
    const refresh = vi.fn(async () => {});

    await refreshInWaves(
      () => new Map([[`nav:pg1:row${next++}`, { refresh }]]),
      () => 0
    );

    expect(refresh).toHaveBeenCalledTimes(MAX_REFRESH_WAVES);
  });

  /**
   * The case a user meets: a database row listed in an earlier session has a complete listing in
   * the cache, so opening it reads the cache and lists nothing from the server. Only the run can
   * list it. A row the cache never held lists the server when it opens, by itself.
   */
  it('a row opened mid-run whose cache is complete lists the server only through the run', async () => {
    const coverage = new Map<string, 'complete' | 'never'>([
      ['root', 'complete'],
      ['db', 'complete'],
      ['new-db', 'never']
    ]);
    const cachedQuery = defineQuery({
      id: 'test.refreshWaves.opened',
      key: (request: { id: string }, pages: number) => [request.id, pages],
      fetcher: async (_ctx: unknown, request: { id: string }) => ({
        items: [],
        hasMore: false,
        coverage: coverage.get(request.id) ?? 'complete',
        listedAt: 1
      })
    });
    let releaseRoot: () => void = () => {};
    const refreshPage = vi.fn(async (_trpc: unknown, request: { id: string }) => {
      if (request.id === 'root') {
        await new Promise<void>((resolve) => {
          releaseRoot = resolve;
        });
      }
      return { items: [], nextToken: null };
    });
    const member = createSqlListingMember({ query: cachedQuery, refreshPage } as never);
    const listing = (id: string) =>
      createTestController(member, {
        deps: { trpc: {} } as never,
        props: { rowId: id, request: { id } } as never
      });
    const pagesOf = (id: string) =>
      refreshPage.mock.calls.filter(([, request]) => request.id === id).length;
    const root = listing('root');
    await vi.waitFor(() => expect(root.api.view.peek().listing).toBeDefined());
    const open = new Map<string, Pick<SqlListingApi<unknown>, 'refresh'>>([['root', root.api]]);
    const run = refreshInWaves(
      () => open,
      (rowId) => (rowId === 'root' ? 0 : 1),
      true
    );
    await vi.waitFor(() => expect(pagesOf('root')).toBe(1));
    // The user opens a database while the connection's level lists. `new-db` stays out of the run:
    // it shows what an open does by itself when the cache never held the listing.
    const database = listing('db');
    const newDatabase = listing('new-db');
    open.set('db', database.api);
    await vi.waitFor(() => expect(database.api.view.peek().listing).toBeDefined());
    await vi.waitFor(() => expect(pagesOf('new-db')).toBe(1));
    expect(pagesOf('db')).toBe(0);
    releaseRoot();
    await run;

    expect(pagesOf('db')).toBe(1);
    root.dispose();
    database.dispose();
    newDatabase.dispose();
  });
});

describe('ClickHouse waves', () => {
  it('the connection, then databases, then groups', async () => {
    const rows: Array<[string, string | undefined]> = [
      ['nav:ch1:events:tables', undefined],
      ['connection:ch1', undefined],
      ['pr:ch1:events', 'database']
    ];
    const kinds = new Map(rows);
    const order: string[] = [];
    await refreshInWaves(
      () => listings(rows, order),
      (rowId) => clickhouseRefreshWave(rowId, kinds.get(rowId))
    );
    expect(order).toEqual(['connection:ch1', 'pr:ch1:events', 'nav:ch1:events:tables']);
  });
});
