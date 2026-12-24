/**
 * A PostgreSQL profile's catalog for the sidebar scenes: the `Analytics`
 * profile with a `warehouse` database of two schemas and the kinds of a schema, and a `postgres`
 * database of one schema, which the tree folds into its database row. `providerCatalog.listChildren`
 * answers as the sidecar's cache answers it, one listing for a schema's relations and one for its
 * other kinds.
 *
 * The row IDs are built as the sidecar builds them (`pr:` and the hash of the profile and the
 * locator key), and the group IDs as the renderer does, so a scene's saved expansion opens the
 * same rows a user would.
 */

import type {
  PostgresqlCatalogItem,
  PostgresqlCatalogPage,
  PostgresqlCatalogRequest
} from '../../src/shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlRelationDescription } from '../../src/shared/providers/postgresql/postgresqlDescription';
import type { PostgresqlLocator } from '../../src/shared/providers/postgresql/postgresqlLocator';
import {
  navigationGroupId,
  postgresqlLocatorKey
} from '../../src/shared/providers/postgresql/postgresqlNavigation';
import type { PostgresqlPin } from '../../src/shared/providers/postgresql/postgresqlPin';
import { sha256Hex } from '../../src/shared/sha256';
import { type MockError, mockError } from '../mocks/trpc';

export const ANALYTICS_ID = 'conn-analytics';

/** The profile summary, as `providerProfiles.list` answers it. */
export const ANALYTICS_SUMMARY = {
  id: ANALYTICS_ID,
  providerId: 'postgresql',
  name: 'Analytics',
  color: '#3b82f6',
  sortOrder: 9,
  configRevision: 4,
  availability: 'available' as const
};

const base = { version: 1, providerId: 'postgresql', database: 'warehouse' } as const;
const WAREHOUSE: PostgresqlLocator = { ...base, kind: 'database' };
const POSTGRES: PostgresqlLocator = { ...base, kind: 'database', database: 'postgres' };
const POSTGRES_PUBLIC: Extract<PostgresqlLocator, { kind: 'schema' }> = {
  ...base,
  database: 'postgres',
  kind: 'schema',
  schema: 'public'
};

const PUBLIC: Extract<PostgresqlLocator, { kind: 'schema' }> = {
  ...base,
  kind: 'schema',
  schema: 'public'
};
const SALES: Extract<PostgresqlLocator, { kind: 'schema' }> = {
  ...base,
  kind: 'schema',
  schema: 'sales'
};

const rowId = (locator: PostgresqlLocator) =>
  `pr:${sha256Hex(JSON.stringify([ANALYTICS_ID, postgresqlLocatorKey(locator)]))}`;

function itemOf(
  locator: PostgresqlLocator,
  metadata: PostgresqlCatalogItem['metadata']
): PostgresqlCatalogItem {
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
        ? postgresqlLocatorKey({ ...base, kind: 'database', database: locator.database })
        : postgresqlLocatorKey({ ...base, kind: 'schema', schema: locator.schema });
  return {
    id: rowId(locator),
    locator,
    kind: locator.kind,
    name,
    parentKey: parent,
    hasChildren: locator.kind === 'database' || locator.kind === 'schema',
    metadata
  };
}

const relation = (
  kind: 'table' | 'view' | 'materialized-view' | 'foreign-table',
  name: string,
  estimatedRows: number | null,
  partitioned = false,
  database = 'warehouse',
  schema = 'sales'
) =>
  itemOf(
    { ...base, database, kind, schema, name },
    { kind, estimatedRows, partitioned, canSelectTable: true }
  );

/** Each listing's rows, by the parent key and the kinds. */
const LISTINGS = new Map<string, PostgresqlCatalogItem[]>([
  ['root', [itemOf(POSTGRES, { kind: 'database' }), itemOf(WAREHOUSE, { kind: 'database' })]],
  [
    postgresqlLocatorKey(WAREHOUSE),
    [
      itemOf(PUBLIC, { kind: 'schema', system: false }),
      itemOf(SALES, { kind: 'schema', system: false })
    ]
  ],
  [postgresqlLocatorKey(POSTGRES), [itemOf(POSTGRES_PUBLIC, { kind: 'schema', system: false })]],
  [
    `${postgresqlLocatorKey(SALES)}|table`,
    [
      relation('table', 'customers', 1_840),
      relation('table', 'events', 2_400_000, true),
      relation('table', 'orders', 12_031)
    ]
  ],
  [`${postgresqlLocatorKey(SALES)}|view`, [relation('view', 'orders_by_region', null)]],
  [
    `${postgresqlLocatorKey(SALES)}|materialized-view`,
    [relation('materialized-view', 'daily_totals', 365)]
  ],
  [
    `${postgresqlLocatorKey(SALES)}|foreign-table`,
    [relation('foreign-table', 'ledger_remote', null)]
  ],
  [
    `${postgresqlLocatorKey(SALES)}|function`,
    [
      itemOf(
        {
          ...base,
          kind: 'function',
          schema: 'sales',
          name: 'area',
          inputTypes: [{ schema: 'pg_catalog', name: 'int4' }]
        },
        { kind: 'function', signature: 'integer' }
      )
    ]
  ],
  [
    `${postgresqlLocatorKey(SALES)}|sequence`,
    [
      itemOf(
        { ...base, kind: 'sequence', schema: 'sales', name: 'orders_id_seq' },
        { kind: 'sequence' }
      )
    ]
  ],
  [
    `${postgresqlLocatorKey(POSTGRES_PUBLIC)}|table`,
    [
      relation('table', 'app_settings', 12, false, 'postgres', 'public'),
      relation('table', 'audit_log', 48_200, false, 'postgres', 'public')
    ]
  ]
]);

/** One page of a PostgreSQL listing, as complete as the cache holds it. */
export function postgresqlListingFrom(request: PostgresqlCatalogRequest): PostgresqlCatalogPage {
  const parentKey = request.parent ? postgresqlLocatorKey(request.parent) : 'root';
  const key = request.kinds ? `${parentKey}|${request.kinds.join(',')}` : parentKey;
  // A kind the fixture names no row of is an empty listing, as the cache holds it.
  const items = LISTINGS.get(key) ?? (request.kinds ? [] : undefined);
  return {
    providerId: 'postgresql',
    items: items ?? [],
    nextToken: null,
    observedAt: Date.UTC(2026, 9, 21, 9),
    complete: true,
    coverage: items ? 'complete' : 'never',
    listedAt: items ? Date.UTC(2026, 9, 21, 9) : null
  };
}

/**
 * The `public` schema's listings for the states scene: its tables
 * refused, its views failed, and its sequences one page with more to load. The sidebar shows the
 * cached read and lists the server on open: for the tables and the views the cache holds nothing
 * and the server refuses or fails; for the sequences the cache holds the server's first page, then
 * both pages once a Load more listed the second. Each call makes a scene its own cache.
 */
export function postgresqlStatesListing(): (
  request: PostgresqlCatalogRequest
) => PostgresqlCatalogPage | MockError {
  // The cache of Sequences: the server pages a refresh returned.
  let sequencePages = 0;
  return (request) => {
    const isPublic =
      request.parent?.kind === 'schema' &&
      postgresqlLocatorKey(request.parent) === postgresqlLocatorKey(PUBLIC);
    const kind = request.kinds?.join(',');
    if (!isPublic || !kind || !['table', 'view', 'sequence'].includes(kind)) {
      return postgresqlListingFrom(request);
    }
    const page = (
      items: PostgresqlCatalogItem[],
      nextToken: string | null
    ): PostgresqlCatalogPage => ({
      providerId: 'postgresql',
      items,
      nextToken,
      observedAt: Date.UTC(2026, 9, 21, 9),
      complete: nextToken === null,
      coverage: nextToken === null ? 'complete' : 'partial',
      listedAt: Date.UTC(2026, 9, 21, 9)
    });
    if (kind === 'table' || kind === 'view') {
      if (!request.refresh) {
        return { ...page([], null), complete: false, coverage: 'never', listedAt: null };
      }
      return kind === 'table'
        ? mockError('permission denied for schema public', 'CATALOG_ACCESS_DENIED')
        : mockError('canceling statement due to statement timeout');
    }
    // The server's first page has a token for the next one; the cache holds that first page.
    const sequence = (name: string) =>
      itemOf({ ...base, kind: 'sequence', schema: 'public', name }, { kind: 'sequence' });
    const first = [
      sequence('invoice_number'),
      sequence('order_number'),
      sequence('receipt_number')
    ];
    const second = [sequence('refund_number')];
    if (!request.refresh) {
      return sequencePages >= 2
        ? page([...first, ...second], null)
        : { ...page(first, null), complete: false, coverage: 'partial' };
    }
    sequencePages = Math.max(sequencePages, request.nextToken ? 2 : 1);
    return request.nextToken ? page(second, null) : page(first, 'page-2');
  };
}

/** The expansion of the states scene: the database, `public` and its `Other objects` row. */
export const ANALYTICS_STATES_EXPANDED = [
  rowId(WAREHOUSE),
  rowId(PUBLIC),
  navigationGroupId(ANALYTICS_ID, PUBLIC, 'other')
];

/** The `sales.orders` row's ID, for a scene that opens its menu. */
export const ANALYTICS_ORDERS_ROW = rowId({
  ...base,
  kind: 'table',
  schema: 'sales',
  name: 'orders'
});

/** The expansion the scene restores: the database and `sales`. */
export const ANALYTICS_EXPANDED = [rowId(WAREHOUSE), rowId(SALES)];

/** The expansion of the all-kinds scene: `sales` with its `Other objects` row open. */
export const ANALYTICS_ALL_KINDS_EXPANDED = [
  ...ANALYTICS_EXPANDED,
  navigationGroupId(ANALYTICS_ID, SALES, 'other')
];

/** The expansion of the folded scene: the `postgres` database, whose one schema folds. */
export const ANALYTICS_FOLDED_EXPANDED = [rowId(POSTGRES)];

/** A pin of a table the last listing did not see: `Resource unavailable`. */
export const ANALYTICS_PIN: PostgresqlPin = {
  id: 'pp:analytics-legacy',
  connectionId: ANALYTICS_ID,
  providerId: 'postgresql',
  locator: { ...base, kind: 'table', schema: 'sales', name: 'orders_2019' },
  displayName: 'sales.orders_2019',
  pinnedAt: '2026-10-21T09:00:00.000Z',
  state: 'unavailable'
};

/** The `sales.orders` table's description, as `providerCatalog.describe` answers it. */
export const ORDERS_DESCRIPTION: PostgresqlRelationDescription = {
  providerId: 'postgresql',
  locator: { ...base, kind: 'table', schema: 'sales', name: 'orders' },
  kind: 'table',
  observedAt: Date.UTC(2026, 9, 21, 9),
  persistence: 'permanent',
  partitioned: false,
  partitionOf: null,
  inherits: [],
  // The catalog's estimate and size.
  stats: { estimatedRows: 1_284_000, totalBytes: 212_000_000, indexBytes: 48_500_000 },
  columns: [
    {
      name: 'id',
      position: 1,
      type: 'bigint',
      nullable: false,
      default: null,
      identity: 'always',
      generated: null,
      privileges: { select: true, insert: false, update: false }
    },
    {
      name: 'customer_id',
      position: 2,
      type: 'integer',
      nullable: false,
      default: null,
      identity: null,
      generated: null,
      privileges: { select: true, insert: false, update: false }
    },
    {
      name: 'placed_at',
      position: 3,
      type: 'timestamp with time zone',
      nullable: false,
      default: 'now()',
      identity: null,
      generated: null,
      privileges: { select: true, insert: false, update: false }
    },
    {
      name: 'total',
      position: 4,
      type: 'numeric(12,2)',
      nullable: true,
      default: '0',
      identity: null,
      generated: null,
      privileges: { select: true, insert: false, update: false }
    },
    {
      name: 'internal_note',
      position: 5,
      type: 'text',
      nullable: true,
      default: null,
      identity: null,
      generated: null,
      privileges: { select: false, insert: false, update: false }
    }
  ],
  canDelete: false,
  primaryKey: { name: 'orders_pkey', columns: ['id'], deferrable: false },
  uniqueKeys: [],
  indexes: [
    {
      name: 'orders_pkey',
      definition: 'CREATE UNIQUE INDEX orders_pkey ON sales.orders USING btree (id)',
      unique: true,
      primary: true,
      valid: true,
      ready: true,
      partial: false,
      deferrable: false,
      nullsNotDistinct: false,
      keyColumns: ['id'],
      includeColumns: []
    },
    {
      name: 'orders_customer_placed',
      definition:
        'CREATE INDEX orders_customer_placed ON sales.orders USING btree (customer_id, placed_at DESC)',
      unique: false,
      primary: false,
      valid: true,
      ready: true,
      partial: false,
      deferrable: false,
      nullsNotDistinct: false,
      keyColumns: ['customer_id', 'placed_at'],
      includeColumns: []
    }
  ],
  constraints: [
    {
      name: 'orders_total_check',
      type: 'check',
      definition: 'CHECK ((total >= (0)::numeric))',
      deferrable: false,
      initiallyDeferred: false,
      validated: true
    }
  ],
  foreignKeys: [
    {
      name: 'orders_customer_fk',
      columns: ['customer_id'],
      references: { schema: 'sales', name: 'customers', columns: ['id'] },
      deferrable: false
    }
  ],
  definition: null,
  populated: null,
  browse: {
    state: 'available',
    sql: 'SELECT "id", "customer_id", "placed_at", "total" FROM "sales"."orders" ORDER BY "id"',
    ordered: true
  }
};

/** The CREATE text of `sales.orders`, as `providerCatalog.ddl` builds it. */
export const ORDERS_DDL = {
  text: [
    '-- Built from the catalog by Monghoul. Not included: the owner, grants, triggers, policies, the tablespace, storage and statistics settings.',
    '',
    'CREATE TABLE "sales"."orders" (',
    '  "id" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,',
    '  "customer_id" integer NOT NULL,',
    '  "placed_at" timestamp with time zone DEFAULT now() NOT NULL,',
    '  "total" numeric(12,2) DEFAULT 0,',
    '  "internal_note" text,',
    '  CONSTRAINT "orders_pkey" PRIMARY KEY (id),',
    '  CONSTRAINT "orders_total_check" CHECK ((total >= (0)::numeric)),',
    '  CONSTRAINT "orders_customer_fk" FOREIGN KEY (customer_id) REFERENCES sales.customers(id)',
    ');',
    '',
    'CREATE INDEX orders_customer_placed ON sales.orders USING btree (customer_id, placed_at DESC);'
  ].join('\n'),
  truncated: false
};
