/** The sidebar inside the full window, since its faults are relationships with the rest of it. */

import { hiddenRowId } from '@renderer/features/sidebar/utils/hiddenRowIds';
import {
  DEFAULT_CLICKHOUSE_TREE,
  DEFAULT_POSTGRESQL_TREE
} from '@shared/providers/providerUiState';
import type { Meta, StoryObj } from '@storybook/react';
import {
  ALL_ENGINES,
  ANALYTICS_ALL_KINDS_EXPANDED,
  ANALYTICS_EXPANDED,
  ANALYTICS_FOLDED_EXPANDED,
  ANALYTICS_ID,
  ANALYTICS_ORDERS_ROW,
  ANALYTICS_PIN,
  ANALYTICS_POSTGRESQL,
  ANALYTICS_STATES_EXPANDED,
  ANALYTICS_SUMMARY,
  CONNECTIONS,
  clickhouseStatesListing,
  EVENTS_CH_ALL_GROUPS_EXPANDED,
  EVENTS_CH_EXPANDED,
  EVENTS_CH_ID,
  EVENTS_CH_PIN,
  EVENTS_CH_SUMMARY,
  EVENTS_CLICKHOUSE,
  EVENTS_DB_ROW,
  EVENTS_HITS_ROW,
  HITS_DESCRIPTION,
  MONGODB_AND_POSTGRESQL,
  mockError,
  NEVER_RESOLVE,
  ORDERS_DESCRIPTION,
  PINNED_COLLECTIONS,
  PRODUCTION,
  postgresqlStatesListing,
  profileRoutesOf,
  REDIS_COUNTS_REFUSED,
  REDIS_MANY_DATABASES,
  redisListingFrom,
  SESSIONS_REDIS,
  SESSIONS_REDIS_BINARY_PIN,
  SESSIONS_REDIS_ID,
  SESSIONS_REDIS_PIN,
  SESSIONS_REDIS_SUMMARY,
  SHOP_ORDERS_DESCRIPTION,
  SHOP_SQLITE,
  SHOP_SQLITE_ID,
  SHOP_SQLITE_ORDERS_ROW,
  SHOP_SQLITE_PIN,
  SHOP_SQLITE_SUMMARY,
  STAGING,
  sessionsDatabaseRow,
  treeForSection,
  treeNode,
  UI_STATE
} from '../../../.storybook/fixtures';
import { FAVORITES, SIDEBAR_TREE } from '../../../.storybook/fixtures/sidebar';
import type { MockWorld } from '../../../.storybook/mocks/trpc';
import { click, fill, hover, press, rightClick, wait } from '../../../.storybook/scene';
import { fullscreen, scene } from '../../../.storybook/story';

const meta: Meta = { title: 'Sidebar', ...fullscreen };
export default meta;

/** The connection tree itself, the element that owns its keyboard. */
const CONNECTIONS_TREE = '[data-testid="sidebar-section-connections"] [role="tree"]';

/** Saved queries in a folder, two pinned collections, three connections under one folder. */
export const Default: StoryObj = scene();

/** Production expanded to every tree level from persisted expansion, as a launch restores it. */
export const TreeExpanded: StoryObj = scene({
  world: {
    'uiState.get': {
      ...UI_STATE,
      expandedTreeItems: [
        treeNode.connection('conn-prod'),
        treeNode.db('conn-prod', 'shop'),
        treeNode.collection('conn-prod', 'shop', 'orders'),
        treeNode.indexes('conn-prod', 'shop', 'orders'),
        treeNode.db('conn-prod', 'analytics'),
        treeNode.connection('conn-staging'),
        treeNode.db('conn-staging', 'shop')
      ]
    }
  }
});

/** A collection open to its Indexes node, beside the section header's count. */
export const CollectionExpanded: StoryObj = scene({
  world: {
    'uiState.get': {
      ...UI_STATE,
      expandedTreeItems: [
        treeNode.connection('conn-prod'),
        treeNode.db('conn-prod', 'shop'),
        treeNode.collection('conn-prod', 'shop', 'orders'),
        treeNode.collection('conn-prod', 'shop', 'reviews')
      ]
    }
  }
});

/** A PostgreSQL profile with schemas and a flat list of kinds; a pin of a gone table. */
const POSTGRESQL_WORLD: MockWorld = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    ANALYTICS_SUMMARY
  ],
  // The PostgreSQL profile's view, and the MongoDB ones as the world serves them.
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === ANALYTICS_ID
      ? ANALYTICS_POSTGRESQL
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input),
  'providerProfiles.providers': MONGODB_AND_POSTGRESQL,
  'uiState.get': { ...UI_STATE, expandedTreeItems: [treeNode.connection(ANALYTICS_ID)] },
  'uiState.getProviderState': {
    tree: DEFAULT_POSTGRESQL_TREE,
    navigation: { version: 1, expanded: ANALYTICS_EXPANDED }
  },
  'providerCatalog.listPins': [...PINNED_COLLECTIONS, ANALYTICS_PIN],
  'sidebarTree.getBySection': (input: { section: 'favorites' | 'pinned' | 'connections' }) =>
    input.section === 'pinned'
      ? [
          ...treeForSection('pinned'),
          {
            id: 'node-pin-analytics',
            section: 'pinned' as const,
            nodeType: 'pinned_resource' as const,
            parentId: null,
            sortOrder: 99,
            name: null,
            isCollapsed: false,
            itemId: ANALYTICS_PIN.id,
            createdAt: '2026-10-21T09:00:00.000Z'
          }
        ]
      : treeForSection(input.section)
};

export const Postgresql: StoryObj = scene({ world: POSTGRESQL_WORLD });

/** "Show all object types": an `Other objects` row under `sales`. */
export const PostgresqlAllKinds: StoryObj = scene({
  world: {
    ...POSTGRESQL_WORLD,
    'uiState.getProviderState': {
      tree: { ...DEFAULT_POSTGRESQL_TREE, showAllKinds: true },
      navigation: { version: 1, expanded: ANALYTICS_ALL_KINDS_EXPANDED }
    }
  }
});

/** A database with one visible schema shows its tables directly. */
export const PostgresqlFolded: StoryObj = scene({
  world: {
    ...POSTGRESQL_WORLD,
    'uiState.getProviderState': {
      tree: DEFAULT_POSTGRESQL_TREE,
      navigation: { version: 1, expanded: ANALYTICS_FOLDED_EXPANDED }
    }
  }
});

/** A PostgreSQL draft saved as a favorite. */
export const PostgresqlFavorite: StoryObj = scene({
  world: {
    ...POSTGRESQL_WORLD,
    'favoriteQueries.getAll': [
      ...FAVORITES,
      {
        id: 'fav-pg-revenue',
        type: 'query' as const,
        name: 'Revenue by country',
        connectionId: ANALYTICS_ID,
        dbName: 'warehouse',
        providerId: 'postgresql',
        code: 'SELECT c.country, sum(o.total) AS revenue FROM sales.orders o JOIN sales.customers c ON c.id = o.customer_id GROUP BY 1',
        request: {
          version: 1,
          providerId: 'postgresql',
          kind: 'sql',
          database: 'warehouse',
          schema: 'sales',
          text: 'SELECT c.country, sum(o.total) AS revenue FROM sales.orders o JOIN sales.customers c ON c.id = o.customer_id GROUP BY 1',
          parameters: []
        },
        providerView: {
          view: 'chart',
          table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 50 }
        },
        viewType: 'table',
        lastUsedAt: '2026-10-22T10:00:00.000Z',
        createdAt: '2026-10-20T09:00:00.000Z'
      }
    ] as never,
    // Its place in the Favorites list, after the other top-level ones.
    'sidebarTree.getBySection': (input: { section: 'favorites' | 'pinned' | 'connections' }) => [
      ...SIDEBAR_TREE.filter((n) => n.section === input.section),
      ...(input.section === 'favorites'
        ? [
            {
              id: 'node-fav-pg-revenue',
              section: 'favorites' as const,
              nodeType: 'favorite_query' as const,
              parentId: null,
              sortOrder: 4,
              name: null,
              isCollapsed: false,
              itemId: 'fav-pg-revenue',
              createdAt: '2026-10-20T09:00:00.000Z'
            }
          ]
        : [])
    ]
  }
});

/** A listing's states: `No access`, and `3 loaded` with More. */
export const PostgresqlStates: StoryObj = scene({
  world: {
    ...POSTGRESQL_WORLD,
    'uiState.getProviderState': {
      tree: { ...DEFAULT_POSTGRESQL_TREE, showAllKinds: true },
      navigation: { version: 1, expanded: ANALYTICS_STATES_EXPANDED }
    },
    'providerCatalog.listChildren': postgresqlStatesListing() as never
  }
});

/** A PostgreSQL table row's menu: details, copy, pin, refresh. */
export const PostgresqlTableMenu: StoryObj = scene({
  world: POSTGRESQL_WORLD,
  steps: [rightClick(`[data-testid="tree-node-${ANALYTICS_ORDERS_ROW}"]`)]
});

/** A PostgreSQL table's Maintenance submenu: Analyze, Vacuum, Vacuum and Analyze. */
export const PostgresqlTableMaintenanceMenu: StoryObj = scene({
  world: POSTGRESQL_WORLD,
  steps: [
    rightClick(`[data-testid="tree-node-${ANALYTICS_ORDERS_ROW}"]`),
    hover('[data-testid="menu-item-maintenance"]'),
    wait(300)
  ]
});

/** A PostgreSQL table's Copy as submenu: SELECT, INSERT and UPDATE. */
export const PostgresqlTableCopyAsMenu: StoryObj = scene({
  world: POSTGRESQL_WORLD,
  steps: [
    rightClick(`[data-testid="tree-node-${ANALYTICS_ORDERS_ROW}"]`),
    hover('[data-testid="menu-item-copy-as"]'),
    wait(300)
  ]
});

/** A table opened to its columns and marks, then its `indexes` row. */
export const PostgresqlColumnsExpanded: StoryObj = scene({
  world: {
    ...POSTGRESQL_WORLD,
    'uiState.getProviderState': {
      tree: DEFAULT_POSTGRESQL_TREE,
      navigation: {
        version: 1,
        expanded: [...ANALYTICS_EXPANDED, ANALYTICS_ORDERS_ROW, `${ANALYTICS_ORDERS_ROW}|indexes`]
      }
    },
    'providerCatalog.describe': ORDERS_DESCRIPTION
  }
});

/** The hover card of a PostgreSQL table. */
export const PostgresqlHoverTable: StoryObj = scene({
  world: {
    ...POSTGRESQL_WORLD,
    'providerCatalog.postgresqlStats': {
      kind: 'relation',
      totalBytes: 2_621_440,
      indexBytes: 393_216,
      indexCount: 3,
      estimatedRows: 12_031
    }
  },
  steps: [hover(`[data-tree-id="${ANALYTICS_ORDERS_ROW}"]`), wait(900)]
});

/** The hover card of a PostgreSQL connection: MongoDB's connection card. */
export const PostgresqlHoverConnection: StoryObj = scene({
  world: POSTGRESQL_WORLD,
  steps: [hover(`[data-tree-id="connection:${ANALYTICS_ID}"]`), wait(900)]
});

/** A PostgreSQL root's menu: Refresh databases, Edit, Delete (the tree options are in Edit). */
export const PostgresqlRootMenu: StoryObj = scene({
  world: POSTGRESQL_WORLD,
  steps: [rightClick(`[data-testid="tree-node-connection:${ANALYTICS_ID}"]`)]
});

/** A ClickHouse profile with groups and counts; `system` hidden; a pinned table. */
const CLICKHOUSE_WORLD: MockWorld = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    EVENTS_CH_SUMMARY
  ],
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === EVENTS_CH_ID
      ? EVENTS_CLICKHOUSE
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input),
  'providerProfiles.providers': ALL_ENGINES,
  'uiState.get': { ...UI_STATE, expandedTreeItems: [treeNode.connection(EVENTS_CH_ID)] },
  'uiState.getProviderState': {
    tree: DEFAULT_CLICKHOUSE_TREE,
    navigation: { version: 1, expanded: EVENTS_CH_EXPANDED }
  },
  'providerCatalog.listPins': [...PINNED_COLLECTIONS, EVENTS_CH_PIN],
  'sidebarTree.getBySection': (input: { section: 'favorites' | 'pinned' | 'connections' }) =>
    input.section === 'pinned'
      ? [
          ...treeForSection('pinned'),
          {
            id: 'node-pin-events-clickhouse',
            section: 'pinned' as const,
            nodeType: 'pinned_resource' as const,
            parentId: null,
            sortOrder: 99,
            name: null,
            isCollapsed: false,
            itemId: EVENTS_CH_PIN.id,
            createdAt: '2026-10-24T09:00:00.000Z'
          }
        ]
      : treeForSection(input.section)
};

export const Clickhouse: StoryObj = scene({ world: CLICKHOUSE_WORLD });

/** A SQLite profile open to its objects. */
const SQLITE_WORLD: MockWorld = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    SHOP_SQLITE_SUMMARY
  ],
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === SHOP_SQLITE_ID
      ? SHOP_SQLITE
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input),
  'providerProfiles.providers': ALL_ENGINES,
  'uiState.get': { ...UI_STATE, expandedTreeItems: [treeNode.connection(SHOP_SQLITE_ID)] },
  'uiState.getProviderState': {
    tree: DEFAULT_CLICKHOUSE_TREE,
    navigation: { version: 1, expanded: [] }
  }
};

export const Sqlite: StoryObj = scene({ world: SQLITE_WORLD });

/** A SQLite table opened from its chevron: its columns with their marks and its index. */
export const SqliteTableColumns: StoryObj = scene({
  world: {
    ...SQLITE_WORLD,
    'providerCatalog.sqliteDescribe': SHOP_ORDERS_DESCRIPTION,
    'uiState.getProviderState': {
      tree: DEFAULT_CLICKHOUSE_TREE,
      navigation: { version: 1, expanded: [SHOP_SQLITE_ORDERS_ROW] }
    }
  }
});

/** The hover card of a SQLite table: no row count and no size. */
export const SqliteHoverTable: StoryObj = scene({
  world: { ...SQLITE_WORLD, 'providerCatalog.sqliteDescribe': SHOP_ORDERS_DESCRIPTION },
  steps: [hover(`[data-tree-id="${SHOP_SQLITE_ORDERS_ROW}"]`), wait(900)]
});

/** The hover card of a SQLite connection: the file, its one database, the limits, the access. */
export const SqliteHoverConnection: StoryObj = scene({
  world: SQLITE_WORLD,
  steps: [hover(`[data-tree-id="connection:${SHOP_SQLITE_ID}"]`), wait(900)]
});

/** A pin of a SQLite table in the Pinned section, with its connection's name. */
export const SqlitePinned: StoryObj = scene({
  world: {
    ...SQLITE_WORLD,
    'providerCatalog.listPins': [...PINNED_COLLECTIONS, SHOP_SQLITE_PIN],
    'sidebarTree.getBySection': (input: { section: 'favorites' | 'pinned' | 'connections' }) =>
      input.section === 'pinned'
        ? [
            ...treeForSection('pinned'),
            {
              id: 'node-pin-inventory-orders',
              section: 'pinned' as const,
              nodeType: 'pinned_resource' as const,
              parentId: null,
              sortOrder: 99,
              name: null,
              isCollapsed: false,
              itemId: SHOP_SQLITE_PIN.id,
              createdAt: '2026-10-30T09:00:00.000Z'
            }
          ]
        : treeForSection(input.section)
  }
});

/** A SQLite table row's menu. */
export const SqliteTableMenu: StoryObj = scene({
  world: SQLITE_WORLD,
  steps: [rightClick(`[data-testid="tree-node-${SHOP_SQLITE_ORDERS_ROW}"]`)]
});

/** The `events` database with every kind. */
export const ClickhouseAllKinds: StoryObj = scene({
  world: {
    ...CLICKHOUSE_WORLD,
    'uiState.getProviderState': {
      tree: DEFAULT_CLICKHOUSE_TREE,
      navigation: { version: 1, expanded: EVENTS_CH_ALL_GROUPS_EXPANDED }
    }
  }
});

/** A ClickHouse table opened to its columns and keys. */
export const ClickhouseColumnsExpanded: StoryObj = scene({
  world: {
    ...CLICKHOUSE_WORLD,
    'uiState.getProviderState': {
      tree: DEFAULT_CLICKHOUSE_TREE,
      navigation: {
        version: 1,
        expanded: [...EVENTS_CH_ALL_GROUPS_EXPANDED, EVENTS_HITS_ROW, `${EVENTS_HITS_ROW}|indexes`]
      }
    },
    'providerCatalog.describe': HITS_DESCRIPTION
  }
});

/** The system databases shown: a filter that hides nothing. */
export const ClickhouseSystemDatabases: StoryObj = scene({
  world: {
    ...CLICKHOUSE_WORLD,
    'uiState.getProviderState': {
      tree: { ...DEFAULT_CLICKHOUSE_TREE, filteredDatabases: [] },
      navigation: { version: 1, expanded: [] }
    }
  }
});

/** A ClickHouse group's states: `No access`, and `2 loaded` with More. */
export const ClickhouseStates: StoryObj = scene({
  world: {
    ...CLICKHOUSE_WORLD,
    'uiState.getProviderState': {
      tree: DEFAULT_CLICKHOUSE_TREE,
      navigation: { version: 1, expanded: EVENTS_CH_ALL_GROUPS_EXPANDED }
    },
    'providerCatalog.listChildren': clickhouseStatesListing() as never
  }
});

/** A ClickHouse table row's menu: Browse, details, copy, pin, refresh. */
export const ClickhouseTableMenu: StoryObj = scene({
  world: CLICKHOUSE_WORLD,
  steps: [rightClick(`[data-testid="tree-node-${EVENTS_HITS_ROW}"]`)]
});

/** A ClickHouse database row's menu: Create Table, Rename and Drop Database. */
export const ClickhouseDatabaseMenu: StoryObj = scene({
  world: CLICKHOUSE_WORLD,
  steps: [rightClick(`[data-testid="tree-node-${EVENTS_DB_ROW}"]`)]
});

/** A ClickHouse table's Maintenance submenu: Optimize, FINAL, and Deduplicate. */
export const ClickhouseTableMaintenanceMenu: StoryObj = scene({
  world: CLICKHOUSE_WORLD,
  steps: [
    rightClick(`[data-testid="tree-node-${EVENTS_HITS_ROW}"]`),
    hover('[data-testid="menu-item-maintenance"]'),
    wait(300)
  ]
});

/** The hover card of a ClickHouse table: its engine, its rows and its size. */
export const ClickhouseHoverTable: StoryObj = scene({
  world: CLICKHOUSE_WORLD,
  steps: [hover(`[data-tree-id="${EVENTS_HITS_ROW}"]`), wait(900)]
});

/** The hover card of a ClickHouse connection: MongoDB's connection card. */
export const ClickhouseHoverConnection: StoryObj = scene({
  world: CLICKHOUSE_WORLD,
  steps: [hover(`[data-tree-id="connection:${EVENTS_CH_ID}"]`), wait(900)]
});

/** The filter narrowing the tree as you type. */
export const Filtering: StoryObj = scene({
  world: {
    'uiState.get': {
      ...UI_STATE,
      expandedTreeItems: [treeNode.connection('conn-prod'), treeNode.db('conn-prod', 'shop')]
    }
  },
  steps: [fill('[data-testid="sidebar-search-input"]', 'ord')]
});

/** Every section collapsed — the arrangement someone uses when the tree is all they want. */
export const SectionsCollapsed: StoryObj = scene({
  world: {
    'uiState.get': {
      ...UI_STATE,
      collapsedSections: { favorites: true, pinned: true, connections: false }
    }
  }
});

/** Nothing saved and nothing pinned: two empty sections above a populated tree. */
export const NothingSaved: StoryObj = scene({
  world: {
    'favoriteQueries.getAll': [],
    'providerCatalog.listPins': [],
    'sidebarTree.getBySection': (input: { section: string }) =>
      input.section === 'connections'
        ? [
            {
              id: 'node-conn-prod',
              section: 'connections' as const,
              nodeType: 'connection' as const,
              parentId: null,
              sortOrder: 0,
              name: null,
              isCollapsed: false,
              itemId: 'conn-prod',
              createdAt: '2026-07-04T11:20:00.000Z'
            }
          ]
        : []
  }
});

/** An unreachable connection: the cold dot tells it from an empty one. */
export const ConnectionOffline: StoryObj = scene({
  world: {
    'connectionTree.getConnectionStatuses': {
      'conn-prod': 'offline',
      'conn-staging': 'online',
      'conn-local': 'offline'
    }
  }
});

/** One connection and one database, as most people have. */
export const SingleConnection: StoryObj = scene({
  world: {
    ...profileRoutesOf([CONNECTIONS[2]!]),
    'connectionTree.getConnectionStatuses': { 'conn-local': 'online' },
    'favoriteQueries.getAll': [],
    'providerCatalog.listPins': [],
    'sidebarTree.getBySection': (input: { section: string }) =>
      input.section === 'connections'
        ? [
            {
              id: 'node-conn-local',
              section: 'connections' as const,
              nodeType: 'connection' as const,
              parentId: null,
              sortOrder: 0,
              name: null,
              isCollapsed: false,
              itemId: 'conn-local',
              createdAt: '2026-07-04T11:20:00.000Z'
            }
          ]
        : [],
    'uiState.get': { ...UI_STATE, expandedTreeItems: ['conn-local', 'conn-local::playground'] }
  }
});

/** A connection's menu by a real click; write protection changes its entries. */
export const ConnectionMenu: StoryObj = scene({
  steps: [rightClick(`[data-testid="tree-node-connection:${PRODUCTION.id}"]`)]
});

/** A saved query whose connection was deleted. */
export const FavoriteNoConnectionMenu: StoryObj = scene({
  steps: [rightClick('[data-testid="sidebar-node-node-fav-archived-refunds"] button')]
});

/** Staging has no write protection, so its menu offers what Production's withholds. */
export const ConnectionMenuUnprotected: StoryObj = scene({
  steps: [rightClick(`[data-testid="tree-node-connection:${STAGING.id}"]`)]
});

/** The refresh button on the keyboard cursor's row; a still cannot hover. */
export const RowRefresh: StoryObj = scene({
  world: {
    'uiState.get': {
      ...UI_STATE,
      expandedTreeItems: [treeNode.connection('conn-prod'), treeNode.db('conn-prod', 'shop')]
    }
  },
  steps: [
    press(CONNECTIONS_TREE, 'ArrowDown'),
    press(CONNECTIONS_TREE, 'ArrowDown'),
    press(CONNECTIONS_TREE, 'ArrowDown')
  ]
});

/** Shift+F10 on the cursor's row: the row's menu, opened from the keyboard, with F5 beside it. */
export const RowMenuFromKeyboard: StoryObj = scene({
  world: {
    'uiState.get': {
      ...UI_STATE,
      expandedTreeItems: [treeNode.connection('conn-prod')]
    }
  },
  steps: [
    press(CONNECTIONS_TREE, 'ArrowDown'),
    press(CONNECTIONS_TREE, 'ArrowDown'),
    press(CONNECTIONS_TREE, 'ArrowDown'),
    press(CONNECTIONS_TREE, 'F10', { shiftKey: true }),
    wait(100)
  ]
});

/**
 * Four databases with different status lines: empty, filtered, a failed load and a failed
 * re-check. Real chevron clicks, since the lines come from the tree's own fetches.
 */
const REPORTING = {
  ...CONNECTIONS[2]!,
  id: 'conn-reporting',
  name: 'Reporting',
  color: '#8b5cf6',
  collectionFilterMode: 'ignore' as const,
  filteredCollections: ['app_events', 'job_runs'],
  databases: [
    { name: 'archive', collections: [] },
    { name: 'logs', collections: [{ name: 'app_events' }, { name: 'job_runs' }] },
    { name: 'orders', collections: [] },
    { name: 'metrics', collections: [{ name: 'daily' }, { name: 'hourly' }] }
  ]
};
/** A listing page item of the Reporting connection: a database, or a collection of one. */
const catalogItem = (database: string | undefined, name: string) =>
  database === undefined
    ? {
        id: treeNode.db('conn-reporting', name),
        locator: { providerId: 'mongodb', version: 1, kind: 'database', database: name },
        kind: 'database',
        name,
        parentId: null,
        hasChildren: true
      }
    : {
        id: treeNode.collection('conn-reporting', database, name),
        locator: {
          providerId: 'mongodb',
          version: 1,
          kind: 'collection',
          database,
          collection: name
        },
        kind: 'collection',
        name,
        parentId: treeNode.db('conn-reporting', database),
        hasChildren: true,
        metadata: { collectionType: 'collection' }
      };
const reportingDb = (dbName: string) =>
  `[data-testid="tree-toggle-${treeNode.db('conn-reporting', dbName)}"]`;

export const ListStates: StoryObj = scene({
  world: {
    ...profileRoutesOf([REPORTING]),
    'connectionTree.getConnectionStatuses': { 'conn-reporting': 'online' },
    'favoriteQueries.getAll': [],
    'providerCatalog.listPins': [],
    'sidebarTree.getBySection': (input: { section: string }) =>
      input.section === 'connections'
        ? [
            {
              id: 'node-conn-reporting',
              section: 'connections' as const,
              nodeType: 'connection' as const,
              parentId: null,
              sortOrder: 0,
              name: null,
              isCollapsed: false,
              itemId: 'conn-reporting',
              createdAt: '2026-07-04T11:20:00.000Z'
            }
          ]
        : [],
    // Each list's catalog listing: `orders` was never listed and its load
    // fails; `metrics` was listed long ago and its re-check fails; the other two are current.
    'providerCatalog.listChildren': (input: {
      parent: { database: string } | null;
      refresh: boolean;
    }) => {
      const database = input.parent?.database;
      if (input.refresh && (database === 'orders' || database === 'metrics')) {
        return mockError(
          `not authorized on ${database} to execute command { listCollections: 1 }`
        ) as never;
      }
      const now = Date.now();
      const listing =
        database === 'orders'
          ? { state: 'never' as const, listedAt: null }
          : {
              state: 'complete' as const,
              listedAt: database === 'metrics' ? now - 3_600_000 : now
            };
      const rows: { name: string }[] =
        database === undefined
          ? REPORTING.databases
          : (REPORTING.databases.find((db) => db.name === database)?.collections ?? []);
      return {
        items: listing.state === 'never' ? [] : rows.map((row) => catalogItem(database, row.name)),
        nextToken: null,
        observedAt: now,
        complete: true,
        listing
      } as never;
    },
    'uiState.get': { ...UI_STATE, expandedTreeItems: [treeNode.connection('conn-reporting')] }
  },
  steps: [
    click(reportingDb('archive')),
    click(reportingDb('logs')),
    click(reportingDb('orders')),
    click(reportingDb('metrics')),
    wait(150)
  ]
});

/** A Redis profile open to its databases and db0's entry rows. */
const REDIS_WORLD: MockWorld = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    SESSIONS_REDIS_SUMMARY
  ],
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === SESSIONS_REDIS_ID
      ? SESSIONS_REDIS
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input),
  'providerProfiles.providers': ALL_ENGINES,
  'uiState.get': { ...UI_STATE, expandedTreeItems: [treeNode.connection(SESSIONS_REDIS_ID)] },
  'uiState.getProviderState': {
    tree: DEFAULT_CLICKHOUSE_TREE,
    navigation: { version: 1, expanded: [sessionsDatabaseRow(0)] }
  }
};

export const Redis: StoryObj = scene({ world: REDIS_WORLD });

/** The user may run neither INFO nor DBSIZE: the own database with no count, and the note. */
export const RedisCountsRefused: StoryObj = scene({
  world: {
    ...REDIS_WORLD,
    'providerCatalog.redisListDatabases': REDIS_COUNTS_REFUSED,
    'uiState.getProviderState': {
      tree: DEFAULT_CLICKHOUSE_TREE,
      navigation: { version: 1, expanded: [] }
    }
  }
});

/** A cut list on a server that refused CONFIG: both notes, then the databases. */
export const RedisManyDatabases: StoryObj = scene({
  world: {
    ...REDIS_WORLD,
    'providerCatalog.redisListDatabases': REDIS_MANY_DATABASES,
    'uiState.getProviderState': {
      tree: DEFAULT_CLICKHOUSE_TREE,
      navigation: { version: 1, expanded: [] }
    }
  }
});

/** Two Redis profiles: one stuck Loading, one failing with Retry. */
const QUEUE_ID = 'conn-queue-redis';
export const RedisLoadingAndFailed: StoryObj = scene({
  world: {
    ...REDIS_WORLD,
    'providerProfiles.list': [
      ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
      SESSIONS_REDIS_SUMMARY,
      { ...SESSIONS_REDIS_SUMMARY, id: QUEUE_ID, name: 'Queue', color: '#f59e0b', sortOrder: 13 }
    ],
    'providerProfiles.get': (input: { connectionId: string }) =>
      input.connectionId === QUEUE_ID
        ? { ...SESSIONS_REDIS, id: QUEUE_ID, name: 'Queue', color: '#f59e0b' }
        : input.connectionId === SESSIONS_REDIS_ID
          ? SESSIONS_REDIS
          : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input),
    'uiState.get': {
      ...UI_STATE,
      expandedTreeItems: [treeNode.connection(SESSIONS_REDIS_ID), treeNode.connection(QUEUE_ID)]
    },
    'uiState.getProviderState': {
      tree: DEFAULT_CLICKHOUSE_TREE,
      navigation: { version: 1, expanded: [] }
    },
    'providerCatalog.redisListDatabases': (input: { connectionId: string; refresh: boolean }) =>
      input.connectionId === SESSIONS_REDIS_ID
        ? (NEVER_RESOLVE as never)
        : input.refresh
          ? (mockError('connect ECONNREFUSED 10.0.0.7:6379') as never)
          : redisListingFrom({ items: [], coverage: 'never', complete: false, listedAt: null })
  }
});

/** The Redis root's menu: Connect, Refresh Databases, Edit and Delete Connection. */
export const RedisRootMenu: StoryObj = scene({
  world: REDIS_WORLD,
  steps: [rightClick(`[data-testid="tree-node-connection:${SESSIONS_REDIS_ID}"]`)]
});

/** A Redis database's menu: Browse Keys, Copy Name and Refresh Databases. */
export const RedisDatabaseMenu: StoryObj = scene({
  world: REDIS_WORLD,
  steps: [rightClick(`[data-testid="tree-node-${sessionsDatabaseRow(1)}"]`)]
});

/** The pinned node of a Redis pin in the Pinned section's tree. */
const redisPinNode = (id: string, itemId: string, sortOrder: number) => ({
  id,
  section: 'pinned' as const,
  nodeType: 'pinned_resource' as const,
  parentId: null,
  sortOrder,
  name: null,
  isCollapsed: false,
  itemId,
  createdAt: '2026-10-31T09:00:00.000Z'
});

/** Two Redis pins: a text key and a gone binary key. */
const REDIS_PINNED_WORLD: MockWorld = {
  ...REDIS_WORLD,
  'providerCatalog.listPins': [
    ...PINNED_COLLECTIONS,
    SESSIONS_REDIS_PIN,
    { ...SESSIONS_REDIS_BINARY_PIN, state: 'unavailable' as const }
  ],
  'sidebarTree.getBySection': (input: { section: 'favorites' | 'pinned' | 'connections' }) =>
    input.section === 'pinned'
      ? [
          ...treeForSection('pinned'),
          redisPinNode('node-pin-session', SESSIONS_REDIS_PIN.id, 98),
          redisPinNode('node-pin-binary', SESSIONS_REDIS_BINARY_PIN.id, 99)
        ]
      : treeForSection(input.section)
};

export const RedisPinned: StoryObj = scene({ world: REDIS_PINNED_WORLD });

/** A Redis pin's menu: Open, Copy Name, Unpin and Reveal in Connection Tree. */
export const RedisPinMenu: StoryObj = scene({
  world: REDIS_PINNED_WORLD,
  steps: [rightClick(`[data-pinned-resource="${SESSIONS_REDIS_PIN.id}"] button`)]
});

/** The Redis root's card: host and port, databases, TLS, SSH, user. */
export const RedisHoverConnection: StoryObj = scene({
  world: REDIS_WORLD,
  steps: [hover(`[data-tree-id="connection:${SESSIONS_REDIS_ID}"]`), wait(900)]
});

/** The Redis root's card over a cached listing. */
export const RedisHoverCachedListing: StoryObj = scene({
  world: {
    ...REDIS_WORLD,
    'providerCatalog.redisListDatabases': () =>
      redisListingFrom({ factsKnown: false, listedAt: Date.now() - 3 * 3_600_000 })
  },
  steps: [hover(`[data-tree-id="connection:${SESSIONS_REDIS_ID}"]`), wait(900)]
});

/** A Redis database's card: its key count. */
export const RedisHoverDatabase: StoryObj = scene({
  world: REDIS_WORLD,
  steps: [hover(`[data-tree-id="${sessionsDatabaseRow(1)}"]`), wait(900)]
});

/** MongoDB's open `conn-prod`, so its databases are rows (the hover cards' reference). */
const MONGODB_HOVER_WORLD: MockWorld = {
  'uiState.get': {
    ...UI_STATE,
    expandedTreeItems: [treeNode.connection('conn-prod'), treeNode.db('conn-prod', 'shop')]
  }
};

/** MongoDB's connection card: every engine's root card follows it. */
export const MongodbHoverConnection: StoryObj = scene({
  world: MONGODB_HOVER_WORLD,
  steps: [hover(`[data-tree-id="${treeNode.connection('conn-prod')}"]`), wait(900)]
});

/** MongoDB's database card: every engine's database card follows it. */
export const MongodbHoverDatabase: StoryObj = scene({
  world: MONGODB_HOVER_WORLD,
  steps: [hover(`[data-tree-id="${treeNode.db('conn-prod', 'shop')}"]`), wait(900)]
});

/** PostgreSQL's database card, beside MongoDB's. */
export const PostgresqlHoverDatabase: StoryObj = scene({
  world: POSTGRESQL_WORLD,
  steps: [hover(`[data-tree-id="${ANALYTICS_EXPANDED[0]}"]`), wait(900)]
});

/** ClickHouse's database card, beside MongoDB's. */
export const ClickhouseHoverDatabase: StoryObj = scene({
  world: CLICKHOUSE_WORLD,
  steps: [hover(`[data-tree-id="${EVENTS_DB_ROW}"]`), wait(900)]
});

/** Production with hidden rows, both hidden groups open from the world's expansion. */
const PRODUCTION_HIDING = {
  ...PRODUCTION,
  dbFilterMode: 'ignore' as const,
  filteredDatabases: ['admin', 'analytics'],
  childFilters: [{ path: ['shop'], mode: 'ignore' as const, names: ['sessions', 'audit_log'] }]
};
const HIDDEN_ROWS_WORLD: MockWorld = {
  ...profileRoutesOf([PRODUCTION_HIDING, ...CONNECTIONS.slice(1)]),
  'uiState.get': {
    ...UI_STATE,
    expandedTreeItems: [
      treeNode.connection('conn-prod'),
      treeNode.db('conn-prod', 'shop'),
      hiddenRowId(treeNode.db('conn-prod', 'shop')),
      hiddenRowId(treeNode.connection('conn-prod'))
    ]
  }
};

/** The hidden rows open: each hidden child dim, under its container's "N hidden" row. */
export const HiddenRows: StoryObj = scene({ world: HIDDEN_ROWS_WORLD });

/** A hidden collection's menu: Show Again in place of Hide. */
export const HiddenRowMenu: StoryObj = scene({
  world: HIDDEN_ROWS_WORLD,
  steps: [
    rightClick(`[data-testid="tree-node-${treeNode.collection('conn-prod', 'shop', 'sessions')}"]`)
  ]
});

/** PostgreSQL with a hidden schema and a hidden table. */
export const PostgresqlHiddenRows: StoryObj = scene({
  world: {
    ...POSTGRESQL_WORLD,
    'uiState.get': {
      ...UI_STATE,
      expandedTreeItems: [
        treeNode.connection(ANALYTICS_ID),
        hiddenRowId(ANALYTICS_EXPANDED[0]!),
        hiddenRowId(ANALYTICS_EXPANDED[1]!)
      ]
    },
    'uiState.getProviderState': {
      tree: {
        ...DEFAULT_POSTGRESQL_TREE,
        childFilters: [
          { path: ['warehouse'], mode: 'ignore', names: ['public'] },
          { path: ['warehouse', 'sales'], mode: 'ignore', names: ['events'] }
        ]
      },
      navigation: { version: 1, expanded: ANALYTICS_EXPANDED }
    }
  }
});
