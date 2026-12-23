import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  type ClickhouseNavigationApi,
  clickhouseNavigationController,
  isClickhouseNavigation
} from '@renderer/features/sidebar/providerTrees/clickhouse/sidebar.clickhouseNavigation';
import { buildClickhouseRoot } from '@renderer/features/sidebar/providerTrees/clickhouse/sidebar.clickhouseRows';
import { createClickhouseTree } from '@renderer/features/sidebar/providerTrees/clickhouse/sidebar.clickhouseTree';
import type { SidebarRow } from '@renderer/features/sidebar/rows/sidebar.rows';
import { hiddenRowId } from '@renderer/features/sidebar/utils/hiddenRowIds';
import type { NavigationHost } from '@renderer/workspace/providers/navigation/providerNavigationHost';
import { SHIPPED_NAVIGATION } from '@renderer/workspace/providers/navigation/providerNavigationRegistry';
import type {
  ClickhouseCatalogItem,
  ClickhouseCatalogRequest
} from '@shared/providers/clickhouse/clickhouseCatalog';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import {
  clickhouseDatabaseLocator,
  clickhouseGroupRowId,
  clickhouseLocatorKey,
  clickhouseResourceRowId,
  clickhouseRevealPath
} from '@shared/providers/clickhouse/clickhouseNavigation';
import {
  DEFAULT_CLICKHOUSE_TREE,
  type PostgresqlTreeOptions,
  type ProviderUiState
} from '@shared/providers/providerUiState';
import { describe, expect, it, vi } from 'vitest';

/**
 * ClickHouse's navigation member, rows and tree. A fake catalog keeps a server truth and a cache
 * per listing, as PostgreSQL's cases do (`sidebar.postgresqlNavigation.client.test.ts`).
 */

const CONNECTION = 'ch1';
const ROOT = `connection:${CONNECTION}`;

const db = (database: string) => clickhouseDatabaseLocator(database);
const objectOf = (
  kind: 'table' | 'view' | 'materialized-view' | 'dictionary',
  database: string,
  name: string
): ClickhouseLocator => ({ version: 1, providerId: 'clickhouse', kind, database, name });

const ENGINES = { table: 'MergeTree', view: 'View', 'materialized-view': 'MaterializedView' };

function item(locator: ClickhouseLocator): ClickhouseCatalogItem {
  return {
    id: clickhouseResourceRowId(CONNECTION, locator),
    locator,
    kind: locator.kind,
    name: locator.kind === 'database' ? locator.database : locator.name,
    parentKey: locator.kind === 'database' ? 'root' : clickhouseLocatorKey(db(locator.database)),
    hasChildren: locator.kind === 'database',
    metadata:
      locator.kind === 'database'
        ? { kind: 'database', engine: 'Atomic', comment: '', system: locator.database === 'system' }
        : {
            kind: locator.kind,
            engine: locator.kind === 'dictionary' ? 'Dictionary' : ENGINES[locator.kind],
            comment: '',
            totalRows: locator.kind === 'table' ? '1200' : null,
            totalBytes: locator.kind === 'table' ? '4096' : null
          }
  };
}

/** The fake sidecar: the server's objects, the cache, and every request. */
function fakeCatalog() {
  const server = new Map<string, ClickhouseCatalogItem[]>();
  const cache = new Map<string, ClickhouseCatalogItem[]>();
  const requests: ClickhouseCatalogRequest[] = [];
  const keyOf = (request: ClickhouseCatalogRequest) =>
    JSON.stringify([
      request.parent ? clickhouseLocatorKey(request.parent) : 'root',
      request.kinds ?? null
    ]);
  const listChildren = vi.fn(async (request: ClickhouseCatalogRequest) => {
    requests.push(request);
    const key = keyOf(request);
    if (request.refresh) {
      const all = (
        server.get(request.parent ? clickhouseLocatorKey(request.parent) : 'root') ?? []
      ).filter((row) => !request.kinds || request.kinds.includes(row.kind as never));
      cache.set(key, all);
      return {
        providerId: 'clickhouse',
        items: all,
        nextToken: null,
        observedAt: 1,
        complete: true,
        coverage: 'complete',
        listedAt: 1
      };
    }
    const rows = cache.get(key);
    return {
      providerId: 'clickhouse',
      items: rows ?? [],
      nextToken: null,
      observedAt: 1,
      complete: true,
      coverage: rows ? 'complete' : 'never',
      listedAt: rows ? 1 : null
    };
  });
  return { server, requests, listChildren };
}

function setup(
  options: { saved?: string[]; tree?: Partial<PostgresqlTreeOptions>; ownDatabase?: string } = {}
) {
  const catalog = fakeCatalog();
  catalog.server.set('root', [item(db('events')), item(db('empty')), item(db('system'))]);
  catalog.server.set(clickhouseLocatorKey(db('events')), [
    item(objectOf('table', 'events', 'hits')),
    item(objectOf('table', 'events', 'visits')),
    item(objectOf('view', 'events', 'daily')),
    item(objectOf('dictionary', 'events', 'countries'))
  ]);
  const state: ProviderUiState = {
    tree: { ...DEFAULT_CLICKHOUSE_TREE, ...options.tree },
    navigation: options.saved ? { version: 1, expanded: options.saved } : null
  };
  const saves: string[][] = [];
  const trpc = {
    providerProfiles: {
      // The profile's view: its own database, which the filter never hides.
      get: {
        query: async () => ({
          availability: 'available',
          providerId: 'clickhouse',
          config: { database: options.ownDatabase ?? 'events' }
        })
      },
      list: {
        query: async () => [
          {
            id: CONNECTION,
            providerId: 'clickhouse',
            name: 'Events',
            color: '#f59e0b',
            sortOrder: 0,
            configRevision: 1,
            availability: 'available'
          }
        ]
      }
    },
    uiState: {
      getProviderState: { query: async () => state },
      setProviderNavigation: {
        mutate: async (input: { expanded: string[] }) => {
          saves.push(input.expanded);
        }
      }
    },
    providerCatalog: { listChildren: { query: catalog.listChildren } }
  };
  const expandedItems = signal<readonly string[]>([]);
  const deps = { trpc, toast: { error: vi.fn(), info: vi.fn() } } as never;
  const c = createTestController(clickhouseNavigationController, {
    deps,
    props: {
      connectionId: CONNECTION,
      expandedItems,
      expandItems: (ids: string[]) => expandedItems.set([...expandedItems.peek(), ...ids])
    }
  });
  const api = c.api as ClickhouseNavigationApi;
  const navigation = {
    members: signal([api]),
    member: (id: string) => (id === CONNECTION ? api : undefined),
    isSuspended: () => false
  } as unknown as NavigationHost;
  const treeExpand = vi.fn((ids: string[]) => expandedItems.set([...expandedItems.peek(), ...ids]));
  const treeDef = defineController((ctx) =>
    createClickhouseTree(ctx, { navigation, searchTerm: signal(''), expandItems: treeExpand })
  );
  const treeController = createTestController(treeDef, { deps, props: undefined as never });
  const tree = treeController.api;
  const expand = (...ids: string[]) => expandedItems.set([...expandedItems.peek(), ...ids]);
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const root = () =>
    buildClickhouseRoot({
      connectionId: CONNECTION,
      name: 'Events',
      color: undefined,
      typeLabel: 'ClickHouse',
      source: {
        listings: api.listings.peek(),
        tree: api.tree.peek(),
        ownDatabase: api.ownDatabase.peek(),
        groupsOf: api.groupsOf,
        loadMore: api.loadMore,
        relationOf: api.relationOf,
        refresh: api.refresh
      },
      searchTerm: ''
    })?.row as SidebarRow;
  const dispose = () => {
    treeController.dispose();
    c.dispose();
  };
  return { api, tree, catalog, expand, settle, root, saves, expandedItems, treeExpand, dispose };
}

const id = (locator: ClickhouseLocator) => clickhouseResourceRowId(CONNECTION, locator);
const group = (database: string, groupId: string) =>
  clickhouseGroupRowId(CONNECTION, db(database), groupId);
const labelOf = (row: SidebarRow) =>
  row.label.kind === 'name' || row.label.kind === 'text'
    ? row.label.text
    : row.label.kind === 'status'
      ? row.label.line.text
      : '';

describe('the ClickHouse member', () => {
  it('is registered as a ClickHouse tree', () => {
    const { api, dispose } = setup();
    expect(isClickhouseNavigation(api)).toBe(true);
    expect(SHIPPED_NAVIGATION.modeOf('clickhouse')).toBe('tree');
    dispose();
  });

  it('a root that opens lists the databases of ClickHouse; the filter hides the system database', async () => {
    const { catalog, expand, settle, root, dispose } = setup();
    expand(ROOT);
    await settle();
    expect(catalog.requests.map((r) => [r.providerId, r.parent, r.refresh, r.showSystem])).toEqual([
      ['clickhouse', null, false, true],
      ['clickhouse', null, true, true],
      ['clickhouse', null, false, true]
    ]);
    expect(root().children?.map(labelOf)).toEqual(['events', 'empty']);
    dispose();
  });

  it('Show the system databases: a filter that hides nothing draws them', async () => {
    const { expand, settle, root, dispose } = setup({ tree: { filteredDatabases: [] } });
    expand(ROOT);
    await settle();
    expect(root().children?.map(labelOf)).toEqual(['events', 'empty', 'system']);
    dispose();
  });

  it('an open database lists each kind on its own and draws its objects in one flat list', async () => {
    const { catalog, expand, settle, root, dispose } = setup();
    expand(ROOT);
    await settle();
    expand(id(db('events')));
    await settle();
    const kinds = catalog.requests
      .filter((r) => r.parent?.database === 'events' && r.refresh)
      .map((r) => r.kinds);
    expect(kinds).toEqual([['table'], ['view'], ['materialized-view'], ['dictionary']]);
    const events = root().children?.[0] as SidebarRow;
    // One kind after another, as a PostgreSQL schema's; no materialized view, so no line for it.
    expect(events.children?.map(labelOf)).toEqual(['hits', 'visits', 'daily', 'countries']);
    expect(events.children?.map((row) => row.icon)).toEqual([
      { kind: 'catalog', catalog: 'table', color: undefined },
      { kind: 'catalog', catalog: 'table', color: undefined },
      { kind: 'catalog', catalog: 'view', color: undefined },
      { kind: 'catalog', catalog: 'dictionary', color: undefined }
    ]);
    // The tooltip names the engine, and the rows and size the server keeps.
    expect(events.children?.[0]?.title).toBe('events.hits · table · MergeTree · 1,200 rows · 4 KB');
    expect(events.children?.[2]?.title).toBe('events.daily · view · View');
    dispose();
  });

  it('a hidden database and a hidden object end their lists in a hidden row, dim, with Show Again', async () => {
    const { api, tree, catalog, expand, settle, dispose } = setup({
      tree: {
        filteredDatabases: ['system', 'INFORMATION_SCHEMA', 'information_schema', 'empty'],
        childFilters: [{ path: ['events'], mode: 'ignore', names: ['visits'] }]
      }
    });
    const showAgain = vi.fn();
    const root = () =>
      buildClickhouseRoot({
        connectionId: CONNECTION,
        name: 'Events',
        color: undefined,
        typeLabel: 'ClickHouse',
        source: {
          listings: api.listings.peek(),
          tree: api.tree.peek(),
          ownDatabase: api.ownDatabase.peek(),
          groupsOf: api.groupsOf,
          loadMore: api.loadMore,
          relationOf: api.relationOf,
          refresh: api.refresh,
          showAgain
        },
        searchTerm: ''
      })?.row as SidebarRow;
    expand(ROOT);
    await settle();
    expand(id(db('events')));
    await settle();
    const rootHidden = hiddenRowId(ROOT);
    // `system` is hidden too, and the hidden row lists it beside `empty`.
    expect(root().children?.map((row) => row.id)).toEqual([id(db('events')), rootHidden]);
    const hiddenDatabases = root().children?.[1] as SidebarRow;
    expect(hiddenDatabases.label).toEqual({ kind: 'hidden', count: 2, noun: 'databases' });
    expect(hiddenDatabases.children?.map(labelOf)).toEqual(['empty', 'system']);
    const events = root().children?.[0] as SidebarRow;
    expect(events.children?.map(labelOf)).toEqual(['hits', 'daily', 'countries', '']);
    const hiddenObjects = events.children?.[3] as SidebarRow;
    expect(hiddenObjects.id).toBe(hiddenRowId(id(db('events'))));
    const visits = hiddenObjects.children?.[0] as SidebarRow;
    expect(visits.dimmed).toBe(true);
    visits.suffix?.show?.run();
    expect(showAgain).toHaveBeenCalledWith(['events'], 'visits');
    // A hidden database lists nothing until the root's hidden row opens.
    expand(id(db('empty')));
    await settle();
    expect(catalog.requests.some((r) => r.parent?.database === 'empty')).toBe(false);
    expand(rootHidden);
    await settle();
    expect(catalog.requests.some((r) => r.parent?.database === 'empty')).toBe(true);
    // The menu's facts: a hidden object, its rule and the listed names.
    expect(
      tree.visibilityOf({
        type: 'clickhouseObject',
        connectionId: CONNECTION,
        configRevision: 1,
        rowId: id(objectOf('table', 'events', 'visits')),
        locator: objectOf('table', 'events', 'visits') as never,
        label: 'visits'
      })
    ).toMatchObject({
      path: ['events'],
      name: 'visits',
      hidden: true,
      listed: ['hits', 'visits', 'daily', 'countries']
    });
    dispose();
  });

  it('a database with no object says so in one line', async () => {
    const { expand, settle, root, dispose } = setup();
    expand(ROOT);
    await settle();
    expand(id(db('empty')));
    await settle();
    const empty = root().children?.[1] as SidebarRow;
    expect(empty.children?.map(labelOf)).toEqual(['No tables or views']);
    dispose();
  });

  it("the saved rows open again, and only this member's rows are saved", async () => {
    const saved = [id(db('events')), group('events', 'tables')];
    const { expand, settle, expandedItems, saves, dispose } = setup({ saved });
    await settle();
    expect(expandedItems.peek()).toEqual(saved);
    expand(ROOT, 'db:other');
    await settle();
    expand(group('events', 'views'));
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 600));
    // The root is the tree's row and `db:other` MongoDB's: neither is saved here.
    expect(saves.at(-1)).toEqual([...saved, group('events', 'views')]);
    dispose();
  });
});

describe("the profile's own database", () => {
  it('a profile whose database is system keeps it in the tree, its listings and Reveal', async () => {
    const { tree, catalog, expand, settle, root, dispose } = setup({ ownDatabase: 'system' });
    catalog.server.set(clickhouseLocatorKey(db('system')), [
      item(objectOf('table', 'system', 'parts'))
    ]);
    expand(ROOT);
    await settle();
    expect(root().children?.map(labelOf)).toEqual(['events', 'empty', 'system']);
    expand(id(db('system')));
    await settle();
    const system = root().children?.[2] as SidebarRow;
    expect(system.children?.map(labelOf)).toEqual(['parts']);
    expect(await tree.revealOf(CONNECTION, objectOf('table', 'system', 'parts'))).toEqual(
      clickhouseRevealPath(CONNECTION, objectOf('table', 'system', 'parts'))
    );
    // Another system database stays hidden.
    expect(await tree.revealOf(CONNECTION, objectOf('table', 'INFORMATION_SCHEMA', 'x'))).toEqual({
      hidden: "The connection's database filter hides the database INFORMATION_SCHEMA."
    });
    dispose();
  });
});

describe('the ClickHouse tree', () => {
  it('a row gives its menu target: the root, a database and an object', async () => {
    const { tree, expand, settle, dispose } = setup();
    await settle();
    expect(tree.targetOf(ROOT)).toMatchObject({
      type: 'clickhouseRoot',
      connectionName: 'Events',
      configRevision: 1
    });
    expand(ROOT);
    await settle();
    expand(id(db('events')));
    await settle();
    expect(tree.targetOf(id(db('events')))).toMatchObject({
      type: 'clickhouseDatabase',
      locator: db('events')
    });
    const hits = objectOf('table', 'events', 'hits');
    const target = tree.targetOf(id(hits));
    expect(target).toMatchObject({ type: 'clickhouseObject', locator: hits, label: 'hits' });
    expect(tree.isLive(target as never)).toBe(true);
    expect(tree.owns(id(hits))).toBe(true);
    expect(tree.owns('db:x')).toBe(false);
    expect(tree.isExpandable(id(db('events')))).toBe(true);
    expect(tree.isExpandable(id(hits))).toBe(false);
    dispose();
  });

  it("a database's Refresh lists each of its groups from the server again", async () => {
    const { tree, catalog, expand, settle, dispose } = setup();
    expand(ROOT);
    await settle();
    expand(id(db('events')));
    await settle();
    const before = catalog.requests.filter((r) => r.refresh).length;
    expect(tree.refresh(id(db('events')))).toBe(true);
    await settle();
    const after = catalog.requests.filter((r) => r.refresh).slice(before);
    expect(after.map((r) => r.kinds)).toEqual([
      ['table'],
      ['view'],
      ['materialized-view'],
      ['dictionary']
    ]);
    dispose();
  });

  it('Reveal opens the root and the database; the filter hides a system database', async () => {
    const { tree, settle, dispose } = setup();
    await settle();
    const hits = objectOf('table', 'events', 'hits');
    expect(await tree.revealOf(CONNECTION, hits)).toEqual(clickhouseRevealPath(CONNECTION, hits));
    expect(clickhouseRevealPath(CONNECTION, hits)).toEqual({
      open: [ROOT, id(db('events'))],
      row: id(hits)
    });
    expect(await tree.revealOf(CONNECTION, objectOf('table', 'system', 'parts'))).toEqual({
      hidden: "The connection's database filter hides the database system."
    });
    dispose();
  });

  it('the hover reads the root and an object from the tree', async () => {
    const { tree, expand, settle, dispose } = setup();
    expand(ROOT);
    await settle();
    expand(id(db('events')));
    await settle();
    expect(tree.previewRowOf(ROOT)).toMatchObject({
      connectionId: CONNECTION,
      connectionName: 'Events'
    });
    expect(tree.previewRowOf(id(objectOf('table', 'events', 'hits')))?.item?.name).toBe('hits');
    dispose();
  });
});

describe('the ClickHouse tree: Hide and Show Again, Refresh All and liveness', () => {
  /** The root, `events` and its groups listed, as a user who opened them sees them. */
  async function opened(options: Parameters<typeof setup>[0] = {}) {
    const t = setup(options);
    t.expand(ROOT);
    await t.settle();
    t.expand(id(db('events')));
    await t.settle();
    return t;
  }
  const where = (path: string[], name: string) => ({
    providerId: 'clickhouse',
    connectionId: CONNECTION,
    path,
    name
  });

  it("a database reads the root's databases, and an object every kind its database lists", async () => {
    const { tree, dispose } = await opened();
    const events = tree.targetOf(id(db('events')));
    const hits = tree.targetOf(id(objectOf('table', 'events', 'hits')));
    if (events?.type !== 'clickhouseDatabase' || hits?.type !== 'clickhouseObject') {
      throw new Error('no targets');
    }
    expect(tree.visibilityOf(events)).toEqual({
      ...where([], 'events'),
      hidden: false,
      everyDatabase: false,
      lastShown: false,
      listed: ['events', 'empty', 'system'],
      // The profile's own database always shows.
      locked: 'The tree always shows the database this connection opens.'
    });
    expect(tree.visibilityOf(hits)).toMatchObject({
      ...where(['events'], 'hits'),
      hidden: false,
      listed: ['hits', 'visits', 'daily', 'countries']
    });
    dispose();
  });

  it('an object in a database the root has not listed reads no names; a pin and another connection read nothing', async () => {
    const t = setup();
    await t.settle();
    const base = { connectionId: CONNECTION, configRevision: 1, rowId: 'x' };
    const hits = {
      version: 1,
      providerId: 'clickhouse',
      kind: 'table',
      database: 'events',
      name: 'hits'
    } as const;
    expect(
      t.tree.visibilityOf({ ...base, type: 'clickhouseObject', locator: hits, label: 'hits' })
    ).toMatchObject({ path: ['events'], listed: [] });
    expect(
      t.tree.visibilityOf({
        ...base,
        type: 'clickhousePin',
        pinId: 'cp:1',
        locator: hits,
        displayName: 'events.hits',
        unavailable: false
      })
    ).toBeUndefined();
    expect(
      t.tree.visibilityOf({
        ...base,
        connectionId: 'other',
        type: 'clickhouseDatabase',
        locator: db('events')
      })
    ).toBeUndefined();
    t.dispose();
  });

  it('Refresh All lists the root again from the server; a connection with no member answers false', async () => {
    const { tree, catalog, settle, dispose } = await opened();
    const before = catalog.requests.length;
    await expect(tree.refreshAll(CONNECTION)).resolves.toBe(true);
    await settle();
    const refreshed = catalog.requests.slice(before).filter((request) => request.refresh);
    expect(
      refreshed.some((request) => request.parent === undefined || request.parent === null)
    ).toBe(true);
    await expect(tree.refreshAll('other')).resolves.toBe(false);
    dispose();
  });

  it('an object refreshes the listing that holds it; a row nothing holds refreshes nothing', async () => {
    const { tree, catalog, settle, treeExpand, dispose } = await opened();
    const before = catalog.requests.length;
    expect(tree.refresh(id(objectOf('view', 'events', 'daily')))).toBe(true);
    await settle();
    expect(
      catalog.requests
        .slice(before)
        .filter((request) => request.refresh)
        .map((r) => r.kinds)
    ).toEqual([['view']]);
    expect(tree.refresh(id(objectOf('table', 'events', 'gone')))).toBe(false);
    expect(treeExpand).not.toHaveBeenCalled();
    dispose();
  });

  it('a closed database opens on Refresh; a status row refreshes its listing', async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    expect(t.tree.refresh(id(db('empty')))).toBe(true);
    expect(t.treeExpand).toHaveBeenCalledWith([id(db('empty'))]);
    await t.settle();
    const before = t.catalog.requests.length;
    expect(t.tree.refresh(`status:${ROOT}`)).toBe(true);
    await t.settle();
    expect(t.catalog.requests.slice(before).filter((r) => r.refresh)).toHaveLength(1);
    t.dispose();
  });

  it('a root and a pin live by the revision; a status target while its listing is there', async () => {
    const { tree, dispose } = await opened();
    const root = tree.targetOf(ROOT);
    if (!root) throw new Error('no root');
    const pin = {
      type: 'clickhousePin',
      connectionId: CONNECTION,
      configRevision: 1,
      pinId: 'cp:1',
      locator: objectOf('table', 'events', 'hits'),
      displayName: 'events.hits',
      unavailable: false
    } as const;
    const status = {
      type: 'catalogStatus',
      connectionId: CONNECTION,
      configRevision: 1,
      rowId: `status:${ROOT}`,
      listId: ROOT,
      action: 'retry'
    } as const;
    expect([root, pin, status].map((target) => tree.isLive(target as never))).toEqual([
      true,
      true,
      true
    ]);
    expect(tree.isLive({ ...status, listId: id(db('empty')) } as never)).toBe(false);
    expect(tree.isLive({ ...pin, configRevision: 9 } as never)).toBe(false);
    dispose();
  });

  it('Load more goes to the member that lists the row', async () => {
    const { tree, api, dispose } = await opened();
    const loadMore = vi.spyOn(api, 'loadMore');
    tree.loadMore(ROOT);
    tree.loadMore('pr:nowhere');
    expect(loadMore.mock.calls).toEqual([[ROOT]]);
    dispose();
  });
});
