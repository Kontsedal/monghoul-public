import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  isSqliteNavigation,
  type SqliteNavigationApi,
  sqliteNavigationController
} from '@renderer/features/sidebar/providerTrees/sqlite/sidebar.sqliteNavigation';
import {
  buildSqliteRoot,
  sqliteTitleOf
} from '@renderer/features/sidebar/providerTrees/sqlite/sidebar.sqliteRows';
import { createSqliteTree } from '@renderer/features/sidebar/providerTrees/sqlite/sidebar.sqliteTree';
import type { SidebarRow } from '@renderer/features/sidebar/rows/sidebar.rows';
import type { NavigationHost } from '@renderer/workspace/providers/navigation/providerNavigationHost';
import { SHIPPED_NAVIGATION } from '@renderer/workspace/providers/navigation/providerNavigationRegistry';
import type {
  SqliteCatalogItem,
  SqliteCatalogPage,
  SqliteItemMetadata
} from '@shared/providers/sqlite/sqliteCatalog';
import type { SqliteLocator, SqliteObjectKind } from '@shared/providers/sqlite/sqliteLocator';
import { sqliteResourceRowId, sqliteRevealPath } from '@shared/providers/sqlite/sqliteNavigation';
import { describe, expect, it, vi } from 'vitest';

/**
 * SQLite's navigation member, rows and tree. A fake catalog keeps the file's objects and the
 * sidecar's cache, as ClickHouse's cases do (`sidebar.clickhouseNavigation.client.test.ts`).
 */

const CONNECTION = 'sq1';
const ROOT = `connection:${CONNECTION}`;

const locatorOf = (kind: SqliteObjectKind, name: string): SqliteLocator => ({
  version: 1,
  providerId: 'sqlite',
  kind,
  name
});

function item(kind: SqliteObjectKind, name: string, metadata: SqliteItemMetadata) {
  const locator = locatorOf(kind, name);
  return {
    id: sqliteResourceRowId(CONNECTION, locator),
    locator,
    kind,
    name,
    parentKey: 'root',
    hasChildren: false,
    metadata
  } satisfies SqliteCatalogItem;
}

/** The file's objects in the cache's order: the name's bytes, then the kind. */
const FILE: SqliteCatalogItem[] = [
  item('table', 'customers', {
    kind: 'table',
    tableType: 'table',
    columnCount: 3,
    withoutRowid: false,
    strict: true
  }),
  item('index', 'customers_email', { kind: 'index', table: 'customers' }),
  item('trigger', 'orders_audit', { kind: 'trigger', table: 'orders' }),
  item('table', 'notes_fts', {
    kind: 'table',
    tableType: 'virtual',
    columnCount: 2,
    withoutRowid: false,
    strict: false
  }),
  item('table', 'orders', {
    kind: 'table',
    tableType: 'table',
    columnCount: 1,
    withoutRowid: true,
    strict: false
  }),
  item('view', 'recent', { kind: 'view', columnCount: 2 })
];

/** The fake sidecar: the file, the cache, and every request. */
function fakeCatalog() {
  let cached: SqliteCatalogItem[] | null = null;
  const requests: { refresh: boolean }[] = [];
  const page = (items: SqliteCatalogItem[], coverage: SqliteCatalogPage['coverage']) => ({
    providerId: 'sqlite' as const,
    items,
    observedAt: 1,
    complete: coverage === 'complete',
    coverage,
    listedAt: coverage === 'never' ? null : 1
  });
  const sqliteListChildren = vi.fn(async (input: { connectionId: string; refresh: boolean }) => {
    requests.push({ refresh: input.refresh });
    // The sidecar lists the file when its cache has no complete listing, or on a refresh.
    if (input.refresh || cached === null) cached = [...FILE];
    return page(cached, 'complete');
  });
  return { requests, sqliteListChildren };
}

function setup(saved?: string[]) {
  const catalog = fakeCatalog();
  // The `orders` table's columns: a key, a foreign key, a NOT NULL and a generated column.
  const describe = vi.fn(async () => ({
    providerId: 'sqlite',
    locator: locatorOf('table', 'orders'),
    kind: 'table',
    observedAt: 1,
    sql: 'CREATE TABLE orders (...)',
    table: 'orders',
    columns: [
      {
        name: 'id',
        type: 'INTEGER',
        position: 0,
        notNull: false,
        defaultExpression: null,
        primaryKeyPosition: 1,
        storage: 'normal'
      },
      {
        name: 'customer_id',
        type: 'INTEGER',
        position: 1,
        notNull: true,
        defaultExpression: null,
        primaryKeyPosition: 0,
        storage: 'normal'
      },
      {
        name: 'cents',
        type: 'INTEGER',
        position: 2,
        notNull: false,
        defaultExpression: null,
        primaryKeyPosition: 0,
        storage: 'generated-stored'
      }
    ],
    tableFacts: {
      tableType: 'table',
      withoutRowid: false,
      strict: false,
      primaryKey: ['id'],
      indexes: [
        {
          name: 'orders_by_customer',
          unique: false,
          origin: 'create',
          partial: false,
          columns: [{ name: 'customer_id', descending: false, collation: 'BINARY' }]
        }
      ],
      foreignKeys: [
        {
          id: 0,
          table: 'customers',
          from: ['customer_id'],
          to: ['id'],
          onUpdate: 'NO ACTION',
          onDelete: 'NO ACTION'
        }
      ],
      triggers: []
    }
  }));
  const saves: string[][] = [];
  const trpc = {
    providerProfiles: {
      list: {
        query: async () => [
          {
            id: CONNECTION,
            providerId: 'sqlite',
            name: 'Inventory',
            color: '#0ea5e9',
            sortOrder: 0,
            configRevision: 1,
            availability: 'available'
          }
        ]
      }
    },
    uiState: {
      getProviderState: {
        query: async () => ({
          tree: null,
          navigation: saved ? { version: 1, expanded: saved } : null
        })
      },
      setProviderNavigation: {
        mutate: async (input: { expanded: string[] }) => {
          saves.push(input.expanded);
        }
      }
    },
    providerCatalog: {
      sqliteListChildren: { query: catalog.sqliteListChildren },
      sqliteDescribe: { query: describe }
    }
  };
  const expandedItems = signal<readonly string[]>([]);
  const deps = { trpc, toast: { error: vi.fn(), info: vi.fn() } } as never;
  const c = createTestController(sqliteNavigationController, {
    deps,
    props: {
      connectionId: CONNECTION,
      expandedItems,
      expandItems: (ids: string[]) => expandedItems.set([...expandedItems.peek(), ...ids])
    }
  });
  const api = c.api as SqliteNavigationApi;
  const navigation = {
    members: signal([api]),
    member: (id: string) => (id === CONNECTION ? api : undefined),
    isSuspended: () => false
  } as unknown as NavigationHost;
  const treeExpand = vi.fn((ids: string[]) => expandedItems.set([...expandedItems.peek(), ...ids]));
  const treeDef = defineController((ctx) =>
    createSqliteTree(ctx, { navigation, searchTerm: signal(''), expandItems: treeExpand })
  );
  const treeController = createTestController(treeDef, { deps, props: undefined as never });
  const tree = treeController.api;
  const expand = (...ids: string[]) => expandedItems.set([...expandedItems.peek(), ...ids]);
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const root = () =>
    buildSqliteRoot({
      connectionId: CONNECTION,
      name: 'Inventory',
      color: undefined,
      typeLabel: 'SQLite',
      source: {
        listings: api.listings.peek(),
        relationOf: api.relationOf,
        refresh: () => api.refresh()
      },
      searchTerm: ''
    })?.row as SidebarRow;
  const dispose = () => {
    treeController.dispose();
    c.dispose();
  };
  return { api, tree, catalog, deps, expand, settle, root, saves, treeExpand, dispose };
}

const labels = (rows: readonly SidebarRow[] | undefined) =>
  (rows ?? []).map((row) =>
    row.label.kind === 'name' || row.label.kind === 'text'
      ? row.label.text
      : row.label.kind === 'status'
        ? row.label.line.text
        : ''
  );

describe('SQLite navigation', () => {
  it('ships as a tree member', () => {
    expect(SHIPPED_NAVIGATION.modeOf('sqlite')).toBe('tree');
  });

  it('lists nothing while the root is closed, and one listing when it opens', async () => {
    const t = setup();
    await t.settle();
    expect(t.catalog.requests).toEqual([]);
    t.expand(ROOT);
    await t.settle();
    expect(t.catalog.requests).toEqual([{ refresh: false }]);
    expect(isSqliteNavigation(t.api)).toBe(true);
    t.dispose();
  });

  it('lists the tables and views at the root, each with its kind icon; indexes and triggers are under their table', async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    const children = t.root().children ?? [];
    // The user's report of 2026-10-31: the root listed every index. A table's indexes and
    // triggers are under it, as PostgreSQL's are.
    expect(labels(children)).toEqual(['customers', 'notes_fts', 'orders', 'recent']);
    expect(children.map((row) => (row.icon as { catalog?: string } | undefined)?.catalog)).toEqual([
      'table',
      'table',
      'table',
      'view'
    ]);
    // A table or a view opens from its chevron.
    expect(children.map((row) => row.expandable === true)).toEqual([true, true, true, true]);
    t.dispose();
  });

  it("an object's tooltip names what it is and its facts", () => {
    expect(FILE.map(sqliteTitleOf)).toEqual([
      'customers · table · 3 columns · STRICT',
      'customers_email · index on customers',
      'orders_audit · trigger on orders',
      'notes_fts · virtual table · 2 columns',
      'orders · table · 1 column · WITHOUT ROWID',
      'recent · view · 2 columns'
    ]);
  });

  it('Refresh from an object row lists the file again, then reads the cache', async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    const row = sqliteResourceRowId(CONNECTION, locatorOf('table', 'orders'));
    expect(t.tree.owns(row)).toBe(true);
    expect(t.tree.refresh(row)).toBe(true);
    await t.settle();
    // The shared listing member reads the cache again after each listing of the file.
    expect(t.catalog.requests).toEqual([{ refresh: false }, { refresh: true }, { refresh: false }]);
    t.dispose();
  });

  it('Refresh on a root that never opened opens it, and lists the file', async () => {
    const t = setup();
    const navigation = {
      members: signal([]),
      member: () => undefined,
      isSuspended: () => false
    } as unknown as NavigationHost;
    const expandItems = vi.fn();
    const def = defineController((ctx) =>
      createSqliteTree(ctx, { navigation, searchTerm: signal(''), expandItems })
    );
    const c = createTestController(def, { deps: t.deps, props: undefined as never });
    await t.settle();
    expect(c.api.refresh(ROOT)).toBe(true);
    expect(expandItems).toHaveBeenCalledWith([ROOT]);
    expect(c.api.refresh('connection:other')).toBe(false);
    c.dispose();
    t.dispose();
    // The member the open builds lists the file after the cached read; the next one does not.
    const opened = setup();
    opened.expand(ROOT);
    await opened.settle();
    expect(opened.catalog.requests).toEqual([
      { refresh: false },
      { refresh: true },
      { refresh: false }
    ]);
    opened.dispose();
    const next = setup();
    next.expand(ROOT);
    await next.settle();
    expect(next.catalog.requests).toEqual([{ refresh: false }]);
    next.dispose();
  });

  it("a hover card's row: the root with its revision, a listed table, and nothing for a child row", async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    expect(t.tree.previewRowOf(ROOT)).toMatchObject({
      connectionId: CONNECTION,
      connectionName: 'Inventory',
      configRevision: 1
    });
    expect(t.tree.previewRowOf(ROOT)?.item).toBeUndefined();
    const orders = sqliteResourceRowId(CONNECTION, locatorOf('table', 'orders'));
    expect(t.tree.previewRowOf(orders)?.item?.name).toBe('orders');
    // A column, an index group or an unknown row has no card.
    expect(t.tree.previewRowOf(`${orders}|indexes`)).toBeUndefined();
    expect(t.tree.previewRowOf('pr:unknown')).toBeUndefined();
    expect(t.tree.previewRowOf('connection:other')).toBeUndefined();
    t.dispose();
  });

  it('marks a virtual table’s menu target, and no other', async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    const target = (name: string) =>
      t.tree.targetOf(sqliteResourceRowId(CONNECTION, locatorOf('table', name)));
    expect(target('notes_fts')).toMatchObject({ type: 'sqliteObject', virtualTable: true });
    expect(target('orders')).not.toHaveProperty('virtualTable');
    t.dispose();
  });

  it('Reveal opens the root and focuses the object', async () => {
    const t = setup();
    await t.settle();
    const locator = locatorOf('view', 'recent');
    expect(await t.tree.revealOf(CONNECTION, locator)).toEqual(
      sqliteRevealPath(CONNECTION, locator)
    );
    expect(sqliteRevealPath(CONNECTION, locator).open).toEqual([ROOT]);
    t.dispose();
  });

  it('an open table shows its columns with their marks, then its indexes', async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    const orders = sqliteResourceRowId(CONNECTION, locatorOf('table', 'orders'));
    t.expand(orders);
    await t.settle();
    const row = (t.root().children ?? []).find((child) => child.id === orders);
    const details = (row?.children ?? []).map((child) =>
      child.label.kind === 'column'
        ? `${child.label.text}: ${child.label.detail}`
        : labels([child])[0]
    );
    expect(details).toEqual([
      'id: INTEGER · PK',
      'customer_id: INTEGER · FK · not null',
      'cents: INTEGER · generated',
      'indexes'
    ]);
    t.dispose();
  });
});

describe('the SQLite tree: targets, liveness, Refresh All and Reveal', () => {
  const rowOf = (kind: SqliteObjectKind, name: string) =>
    sqliteResourceRowId(CONNECTION, locatorOf(kind, name));

  it("the root's target, and a status row's target only while its listing is there", async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    expect(t.tree.targetOf(ROOT)).toEqual({
      type: 'sqliteRoot',
      connectionId: CONNECTION,
      configRevision: 1,
      connectionName: 'Inventory',
      rowId: ROOT
    });
    // A complete listing offers no action on its status row.
    expect(t.tree.targetOf(`status:${ROOT}`)).toBeNull();
    expect(t.tree.targetOf(`status:${rowOf('table', 'gone')}`)).toBeNull();
    expect(t.tree.targetOf(rowOf('table', 'gone'))).toBeNull();
    t.dispose();
  });

  it('a target lives while its revision holds and the listing still has its object', async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    const root = t.tree.targetOf(ROOT);
    const orders = t.tree.targetOf(rowOf('table', 'orders'));
    if (!root || !orders) throw new Error('no targets');
    const pin = {
      type: 'sqlitePin',
      connectionId: CONNECTION,
      configRevision: 1,
      pinId: 'sp:1',
      locator: locatorOf('table', 'orders'),
      displayName: 'orders',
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
    expect([root, orders, pin, status].map((target) => t.tree.isLive(target as never))).toEqual([
      true,
      true,
      true,
      true
    ]);
    expect(t.tree.isLive({ ...orders, configRevision: 2 } as never)).toBe(false);
    expect(t.tree.isLive({ ...orders, rowId: rowOf('table', 'gone') } as never)).toBe(false);
    expect(t.tree.isLive({ ...status, listId: rowOf('table', 'orders') } as never)).toBe(false);
    expect(t.tree.isLive({ ...root, connectionId: 'other' } as never)).toBe(false);
    t.dispose();
  });

  it('Refresh All lists the file again; a connection with no member answers false', async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    const before = t.catalog.requests.length;
    await expect(t.tree.refreshAll(CONNECTION, true)).resolves.toBe(true);
    await t.settle();
    expect(t.catalog.requests.slice(before)).toEqual([{ refresh: true }, { refresh: false }]);
    await expect(t.tree.refreshAll('other')).resolves.toBe(false);
    t.dispose();
  });

  it('Refresh of an object row in an open root lists the file and opens nothing more', async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    const before = t.catalog.requests.length;
    expect(t.tree.refresh(`status:${rowOf('table', 'orders')}`)).toBe(true);
    await t.settle();
    expect(t.catalog.requests.slice(before)).toEqual([{ refresh: true }, { refresh: false }]);
    expect(t.treeExpand).not.toHaveBeenCalled();
    expect(t.tree.refresh(rowOf('table', 'gone'))).toBe(false);
    t.dispose();
  });

  it('Reveal of an index or a trigger opens its table and its group; one the listing lacks reveals as an object', async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    const customers = rowOf('table', 'customers');
    expect(await t.tree.revealOf(CONNECTION, locatorOf('index', 'customers_email'))).toEqual({
      open: [ROOT, customers, `${customers}|indexes`],
      row: `${customers}|indexes|customers_email`
    });
    const orders = rowOf('table', 'orders');
    expect(await t.tree.revealOf(CONNECTION, locatorOf('trigger', 'orders_audit'))).toEqual({
      open: [ROOT, orders, `${orders}|triggers`],
      row: `${orders}|triggers|orders_audit`
    });
    const unknown = locatorOf('index', 'not_listed');
    expect(await t.tree.revealOf(CONNECTION, unknown)).toEqual(
      sqliteRevealPath(CONNECTION, unknown)
    );
    expect(await t.tree.revealOf('other', unknown)).toEqual({
      hidden: 'The connection is gone.'
    });
    t.dispose();
  });
});
