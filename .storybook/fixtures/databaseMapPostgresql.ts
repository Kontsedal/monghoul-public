/**
 * A PostgreSQL Database Map: the demo warehouse's `sales` schema and a
 * `"Reporting"` schema, as the catalog provider builds it. Declared foreign keys are verified
 * catalog lines, one of them composite; the findings are the catalog's. `events.product_id` has
 * no foreign key, so its name makes a Likely line that no Scan has checked yet.
 */
import type {
  DatabaseMap,
  DatabaseMapCollection,
  DatabaseMapField
} from '@shared/databaseMap/databaseMap';

const READ_AT = '2026-10-31T09:57:00.000Z';

const columns = (...pairs: [string, string, boolean?][]): DatabaseMapField[] =>
  pairs.map(([path, type, optional]) => ({ path, depth: 0, type, optional: optional ?? false }));

const table = (
  schema: string,
  name: string,
  fields: DatabaseMapField[],
  extra: Partial<DatabaseMapCollection> = {}
): DatabaseMapCollection => ({
  name:
    /^[a-z_][a-z0-9_]*$/.test(schema) && /^[a-z_][a-z0-9_]*$/.test(name)
      ? `${schema}.${name}`
      : `"${schema}"."${name}"`,
  group: schema,
  relation: { schema, name },
  kind: 'table',
  status: 'done',
  fields,
  ...extra
});

const line = (
  id: string,
  source: [string, string[]],
  target: [string, string[]]
): DatabaseMap['relationships'][number] => ({
  id: `catalog:${source[0]}:${id}`,
  source: { collection: source[0], path: source[1][0]!, columns: source[1] },
  target: { collection: target[0], path: target[1][0]!, columns: target[1] },
  tier: 'verified',
  score: 100,
  evidence: null,
  verdict: null,
  origin: 'catalog',
  updatedAt: READ_AT
});

export const POSTGRESQL_MAP: DatabaseMap = {
  connectionId: 'conn-analytics',
  dbName: 'warehouse',
  providerId: 'postgresql',
  collections: [
    table(
      'sales',
      'customers',
      columns(['id', 'integer'], ['region', 'text'], ['name', 'text'], ['email', 'text', true])
    ),
    table(
      'sales',
      'orders',
      columns(
        ['id', 'bigint'],
        ['customer_id', 'integer'],
        ['region', 'text'],
        ['status', 'text'],
        ['total', 'numeric(12,2)'],
        ['placed_at', 'timestamp with time zone']
      )
    ),
    table(
      'sales',
      'order_items',
      columns(
        ['order_id', 'bigint'],
        ['product_id', 'integer'],
        ['quantity', 'integer'],
        ['price', 'numeric(12,2)']
      )
    ),
    table(
      'sales',
      'products',
      columns(['id', 'integer'], ['sku', 'text'], ['title', 'text'], ['attributes', 'jsonb', true])
    ),
    table(
      'sales',
      'events',
      columns(
        ['at', 'timestamp with time zone'],
        ['order_id', 'bigint', true],
        ['product_id', 'integer', true],
        ['payload', 'jsonb', true]
      ),
      { partitions: 12 }
    ),
    table('Reporting', 'Monthly Sales', columns(['month', 'date'], ['revenue', 'numeric']), {
      kind: 'materialized-view'
    })
  ],
  relationships: [
    line(
      'orders_customer_fk',
      ['sales.orders', ['customer_id', 'region']],
      ['sales.customers', ['id', 'region']]
    ),
    line('order_items_order_fk', ['sales.order_items', ['order_id']], ['sales.orders', ['id']]),
    line(
      'order_items_product_fk',
      ['sales.order_items', ['product_id']],
      ['sales.products', ['id']]
    ),
    line('events_order_fk', ['sales.events', ['order_id']], ['sales.orders', ['id']]),
    {
      id: 'likely:sales.events:product_id:sales.products:id',
      source: { collection: 'sales.events', path: 'product_id', columns: ['product_id'] },
      target: { collection: 'sales.products', path: 'id', columns: ['id'] },
      tier: 'likely',
      score: 30,
      evidence: {
        valuesUnknown: 'not-checked',
        rivals: [],
        rivalsChecked: 0,
        nameMatch: 'exact',
        sourceTypes: { integer: 1 },
        targetType: 'integer',
        targetDocuments: 240,
        queryUses: 0,
        querySources: [],
        dbRef: false,
        sourceIndexed: false,
        targetUnique: true,
        presence: { documents: 0, sampled: 0 }
      },
      verdict: null,
      origin: 'scan',
      updatedAt: READ_AT
    }
  ],
  findings: [
    {
      id: 'foreign-key-no-index:sales.order_items:order_items_product_fk',
      kind: 'foreign-key-no-index',
      collection: 'sales.order_items',
      path: 'product_id',
      hidden: false,
      relationshipId: 'catalog:sales.order_items:order_items_product_fk',
      target: 'sales.products',
      columns: ['product_id'],
      sql: 'CREATE INDEX ON "sales"."order_items" ("product_id");'
    },
    {
      id: 'type-mismatch:sales.order_items:order_items_order_fk',
      kind: 'type-mismatch',
      collection: 'sales.events',
      path: 'order_id',
      hidden: false,
      relationshipId: 'catalog:sales.events:events_order_fk',
      target: 'sales.orders',
      pairs: [{ column: 'order_id', type: 'integer', targetColumn: 'id', targetType: 'bigint' }],
      sql: 'ALTER TABLE "sales"."events" ALTER COLUMN "order_id" TYPE bigint;'
    },
    {
      id: 'no-primary-key:sales.events',
      kind: 'no-primary-key',
      collection: 'sales.events',
      hidden: false,
      sql: '-- Name the columns that identify one row.\nALTER TABLE "sales"."events" ADD PRIMARY KEY (column_name);'
    }
  ],
  scan: {
    id: `catalog:${READ_AT}`,
    status: 'finished',
    options: { sampleSize: 100, deadlineSeconds: 120, verify: true },
    startedAt: READ_AT,
    finishedAt: READ_AT,
    elapsedMs: 0,
    progress: { collectionsDone: 6, collectionsTotal: 6 },
    budget: { valuesChecked: 0, valuesBudget: 0, commands: 3 },
    found: { verified: 4, likely: 1 },
    gaps: [],
    remaining: 0
  },
  scannedAt: READ_AT
};

/** The same map while a Scan checks its Likely line: the band counts lines. */
export const POSTGRESQL_MAP_SCANNING: DatabaseMap = {
  ...POSTGRESQL_MAP,
  scan: {
    id: 'pg-scan',
    status: 'running',
    options: { sampleSize: 100, deadlineSeconds: 120, verify: true },
    startedAt: READ_AT,
    elapsedMs: 1400,
    progress: {
      collectionsDone: 0,
      collectionsTotal: 1,
      current: {
        collection: 'sales.events',
        step: 'checking',
        path: 'product_id',
        target: 'sales.products'
      }
    },
    budget: { valuesChecked: 0, valuesBudget: 100, commands: 0 },
    found: { verified: 0, likely: 0 },
    gaps: [],
    remaining: 1
  }
};
