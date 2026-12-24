/**
 * A ClickHouse profile's catalog for the sidebar and details scenes: the
 * `Events` profile with an `events` database of each kind (two MergeTree tables and a Log table,
 * a view, a materialized view and a dictionary), an empty `default` database, and the `system`
 * database, which the connection's default filter hides. `providerCatalog.listChildren`
 * answers as the sidecar's cache answers it, one listing for each group of a database.
 *
 * The row IDs are built as the sidecar builds them (`pr:` and the hash of the profile and the
 * locator key), and the group IDs as the renderer does, so a scene's saved expansion opens the
 * same rows a user would.
 */

import type {
  ClickhouseCatalogItem,
  ClickhouseCatalogPage,
  ClickhouseCatalogRequest,
  ClickhouseObjectDescription,
  ClickhousePin
} from '../../src/shared/providers/clickhouse/clickhouseCatalog';
import type {
  ClickhouseLocator,
  ClickhouseObjectKind
} from '../../src/shared/providers/clickhouse/clickhouseLocator';
import {
  clickhouseDatabaseLocator,
  clickhouseGroupRowId,
  clickhouseLocatorKey,
  clickhouseResourceRowId
} from '../../src/shared/providers/clickhouse/clickhouseNavigation';
import type { ClickhouseProfileView } from '../../src/shared/providers/clickhouse/clickhouseProfile';
import { type MockError, mockError } from '../mocks/trpc';

export const EVENTS_CH_ID = 'conn-events';

/** The profile summary, as `providerProfiles.list` answers it. */
export const EVENTS_CH_SUMMARY = {
  id: EVENTS_CH_ID,
  providerId: 'clickhouse',
  name: 'Events',
  color: '#f59e0b',
  sortOrder: 10,
  configRevision: 2,
  availability: 'available' as const
};

/** The saved profile as `providerProfiles.get` answers it: system CAs, read-only. */
export const EVENTS_CLICKHOUSE: ClickhouseProfileView = {
  id: EVENTS_CH_ID,
  providerId: 'clickhouse',
  availability: 'available',
  configRevision: 2,
  name: 'Events',
  color: '#f59e0b',
  config: {
    version: 1,
    host: 'events.ch.internal',
    port: 8443,
    database: 'events',
    username: 'analyst',
    tls: { mode: 'verify-system' },
    connectTimeoutMs: 10_000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  },
  settings: { storeResultDocs: 'on', writeProtection: false },
  secrets: { password: 'stored', sshPassword: 'none' },
  passwordSaved: true,
  hasPassword: true,
  credentialsRequired: false
};

const EVENTS = clickhouseDatabaseLocator('events');
const DEFAULT = clickhouseDatabaseLocator('default');
const SYSTEM = clickhouseDatabaseLocator('system');

type ObjectLocator = Extract<ClickhouseLocator, { kind: ClickhouseObjectKind }>;
const objectOf = (kind: ClickhouseObjectKind, name: string): ObjectLocator => ({
  version: 1,
  providerId: 'clickhouse',
  kind,
  database: 'events',
  name
});

const rowId = (locator: ClickhouseLocator) => clickhouseResourceRowId(EVENTS_CH_ID, locator);

function databaseItem(locator: ClickhouseLocator & { kind: 'database' }): ClickhouseCatalogItem {
  return {
    id: rowId(locator),
    locator,
    kind: 'database',
    name: locator.database,
    parentKey: 'root',
    hasChildren: true,
    metadata: {
      kind: 'database',
      engine: 'Atomic',
      comment: '',
      system: locator.database === 'system'
    }
  };
}

function objectItem(
  kind: ClickhouseObjectKind,
  name: string,
  engine: string,
  totalRows: string | null = null,
  totalBytes: string | null = null
): ClickhouseCatalogItem {
  const locator = objectOf(kind, name);
  return {
    id: rowId(locator),
    locator,
    kind,
    name,
    parentKey: clickhouseLocatorKey(EVENTS),
    hasChildren: false,
    metadata: { kind, engine, comment: '', totalRows, totalBytes }
  };
}

/** Each listing's rows, by the parent key and the kinds. */
const LISTINGS = new Map<string, ClickhouseCatalogItem[]>([
  ['root', [databaseItem(DEFAULT), databaseItem(EVENTS), databaseItem(SYSTEM)]],
  [
    `${clickhouseLocatorKey(EVENTS)}|table`,
    [
      objectItem('table', 'hits', 'MergeTree', '2400000', '187695104'),
      objectItem('table', 'raw_log', 'Log', '1200', '40960'),
      objectItem('table', 'visits', 'ReplacingMergeTree', '318204', '20971520')
    ]
  ],
  [`${clickhouseLocatorKey(EVENTS)}|view`, [objectItem('view', 'top_pages', 'View')]],
  [
    `${clickhouseLocatorKey(EVENTS)}|materialized-view`,
    [objectItem('materialized-view', 'hits_daily_mv', 'MaterializedView')]
  ],
  [
    `${clickhouseLocatorKey(EVENTS)}|dictionary`,
    [objectItem('dictionary', 'countries', 'Dictionary')]
  ]
]);

const page = (items: ClickhouseCatalogItem[], nextToken: string | null = null) => ({
  providerId: 'clickhouse' as const,
  items,
  nextToken,
  observedAt: Date.UTC(2026, 9, 24, 9),
  complete: nextToken === null,
  coverage: nextToken === null ? ('complete' as const) : ('partial' as const),
  listedAt: Date.UTC(2026, 9, 24, 9)
});

/** One page of a ClickHouse listing, as complete as the cache holds it. */
export function clickhouseListingFrom(request: ClickhouseCatalogRequest): ClickhouseCatalogPage {
  const parentKey = request.parent ? clickhouseLocatorKey(request.parent) : 'root';
  const key = request.kinds ? `${parentKey}|${request.kinds.join(',')}` : parentKey;
  // A group the fixture names no row of is an empty listing, as the cache holds it.
  return page(LISTINGS.get(key) ?? []);
}

/**
 * The `events` groups for the states scene: its views refused, its tables one page with
 * more to load. The cache holds nothing for the views, and the server refuses them on open.
 */
export function clickhouseStatesListing(): (
  request: ClickhouseCatalogRequest
) => ClickhouseCatalogPage | MockError {
  return (request) => {
    const kind = request.kinds?.join(',');
    if (request.parent?.database !== 'events' || (kind !== 'view' && kind !== 'table')) {
      return clickhouseListingFrom(request);
    }
    if (kind === 'view') {
      if (!request.refresh)
        return { ...page([]), complete: false, coverage: 'never', listedAt: null };
      return mockError('Not enough privileges to SHOW TABLES', 'CATALOG_ACCESS_DENIED');
    }
    const tables = LISTINGS.get(`${clickhouseLocatorKey(EVENTS)}|table`) ?? [];
    return request.nextToken ? page(tables.slice(2)) : page(tables.slice(0, 2), 'page-2');
  };
}

/** The expansion the scene restores: `events` and its Tables group. */
export const EVENTS_CH_EXPANDED = [
  rowId(EVENTS),
  clickhouseGroupRowId(EVENTS_CH_ID, EVENTS, 'tables')
];

/** The expansion of the all-kinds scene: `events` with every group open. */
export const EVENTS_CH_ALL_GROUPS_EXPANDED = [
  rowId(EVENTS),
  ...['tables', 'views', 'materialized-views', 'dictionaries'].map((group) =>
    clickhouseGroupRowId(EVENTS_CH_ID, EVENTS, group)
  )
];

/** The `events` database row's ID, for the scene that opens its menu. */
export const EVENTS_DB_ROW = rowId(EVENTS);

/** The `events.hits` row's ID, for a scene that opens its menu or its hover card. */
export const EVENTS_HITS_ROW = rowId(objectOf('table', 'hits'));

/** A pin of a table the last listing saw: it shows with the profile's name. */
export const EVENTS_CH_PIN: ClickhousePin = {
  id: 'pp:events-hits',
  connectionId: EVENTS_CH_ID,
  providerId: 'clickhouse',
  locator: objectOf('table', 'hits'),
  displayName: 'events.hits',
  pinnedAt: '2026-10-24T09:00:00.000Z',
  state: 'available'
};

const NO_SECTION = { state: 'available' as const, rows: [] };

/** The `events.hits` table's description, as `providerCatalog.describe` answers it. */
export const HITS_DESCRIPTION: ClickhouseObjectDescription = {
  providerId: 'clickhouse',
  locator: objectOf('table', 'hits'),
  kind: 'table',
  observedAt: Date.UTC(2026, 9, 24, 9),
  engine: 'MergeTree',
  engineFull:
    'MergeTree PARTITION BY toYYYYMM(event_time) ORDER BY (site_id, event_time) SAMPLE BY intHash32(user_id) SETTINGS index_granularity = 8192',
  comment: 'One row for each page hit',
  keys: {
    partition: 'toYYYYMM(event_time)',
    sorting: 'site_id, event_time',
    primary: 'site_id, event_time',
    sampling: 'intHash32(user_id)'
  },
  totalRows: '2400000',
  totalBytes: '187695104',
  columns: [
    {
      name: 'site_id',
      type: 'UInt32',
      position: 1,
      defaultKind: '',
      defaultExpression: '',
      codec: '',
      comment: '',
      keys: ['sorting', 'primary']
    },
    {
      name: 'event_time',
      type: "DateTime64(3, 'UTC')",
      position: 2,
      defaultKind: '',
      defaultExpression: '',
      codec: 'CODEC(Delta(8), ZSTD(1))',
      comment: '',
      keys: ['partition', 'sorting', 'primary']
    },
    {
      name: 'user_id',
      type: 'UInt64',
      position: 3,
      defaultKind: '',
      defaultExpression: '',
      codec: '',
      comment: 'Hashed for sampling',
      keys: ['sampling']
    },
    {
      name: 'url',
      type: 'String',
      position: 4,
      defaultKind: '',
      defaultExpression: '',
      codec: 'CODEC(ZSTD(3))',
      comment: '',
      keys: []
    },
    {
      name: 'path',
      type: 'String',
      position: 5,
      defaultKind: 'MATERIALIZED',
      defaultExpression: 'path(url)',
      codec: '',
      comment: 'Kept for the top pages view',
      keys: []
    },
    {
      name: 'ingested_at',
      type: 'DateTime',
      position: 6,
      defaultKind: 'DEFAULT',
      defaultExpression: 'now()',
      codec: '',
      comment: '',
      keys: []
    }
  ],
  skipIndexes: {
    state: 'available',
    rows: [{ name: 'url_bloom', type: 'bloom_filter', expression: 'url', granularity: '4' }]
  },
  projections: {
    state: 'available',
    rows: [
      {
        name: 'by_user',
        type: 'Normal',
        query: 'SELECT user_id, count() GROUP BY user_id'
      }
    ]
  },
  dictionary: null,
  definition: {
    text: "CREATE TABLE events.hits\n(\n    `site_id` UInt32,\n    `event_time` DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1)),\n    `user_id` UInt64 COMMENT 'Hashed for sampling',\n    `url` String CODEC(ZSTD(3)),\n    `path` String MATERIALIZED path(url) COMMENT 'Kept for the top pages view',\n    `ingested_at` DateTime DEFAULT now(),\n    INDEX url_bloom url TYPE bloom_filter GRANULARITY 4,\n    PROJECTION by_user (SELECT user_id, count() GROUP BY user_id)\n)\nENGINE = MergeTree\nPARTITION BY toYYYYMM(event_time)\nORDER BY (site_id, event_time)\nSAMPLE BY intHash32(user_id)\nSETTINGS index_granularity = 8192\nCOMMENT 'One row for each page hit'",
    truncated: false
  },
  browse: { sql: 'SELECT * FROM `events`.`hits` LIMIT 100' }
};

/** The `events.top_pages` view: its columns and its query; no skip index or projection. */
export const TOP_PAGES_DESCRIPTION: ClickhouseObjectDescription = {
  ...HITS_DESCRIPTION,
  locator: objectOf('view', 'top_pages'),
  kind: 'view',
  engine: 'View',
  engineFull: 'View',
  comment: '',
  keys: { partition: '', sorting: '', primary: '', sampling: '' },
  totalRows: null,
  totalBytes: null,
  columns: [
    {
      ...HITS_DESCRIPTION.columns[4]!,
      position: 1,
      defaultKind: '',
      defaultExpression: '',
      comment: '',
      keys: []
    },
    {
      name: 'hits',
      type: 'UInt64',
      position: 2,
      defaultKind: '',
      defaultExpression: '',
      codec: '',
      comment: '',
      keys: []
    }
  ],
  skipIndexes: NO_SECTION,
  projections: NO_SECTION,
  definition: {
    text: 'CREATE VIEW events.top_pages AS SELECT path, count() AS hits FROM events.hits GROUP BY path ORDER BY hits DESC LIMIT 100',
    truncated: false
  },
  browse: { sql: 'SELECT * FROM `events`.`top_pages` LIMIT 100' }
};

/** The `events.hits_daily_mv` materialized view: its target's sections the login may not read. */
export const HITS_DAILY_MV_DESCRIPTION: ClickhouseObjectDescription = {
  ...TOP_PAGES_DESCRIPTION,
  locator: objectOf('materialized-view', 'hits_daily_mv'),
  kind: 'materialized-view',
  engine: 'MaterializedView',
  engineFull: 'MaterializedView',
  skipIndexes: {
    state: 'unavailable',
    reason: 'Not enough privileges to read system.data_skipping_indices'
  },
  projections: NO_SECTION,
  definition: {
    text: 'CREATE MATERIALIZED VIEW events.hits_daily_mv TO events.hits_daily AS SELECT toDate(event_time) AS day, site_id, count() AS hits FROM events.hits GROUP BY day, site_id',
    truncated: false
  },
  browse: { sql: 'SELECT * FROM `events`.`hits_daily_mv` LIMIT 100' },
  flow: { readsFrom: ['events.hits'], writesTo: 'events.hits_daily', readBy: [] }
};

/** The `events.countries` dictionary: its state, layout and source. */
export const COUNTRIES_DESCRIPTION: ClickhouseObjectDescription = {
  ...TOP_PAGES_DESCRIPTION,
  locator: objectOf('dictionary', 'countries'),
  kind: 'dictionary',
  engine: 'Dictionary',
  engineFull: 'Dictionary',
  columns: [
    {
      name: 'code',
      type: 'String',
      position: 1,
      defaultKind: '',
      defaultExpression: '',
      codec: '',
      comment: '',
      keys: ['primary']
    },
    {
      name: 'name',
      type: 'String',
      position: 2,
      defaultKind: '',
      defaultExpression: '',
      codec: '',
      comment: '',
      keys: []
    }
  ],
  dictionary: {
    state: 'available',
    rows: [
      {
        status: 'LOADED',
        layout: 'COMPLEX_KEY_HASHED',
        source: 'ClickHouse: events.countries_src',
        elementCount: '249',
        bytesAllocated: '61440',
        lastException: ''
      }
    ]
  },
  definition: {
    text: "CREATE DICTIONARY events.countries (`code` String, `name` String) PRIMARY KEY code SOURCE(CLICKHOUSE(TABLE 'countries_src')) LIFETIME(MIN 0 MAX 3600) LAYOUT(COMPLEX_KEY_HASHED())",
    truncated: false
  },
  browse: { sql: 'SELECT * FROM `events`.`countries` LIMIT 100' }
};
