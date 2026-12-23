import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import type { PostgresqlListingView } from '@renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlListing';
import type {
  PostgresqlGroupRow,
  PostgresqlNavigationApi
} from '@renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlNavigation';
import { createPostgresqlTree } from '@renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlTree';
import type { SidebarRow } from '@renderer/features/sidebar/rows/sidebar.rows';
import { createSidebarDragDrop } from '@renderer/features/sidebar/sidebar.dragDrop';
import { buildTreeNodes } from '@renderer/features/sidebar/sidebar.helpers';
import { hiddenRowId } from '@renderer/features/sidebar/utils/hiddenRowIds';
import { encodeTreeId } from '@renderer/utils/treeIds';
import type { NavigationHost } from '@renderer/workspace/providers/navigation/providerNavigationHost';
import { createNavigationHost } from '@renderer/workspace/providers/navigation/providerNavigationHost';
import { createNavigationRegistry } from '@renderer/workspace/providers/navigation/providerNavigationRegistry';
import type { NavigationMemberProps } from '@renderer/workspace/providers/navigation/providerNavigationTypes';
import type { PostgresqlCatalogItem } from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { postgresqlRevealPath } from '@shared/providers/postgresql/postgresqlNavigation';
import { DEFAULT_POSTGRESQL_TREE } from '@shared/providers/providerUiState';
import type { SidebarTreeNode } from '@shared/tree/sidebarTypes';
import { describe, expect, it, vi } from 'vitest';

/**
 * The PostgreSQL tree's lookups: a row's menu target, its liveness by revision, the refresh of a
 * schema and of an object, the status row's action; and where `buildTreeNodes` puts a root, the
 * host's `expandItems`, and the MongoDB drop that a PostgreSQL root refuses.
 */

const DB: PostgresqlLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'database',
  database: 'shop'
};
const SCHEMA = { ...DB, kind: 'schema', schema: 'sales' } as const;
const TABLE = { ...DB, kind: 'table', schema: 'sales', name: 'orders' } as const;
const ROUTINE: PostgresqlLocator = {
  ...DB,
  kind: 'function',
  schema: 'sales',
  name: 'area',
  inputTypes: [{ schema: 'pg_catalog', name: 'int4' }]
};

const item = (id: string, locator: PostgresqlLocator, signature?: string): PostgresqlCatalogItem =>
  ({
    id,
    locator,
    kind: locator.kind,
    name:
      'name' in locator
        ? locator.name
        : locator.kind === 'schema'
          ? locator.schema
          : locator.database,
    parentKey: 'p',
    hasChildren: locator.kind === 'database' || locator.kind === 'schema',
    metadata:
      locator.kind === 'function'
        ? { kind: 'function', signature: signature ?? '' }
        : locator.kind === 'table'
          ? { kind: 'table', estimatedRows: 1, partitioned: false, canSelectTable: true }
          : { kind: locator.kind }
  }) as PostgresqlCatalogItem;

const more = (items: PostgresqlCatalogItem[]) => ({
  items,
  hasMore: true,
  coverage: 'complete' as const,
  listedAt: 1
});

const view = (
  rowId: string,
  patch: Partial<PostgresqlListingView> = {}
): PostgresqlListingView => ({
  rowId,
  listing: { items: [], hasMore: false, coverage: 'complete', listedAt: 1 },
  refreshing: false,
  refreshFor: null,
  problem: null,
  canLoadMore: false,
  ...patch
});

function setup(availability: 'available' | 'credentials-required' | 'unsupported' = 'available') {
  const schemaItem = item('pr:schema', SCHEMA);
  // One kind group a listing: the tables (`nav:tables`, no row of its own) and the
  // sequences (`nav:views` here), drawn under the `Other objects` row (`nav:other`), which the
  // options show here.
  const groups: PostgresqlGroupRow[] = [
    { id: 'nav:tables', groupId: 'tables', label: 'Tables', noun: 'tables', kinds: ['table'] },
    {
      id: 'nav:views',
      groupId: 'sequences',
      label: 'Sequences',
      noun: 'sequences',
      kinds: ['sequence']
    }
  ];
  const otherRow: PostgresqlGroupRow = {
    id: 'nav:other',
    groupId: 'other',
    label: 'Other objects',
    noun: 'other objects',
    kinds: ['function', 'procedure', 'sequence', 'type']
  };
  const items = new Map<string, PostgresqlCatalogItem>([
    ['pr:db', item('pr:db', DB)],
    ['pr:schema', schemaItem],
    ['pr:table', item('pr:table', TABLE)],
    ['pr:fn', item('pr:fn', ROUTINE, 'integer')]
  ]);
  const listings = signal<ReadonlyMap<string, PostgresqlListingView>>(
    new Map([
      ['connection:pg1', view('connection:pg1')],
      ['pr:db', view('pr:db', { listing: more([schemaItem]), canLoadMore: true })],
      ['nav:views', view('nav:views', { problem: { kind: 'error', message: 'x' } })]
    ])
  );
  const member = {
    connectionId: 'pg1',
    providerId: 'postgresql',
    mode: 'tree',
    listings,
    tree: signal({ ...DEFAULT_POSTGRESQL_TREE, showAllKinds: true }),
    ownDatabase: signal<string | undefined>(undefined),
    groupsOf: () => groups,
    otherRowOf: () => otherRow,
    foldedSchemaOf: () => undefined,
    relationOf: () => undefined,
    refreshRelation: vi.fn(),
    itemOf: (rowId: string) => items.get(rowId),
    groupOf: (rowId: string) => {
      const group = [...groups, otherRow].find((row) => row.id === rowId);
      return group ? { schema: schemaItem, group } : undefined;
    },
    loadMore: vi.fn(),
    refresh: vi.fn()
  } as unknown as PostgresqlNavigationApi;
  const navigation = {
    members: signal([member]),
    member: (id: string) => (id === 'pg1' ? member : undefined),
    isSuspended: () => false
  } as unknown as NavigationHost;
  let revision = 3;
  const trpc = {
    // The stored options of a connection with no member.
    uiState: {
      getProviderState: {
        query: vi.fn(async () => ({
          tree: { ...DEFAULT_POSTGRESQL_TREE, showSystemSchemas: true },
          navigation: null
        }))
      }
    },
    providerProfiles: {
      // The profile of a connection with no member: its own database.
      get: {
        query: vi.fn(async () => ({
          availability: 'available',
          providerId: 'postgresql',
          config: { database: 'postgres' }
        }))
      },
      list: {
        query: async () => [
          {
            id: 'pg1',
            providerId: 'postgresql',
            name: 'Analytics',
            color: null,
            sortOrder: 0,
            configRevision: revision,
            availability
          }
        ]
      }
    }
  };
  const expandItems = vi.fn();
  const def = defineController((ctx) =>
    createPostgresqlTree(ctx, { navigation, searchTerm: signal(''), expandItems })
  );
  const c = createTestController(def, { deps: { trpc } as never, props: undefined as never });
  return {
    c,
    tree: c.api,
    member,
    listings,
    expandItems,
    bumpRevision: () => {
      revision += 1;
    }
  };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('the profiles the tree shows', () => {
  it('a profile that needs its password typed keeps its root; an unsupported one has none', async () => {
    const locked = setup('credentials-required');
    await settle();
    expect(locked.tree.targetOf('connection:pg1')).toMatchObject({ type: 'postgresqlRoot' });
    locked.c.dispose();
    const unsupported = setup('unsupported');
    await settle();
    expect(unsupported.tree.targetOf('connection:pg1')).toBeNull();
    unsupported.c.dispose();
  });
});

describe('the tree: menu targets and liveness', () => {
  it('each row kind gives its target, with the revision seen now', async () => {
    const { tree, c } = setup();
    await settle();
    expect(tree.targetOf('connection:pg1')).toMatchObject({
      type: 'postgresqlRoot',
      configRevision: 3,
      connectionName: 'Analytics'
    });
    expect(tree.targetOf('pr:db')).toMatchObject({ type: 'postgresqlDatabase', locator: DB });
    expect(tree.targetOf('pr:schema')).toMatchObject({ type: 'postgresqlSchema', locator: SCHEMA });
    expect(tree.targetOf('nav:other')).toMatchObject({
      type: 'postgresqlGroup',
      schema: SCHEMA,
      groupId: 'other',
      label: 'Other objects'
    });
    expect(tree.targetOf('pr:table')).toMatchObject({ type: 'postgresqlObject', locator: TABLE });
    expect(tree.targetOf('pr:table')).not.toHaveProperty('signature');
    // A routine keeps the server's display signature for Copy.
    expect(tree.targetOf('pr:fn')).toMatchObject({ signature: 'integer' });
    // A status row's action: Load more when there is more, Retry after a failure, none else.
    expect(tree.targetOf('status:pr:db')).toMatchObject({
      type: 'catalogStatus',
      action: 'loadMore'
    });
    expect(tree.targetOf('status:nav:views')).toMatchObject({ action: 'retry' });
    expect(tree.targetOf('status:connection:pg1')).toBeNull();
    expect(tree.targetOf('pr:unknown')).toBeNull();
    c.dispose();
  });

  it("a status row's menu offers the line's first action", async () => {
    const { tree, listings, c } = setup();
    await settle();
    const schema = item('pr:schema', SCHEMA);
    const failed = { kind: 'error', message: 'x' } as const;
    const actionOf = (patch: Partial<PostgresqlListingView>) => {
      listings.set(new Map([['pr:db', view('pr:db', patch)]]));
      const target = tree.targetOf('status:pr:db');
      return target?.type === 'catalogStatus' ? target.action : null;
    };
    // A failed refresh over a cache with more pages: the line says Retry, so the menu does.
    expect(actionOf({ listing: more([schema]), canLoadMore: true, problem: failed })).toBe('retry');
    const refused = { ...more([schema]), hasMore: false };
    expect(actionOf({ listing: { ...refused, listingError: 'denied' } })).toBe('retry');
    expect(actionOf({ listing: { ...refused, coverage: 'stale' } })).toBe('retry');
    // A Load more in flight and an empty list offer nothing.
    expect(actionOf({ listing: more([schema]), refreshing: true, refreshFor: 'more' })).toBeNull();
    expect(actionOf({})).toBeNull();
    c.dispose();
  });

  it('a target dies with a new revision, and a row the tree lost', async () => {
    const { tree, listings, c } = setup();
    // Every row on the way down is drawn: the root lists the database, the database its schema,
    // the schema its relations, and its Other objects row a function.
    const drawn = (tables: PostgresqlCatalogItem[]) =>
      new Map([
        ['connection:pg1', view('connection:pg1', { listing: more([item('pr:db', DB)]) })],
        ['pr:db', view('pr:db', { listing: more([item('pr:schema', SCHEMA)]), canLoadMore: true })],
        ['nav:tables', view('nav:tables', { listing: { ...more(tables), hasMore: false } })],
        [
          'nav:views',
          view('nav:views', {
            listing: { ...more([item('pr:fn', ROUTINE, 'integer')]), hasMore: false }
          })
        ]
      ]);
    listings.set(drawn([item('pr:table', TABLE)]));
    await settle();
    const target = tree.targetOf('pr:table');
    expect(target && tree.isLive(target)).toBe(true);
    const status = tree.targetOf('status:pr:db');
    expect(status && tree.isLive(status)).toBe(true);
    // A member keeps the rows it learned, so the drawn rows decide.
    listings.set(drawn([]));
    expect(target && tree.isLive(target)).toBe(false);
    const group = tree.targetOf('nav:other');
    expect(group && tree.isLive(group)).toBe(true);
    // A kind's listing draws no row of its own.
    const kind = tree.targetOf('nav:views');
    expect(kind && tree.isLive(kind)).toBe(false);
    // The relations group draws no row of its own.
    const relations = tree.targetOf('nav:tables');
    expect(relations && tree.isLive(relations)).toBe(false);
    listings.set(new Map([['connection:pg1', view('connection:pg1')]]));
    expect(group && tree.isLive(group)).toBe(false);
    listings.set(new Map());
    expect(status && tree.isLive(status)).toBe(false);
    expect(target && tree.isLive({ ...target, configRevision: 2 })).toBe(false);
    c.dispose();
  });
});

describe('the tree: refresh', () => {
  it('a schema refreshes its open kinds; with none open, it opens and its relation kinds list', async () => {
    const { tree, member, listings, expandItems, c } = setup();
    await settle();
    expect(tree.refresh('pr:schema')).toBe(true);
    expect(member.refresh).toHaveBeenCalledWith('nav:views');
    expect(expandItems).not.toHaveBeenCalled();
    listings.set(new Map([['connection:pg1', view('connection:pg1')]]));
    tree.refresh('pr:schema');
    // The schema opens, and each relation kind's first listing goes to the server.
    expect(member.refresh).toHaveBeenCalledWith('nav:tables');
    expect(member.refresh).not.toHaveBeenCalledWith('nav:other');
    expect(expandItems).toHaveBeenCalledWith(['pr:schema']);
    c.dispose();
  });

  it('a schema refreshes every open group', async () => {
    const { tree, member, listings, c } = setup();
    await settle();
    listings.set(
      new Map([
        ['nav:tables', view('nav:tables')],
        ['nav:views', view('nav:views')]
      ])
    );
    tree.refresh('pr:schema');
    expect(member.refresh).toHaveBeenCalledWith('nav:tables');
    expect(member.refresh).toHaveBeenCalledWith('nav:views');
    c.dispose();
  });

  it('a closed root or database opens and lists from the server', async () => {
    const { tree, member, listings, expandItems, c } = setup();
    await settle();
    listings.set(new Map());
    for (const rowId of ['connection:pg1', 'pr:db']) {
      expect(tree.refresh(rowId), rowId).toBe(true);
      expect(member.refresh).toHaveBeenLastCalledWith(rowId);
      expect(expandItems).toHaveBeenLastCalledWith([rowId]);
    }
    c.dispose();
  });

  it('a closed kind opens its schema, and no nav: ID is expanded', async () => {
    const { tree, member, listings, expandItems, c } = setup();
    await settle();
    listings.set(new Map());
    // A collapsed schema's refresh button names its first relation kind.
    expect(tree.refresh('nav:tables')).toBe(true);
    expect(member.refresh).toHaveBeenCalledWith('nav:tables');
    expect(expandItems).toHaveBeenCalledWith(['pr:schema']);
    expect(expandItems.mock.calls.flat(2)).not.toContain('nav:tables');
    c.dispose();
  });

  it('an object refreshes the listing that holds it; a row with nothing to refresh answers false', async () => {
    const { tree, member, listings, c } = setup();
    await settle();
    expect(tree.refresh('pr:table')).toBe(false);
    listings.set(
      new Map([
        ['nav:views', view('nav:views')],
        ['nav:tables', view('nav:tables', { listing: more([item('pr:table', TABLE)]) })]
      ])
    );
    expect(tree.refresh('pr:table')).toBe(true);
    expect(member.refresh).toHaveBeenCalledWith('nav:tables');
    expect(member.refresh).not.toHaveBeenCalledWith('nav:views');
    c.dispose();
  });

  it('a database refreshes its schemas and the listings of the schema it folds', async () => {
    const { tree, member, listings, c } = setup();
    await settle();
    const folded = item('pr:schema', SCHEMA);
    (member as { foldedSchemaOf: (id: string) => unknown }).foldedSchemaOf = (id) =>
      id === 'pr:db' ? folded : undefined;
    listings.set(
      new Map([
        ['pr:db', view('pr:db')],
        ['nav:tables', view('nav:tables')]
      ])
    );
    expect(tree.refresh('pr:db')).toBe(true);
    expect(member.refresh).toHaveBeenCalledWith('pr:db');
    expect(member.refresh).toHaveBeenCalledWith('nav:tables');
    c.dispose();
  });
});

describe('buildTreeNodes places a PostgreSQL root', () => {
  const root: SidebarRow = { id: 'connection:pg1', label: { kind: 'text', text: 'PG' } };
  const extras = {
    checkedAt: {},
    problems: {},
    rowActions: {} as never,
    providerRoots: new Map([['pg1', { row: root, statusActions: new Map() }]])
  };
  const node = (patch: Partial<SidebarTreeNode>): SidebarTreeNode =>
    ({
      id: 'n',
      section: 'connections',
      nodeType: 'connection',
      parentId: null,
      sortOrder: 0,
      name: null,
      isCollapsed: false,
      itemId: null,
      createdAt: '',
      ...patch
    }) as SidebarTreeNode;

  it('with no connections node, in the flat list', () => {
    const { nodes } = buildTreeNodes([], new Set(), '', [], {}, undefined, null, extras);
    expect(nodes.map((row) => row.id)).toEqual(['connection:pg1']);
  });

  it('after the ordered MongoDB rows when the section has nodes but none for it', () => {
    const mongo = { id: 'm1', name: 'Mongo', uri: 'mongodb://x', databases: [] } as never;
    const tree = [node({ id: 'n1', itemId: 'm1' })];
    const { nodes } = buildTreeNodes([mongo], new Set(), '', tree, {}, undefined, null, extras);
    expect(nodes.map((row) => row.id)).toEqual(['connection:m1', 'connection:pg1']);
  });

  it('in its folder, once', () => {
    const tree = [
      node({ id: 'f', nodeType: 'folder', name: 'F' }),
      node({ id: 'n1', itemId: 'pg1', parentId: 'f' })
    ];
    const { nodes } = buildTreeNodes([], new Set(), '', tree, {}, undefined, null, extras);
    const ids: string[] = [];
    const walk = (rows: SidebarRow[]) => {
      for (const row of rows) {
        ids.push(row.id);
        if (row.children) walk(row.children);
      }
    };
    walk(nodes);
    expect(ids).toEqual(['folder:f', 'connection:pg1']);
  });
});

describe('the host passes expandItems to its members', () => {
  it("a member gets the host's expandItems", () => {
    const seen: NavigationMemberProps[] = [];
    const registry = createNavigationRegistry([
      {
        providerId: 'x',
        mode: 'tree',
        controller: defineController((_ctx, props: NavigationMemberProps) => {
          seen.push(props);
          return { connectionId: props.connectionId, providerId: 'x', mode: 'tree' as const };
        })
      }
    ]);
    const expandItems = vi.fn();
    const expandedItems = signal<readonly string[]>([encodeTreeId('connection', 'a')]);
    const def = defineController((ctx) =>
      createNavigationHost(ctx, {
        expandedItems,
        profiles: signal([{ id: 'a', providerId: 'x' }]),
        registry,
        expandItems
      })
    );
    const c = createTestController(def, { deps: {} as never, props: undefined as never });
    expect(seen[0]?.expandItems).toBe(expandItems);
    c.dispose();
  });
});

describe('a MongoDB copy refuses a PostgreSQL root', () => {
  it('no drop zone and no copy modal over it', () => {
    const openCollectionCopy = vi.fn();
    const def = defineController(() =>
      createSidebarDragDrop({
        connectionsTree: signal([]),
        moveNodeWrite: vi.fn(),
        openCollectionCopyCommand: signal(openCollectionCopy),
        openDatabaseCopyCommand: signal(null),
        isCopyTarget: (id) => id !== 'pg1'
      })
    );
    const c = createTestController(def, { deps: {} as never, props: undefined as never });
    const collection = encodeTreeId('collection', 'm1', 'shop', 'orders');
    expect(c.api.overrideDropZone(collection, 'connection:pg1')).toBe('none');
    expect(c.api.overrideDropZone(collection, 'connection:m2')).toBe('on');
    c.api.onDragEnd(collection, 'connection:pg1');
    expect(openCollectionCopy).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('the tree: Reveal', () => {
  const PG_TABLE: PostgresqlLocator = {
    ...DB,
    kind: 'table',
    schema: 'pg_catalog',
    name: 'pg_class'
  };
  const SEQUENCE: PostgresqlLocator = { ...DB, kind: 'sequence', schema: 'sales', name: 'ids' };

  it("a member's options decide: the filter, system schemas and the other kinds", async () => {
    const { tree, member, c } = setup();
    await settle();
    const options = member.tree as unknown as {
      set(value: typeof DEFAULT_POSTGRESQL_TREE): void;
    };
    expect(await tree.revealOf('pg1', TABLE)).toEqual(postgresqlRevealPath('pg1', TABLE));
    // A hidden database shows, dim, under the root's hidden row: the reveal opens that row.
    const path = postgresqlRevealPath('pg1', TABLE);
    options.set({ ...DEFAULT_POSTGRESQL_TREE, filteredDatabases: ['shop'] });
    expect(await tree.revealOf('pg1', TABLE)).toEqual({
      open: [...path.open, hiddenRowId('connection:pg1')],
      row: path.row
    });
    // A schema's and a relation's rules open their containers' hidden rows.
    options.set({
      ...DEFAULT_POSTGRESQL_TREE,
      childFilters: [
        { path: ['shop'], mode: 'ignore', names: ['sales'] },
        { path: ['shop', 'sales'], mode: 'ignore', names: ['orders'] }
      ]
    });
    expect(await tree.revealOf('pg1', TABLE)).toEqual({
      open: [...path.open, hiddenRowId(path.open[1]!), hiddenRowId(path.open[2]!)],
      row: path.row
    });
    // The maintenance database alone draws no hidden row: the reveal says why it cannot show it.
    (member.ownDatabase as unknown as { set(value: string): void }).set('shop');
    expect(await tree.revealOf('pg1', { ...TABLE, database: 'postgres' })).toEqual({
      hidden: "The connection's database filter hides the database postgres."
    });
    options.set({ ...DEFAULT_POSTGRESQL_TREE, dbFilterMode: 'allow', filteredDatabases: ['shop'] });
    expect(await tree.revealOf('pg1', TABLE)).toEqual(postgresqlRevealPath('pg1', TABLE));
    expect(await tree.revealOf('pg1', PG_TABLE)).toEqual({
      hidden: "The connection's tree options hide system schemas."
    });
    expect(await tree.revealOf('pg1', SEQUENCE)).toEqual({
      hidden: "The connection's tree options hide sequences, functions, procedures and types."
    });
    options.set({ ...DEFAULT_POSTGRESQL_TREE, showAllKinds: true, showSystemSchemas: true });
    expect(await tree.revealOf('pg1', SEQUENCE)).toEqual(postgresqlRevealPath('pg1', SEQUENCE));
    expect(await tree.revealOf('pg1', PG_TABLE)).toEqual(postgresqlRevealPath('pg1', PG_TABLE));
    c.dispose();
  });

  it('a folded schema reveals its database row', async () => {
    const { tree, member, c } = setup();
    await settle();
    const schemaRow = postgresqlRevealPath('pg1', SCHEMA).row;
    const databaseRow = postgresqlRevealPath('pg1', TABLE).open[1]!;
    (member as { foldedSchemaOf: (id: string) => unknown }).foldedSchemaOf = (id) =>
      id === databaseRow ? { id: schemaRow } : undefined;
    expect(await tree.revealOf('pg1', SCHEMA)).toEqual({
      open: ['connection:pg1'],
      row: databaseRow
    });
    c.dispose();
  });

  it("the filter never hides the profile's own database, as on ClickHouse", async () => {
    const { tree, member, c } = setup();
    await settle();
    const POSTGRES: PostgresqlLocator = { ...TABLE, database: 'postgres' };
    const own = member.ownDatabase as unknown as { set(value: string): void };
    // The default options hide `postgres` when the profile's database is another.
    own.set('shop');
    expect(await tree.revealOf('pg1', POSTGRES)).toEqual({
      hidden: "The connection's database filter hides the database postgres."
    });
    own.set('postgres');
    expect(await tree.revealOf('pg1', POSTGRES)).toEqual(postgresqlRevealPath('pg1', POSTGRES));
    // A connection with no member reads its profile's database.
    expect(await tree.revealOf('pg2', { ...POSTGRES })).toEqual(
      postgresqlRevealPath('pg2', POSTGRES)
    );
    c.dispose();
  });

  it('a connection with no member reads its stored options, not the defaults', async () => {
    const { tree, c } = setup();
    await settle();
    // The stored options show system schemas: no false "hidden".
    expect(await tree.revealOf('pg2', { ...PG_TABLE })).toEqual(
      postgresqlRevealPath('pg2', PG_TABLE)
    );
    c.dispose();
  });
});

describe('the tree: the Other objects row', () => {
  it('its refresh lists each other kind again', async () => {
    const { tree, member, c } = setup();
    await settle();
    expect(tree.refresh('nav:other')).toBe(true);
    expect(member.refresh).toHaveBeenCalledWith('nav:views');
    expect(member.refresh).not.toHaveBeenCalledWith('nav:tables');
    expect(member.refresh).not.toHaveBeenCalledWith('nav:other');
    c.dispose();
  });
});

describe('the tree: what Hide and Show Again read of a row', () => {
  const ARCHIVE: PostgresqlLocator = { ...DB, database: 'archive' };
  const SEQUENCE = { ...DB, kind: 'sequence', schema: 'sales', name: 'orders_id_seq' } as const;
  const listed = (items: PostgresqlCatalogItem[]) => ({ ...more(items), hasMore: false });
  /** The root lists two databases, `shop` its schema, and the schema a table and a sequence. */
  function listAll(listings: ReturnType<typeof setup>['listings']) {
    listings.set(
      new Map([
        [
          'connection:pg1',
          view('connection:pg1', {
            listing: listed([item('pr:db', DB), item('pr:archive', ARCHIVE)])
          })
        ],
        ['pr:db', view('pr:db', { listing: listed([item('pr:schema', SCHEMA)]) })],
        ['nav:tables', view('nav:tables', { listing: listed([item('pr:table', TABLE)]) })],
        [
          'nav:views',
          view('nav:views', {
            listing: listed([item('pr:seq', SEQUENCE as unknown as PostgresqlLocator)])
          })
        ]
      ])
    );
  }
  const where = (path: string[], name: string) => ({
    providerId: 'postgresql',
    connectionId: 'pg1',
    path,
    name
  });

  it('a database, a schema and a relation each read the names their container lists', async () => {
    const { tree, listings, c } = setup();
    listAll(listings);
    await settle();
    const database = tree.targetOf('pr:db');
    const schema = tree.targetOf('pr:schema');
    const table = tree.targetOf('pr:table');
    if (
      database?.type !== 'postgresqlDatabase' ||
      schema?.type !== 'postgresqlSchema' ||
      table?.type !== 'postgresqlObject'
    ) {
      throw new Error('the rows give no targets');
    }
    const shown = { hidden: false, everyDatabase: false, lastShown: false };
    expect(tree.visibilityOf(database)).toEqual({
      ...where([], 'shop'),
      ...shown,
      listed: ['shop', 'archive']
    });
    expect(tree.visibilityOf(schema)).toEqual({
      ...where(['shop'], 'sales'),
      ...shown,
      listed: ['sales']
    });
    // A schema's relations, not its other kinds: the sequence is not listed beside the table.
    expect(tree.visibilityOf(table)).toEqual({
      ...where(['shop', 'sales'], 'orders'),
      ...shown,
      listed: ['orders']
    });
    c.dispose();
  });

  it("the filter decides hidden and last shown, and the profile's own database is locked", async () => {
    const { tree, listings, member, c } = setup();
    listAll(listings);
    // The fake member's signals are writable, as the real member's options are to the tree.
    const writable = <T>(read: { peek(): T }) => read as unknown as { set(value: T): void };
    writable(member.tree).set({
      ...member.tree.peek(),
      dbFilterMode: 'allow',
      filteredDatabases: ['shop']
    });
    await settle();
    const shop = tree.targetOf('pr:db');
    if (shop?.type !== 'postgresqlDatabase') throw new Error('the row gives no target');
    const archive = { ...shop, rowId: 'pr:archive', locator: ARCHIVE };
    expect(tree.visibilityOf(archive)).toMatchObject({ hidden: true, lastShown: false });
    expect(tree.visibilityOf(shop)).toMatchObject({ hidden: false, lastShown: true });
    expect(tree.visibilityOf(shop)).not.toHaveProperty('locked');
    writable(member.ownDatabase).set('archive');
    expect(tree.visibilityOf(archive)).toMatchObject({
      hidden: false,
      locked: 'The tree always shows the database this connection opens.'
    });
    c.dispose();
  });

  it('a container the member has not listed reads no names; a routine and another connection read nothing', async () => {
    const { tree, c } = setup();
    await settle();
    const base = { connectionId: 'pg1', configRevision: 3, rowId: 'x' };
    expect(
      tree.visibilityOf({
        ...base,
        type: 'postgresqlSchema',
        locator: { ...SCHEMA, database: 'gone' }
      })
    ).toMatchObject({ path: ['gone'], name: 'sales', listed: [] });
    expect(
      tree.visibilityOf({ ...base, type: 'postgresqlObject', locator: TABLE, label: 'orders' })
    ).toMatchObject({ path: ['shop', 'sales'], listed: [] });
    expect(
      tree.visibilityOf({ ...base, type: 'postgresqlObject', locator: ROUTINE, label: 'area' })
    ).toBeUndefined();
    expect(
      tree.visibilityOf({ ...base, connectionId: 'pg9', type: 'postgresqlDatabase', locator: DB })
    ).toBeUndefined();
    c.dispose();
  });
});

describe('the tree: a connection’s member', () => {
  it('Refresh All asks the member, quiet when asked, and answers false with no member', async () => {
    const { tree, member, c } = setup();
    const refreshAll = vi.fn(async () => {});
    Object.assign(member, { refreshAll });
    await settle();
    await expect(tree.refreshAll('pg1')).resolves.toBe(true);
    await expect(tree.refreshAll('pg1', true)).resolves.toBe(true);
    expect(refreshAll.mock.calls).toEqual([[false], [true]]);
    await expect(tree.refreshAll('pg9')).resolves.toBe(false);
    expect(tree.memberOf('pg1')).toBe(member);
    expect(tree.memberOf('pg9')).toBeUndefined();
    c.dispose();
  });

  it('Load more goes to the member whose listing holds the row', async () => {
    const { tree, member, c } = setup();
    await settle();
    tree.loadMore('pr:db');
    tree.loadMore('pr:nowhere');
    expect(vi.mocked(member.loadMore).mock.calls).toEqual([['pr:db']]);
    c.dispose();
  });

  it('a hover card reads the root with its listings, and an object with its groups', async () => {
    const { tree, member, c } = setup();
    await settle();
    expect(tree.previewRowOf('connection:pg1')).toEqual({
      connectionId: 'pg1',
      connectionName: 'Analytics',
      listings: member.listings.peek()
    });
    expect(tree.previewRowOf('pr:table')).toEqual({
      connectionId: 'pg1',
      connectionName: 'Analytics',
      item: member.itemOf('pr:table'),
      listings: member.listings.peek(),
      groupsOf: member.groupsOf
    });
    expect(tree.previewRowOf('connection:pg9')).toBeUndefined();
    expect(tree.previewRowOf('pr:unknown')).toBeUndefined();
    expect(tree.previewRowOf(encodeTreeId('connection', 'mongo1'))).toBeUndefined();
    c.dispose();
  });

  it('a root and a pin live while the profile keeps the revision they were read at', async () => {
    const { tree, c } = setup();
    await settle();
    const root = tree.targetOf('connection:pg1');
    if (!root) throw new Error('no root target');
    const pin = {
      type: 'postgresqlPin',
      connectionId: 'pg1',
      configRevision: 3,
      pinId: 'pp:1',
      locator: TABLE,
      displayName: 'sales.orders',
      unavailable: false
    } as const;
    expect([tree.isLive(root), tree.isLive(pin as never)]).toEqual([true, true]);
    expect(tree.isLive({ ...pin, configRevision: 2 } as never)).toBe(false);
    c.dispose();
  });
});
