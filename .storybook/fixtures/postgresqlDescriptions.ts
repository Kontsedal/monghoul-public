/**
 * The descriptions of the other PostgreSQL kinds, as `providerCatalog.describe` answers them:
 * a view, a function, a sequence, an enum, a composite and a domain of the
 * Analytics `warehouse` database. The table is `ORDERS_DESCRIPTION` in `postgresqlCatalog.ts`.
 */
import type {
  PostgresqlRelationDescription,
  PostgresqlResourceDescription
} from '../../src/shared/providers/postgresql/postgresqlDescription';
import { ORDERS_DESCRIPTION } from './postgresqlCatalog';

const base = { version: 1, providerId: 'postgresql', database: 'warehouse' } as const;
const observedAt = Date.UTC(2026, 9, 21, 9);

export const BIG_ORDERS_DESCRIPTION: PostgresqlRelationDescription = {
  ...ORDERS_DESCRIPTION,
  locator: { ...base, kind: 'view', schema: 'sales', name: 'big_orders' },
  kind: 'view',
  // A view has no size and no estimate.
  stats: { estimatedRows: null, totalBytes: null, indexBytes: null },
  primaryKey: null,
  uniqueKeys: [],
  indexes: [],
  constraints: [],
  foreignKeys: [],
  canDelete: null,
  columns: ORDERS_DESCRIPTION.columns.filter((column) => column.name !== 'internal_note'),
  definition: {
    state: 'available',
    text: [
      ' SELECT orders.id,',
      '    orders.customer_id,',
      '    orders.placed_at,',
      '    orders.total',
      '   FROM sales.orders',
      '  WHERE orders.total > 1000::numeric;'
    ].join('\n'),
    truncated: false
  }
};

export const ORDER_TOTAL_DESCRIPTION = {
  providerId: 'postgresql',
  locator: {
    ...base,
    kind: 'function',
    schema: 'sales',
    name: 'order_total',
    inputTypes: [
      { schema: 'pg_catalog', name: 'int4' },
      { schema: 'pg_catalog', name: 'numeric' }
    ]
  },
  kind: 'function',
  observedAt,
  signature: 'integer, numeric',
  arguments: 'order_id integer, tax_rate numeric',
  result: 'numeric',
  language: 'sql',
  volatility: 'stable',
  securityDefiner: false,
  strict: true,
  definition: {
    state: 'available',
    text: [
      'CREATE OR REPLACE FUNCTION sales.order_total(order_id integer, tax_rate numeric)',
      ' RETURNS numeric',
      ' LANGUAGE sql',
      ' STABLE STRICT',
      'AS $function$',
      '  SELECT sum(quantity * unit_price) * (1 + tax_rate)',
      '  FROM sales.order_items WHERE order_items.order_id = order_total.order_id',
      '$function$'
    ].join('\n'),
    truncated: false
  }
} as PostgresqlResourceDescription;

export const INVOICE_NUMBER_DESCRIPTION = {
  providerId: 'postgresql',
  locator: { ...base, kind: 'sequence', schema: 'sales', name: 'invoice_number' },
  kind: 'sequence',
  observedAt,
  dataType: 'bigint',
  start: '1000',
  increment: '1',
  min: '1',
  max: '9223372036854775807',
  cache: '1',
  cycle: false
} as PostgresqlResourceDescription;

const typeLocator = (name: string) => ({ ...base, kind: 'type', schema: 'sales', name }) as const;

export const ORDER_STATUS_DESCRIPTION = {
  providerId: 'postgresql',
  locator: typeLocator('order_status'),
  kind: 'type',
  observedAt,
  typeKind: 'enum',
  labels: ['pending', 'paid', 'shipped', 'delivered', 'cancelled']
} as PostgresqlResourceDescription;

export const ADDRESS_DESCRIPTION = {
  providerId: 'postgresql',
  locator: typeLocator('address'),
  kind: 'type',
  observedAt,
  typeKind: 'composite',
  fields: [
    { name: 'street', type: 'text' },
    { name: 'city', type: 'text' },
    { name: 'country', type: 'text' }
  ]
} as PostgresqlResourceDescription;

export const EMAIL_DESCRIPTION = {
  providerId: 'postgresql',
  locator: typeLocator('email'),
  kind: 'type',
  observedAt,
  typeKind: 'domain',
  baseType: 'text',
  default: null,
  notNull: false,
  constraints: [{ name: 'email_check', definition: "CHECK ((VALUE ~ '^[^@ ]+@[^@ ]+$'::text))" }]
} as PostgresqlResourceDescription;
