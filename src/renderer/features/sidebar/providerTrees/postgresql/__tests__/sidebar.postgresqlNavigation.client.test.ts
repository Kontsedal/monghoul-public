import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  isPostgresqlNavigation,
  type PostgresqlNavigationApi,
  postgresqlNavigationController
} from '@renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlNavigation';
import { buildPostgresqlRoot } from '@renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlRows';
import { listingStatus } from '@renderer/features/sidebar/providerTrees/sidebar.sqlRows';
import type { SidebarRow } from '@renderer/features/sidebar/rows/sidebar.rows';
import { hiddenRowId } from '@renderer/features/sidebar/utils/hiddenRowIds';
import { createNavigationHost } from '@renderer/workspace/providers/navigation/providerNavigationHost';
import { createNavigationRegistry } from '@renderer/workspace/providers/navigation/providerNavigationRegistry';
import type {
  PostgresqlCatalogItem,
  PostgresqlCatalogRequest
} from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import {
  postgresqlLocatorKey,
  postgresqlResourceRowId
} from '@shared/providers/postgresql/postgresqlNavigation';
import {
  DEFAULT_POSTGRESQL_TREE,
  type PostgresqlTreeOptions,
  type ProviderUiState
} from '@shared/providers/providerUiState';
import { describe, expect, it, vi } from 'vitest';

/**
 * PostgreSQL's navigation member and its rows. A fake catalog keeps a server truth and a cache per
 * listing, so a case sees which reads reach the server, which read the cache, and what each
 * listing shows.
 */

const CONNECTION = 'pg1';
const ROOT = `connection:${CONNECTION}`;

const db = (database: string): PostgresqlLocator => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'database',
  database
});
const schemaOf = (database: string, schema: string): PostgresqlLocator => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'schema',
  database,
  schema
});
const objectOf = (
  kind: 'table' | 'view' | 'sequence',
  schema: string,
  name: string,
  database = 'shop'
): PostgresqlLocator => ({
  version: 1,
  providerId: 'postgresql',
  kind,
  database,
  schema,
  name
});

function item(locator: PostgresqlLocator): PostgresqlCatalogItem {
  const name =
    locator.kind === 'database'
      ? locator.database
      : locator.kind === 'schema'
        ? locator.schema
        : locator.name;
  const parent =
    locator.kind === 'database'
      ? 'root'
      : locator.kind === 'schema'
        ? postgresqlLocatorKey(db(locator.database))
        : postgresqlLocatorKey(schemaOf(locator.database, locator.schema));
  return {
    id: postgresqlResourceRowId(CONNECTION, locator),
    locator,
    kind: locator.kind,
    name,
    parentKey: parent,
    hasChildren: locator.kind === 'database' || locator.kind === 'schema',
    metadata:
      locator.kind === 'database'
        ? { kind: 'database' }
        : locator.kind === 'schema'
          ? { kind: 'schema', system: false }
          : { kind: locator.kind, estimatedRows: 10, partitioned: false, canSelectTable: true }
  } as PostgresqlCatalogItem;
}

type Failure = { appCode: string; message: string; times?: number; refused?: string };

/** The fake sidecar: the server's objects, the cache, and every request. */
function fakeCatalog() {
  const server = new Map<string, PostgresqlCatalogItem[]>();
  const cache = new Map<string, { items: PostgresqlCatalogItem[]; coverage: string }>();
  const failures = new Map<string, Failure>();
  const requests: PostgresqlCatalogRequest[] = [];
  /** A refused database listing: the reason, or null. */
  let refused: string | null = null;
  const keyOf = (request: PostgresqlCatalogRequest) =>
    JSON.stringify([
      request.parent ? postgresqlLocatorKey(request.parent) : 'root',
      request.kinds ?? null,
      request.showSystem
    ]);
  const serverKey = (request: PostgresqlCatalogRequest) =>
    request.parent ? postgresqlLocatorKey(request.parent) : 'root';
  const listChildren = vi.fn(
    async (request: PostgresqlCatalogRequest, _options?: { signal?: AbortSignal }) => {
      requests.push(request);
      const key = keyOf(request);
      const offset = request.nextToken ? Number(request.nextToken.slice(2)) : 0;
      if (request.refresh) {
        const failure = failures.get(key);
        if (failure) {
          if (failure.times !== undefined && --failure.times <= 0) failures.delete(key);
          if (failure.appCode === 'PASSWORD_REQUIRED') {
            // As the sidecar answers it: UNAUTHORIZED, the message the code (`trpc.ts`).
            throw Object.assign(new Error('PASSWORD_REQUIRED'), {
              data: {
                code: 'UNAUTHORIZED',
                ...(failure.refused ? { passwordRefused: failure.refused } : {})
              }
            });
          }
          throw Object.assign(new Error(failure.message), { data: { appCode: failure.appCode } });
        }
        if (refused && !request.parent) {
          return {
            providerId: 'postgresql',
            items: [item(db('shop'))],
            nextToken: null,
            observedAt: 1,
            complete: true,
            coverage: 'never',
            listedAt: null,
            listingError: refused
          };
        }
        const all = (server.get(serverKey(request)) ?? []).filter(
          (row) => !request.kinds || request.kinds.includes(row.kind as never)
        );
        const page = all.slice(offset, offset + request.pageSize);
        const end = offset + page.length;
        const previous = offset === 0 ? [] : (cache.get(key)?.items ?? []);
        cache.set(key, {
          items: [...previous, ...page],
          coverage: end < all.length ? 'partial' : 'complete'
        });
        return {
          providerId: 'postgresql',
          items: page,
          nextToken: end < all.length ? `s:${end}` : null,
          observedAt: 1,
          complete: end >= all.length,
          coverage: cache.get(key)?.coverage,
          listedAt: 1
        };
      }
      const cached = cache.get(key);
      const rows = cached?.items ?? [];
      const page = rows.slice(offset, offset + request.pageSize);
      const end = offset + page.length;
      return {
        providerId: 'postgresql',
        items: page,
        nextToken: end < rows.length ? `c:${end}` : null,
        observedAt: 1,
        complete: end >= rows.length,
        coverage: cached?.coverage ?? 'never',
        listedAt: cached ? 1 : null
      };
    }
  );
  return {
    server,
    cache,
    failures,
    requests,
    listChildren,
    keyOf,
    refuseDatabases: (reason: string) => {
      refused = reason;
    }
  };
}

/**
 * The member as the app builds it: the navigation host makes it when its root first opens, and
 * suspends it while the root is collapsed, so its listings stay.
 */
function hostedMember(
  deps: never,
  expandedItems: ReturnType<typeof signal<readonly string[]>>,
  expandItems: (ids: string[]) => void
) {
  const host = defineController((ctx) =>
    createNavigationHost(ctx, {
      expandedItems,
      profiles: signal([{ id: CONNECTION, providerId: 'postgresql' }]),
      registry: createNavigationRegistry([
        { providerId: 'postgresql', mode: 'tree', controller: postgresqlNavigationController }
      ]),
      expandItems
    })
  );
  const c = createTestController(host, { deps, props: undefined as never });
  expandedItems.set([ROOT]);
  return { api: c.api.member(CONNECTION), dispose: () => c.dispose() };
}

function setup(
  options: {
    host?: boolean;
    saved?: string[];
    tree?: Partial<PostgresqlTreeOptions>;
    password?: string | null;
  } = {}
) {
  const catalog = fakeCatalog();
  catalog.server.set('root', [item(db('shop')), item(db('archive'))]);
  catalog.server.set(postgresqlLocatorKey(db('shop')), [
    item(schemaOf('shop', 'public')),
    item(schemaOf('shop', 'sales'))
  ]);
  catalog.server.set(postgresqlLocatorKey(schemaOf('shop', 'sales')), [
    item(objectOf('table', 'sales', 'orders')),
    item(objectOf('view', 'sales', 'orders_view')),
    item(objectOf('sequence', 'sales', 'orders_id_seq'))
  ]);
  // `archive` holds one schema, which the tree folds into its database row.
  catalog.server.set(postgresqlLocatorKey(db('archive')), [item(schemaOf('archive', 'public'))]);
  catalog.server.set(postgresqlLocatorKey(schemaOf('archive', 'public')), [
    item(objectOf('table', 'public', 'events', 'archive'))
  ]);
  const state: ProviderUiState = {
    tree: { ...DEFAULT_POSTGRESQL_TREE, ...options.tree },
    navigation: options.saved ? { version: 1, expanded: options.saved } : null
  };
  const saves: string[][] = [];
  const passwords: string[] = [];
  const prompt = { ask: vi.fn(async () => options.password ?? null) };
  // A relation's columns and indexes.
  const describe = vi.fn(async (_input: unknown) => ({
    providerId: 'postgresql',
    kind: 'table',
    columns: [
      {
        name: 'id',
        type: 'bigint',
        nullable: false,
        identity: null,
        generated: null,
        privileges: { select: true }
      }
    ],
    primaryKey: { name: 'pk', columns: ['id'], deferrable: false },
    foreignKeys: [],
    indexes: []
  }));
  const trpc = {
    providerProfiles: {
      setSessionPassword: {
        mutate: async (input: { password: string }) => {
          passwords.push(input.password);
        }
      },
      list: {
        query: async () => [
          {
            id: CONNECTION,
            providerId: 'postgresql',
            name: 'Analytics',
            color: '#3b82f6',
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
    providerCatalog: {
      listChildren: { query: catalog.listChildren },
      describe: { query: describe }
    }
  };
  const expandedItems = signal<readonly string[]>([]);
  const deps = { trpc, passwordPrompt: prompt, toast: { error: vi.fn() } } as never;
  const expandItems = (ids: string[]) => expandedItems.set([...expandedItems.peek(), ...ids]);
  const c = options.host
    ? hostedMember(deps, expandedItems, expandItems)
    : createTestController(postgresqlNavigationController, {
        deps,
        props: { connectionId: CONNECTION, expandedItems, expandItems }
      });
  const api = c.api as PostgresqlNavigationApi;
  const expand = (...ids: string[]) => expandedItems.set([...expandedItems.peek(), ...ids]);
  const collapse = (id: string) => expandedItems.set(expandedItems.peek().filter((x) => x !== id));
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const rows = (rowId: string) =>
    api.listings
      .peek()
      .get(rowId)
      ?.listing?.items.map((row) => row.name) ?? [];
  /** The connection's rows as the tree draws them. */
  const root = () =>
    buildPostgresqlRoot({
      connectionId: CONNECTION,
      name: 'Analytics',
      color: undefined,
      typeLabel: 'PostgreSQL',
      source: {
        listings: api.listings.peek(),
        tree: api.tree.peek(),
        groupsOf: api.groupsOf,
        otherRowOf: api.otherRowOf,
        foldedSchemaOf: api.foldedSchemaOf,
        loadMore: api.loadMore,
        refresh: api.refresh,
        relationOf: api.relationOf
      },
      searchTerm: ''
    })?.row as SidebarRow;
  return {
    c,
    api,
    root,
    catalog,
    expand,
    collapse,
    settle,
    rows,
    saves,
    expandedItems,
    describe,
    prompt,
    passwords
  };
}

const id = (locator: PostgresqlLocator) => postgresqlResourceRowId(CONNECTION, locator);

describe('the PostgreSQL member', () => {
  it('is registered as a PostgreSQL tree', () => {
    const { api, c } = setup();
    expect(isPostgresqlNavigation(api)).toBe(true);
    c.dispose();
  });

  it('a root that opens reads the cache, then lists the server once because it was never listed', async () => {
    const { api, catalog, expand, settle, rows, c } = setup();
    await settle();
    expect(catalog.requests).toEqual([]);
    expand(ROOT);
    await settle();
    expect(catalog.requests.map((r) => [r.parent, r.refresh])).toEqual([
      [null, false],
      [null, true],
      [null, false]
    ]);
    expect(rows(ROOT)).toEqual(['shop', 'archive']);
    expect(api.listings.peek().get(ROOT)?.problem).toBeNull();
    c.dispose();
  });

  it('a listing the cache holds completely reaches no server', async () => {
    const { catalog, expand, settle, rows, c } = setup();
    catalog.cache.set(catalog.keyOf({ parent: null, showSystem: false } as never), {
      items: [item(db('cached'))],
      coverage: 'complete'
    });
    expand(ROOT);
    await settle();
    expect(catalog.requests.every((r) => !r.refresh)).toBe(true);
    expect(rows(ROOT)).toEqual(['cached']);
    c.dispose();
  });

  it('a schema lists each relation kind on its own and draws them kind by kind, with no group row', async () => {
    const { api, catalog, expand, settle, rows, root, c } = setup();
    expand(ROOT);
    await settle();
    expand(id(db('shop')));
    await settle();
    expect(rows(id(db('shop')))).toEqual(['public', 'sales']);
    const sales = api.itemOf(id(schemaOf('shop', 'sales'))) as PostgresqlCatalogItem;
    const groups = api.groupsOf(sales);
    expect(groups.map((group) => group.label)).toEqual([
      'Tables',
      'Views',
      'Materialized views',
      'Foreign tables',
      'Sequences',
      'Functions',
      'Procedures',
      'Types'
    ]);
    const before = catalog.requests.length;
    expand(sales.id);
    await settle();
    const kinds = new Set(catalog.requests.slice(before).map((r) => r.kinds?.join()));
    expect([...kinds].sort()).toEqual(['foreign-table', 'materialized-view', 'table', 'view']);
    expect(rows(groups[0]!.id)).toEqual(['orders']);
    expect(rows(groups[1]!.id)).toEqual(['orders_view']);
    // The other kinds are hidden by default: nothing lists them, and no row shows them.
    expect(api.listings.peek().has(groups[4]!.id)).toBe(false);
    const shop = root().children?.find((row) => row.id === id(db('shop')));
    const salesRow = shop?.children?.find((row) => row.id === sales.id);
    // Tables first, then views; an empty kind draws no line.
    expect(salesRow?.children?.map((row) => row.label)).toEqual([
      expect.objectContaining({ text: 'orders', spoken: 'table' }),
      expect.objectContaining({ text: 'orders_view', spoken: 'view' })
    ]);
    c.dispose();
  });

  it('an open table reads its columns once and draws them; a closed one reads nothing', async () => {
    const { api, expand, collapse, settle, root, describe, saves, c } = setup();
    expand(ROOT);
    await settle();
    expand(id(db('shop')));
    await settle();
    const sales = api.itemOf(id(schemaOf('shop', 'sales'))) as PostgresqlCatalogItem;
    expand(sales.id);
    await settle();
    const tables = api.groupsOf(sales)[0]!;
    const orders = api.listings.peek().get(tables.id)?.listing?.items[0] as PostgresqlCatalogItem;
    expect(describe).not.toHaveBeenCalled();
    const ordersRow = () =>
      root()
        .children?.find((row) => row.id === id(db('shop')))
        ?.children?.find((row) => row.id === sales.id)
        ?.children?.find((row) => row.id === orders.id);
    // A click selects the row: only the chevron opens it.
    expect(ordersRow()).toMatchObject({ expandable: true, opensFromChevron: true });
    expand(orders.id);
    await settle();
    expect(describe).toHaveBeenCalledTimes(1);
    expect(api.relationOf(orders.id)).toMatchObject({ state: 'ready' });
    expect(ordersRow()?.children?.map((row) => row.label)).toEqual([
      expect.objectContaining({ kind: 'column', text: 'id', detail: 'bigint · PK' })
    ]);
    // Refresh reads its columns again.
    api.refreshRelation(orders.id);
    await settle();
    expect(describe).toHaveBeenCalledTimes(2);
    // The open row is in the saved expansion; the save waits 500 ms.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(saves.at(-1)).toContain(orders.id);
    // A closed database hides the listing, and the saved expansion keeps the row.
    collapse(id(db('shop')));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(saves.at(-1)).not.toContain(id(db('shop')));
    expect(saves.at(-1)).toContain(orders.id);
    expand(id(db('shop')));
    await settle();
    collapse(orders.id);
    await settle();
    expect(api.relationOf(orders.id)).toBeUndefined();
    c.dispose();
  });

  it('Show all object types lists the other kinds with the schema, under one Other objects row', async () => {
    const { api, catalog, expand, settle, rows, root, c } = setup({ tree: { showAllKinds: true } });
    expand(ROOT);
    await settle();
    expand(id(db('shop')));
    await settle();
    const sales = api.itemOf(id(schemaOf('shop', 'sales'))) as PostgresqlCatalogItem;
    const groups = api.groupsOf(sales);
    const other = api.otherRowOf(sales);
    expand(sales.id);
    await settle();
    expect(catalog.requests.some((r) => r.kinds?.join() === 'sequence')).toBe(true);
    expect(catalog.requests.some((r) => r.kinds?.join() === 'type')).toBe(true);
    expect(rows(groups[4]!.id)).toEqual(['orders_id_seq']);
    const shop = root().children?.find((row) => row.id === id(db('shop')));
    const salesRow = shop?.children?.find((row) => row.id === sales.id);
    expect(salesRow?.children?.map((row) => row.id)).toEqual([
      other.id,
      id(objectOf('table', 'sales', 'orders')),
      id(objectOf('view', 'sales', 'orders_view'))
    ]);
    expect(salesRow?.children?.[0]?.children?.map((row) => row.id)).toEqual([
      id(objectOf('sequence', 'sales', 'orders_id_seq'))
    ]);
    // A schema with no other object has no such row.
    const publicSchema = api.itemOf(id(schemaOf('shop', 'public'))) as PostgresqlCatalogItem;
    expand(publicSchema.id);
    await settle();
    const publicRow = root()
      .children?.find((row) => row.id === id(db('shop')))
      ?.children?.find((row) => row.id === publicSchema.id);
    expect(publicRow?.children?.some((row) => row.id === api.otherRowOf(publicSchema).id)).toBe(
      false
    );
    c.dispose();
  });

  it('a database with one schema shows its relations with no schema row, unless Always show schemas', async () => {
    const folded = setup();
    folded.expand(ROOT);
    await folded.settle();
    folded.expand(id(db('archive')));
    await folded.settle();
    const archivePublic = id(schemaOf('archive', 'public'));
    expect(folded.api.foldedSchemaOf(id(db('archive')))?.id).toBe(archivePublic);
    const archive = folded.root().children?.find((row) => row.id === id(db('archive')));
    expect(archive?.children?.map((row) => row.id)).toEqual([
      id(objectOf('table', 'public', 'events', 'archive'))
    ]);
    // `shop` holds two schemas: its schema rows stay.
    expect(folded.api.foldedSchemaOf(id(db('shop')))).toBeUndefined();
    folded.c.dispose();

    const always = setup({ tree: { alwaysShowSchemas: true } });
    always.expand(ROOT);
    await always.settle();
    always.expand(id(db('archive')));
    await always.settle();
    expect(always.api.foldedSchemaOf(id(db('archive')))).toBeUndefined();
    const row = always.root().children?.find((r) => r.id === id(db('archive')));
    expect(row?.children?.map((r) => r.id)).toEqual([archivePublic]);
    // A schema row that is not open lists nothing.
    expect(always.catalog.requests.some((r) => r.parent?.kind === 'schema')).toBe(false);
    always.c.dispose();
  });

  it("a schema's and a database's rules hide their children under a hidden row", async () => {
    const { api, expand, settle, c } = setup({
      tree: {
        childFilters: [
          { path: ['shop'], mode: 'ignore', names: ['public'] },
          { path: ['shop', 'sales'], mode: 'ignore', names: ['orders_view'] },
          { path: ['archive'], mode: 'ignore', names: ['public'] }
        ]
      }
    });
    const root = () =>
      buildPostgresqlRoot({
        connectionId: CONNECTION,
        name: 'Analytics',
        color: undefined,
        typeLabel: 'PostgreSQL',
        source: {
          listings: api.listings.peek(),
          tree: api.tree.peek(),
          groupsOf: api.groupsOf,
          otherRowOf: api.otherRowOf,
          foldedSchemaOf: api.foldedSchemaOf,
          loadMore: api.loadMore,
          refresh: api.refresh,
          relationOf: api.relationOf,
          showAgain: () => {}
        },
        searchTerm: ''
      })?.row as SidebarRow;
    const sales = id(schemaOf('shop', 'sales'));
    expand(ROOT);
    await settle();
    expand(id(db('shop')), sales, id(db('archive')));
    await settle();
    const shop = root().children?.find((row) => row.id === id(db('shop')));
    expect(shop?.children?.map((row) => row.id)).toEqual([sales, hiddenRowId(id(db('shop')))]);
    expect(shop?.children?.[1]?.children?.[0]?.id).toBe(id(schemaOf('shop', 'public')));
    const salesRow = shop?.children?.[0];
    expect(salesRow?.children?.map((row) => row.id)).toEqual([
      id(objectOf('table', 'sales', 'orders')),
      hiddenRowId(sales)
    ]);
    // The one schema of `archive` is hidden, so it does not fold: the database shows its hidden row.
    expect(api.foldedSchemaOf(id(db('archive')))).toBeUndefined();
    const archive = root().children?.find((row) => row.id === id(db('archive')));
    expect(archive?.children?.map((row) => row.id)).toEqual([hiddenRowId(id(db('archive')))]);
    c.dispose();
  });

  it('a database the filter hides lists nothing, even when its rows were saved open', async () => {
    const archive = id(db('archive'));
    const { catalog, expand, settle, c } = setup({
      tree: { filteredDatabases: ['archive'] },
      saved: [archive, id(schemaOf('archive', 'public'))]
    });
    expand(ROOT);
    await settle();
    expect(catalog.requests.some((r) => r.parent !== null && r.parent.database === 'archive')).toBe(
      false
    );
    c.dispose();
  });

  it('a failed refresh keeps the fold; a partial listing does not fold', async () => {
    const archive = id(db('archive'));
    const folded = setup();
    folded.expand(ROOT);
    await folded.settle();
    folded.expand(archive);
    await folded.settle();
    expect(folded.api.foldedSchemaOf(archive)).toBeDefined();
    folded.catalog.failures.set(
      folded.catalog.keyOf({ parent: db('archive'), showSystem: false } as never),
      { appCode: 'QUERY_FAILED', message: 'the server went away' }
    );
    folded.api.refresh(archive);
    await folded.settle();
    expect(folded.api.listings.peek().get(archive)?.problem).not.toBeNull();
    expect(folded.api.foldedSchemaOf(archive)).toBeDefined();
    folded.c.dispose();

    const partial = setup();
    partial.catalog.cache.set(
      partial.catalog.keyOf({ parent: db('archive'), showSystem: false } as never),
      { items: [item(schemaOf('archive', 'public'))], coverage: 'partial' }
    );
    partial.expand(ROOT);
    await partial.settle();
    partial.expand(archive);
    await partial.settle();
    expect(partial.api.listings.peek().get(archive)?.canLoadMore).toBe(true);
    expect(partial.api.foldedSchemaOf(archive)).toBeUndefined();
    partial.c.dispose();
  });

  it("the connection's database filter hides databases, as MongoDB's does", async () => {
    const hide = setup({ tree: { filteredDatabases: ['archive'] } });
    hide.expand(ROOT);
    await hide.settle();
    expect(hide.root().children?.map((row) => row.id)).toEqual([id(db('shop'))]);
    hide.c.dispose();
    const only = setup({ tree: { dbFilterMode: 'allow', filteredDatabases: ['archive'] } });
    only.expand(ROOT);
    await only.settle();
    expect(only.root().children?.map((row) => row.id)).toEqual([id(db('archive'))]);
    only.c.dispose();
  });

  it('a filter that hides every database leaves a line that says so', async () => {
    const { root, expand, settle, c } = setup({
      tree: { dbFilterMode: 'allow', filteredDatabases: ['nothing'] }
    });
    expand(ROOT);
    await settle();
    const children = root().children ?? [];
    expect(children).toHaveLength(1);
    const label = children[0]?.label;
    expect(label?.kind === 'status' && label.line.text).toBe(
      'All 2 databases are hidden by the filter'
    );
    c.dispose();
  });

  it('"N loaded" counts the databases the filter shows', async () => {
    const { root, catalog, expand, settle, c } = setup({ tree: { filteredDatabases: ['db000'] } });
    catalog.server.set(
      'root',
      Array.from({ length: 450 }, (_, i) => item(db(`db${String(i).padStart(3, '0')}`)))
    );
    expand(ROOT);
    await settle();
    const status = root().children?.at(-1)?.label;
    expect(status?.kind === 'status' && status.line.text).toBe('199 loaded');
    expect(status?.kind === 'status' && status.line.detail).toBe('The filter hides 1 of them.');
    c.dispose();
  });

  it('a stale listing of one schema does not fold', async () => {
    const archive = id(db('archive'));
    const stale = setup();
    stale.catalog.cache.set(
      stale.catalog.keyOf({ parent: db('archive'), showSystem: false } as never),
      { items: [item(schemaOf('archive', 'public'))], coverage: 'stale' }
    );
    // The server listing that would end the stale one fails, so the stale one stays.
    stale.catalog.failures.set(
      stale.catalog.keyOf({ parent: db('archive'), showSystem: false } as never),
      { appCode: 'QUERY_FAILED', message: 'the server went away' }
    );
    stale.expand(ROOT);
    await stale.settle();
    stale.expand(archive);
    await stale.settle();
    expect(stale.api.listings.peek().get(archive)?.listing?.coverage).toBe('stale');
    expect(stale.api.foldedSchemaOf(archive)).toBeUndefined();
    stale.c.dispose();
  });

  it('a Refresh of a collapsed folded database lists its tables from the server', async () => {
    const archive = id(db('archive'));
    const tablesOf = (request: PostgresqlCatalogRequest) =>
      request.parent?.kind === 'schema' &&
      request.parent.database === 'archive' &&
      (request.kinds ?? []).includes('table' as never);
    const { api, catalog, expand, collapse, settle, c } = setup();
    expand(ROOT);
    await settle();
    expand(archive);
    await settle();
    expect(api.foldedSchemaOf(archive)).toBeDefined();
    collapse(archive);
    await settle();
    const before = catalog.requests.filter((r) => tablesOf(r) && r.refresh).length;
    // F5 on the collapsed row: the tree's refresh opens it and asks the member to refresh it.
    api.refresh(archive);
    expand(archive);
    await settle();
    expect(catalog.requests.filter((r) => tablesOf(r) && r.refresh).length).toBe(before + 1);
    c.dispose();
  });

  it('Load more continues the server listing, then the cache; "N loaded" never says total', async () => {
    const { api, catalog, expand, settle, rows, c } = setup();
    catalog.server.set(
      'root',
      Array.from({ length: 450 }, (_, i) => item(db(`db${String(i).padStart(3, '0')}`)))
    );
    expand(ROOT);
    await settle();
    expect(rows(ROOT)).toHaveLength(200);
    expect(api.listings.peek().get(ROOT)?.canLoadMore).toBe(true);
    api.loadMore(ROOT);
    await settle();
    expect(rows(ROOT)).toHaveLength(400);
    expect(catalog.requests.filter((r) => r.refresh).map((r) => r.nextToken ?? '')).toEqual([
      '',
      's:200'
    ]);
    api.loadMore(ROOT);
    await settle();
    expect(rows(ROOT)).toHaveLength(450);
    expect(api.listings.peek().get(ROOT)?.canLoadMore).toBe(false);
    c.dispose();
  });

  it('Load more pages a complete cache with no server read', async () => {
    const { api, catalog, expand, settle, rows, c } = setup();
    catalog.cache.set(catalog.keyOf({ parent: null, showSystem: false } as never), {
      items: Array.from({ length: 600 }, (_, i) => item(db(`db${String(i).padStart(3, '0')}`))),
      coverage: 'complete'
    });
    expand(ROOT);
    await settle();
    expect(rows(ROOT)).toHaveLength(500);
    expect(api.listings.peek().get(ROOT)?.canLoadMore).toBe(true);
    api.loadMore(ROOT);
    await settle();
    expect(rows(ROOT)).toHaveLength(600);
    expect(catalog.requests.every((r) => !r.refresh)).toBe(true);
    c.dispose();
  });

  it('closing a row cancels its server request', async () => {
    const { catalog, expand, collapse, settle, c } = setup();
    const signals: AbortSignal[] = [];
    catalog.listChildren.mockImplementation(
      async (request: PostgresqlCatalogRequest, options?: { signal?: AbortSignal }) => {
        if (!request.refresh) {
          return {
            providerId: 'postgresql',
            items: [],
            nextToken: null,
            observedAt: 1,
            complete: true,
            coverage: 'never',
            listedAt: null
          };
        }
        if (options?.signal) signals.push(options.signal);
        return new Promise(() => {});
      }
    );
    expand(ROOT);
    await settle();
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    collapse(ROOT);
    await settle();
    expect(signals[0]?.aborted).toBe(true);
    c.dispose();
  });

  it('each Load more shows more rows', async () => {
    const { api, catalog, expand, settle, rows, c } = setup();
    catalog.server.set(
      'root',
      Array.from({ length: 1200 }, (_, i) => item(db(`db${String(i).padStart(4, '0')}`)))
    );
    expand(ROOT);
    await settle();
    const shown = [rows(ROOT).length];
    while (api.listings.peek().get(ROOT)?.canLoadMore) {
      api.loadMore(ROOT);
      await settle();
      shown.push(rows(ROOT).length);
    }
    // Every click shows more; past 500 the cached read grows with the server page.
    expect(shown).toEqual([200, 400, 600, 800, 1000, 1200]);
    c.dispose();
  });

  it("a refused database listing shows the profile's database and the reason", async () => {
    const { api, catalog, expand, settle, rows, c } = setup();
    catalog.refuseDatabases('permission denied for pg_database');
    expand(ROOT);
    await settle();
    expect(rows(ROOT)).toEqual(['shop']);
    const view = api.listings.peek().get(ROOT);
    expect(view?.listing?.listingError).toBe('permission denied for pg_database');
    expect(listingStatus(view, 'databases', { retry: () => {}, loadMore: () => {} })).toMatchObject(
      { text: "Only the connection's database", detail: 'permission denied for pg_database' }
    );
    c.dispose();
  });

  it('a profile with no saved password asks once, holds it, and lists again', async () => {
    const { api, catalog, expand, settle, rows, c, prompt, passwords } = setup({ password: 'pw' });
    catalog.failures.set(catalog.keyOf({ parent: null, showSystem: false } as never), {
      appCode: 'PASSWORD_REQUIRED',
      message: 'password',
      times: 1
    });
    expand(ROOT);
    await settle();
    expect(prompt.ask).toHaveBeenCalledTimes(1);
    expect(passwords).toEqual(['pw']);
    expect(rows(ROOT)).toEqual(['shop', 'archive']);
    expect(api.listings.peek().get(ROOT)?.problem).toBeNull();
    c.dispose();
  });

  it('a refused typed password asks again, saying the server refused it', async () => {
    const { catalog, expand, settle, c, prompt } = setup({ password: 'pw' });
    catalog.failures.set(catalog.keyOf({ parent: null, showSystem: false } as never), {
      appCode: 'PASSWORD_REQUIRED',
      message: 'password',
      times: 1,
      refused: 'password authentication failed for user "ana"'
    });
    expand(ROOT);
    await settle();
    expect(prompt.ask).toHaveBeenCalledTimes(1);
    expect((prompt.ask.mock.calls as unknown[][])[0]?.[0]).toMatchObject({
      message: expect.stringMatching(
        /^The server refused the password for ".+"\. Type it again\.$/
      ),
      error: 'password authentication failed for user "ana"'
    });
    c.dispose();
  });

  it('a cancelled prompt leaves Password needed with Retry', async () => {
    const { api, catalog, expand, settle, c } = setup({ password: null });
    catalog.failures.set(catalog.keyOf({ parent: null, showSystem: false } as never), {
      appCode: 'PASSWORD_REQUIRED',
      message: 'password'
    });
    expand(ROOT);
    await settle();
    const view = api.listings.peek().get(ROOT);
    expect(view?.problem?.kind).toBe('password');
    expect(listingStatus(view, 'databases', { retry: () => {}, loadMore: () => {} })?.text).toBe(
      'Password needed'
    );
    c.dispose();
  });

  it('a stopped listing is no failure', async () => {
    const { api, catalog, expand, settle, c } = setup();
    catalog.failures.set(catalog.keyOf({ parent: null, showSystem: false } as never), {
      appCode: 'OPERATION_CANCELLED',
      message: 'stopped'
    });
    expand(ROOT);
    await settle();
    expect(api.listings.peek().get(ROOT)?.problem).toBeNull();
    c.dispose();
  });

  it('a schema lists only while its database row is open', async () => {
    const { api, expand, collapse, settle, c } = setup();
    expand(ROOT);
    await settle();
    expand(id(db('shop')));
    await settle();
    const sales = api.itemOf(id(schemaOf('shop', 'sales'))) as PostgresqlCatalogItem;
    const relations = api.groupsOf(sales)[0]!.id;
    expand(sales.id);
    await settle();
    expect(api.listings.peek().has(relations)).toBe(true);
    collapse(id(db('shop')));
    await settle();
    expect(api.listings.peek().has(relations)).toBe(false);
    c.dispose();
  });

  it('a listing a crash left partial offers Load more, which lists it again', async () => {
    const { api, catalog, expand, settle, c } = setup();
    catalog.cache.set(catalog.keyOf({ parent: null, showSystem: false } as never), {
      items: [],
      coverage: 'partial'
    });
    expand(ROOT);
    await settle();
    expect(catalog.requests.some((r) => r.refresh)).toBe(false);
    const view = api.listings.peek().get(ROOT);
    expect(view?.canLoadMore).toBe(true);
    expect(listingStatus(view, 'databases', { retry: () => {}, loadMore: () => {} })?.text).toBe(
      'Not listed yet'
    );
    api.loadMore(ROOT);
    await settle();
    expect(catalog.requests.filter((r) => r.refresh).map((r) => r.nextToken)).toEqual([undefined]);
    c.dispose();
  });

  it('a failed first listing is not tried again on its own', async () => {
    const { catalog, expand, settle, c } = setup();
    const key = catalog.keyOf({ parent: null, showSystem: false } as never);
    catalog.failures.set(key, { appCode: 'INTERNAL', message: 'boom' });
    // As the sidecar does: a failed listing marks the cache stale, so the cached read
    // changes and must not start another listing.
    const fallback = catalog.listChildren.getMockImplementation()!;
    catalog.listChildren.mockImplementation(async (request, options) => {
      try {
        return await fallback(request, options);
      } catch (error) {
        catalog.cache.set(key, { items: [], coverage: 'stale' });
        throw error;
      }
    });
    expand(ROOT);
    await settle();
    await settle();
    expect(catalog.requests.filter((r) => r.refresh)).toHaveLength(1);
    c.dispose();
  });

  it('a Refresh on a closed row lists the server when the row opens', async () => {
    const { api, catalog, expand, collapse, settle, rows, c } = setup();
    // The cache holds the root listing completely, so an open alone reads only the cache.
    catalog.cache.set(catalog.keyOf({ parent: null, showSystem: false } as never), {
      items: [item(db('shop'))],
      coverage: 'complete'
    });
    api.refresh(ROOT);
    expand(ROOT);
    await settle();
    expect(catalog.requests.filter((r) => r.refresh)).toHaveLength(1);
    expect(rows(ROOT)).toEqual(['shop', 'archive']);
    // Once only: the row closed and opened again reads the cache.
    collapse(ROOT);
    await settle();
    expand(ROOT);
    await settle();
    expect(catalog.requests.filter((r) => r.refresh)).toHaveLength(1);
    c.dispose();
  });

  it('Refresh All of a collapsed root lists the levels it keeps open, which show the server when it opens (2.2.0)', async () => {
    const { api, catalog, expand, collapse, settle, rows, c } = setup({ host: true });
    await settle();
    expand(id(db('shop')));
    await settle();
    collapse(ROOT);
    await settle();
    // The member keeps the root's and the database's listings while the root is collapsed.
    expect([...api.listings.peek().keys()]).toEqual([ROOT, id(db('shop'))]);
    catalog.server.set('root', [item(db('shop'))]);
    catalog.server.set(postgresqlLocatorKey(db('shop')), [item(schemaOf('shop', 'sales'))]);
    await api.refreshAll(true);
    expand(ROOT);
    await settle();
    // `archive` and `public` were dropped on the server: neither shows from the cache.
    expect(rows(ROOT)).toEqual(['shop']);
    expect(rows(id(db('shop')))).toEqual(['sales']);
    c.dispose();
  });

  it('Load more pages the cache before the next server page', async () => {
    const { api, catalog, expand, settle, rows, c } = setup();
    const key = catalog.keyOf({ parent: null, showSystem: false } as never);
    const all = Array.from({ length: 700 }, (_, i) => item(db(`db${String(i).padStart(3, '0')}`)));
    catalog.server.set('root', all);
    // Another window's listing of the same parent filled the cache while this one ran.
    const fallback = catalog.listChildren.getMockImplementation()!;
    catalog.listChildren.mockImplementation(async (request, options) => {
      const page = await fallback(request, options);
      if (request.refresh) catalog.cache.set(key, { items: all, coverage: 'partial' });
      return page;
    });
    expand(ROOT);
    await settle();
    expect(rows(ROOT)).toHaveLength(500);
    api.loadMore(ROOT);
    await settle();
    expect(rows(ROOT)).toHaveLength(700);
    expect(catalog.requests.filter((r) => r.refresh)).toHaveLength(1);
    c.dispose();
  });

  it('a new request stops the one before; a Load more keeps its line', async () => {
    const { api, catalog, expand, settle, c } = setup();
    const signals: AbortSignal[] = [];
    const fallback = catalog.listChildren.getMockImplementation()!;
    expand(ROOT);
    await settle();
    catalog.server.set(
      'root',
      Array.from({ length: 300 }, (_, i) => item(db(`db${String(i).padStart(3, '0')}`)))
    );
    api.refresh(ROOT);
    await settle();
    catalog.listChildren.mockImplementation(async (request, options) => {
      if (!request.refresh) return fallback(request, options);
      if (options?.signal) signals.push(options.signal);
      return new Promise(() => {});
    });
    api.loadMore(ROOT);
    await settle();
    const view = api.listings.peek().get(ROOT);
    expect(view?.refreshFor).toBe('more');
    expect(listingStatus(view, 'databases', { retry: () => {}, loadMore: () => {} })?.text).toBe(
      '200 loaded, loading more…'
    );
    api.refresh(ROOT);
    await settle();
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    c.dispose();
  });

  it('a refused, a missing and a failed listing are distinct states with Retry', async () => {
    const { api, catalog, expand, settle, c } = setup();
    const rootKey = catalog.keyOf({ parent: null, showSystem: false } as never);
    catalog.failures.set(rootKey, { appCode: 'CATALOG_ACCESS_DENIED', message: 'no CONNECT' });
    expand(ROOT);
    await settle();
    expect(api.listings.peek().get(ROOT)?.problem).toEqual({
      kind: 'denied',
      message: 'no CONNECT'
    });
    catalog.failures.set(rootKey, { appCode: 'CATALOG_NOT_FOUND', message: 'gone' });
    api.refresh(ROOT);
    await settle();
    expect(api.listings.peek().get(ROOT)?.problem?.kind).toBe('missing');
    catalog.failures.set(rootKey, { appCode: 'INTERNAL', message: 'boom' });
    api.refresh(ROOT);
    await settle();
    expect(api.listings.peek().get(ROOT)?.problem?.kind).toBe('error');
    catalog.failures.delete(rootKey);
    api.refresh(ROOT);
    await settle();
    expect(api.listings.peek().get(ROOT)?.problem).toBeNull();
    c.dispose();
  });

  it('a superseded listing stops with no problem', async () => {
    const { api, catalog, expand, settle, c } = setup();
    catalog.failures.set(catalog.keyOf({ parent: null, showSystem: false } as never), {
      appCode: 'CATALOG_TOKEN_INVALID',
      message: 'a newer listing started'
    });
    expand(ROOT);
    await settle();
    const view = api.listings.peek().get(ROOT);
    expect(view?.problem).toBeNull();
    expect(view?.refreshing).toBe(false);
    c.dispose();
  });

  it('Show system schemas lists with the system filter off', async () => {
    const { api, catalog, expand, settle, c } = setup({ tree: { showSystemSchemas: true } });
    expand(ROOT);
    await settle();
    expect(api.tree.peek().showSystemSchemas).toBe(true);
    expect(catalog.requests.at(-1)?.showSystem).toBe(true);
    c.dispose();
  });
});

describe('the saved expansion', () => {
  it("the saved rows open again, and only this member's rows are saved", async () => {
    const shop = id(db('shop'));
    const { expand, settle, saves, expandedItems, c } = setup({ saved: [shop] });
    expand(ROOT);
    await settle();
    expect(expandedItems.peek()).toContain(shop);
    expand('folder:x', 'connection:other');
    await new Promise((resolve) => setTimeout(resolve, 600));
    await settle();
    // Nothing of its own changed: no write.
    expect(saves).toEqual([]);
    expandedItems.set(expandedItems.peek().filter((row) => row !== shop));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(saves).toEqual([[]]);
    c.dispose();
  });
});

describe('the rows', () => {
  const view = (patch: Record<string, unknown>) =>
    ({
      rowId: 'r',
      listing: { items: [], hasMore: false, coverage: 'complete', listedAt: 1 },
      refreshing: false,
      problem: null,
      canLoadMore: false,
      ...patch
    }) as never;
  const actions = { retry: () => {}, loadMore: () => {} };

  it('each state has its own line', () => {
    expect(listingStatus(undefined, 'tables', actions)?.text).toBe('Loading…');
    expect(listingStatus(view({}), 'tables', actions)?.text).toBe('No tables');
    expect(
      listingStatus(view({ problem: { kind: 'denied', message: 'm' } }), 'tables', actions)
    ).toMatchObject({ kind: 'error', text: 'No access' });
    expect(
      listingStatus(view({ problem: { kind: 'missing', message: 'm' } }), 'tables', actions)?.text
    ).toBe('No longer exists');
    const rows = { items: [item(db('a'))], hasMore: false, coverage: 'stale', listedAt: 1 };
    expect(
      listingStatus(view({ listing: rows, problem: { kind: 'error', message: 'm' } }), 'x', actions)
        ?.text
    ).toBe('Cached list. The last refresh failed');
    expect(
      listingStatus(
        view({ listing: { ...rows, coverage: 'partial' }, canLoadMore: true }),
        'x',
        actions
      )
    ).toMatchObject({ text: '1 loaded', actions: [{ label: 'More' }] });
    expect(
      listingStatus(view({ listing: { ...rows, coverage: 'complete' } }), 'x', actions)
    ).toBeNull();
  });

  it('a root shows its type label, and the filter finds it by its name only', () => {
    const input = {
      connectionId: CONNECTION,
      name: 'Analytics',
      color: '#3b82f6',
      typeLabel: 'PostgreSQL',
      source: undefined,
      searchTerm: ''
    };
    const root = buildPostgresqlRoot(input)?.row as SidebarRow;
    expect(root).toMatchObject({
      id: ROOT,
      label: { kind: 'name', text: 'Analytics', quiet: 'PostgreSQL' },
      title: 'Analytics (PostgreSQL)'
    });
    expect(buildPostgresqlRoot({ ...input, searchTerm: 'orders' })).toBeNull();
    expect(buildPostgresqlRoot({ ...input, searchTerm: 'analy' })?.row.children).toEqual([]);
  });
});
