/**
 * Generate Data on SQL tables, as `sqlGenerate.describe` and `sqlGenerate.preview`
 * answer them. The tables are built with the shared functions the sidecar uses
 * (`generateTableOf`, `defaultFieldsOf`, `generateNotes`), so a scene shows what the routes give.
 *
 * - `ORDERS_GENERATE`: the Analytics `sales.orders` table: a serial key, a foreign key to
 *   `sales.customers`, a unique email, an enum, a generated column, an array and jsonb.
 * - `HITS_GENERATE`: ClickHouse's `events.hits`: a sorting key, a MATERIALIZED column, and an
 *   Array and a Map column that generation does not write.
 * - `INVOICES_GENERATE`: a NOT NULL foreign key whose parent has no rows, so Generate is off.
 * - `SHIPMENTS_GENERATE`: a nullable compound foreign key, whose columns keep a null percent of 0.
 */
import {
  defaultFieldsOf,
  generateNestedText,
  generateNotes,
  generateTableOf,
  type SqlGenerateField,
  type SqlGenerateForeignKey,
  type SqlGenerateTable
} from '../../src/shared/providers/sql/sqlGenerate';
import {
  parseClickhouseType,
  parsePostgresqlType
} from '../../src/shared/providers/sql/sqlGenerateTypes';
import type { SqlImportColumn } from '../../src/shared/providers/sql/sqlTableImport';

const column = (
  name: string,
  type: string,
  over: Partial<SqlImportColumn> = {}
): SqlImportColumn => ({
  name,
  type,
  nullable: true,
  hasDefault: false,
  inKey: false,
  refusal: null,
  ...over
});

const pg = (text: string) => parsePostgresqlType(text);
const mood = parsePostgresqlType('sales.order_status', {
  typtype: 'e',
  enumLabels: ['pending', 'paid', 'shipped', 'cancelled']
});

const CUSTOMERS_KEY: SqlGenerateForeignKey = {
  name: 'orders_customer_id_fkey',
  columns: ['customer_id'],
  parent: { schema: 'sales', name: 'customers' },
  parentColumns: ['id'],
  sample: [['101'], ['102'], ['103'], ['104']],
  refusal: null
};

const ORDERS_TABLE: SqlGenerateTable = generateTableOf(
  'postgresql',
  {
    columns: [
      column('id', 'integer', { nullable: false, hasDefault: true, inKey: true }),
      column('customer_id', 'integer', { nullable: false }),
      column('email', 'character varying(80)', { nullable: false }),
      column('status', 'sales.order_status', { nullable: false }),
      column('total', 'numeric(10,2)', { nullable: false }),
      column('placed_at', 'timestamp with time zone', { nullable: false, hasDefault: true }),
      column('tags', 'text[]'),
      column('meta', 'jsonb'),
      column('total_with_tax', 'numeric(10,2)', {
        hasDefault: true,
        refusal: 'total_with_tax is a generated column.'
      })
    ],
    primaryKey: ['id'],
    fingerprint: 'fp-orders'
  },
  {
    types: {
      id: pg('integer'),
      customer_id: pg('integer'),
      email: pg('character varying(80)'),
      status: mood,
      total: pg('numeric(10,2)'),
      placed_at: pg('timestamp with time zone'),
      tags: pg('text[]'),
      meta: pg('jsonb'),
      total_with_tax: pg('numeric(10,2)')
    },
    uniqueKeys: [['id'], ['email']],
    foreignKeys: [CUSTOMERS_KEY],
    checkCount: 1,
    maxima: { id: '4210' }
  }
);

const HITS_TABLE: SqlGenerateTable = generateTableOf(
  'clickhouse',
  {
    columns: [
      column('id', 'UInt64', { nullable: false, inKey: true }),
      column('url', 'String', { nullable: false }),
      column('at', "DateTime('UTC')", { nullable: false, hasDefault: true }),
      column('region', 'LowCardinality(String)', { nullable: false }),
      column('price', 'Decimal(9, 2)', { nullable: false }),
      column('device', "Enum8('desktop' = 1, 'mobile' = 2, 'tablet' = 3)", { nullable: false }),
      column('day', 'Date', {
        nullable: false,
        refusal: 'day is a MATERIALIZED column: the server computes it.'
      }),
      column('tags', 'Array(String)', {
        nullable: false,
        refusal: 'tags has the type Array, which the import cannot write exactly.'
      }),
      column('counters', 'Map(String, UInt64)', {
        nullable: false,
        refusal: 'counters has the type Map, which the import cannot write exactly.'
      })
    ],
    primaryKey: ['id'],
    fingerprint: 'fp-hits'
  },
  {
    types: {
      id: parseClickhouseType('UInt64'),
      url: parseClickhouseType('String'),
      at: { ...parseClickhouseType("DateTime('UTC')") },
      region: parseClickhouseType('LowCardinality(String)'),
      price: parseClickhouseType('Decimal(9, 2)'),
      device: parseClickhouseType("Enum8('desktop' = 1, 'mobile' = 2, 'tablet' = 3)"),
      day: parseClickhouseType('Date'),
      tags: parseClickhouseType('Array(String)'),
      counters: parseClickhouseType('Map(String, UInt64)')
    },
    uniqueKeys: [],
    foreignKeys: [],
    checkCount: 0,
    maxima: {},
    sortingKey: ['id'],
    refusals: {
      tags: generateNestedText('tags', 'Array(String)'),
      counters: generateNestedText('counters', 'Map(String, UInt64)')
    }
  }
);

const INVOICES_TABLE: SqlGenerateTable = generateTableOf(
  'postgresql',
  {
    columns: [
      column('id', 'bigint', { nullable: false, hasDefault: true, inKey: true }),
      column('order_id', 'integer', { nullable: false }),
      column('number', 'character varying(20)', { nullable: false }),
      column('issued_on', 'date', { nullable: false })
    ],
    primaryKey: ['id'],
    fingerprint: 'fp-invoices'
  },
  {
    types: {
      id: pg('bigint'),
      order_id: pg('integer'),
      number: pg('character varying(20)'),
      issued_on: pg('date')
    },
    uniqueKeys: [['id'], ['number']],
    foreignKeys: [
      {
        name: 'invoices_order_id_fkey',
        columns: ['order_id'],
        parent: { schema: 'billing', name: 'orders' },
        parentColumns: ['id'],
        sample: [],
        refusal: null
      }
    ],
    checkCount: 0,
    maxima: {}
  }
);

/**
 * `sales.shipments`: a nullable compound foreign key to `sales.warehouses` and a nullable
 * single-column one to `sales.orders`. A column of the compound key keeps its null
 * percent at 0; the single-column key takes one.
 */
const SHIPMENTS_TABLE: SqlGenerateTable = generateTableOf(
  'postgresql',
  {
    columns: [
      column('id', 'integer', { nullable: false, hasDefault: true, inKey: true }),
      column('order_id', 'integer'),
      column('region', 'text'),
      column('warehouse_no', 'integer')
    ],
    primaryKey: ['id'],
    fingerprint: 'fp-shipments'
  },
  {
    types: {
      id: pg('integer'),
      order_id: pg('integer'),
      region: pg('text'),
      warehouse_no: pg('integer')
    },
    uniqueKeys: [['id']],
    foreignKeys: [
      {
        name: 'shipments_order_id_fkey',
        columns: ['order_id'],
        parent: { schema: 'sales', name: 'orders' },
        parentColumns: ['id'],
        sample: [['4201'], ['4202']],
        refusal: null
      },
      {
        name: 'shipments_warehouse_fkey',
        columns: ['region', 'warehouse_no'],
        parent: { schema: 'sales', name: 'warehouses' },
        parentColumns: ['region', 'no'],
        sample: [
          ['eu', '1'],
          ['us', '2']
        ],
        refusal: null
      }
    ],
    checkCount: 0,
    maxima: { id: '88' }
  }
);

/** What `sqlGenerate.describe` answers for a table. */
function described(table: SqlGenerateTable) {
  const fields: SqlGenerateField[] = defaultFieldsOf(table);
  return { table, fields, notes: generateNotes(table, fields), maxRows: 100_000 };
}

export const ORDERS_GENERATE = described(ORDERS_TABLE);
export const HITS_GENERATE = described(HITS_TABLE);
export const INVOICES_GENERATE = described(INVOICES_TABLE);
export const SHIPMENTS_GENERATE = described(SHIPMENTS_TABLE);

/** A believable cell for a column, by its name: the preview's rows. */
const SAMPLE_CELLS: Record<string, readonly string[]> = {
  customer_id: ['102', '104'],
  email: ['jane.cole@example.com-k3x9-1', 'omar.ruiz@example.net-k3x9-2'],
  status: ['paid', 'shipped'],
  total: ['412.50', '87.10'],
  placed_at: ['2026-07-12 09:14:03.120+00', '2026-03-02 18:40:51.004+00'],
  tags: ['{"blue","gift"}', '{"sale"}'],
  meta: ['{}', '{}'],
  id: ['1', '2'],
  url: ['https://example.com/pricing', 'https://example.com/docs/start'],
  at: ['2026-10-27 14:30:00', '2026-10-28 08:02:19'],
  region: ['eu-west', 'us-east'],
  price: ['19.99', '4.50'],
  device: ['mobile', 'desktop'],
  order_id: ['4201', '4202'],
  warehouse_no: ['1', '2']
};

/** `sqlGenerate.preview`: two rows of the turned-on columns. */
export function previewOf(input: {
  fields: { column: string; node: { enabled: boolean } }[];
  count?: number;
}) {
  const columns = input.fields.filter((field) => field.node.enabled).map((field) => field.column);
  const rows = [0, 1].map((at) => columns.map((name) => SAMPLE_CELLS[name]?.[at] ?? 'x'));
  return { columns, rows };
}
