/** The command palette opened through its keybinding, so the registration is tested too. */

import type { Meta, StoryObj } from '@storybook/react';
import {
  ANALYTICS_ID,
  ANALYTICS_POSTGRESQL,
  ANALYTICS_SUMMARY,
  CONNECTIONS,
  EVENTS_CH_ID,
  EVENTS_CH_SUMMARY,
  EVENTS_CLICKHOUSE,
  FAVORITES,
  profileRoutesOf,
  SESSIONS_REDIS,
  SESSIONS_REDIS_ID,
  SESSIONS_REDIS_SUMMARY,
  SHOP_SQLITE,
  SHOP_SQLITE_ID,
  SHOP_SQLITE_SUMMARY
} from '../../../.storybook/fixtures';
import { MANY_TABS } from '../../../.storybook/fixtures/workspaces';
import { click, command, fill } from '../../../.storybook/scene';
import { fullscreen, scene } from '../../../.storybook/story';

const meta: Meta = { title: 'Command Palette', ...fullscreen };
export default meta;

const OPEN = command('app.toggleCommandPalette');
const SEARCH = '[data-testid="command-palette"] input';

/** Just opened: the recents list, before anything is typed. */
export const Default: StoryObj = scene({ workspace: MANY_TABS, steps: [OPEN] });

/** The `tab.search` answer for open tabs matching `text`; the mock world answers none. */
const openTabsMatching = (text: string) =>
  MANY_TABS.tabs.flatMap((tab, index) =>
    tab.type === 'query' && `${tab.title} ${tab.code ?? ''}`.toLowerCase().includes(text)
      ? [
          {
            id: tab.id,
            type: tab.type,
            title: tab.title,
            data: { connectionId: tab.connectionId, dbName: tab.dbName },
            code: tab.code ?? null,
            closedAt: null,
            lastActiveAt: new Date(Date.UTC(2026, 9, 22, 9, 0) - index * 60_000),
            createdAt: new Date(0)
          }
        ]
      : []
  );

/** A term that matches across categories — collections, tabs and saved queries at once. */
export const Searching: StoryObj = scene({
  workspace: MANY_TABS,
  world: { 'tab.search': openTabsMatching('orders') },
  steps: [OPEN, fill(SEARCH, 'orders')]
});

/** A prefix changes the header and the grouping. */
export const PrefixFiltered: StoryObj = scene({
  workspace: MANY_TABS,
  steps: [OPEN, fill(SEARCH, '>run')]
});

/** The connection-attempt log commands. */
export const ConnectionLogsCommand: StoryObj = scene({
  workspace: MANY_TABS,
  steps: [OPEN, fill(SEARCH, '>connection attempts')]
});

/** A term that matches nothing. */
export const NoMatches: StoryObj = scene({
  workspace: MANY_TABS,
  steps: [OPEN, fill(SEARCH, 'zzzzz')]
});

/** Nothing saved, nothing pinned, one tab — the palette with very little to offer. */
export const Sparse: StoryObj = scene({
  world: { 'favoriteQueries.getAll': [], 'providerCatalog.listPins': [] },
  steps: [OPEN]
});

/** With saved queries in it, which is where most people meet the palette. */
export const WithSavedQueries: StoryObj = scene({
  world: { 'favoriteQueries.getAll': FAVORITES },
  steps: [OPEN, fill(SEARCH, 'revenue')]
});

/** A SQL draft's row in the tab search and the closed list. */
const sqlTab = (id: string, title: string, text: string, closedAt: string | null) => ({
  id,
  type: 'provider-query',
  title,
  data: {
    connectionId: ANALYTICS_SUMMARY.id,
    providerId: 'postgresql',
    request: { database: 'shop', schema: 'sales', text }
  },
  code: text,
  closedAt: closedAt ? new Date(closedAt) : null,
  lastActiveAt: new Date('2026-10-22T09:00:00.000Z'),
  createdAt: new Date('2026-10-22T08:00:00.000Z')
});

/** PostgreSQL drafts and a saved query found by their SQL. */
export const WithPostgresql: StoryObj = scene({
  world: {
    ...profileRoutesOf(CONNECTIONS),
    'providerProfiles.list': [
      ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
      ANALYTICS_SUMMARY
    ],
    // The PostgreSQL profile's view, as the draft scenes serve it.
    'providerProfiles.get': (input: { connectionId: string }) =>
      input.connectionId === ANALYTICS_ID
        ? ANALYTICS_POSTGRESQL
        : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input),
    'tab.search': [
      sqlTab(
        'pg-open',
        'orders by country',
        'SELECT country, count(*) FROM sales.orders GROUP BY 1',
        null
      )
    ],
    'tab.listClosedTabs': [
      sqlTab(
        'pg-closed',
        'late orders',
        "SELECT id FROM sales.orders WHERE status = 'pending'",
        '2026-10-22T09:30:00.000Z'
      )
    ],
    'favoriteQueries.getAll': [
      ...FAVORITES,
      {
        id: 'fav-pg-orders',
        type: 'query',
        name: 'Revenue by country (SQL)',
        connectionId: ANALYTICS_SUMMARY.id,
        dbName: 'shop',
        code: 'SELECT c.country, sum(o.total) FROM sales.orders o JOIN sales.customers c ON c.id = o.customer_id GROUP BY 1',
        providerId: 'postgresql',
        request: {
          version: 1,
          providerId: 'postgresql',
          kind: 'sql',
          database: 'shop',
          schema: null,
          text: 'SELECT c.country, sum(o.total) FROM sales.orders o JOIN sales.customers c ON c.id = o.customer_id GROUP BY 1',
          parameters: []
        },
        createdAt: '2026-10-20T00:00:00.000Z'
      }
    ]
  },
  steps: [OPEN, fill(SEARCH, 'orders')]
});

/** A cached SQL object of the scene's world, as `listCachedResources` answers it by engine. */
const sqlRow = (
  connectionId: string,
  locator: Record<string, unknown>,
  metadata: Record<string, unknown> = {}
) => ({
  connectionId,
  // Three minutes ago, so the preview's "Cached" line reads the same on every shot.
  cachedAt: Date.now() - 3 * 60_000,
  item: {
    id: `pr:${String(locator['schema'] ?? '')}:${String(locator['name'])}:${JSON.stringify(locator['inputTypes'] ?? null)}`,
    locator,
    kind: locator['kind'],
    name: locator['name'],
    parentKey: parentKeyOf(connectionId, locator),
    hasChildren: false,
    metadata: { kind: locator['kind'], ...metadata }
  }
});

/** The parent a row's coverage names: its schema, its database, or the SQLite file. */
const parentKeyOf = (connectionId: string, locator: Record<string, unknown>) =>
  locator['providerId'] === 'sqlite'
    ? 'root'
    : `${connectionId}:${String(locator['schema'] ?? locator['database'])}`;

type CoverageState = 'never' | 'partial' | 'stale' | 'empty' | 'complete';

/** One engine's page of `listCachedResources`, with the coverage of each parent named. */
const sqlPage = (
  providerId: string,
  items: ReturnType<typeof sqlRow>[],
  coverage: { connectionId: string; parentKey: string; state: CoverageState; missing?: string[] }[]
) => ({
  providerId,
  items,
  nextCursor: null,
  snapshot: 'scene',
  coverage: coverage.map((entry) => ({ ...entry, listedAt: Date.now() - 3 * 60_000 }))
});

const pgLocator = (schema: string, kind: string, name: string, extra = {}) => ({
  version: 1,
  providerId: 'postgresql',
  kind,
  database: 'warehouse',
  schema,
  name,
  ...extra
});

const relation = { estimatedRows: 48_200, partitioned: false, canSelectTable: true };

/** PostgreSQL and ClickHouse catalog objects. */
export const WithSqlObjects: StoryObj = scene({
  world: {
    ...profileRoutesOf(CONNECTIONS),
    'providerProfiles.list': [
      ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
      ANALYTICS_SUMMARY,
      EVENTS_CH_SUMMARY
    ],
    'providerProfiles.get': (input: { connectionId: string }) =>
      input.connectionId === ANALYTICS_ID
        ? ANALYTICS_POSTGRESQL
        : input.connectionId === EVENTS_CH_ID
          ? EVENTS_CLICKHOUSE
          : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input),
    // A SQL engine's rows, which the MongoDB-shaped mock type does not describe.
    'providerCatalog.listCachedResources': ((input: { providerId?: string }) =>
      input.providerId === 'postgresql'
        ? {
            providerId: 'postgresql',
            items: [
              sqlRow(ANALYTICS_ID, {
                version: 1,
                providerId: 'postgresql',
                kind: 'table',
                database: 'warehouse',
                schema: 'sales',
                name: 'orders'
              }),
              sqlRow(ANALYTICS_ID, {
                version: 1,
                providerId: 'postgresql',
                kind: 'view',
                database: 'warehouse',
                schema: 'sales',
                name: 'orders_by_region'
              })
            ],
            nextCursor: null
          }
        : input.providerId === 'clickhouse'
          ? {
              providerId: 'clickhouse',
              items: [
                sqlRow(EVENTS_CH_ID, {
                  version: 1,
                  providerId: 'clickhouse',
                  kind: 'table',
                  database: 'events',
                  name: 'orders_raw'
                })
              ],
              nextCursor: null
            }
          : { items: [], nextCursor: null }) as never
  },
  steps: [OPEN, fill(SEARCH, 'orders')]
});

/** Redis profiles, databases, a pinned key and a saved command; nothing scans. */
export const WithRedis: StoryObj = scene({
  world: {
    ...profileRoutesOf(CONNECTIONS),
    'providerProfiles.list': [
      ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
      SESSIONS_REDIS_SUMMARY
    ],
    'providerProfiles.get': (input: { connectionId: string }) =>
      input.connectionId === SESSIONS_REDIS_ID
        ? SESSIONS_REDIS
        : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input),
    'providerCatalog.listCachedDatabases': ((input: { providerId: string }) =>
      input.providerId === 'redis'
        ? [
            { connectionId: SESSIONS_REDIS_ID, name: '0' },
            { connectionId: SESSIONS_REDIS_ID, name: '3' }
          ]
        : []) as never,
    'providerCatalog.listPins': [
      {
        id: 'pin-session',
        connectionId: SESSIONS_REDIS_ID,
        providerId: 'redis',
        locator: {
          version: 1,
          providerId: 'redis',
          kind: 'key',
          database: 0,
          key: { base64: btoa('session:7f3a') }
        },
        displayName: 'session:7f3a',
        pinnedAt: '2026-11-01T10:00:00.000Z',
        state: 'unknown'
      }
    ] as never,
    'favoriteQueries.getAll': [
      ...FAVORITES,
      {
        id: 'fav-session',
        type: 'query',
        name: 'Session lookup',
        code: 'HGETALL session:7f3a',
        connectionId: SESSIONS_REDIS_ID,
        dbName: '0',
        providerId: 'redis',
        request: {
          version: 1,
          providerId: 'redis',
          kind: 'command',
          database: '0',
          text: 'HGETALL session:7f3a'
        },
        createdAt: '2026-11-01T10:00:00.000Z'
      }
    ] as never
  },
  steps: [OPEN, fill(SEARCH, 'session')]
});

/** Every SQL engine's profile beside the MongoDB ones, with their saved views. */
const SQL_PROFILES = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    ANALYTICS_SUMMARY,
    EVENTS_CH_SUMMARY,
    SHOP_SQLITE_SUMMARY
  ],
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === ANALYTICS_ID
      ? ANALYTICS_POSTGRESQL
      : input.connectionId === EVENTS_CH_ID
        ? EVENTS_CLICKHOUSE
        : input.connectionId === SHOP_SQLITE_ID
          ? SHOP_SQLITE
          : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input)
};

/** The Analytics profile's catalog: `orders` in two schemas, two overloads, a sequence, a type. */
const ANALYTICS_ROWS = [
  sqlRow(ANALYTICS_ID, pgLocator('sales', 'table', 'orders'), relation),
  sqlRow(ANALYTICS_ID, pgLocator('archive', 'table', 'orders'), relation),
  sqlRow(ANALYTICS_ID, pgLocator('sales', 'view', 'orders_by_region')),
  sqlRow(
    ANALYTICS_ID,
    pgLocator('sales', 'function', 'order_total', {
      inputTypes: [{ schema: 'pg_catalog', name: 'int4' }]
    }),
    { signature: 'order_id integer' }
  ),
  sqlRow(
    ANALYTICS_ID,
    pgLocator('sales', 'function', 'order_total', {
      inputTypes: [{ schema: 'pg_catalog', name: 'uuid' }]
    }),
    { signature: 'order_ref uuid' }
  ),
  sqlRow(ANALYTICS_ID, pgLocator('sales', 'sequence', 'orders_id_seq')),
  sqlRow(ANALYTICS_ID, pgLocator('sales', 'type', 'order_status'), { typeKind: 'enum' })
];

const complete = (connectionId: string, ...parents: string[]) =>
  ['root', ...parents].map((parentKey) => ({
    connectionId,
    parentKey: parentKey === 'root' ? 'root' : `${connectionId}:${parentKey}`,
    state: 'complete' as CoverageState
  }));

/** Overloaded routines as separate rows. */
export const SqlOverloads: StoryObj = scene({
  world: {
    ...SQL_PROFILES,
    'providerCatalog.listCachedResources': ((input: { providerId?: string }) =>
      input.providerId === 'postgresql'
        ? sqlPage('postgresql', ANALYTICS_ROWS, complete(ANALYTICS_ID, 'sales', 'archive'))
        : input.providerId === undefined || input.providerId === 'mongodb'
          ? { items: [], nextCursor: null }
          : sqlPage(input.providerId, [], [])) as never
  },
  steps: [OPEN, fill(SEARCH, 'order')]
});

/** A partly listed catalog: the search covers cached items. */
export const PartialCoverage: StoryObj = scene({
  world: {
    ...SQL_PROFILES,
    'providerCatalog.listCachedResources': ((input: { providerId?: string }) =>
      input.providerId === 'postgresql'
        ? sqlPage('postgresql', ANALYTICS_ROWS.slice(0, 3), [
            ...complete(ANALYTICS_ID, 'archive'),
            { connectionId: ANALYTICS_ID, parentKey: `${ANALYTICS_ID}:sales`, state: 'partial' }
          ])
        : input.providerId === 'clickhouse'
          ? sqlPage(
              'clickhouse',
              [
                sqlRow(EVENTS_CH_ID, {
                  version: 1,
                  providerId: 'clickhouse',
                  kind: 'table',
                  database: 'events',
                  name: 'orders_raw'
                })
              ],
              complete(EVENTS_CH_ID, 'events')
            )
          : input.providerId === 'sqlite'
            ? sqlPage('sqlite', [], complete(SHOP_SQLITE_ID))
            : { items: [], nextCursor: null }) as never
  },
  steps: [OPEN, fill(SEARCH, 'orders')]
});

/** A profile whose other object kinds were never listed. */
export const MissingKinds: StoryObj = scene({
  world: {
    ...SQL_PROFILES,
    'providerCatalog.listCachedResources': ((input: { providerId?: string }) =>
      input.providerId === 'postgresql'
        ? sqlPage('postgresql', ANALYTICS_ROWS.slice(0, 3), [
            ...complete(ANALYTICS_ID, 'archive'),
            {
              connectionId: ANALYTICS_ID,
              parentKey: `${ANALYTICS_ID}:sales`,
              state: 'never',
              missing: ['sequence', 'function', 'procedure', 'type']
            }
          ])
        : input.providerId === undefined || input.providerId === 'mongodb'
          ? { items: [], nextCursor: null }
          : sqlPage(input.providerId, [], [])) as never
  },
  steps: [OPEN, fill(SEARCH, 'orders')]
});

/** Nothing listed yet: the search says so, never that the table does not exist. */
export const EmptyCache: StoryObj = scene({
  world: {
    'providerProfiles.list': [ANALYTICS_SUMMARY],
    'providerProfiles.get': () => ANALYTICS_POSTGRESQL,
    'tab.search': [],
    'tab.listClosedTabs': [],
    'favoriteQueries.getAll': [],
    'providerCatalog.listPins': [],
    'providerCatalog.listCachedResources': ((input: { providerId?: string }) =>
      input.providerId === 'postgresql'
        ? sqlPage(
            'postgresql',
            [],
            [{ connectionId: ANALYTICS_ID, parentKey: 'root', state: 'never' }]
          )
        : input.providerId === undefined || input.providerId === 'mongodb'
          ? { items: [], nextCursor: null }
          : sqlPage(input.providerId, [], [])) as never
  },
  steps: [OPEN, fill(SEARCH, 'invoices')]
});

/** Every engine at once, filtered to PostgreSQL. */
export const MixedProviders: StoryObj = scene({
  world: {
    ...SQL_PROFILES,
    'providerCatalog.listCachedResources': ((input: { providerId?: string }) =>
      input.providerId === 'postgresql'
        ? sqlPage('postgresql', ANALYTICS_ROWS, complete(ANALYTICS_ID, 'sales', 'archive'))
        : input.providerId === 'clickhouse'
          ? sqlPage(
              'clickhouse',
              [
                sqlRow(EVENTS_CH_ID, {
                  version: 1,
                  providerId: 'clickhouse',
                  kind: 'table',
                  database: 'events',
                  name: 'orders_raw'
                })
              ],
              complete(EVENTS_CH_ID, 'events')
            )
          : input.providerId === 'sqlite'
            ? sqlPage(
                'sqlite',
                [
                  sqlRow(SHOP_SQLITE_ID, {
                    version: 1,
                    providerId: 'sqlite',
                    kind: 'table',
                    name: 'orders'
                  })
                ],
                complete(SHOP_SQLITE_ID)
              )
            : { items: [], nextCursor: null }) as never
  },
  steps: [
    OPEN,
    fill(SEARCH, 'orders'),
    click('[aria-label="Database type filter"]'),
    click('[data-testid="command-palette-type-filter-option-postgresql"]')
  ]
});
