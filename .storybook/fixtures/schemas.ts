/**
 * Analysed collection schemas, for the editor's autocomplete and the Analyze Schema modal.
 * `connectionTree.getDbSchemas` answering `[]` would leave every editor story with a stuck
 * "IntelliSense loading…" spinner. The field lists match `documents.ts` in names, types and
 * nesting, or the completion would offer fields the results lack. `enumValues` is set on the
 * low-cardinality fields, so value completion has something to show.
 */

import type { DbSchema } from '@renderer/editor/mongodb/types';
import { defaultCuration } from '@shared/schemaCuration';
import type { SchemaCuration, SchemaField } from '@shared/types';

const ANALYZED_AT = '2026-10-31T08:45:00.000Z';

/** A field as the v2 analyzer stores it: presence per parent instance, and counts per type. */
function field(
  name: string,
  types: string[],
  present: number,
  eligible = 500,
  extra: Partial<SchemaField> = {}
): SchemaField {
  const typeCounts = Object.fromEntries(types.map((type) => [type, 0])) as Record<string, number>;
  typeCounts[types[0]!] = present;
  return {
    name,
    types,
    count: Math.min(present, 500),
    present,
    eligible,
    typeCounts,
    ...extra
  };
}

/** Values with their counts, most frequent first, as the analyzer tracks them. */
function values(pairs: [string, number][], item = false): SchemaField['values'] {
  return pairs.map(([value, count]) =>
    item ? { value, type: 'string', count, item: true } : { value, type: 'string', count }
  );
}

/**
 * `orders` as the v2 analyzer stores it: real BSON types, a share per type, array items counted
 * per item, and values with their counts. `Modals/AnalyzeSchema` shows every part of it: a sparse
 * field, a mixed
 * `qty`, a `shippedAt` that is often null, values on `tags`, and the curation below.
 */
export const ORDERS_SCHEMA: DbSchema = {
  collectionName: 'orders',
  schema: {
    version: 2,
    sampleSize: 500,
    // Consistent with the tree's own count for `orders` (`connections.ts`), read an hour later.
    documentCount: 1_839_440,
    analyzedAt: ANALYZED_AT,
    sampledAt: ANALYZED_AT,
    origin: 'modal',
    fields: [
      field('_id', ['ObjectId'], 500),
      field('orderNumber', ['string'], 500),
      field('customerId', ['ObjectId'], 500),
      field('status', ['string'], 500, 500, {
        // `on-hold` is the user's addition (`ORDERS_CURATION`), so it is offered but never seen.
        enumValues: ['processing', 'shipped', 'delivered', 'refunded', 'cancelled', 'on-hold'],
        values: values([
          ['processing', 205],
          ['shipped', 140],
          ['delivered', 110],
          ['refunded', 30],
          ['cancelled', 15]
        ])
      }),
      field('placedAt', ['Date'], 500),
      field('shippedAt', ['Date', 'null'], 500, 500, { typeCounts: { Date: 310, null: 190 } }),
      field('refundedAt', ['Date', 'null'], 500, 500, { typeCounts: { Date: 30, null: 470 } }),
      field('currency', ['string'], 500, 500, {
        enumValues: ['EUR', 'USD', 'GBP'],
        values: values([
          ['EUR', 305],
          ['USD', 150],
          ['GBP', 45]
        ])
      }),
      field('total', ['Decimal128'], 500),
      field('items', ['array<object>'], 500, 500, {
        items: 1604,
        nested: [
          field('sku', ['string'], 1571, 1604),
          field('name', ['string'], 1604, 1604),
          field('qty', ['Double', 'Int32'], 1604, 1604, {
            typeCounts: { Double: 48, Int32: 1556 },
            valuesOverflow: true
          }),
          field('price', ['Decimal128'], 1604, 1604)
        ]
      }),
      field('shipping', ['object'], 500, 500, {
        nested: [
          field('country', ['string'], 500, 500, {
            enumValues: ['DE', 'US', 'GB', 'FR', 'NL'],
            values: values([
              ['DE', 160],
              ['US', 120],
              ['GB', 90],
              ['FR', 70],
              ['NL', 60]
            ])
          }),
          field('city', ['string'], 500),
          field('postalCode', ['string'], 500),
          field('method', ['string'], 500, 500, {
            enumValues: ['dhl-express', 'ups-ground', 'colissimo', 'royal-mail-48'],
            values: values([
              ['dhl-express', 190],
              ['ups-ground', 150],
              ['colissimo', 90],
              ['royal-mail-48', 70]
            ])
          })
        ]
      }),
      field('tags', ['array<string>'], 500, 500, {
        typeCounts: { 'array<string>': 295 },
        emptyArrays: 205,
        items: 410,
        enumValues: ['priority', 'repeat-customer', 'gift-wrap', 'support-ticket'],
        values: values(
          [
            ['priority', 160],
            ['repeat-customer', 125],
            ['gift-wrap', 85],
            ['support-ticket', 40]
          ],
          true
        )
      }),
      // Sparse: present on a minority of documents, which is what makes the presence column
      // in the schema modal worth having.
      field('couponCode', ['string'], 118),
      field('refundReason', ['string'], 24),
      // "Always" in the curation: 9 hits and 2 values is past the 20% ratio on its own.
      field('cancelledBy', ['string'], 9, 500, {
        enumValues: ['customer', 'system'],
        values: values([
          ['customer', 6],
          ['system', 3]
        ])
      })
    ]
  },
  indexes: [
    { name: '_id_', keys: { _id: 1 } },
    { name: 'customerId_1_placedAt_-1', keys: { customerId: 1, placedAt: -1 } },
    { name: 'status_1', keys: { status: 1 } },
    { name: 'placedAt_-1', keys: { placedAt: -1 } }
  ]
};

/** What the user decided about `orders`, for the modal's Detection rules tab. */
const ORDERS_CURATION: SchemaCuration = {
  rules: {
    enabled: true,
    maxValues: 20,
    maxRatio: 0.2,
    includeNumbers: true,
    includeArrayItems: true
  },
  fields: [
    { path: ['cancelledBy'], mode: 'always' },
    { path: ['items', 'qty'], mode: 'never' },
    {
      path: ['status'],
      edits: [{ value: 'on-hold', kind: 'add', at: '2026-09-20T09:00:00.000Z' }]
    }
  ]
};

/** `getSchemaCuration` per collection. Every other collection has the default rules and no edits. */
export function curationFor(dbName: string, collectionName: string): SchemaCuration {
  return dbName === 'shop' && collectionName === 'orders' ? ORDERS_CURATION : defaultCuration();
}

export const CUSTOMERS_SCHEMA: DbSchema = {
  collectionName: 'customers',
  schema: {
    sampleSize: 500,
    analyzedAt: ANALYZED_AT,
    fields: [
      { name: '_id', types: ['ObjectId'], count: 500 },
      { name: 'email', types: ['string'], count: 500 },
      {
        name: 'name',
        types: ['object'],
        count: 500,
        nested: [
          { name: 'first', types: ['string'], count: 500 },
          { name: 'last', types: ['string'], count: 500 }
        ]
      },
      {
        name: 'country',
        types: ['string'],
        count: 500,
        enumValues: ['DE', 'US', 'GB', 'FR', 'NL']
      },
      { name: 'tier', types: ['string'], count: 500, enumValues: ['bronze', 'silver', 'gold'] },
      { name: 'lifetimeValue', types: ['Decimal128'], count: 500 },
      { name: 'orderCount', types: ['number'], count: 500 },
      { name: 'createdAt', types: ['Date'], count: 500 },
      { name: 'lastSeenAt', types: ['Date'], count: 496 },
      { name: 'marketingOptIn', types: ['boolean'], count: 500 },
      { name: 'referredBy', types: ['ObjectId', 'null'], count: 500 }
    ]
  },
  indexes: [
    { name: '_id_', keys: { _id: 1 } },
    { name: 'email_1', keys: { email: 1 } },
    { name: 'country_1_tier_1', keys: { country: 1, tier: 1 } }
  ]
};

export const PRODUCTS_SCHEMA: DbSchema = {
  collectionName: 'products',
  schema: {
    sampleSize: 500,
    analyzedAt: ANALYZED_AT,
    fields: [
      { name: '_id', types: ['ObjectId'], count: 500 },
      { name: 'sku', types: ['string'], count: 500 },
      { name: 'name', types: ['string'], count: 500 },
      {
        name: 'category',
        types: ['string'],
        count: 500,
        enumValues: ['peripherals', 'displays', 'furniture', 'cables']
      },
      { name: 'price', types: ['Decimal128'], count: 500 },
      { name: 'stock', types: ['number'], count: 500 },
      { name: 'weightGrams', types: ['number'], count: 500 },
      { name: 'active', types: ['boolean'], count: 500 },
      { name: 'thumbnail', types: ['Binary'], count: 312 },
      { name: 'discontinuedAt', types: ['Date'], count: 41 },
      { name: 'updatedAt', types: ['Date'], count: 500 }
    ]
  },
  indexes: [
    { name: '_id_', keys: { _id: 1 } },
    { name: 'sku_1', keys: { sku: 1 } },
    { name: 'category_1_price_1', keys: { category: 1, price: 1 } }
  ]
};

export const EVENTS_SCHEMA: DbSchema = {
  collectionName: 'events',
  schema: {
    sampleSize: 500,
    analyzedAt: ANALYZED_AT,
    fields: [
      { name: '_id', types: ['ObjectId'], count: 500 },
      {
        name: 'name',
        types: ['string'],
        count: 500,
        enumValues: ['page_view', 'add_to_cart', 'checkout_start', 'purchase', 'search']
      },
      { name: 'ts', types: ['Date'], count: 500 },
      {
        name: 'country',
        types: ['string'],
        count: 500,
        enumValues: ['DE', 'US', 'GB', 'FR', 'NL']
      },
      { name: 'sessionId', types: ['Binary'], count: 500 },
      { name: 'durationMs', types: ['number'], count: 500 },
      { name: 'revenue', types: ['Decimal128', 'null'], count: 500 },
      {
        name: 'device',
        types: ['string'],
        count: 500,
        enumValues: ['mobile', 'desktop', 'tablet']
      },
      { name: 'experiments', types: ['array<string>'], count: 500 }
    ]
  },
  indexes: [
    { name: '_id_', keys: { _id: 1 } },
    { name: 'ts_-1', keys: { ts: -1 } },
    { name: 'name_1_ts_-1', keys: { name: 1, ts: -1 } }
  ]
};

export const DAILY_METRICS_SCHEMA: DbSchema = {
  collectionName: 'daily_metrics',
  schema: {
    sampleSize: 500,
    analyzedAt: ANALYZED_AT,
    fields: [
      { name: '_id', types: ['ObjectId'], count: 500 },
      { name: 'day', types: ['Date'], count: 500 },
      { name: 'orders', types: ['number'], count: 500 },
      { name: 'revenue', types: ['Decimal128'], count: 500 },
      { name: 'visitors', types: ['Long'], count: 500 },
      { name: 'conversionRate', types: ['number'], count: 500 },
      {
        name: 'channel',
        types: ['string'],
        count: 500,
        enumValues: ['organic', 'paid', 'email']
      }
    ]
  },
  indexes: [{ name: '_id_', keys: { _id: 1 } }]
};

const SHOP_SCHEMAS = [ORDERS_SCHEMA, CUSTOMERS_SCHEMA, PRODUCTS_SCHEMA];
const ANALYTICS_SCHEMAS = [EVENTS_SCHEMA, DAILY_METRICS_SCHEMA];

/** `getDbSchemas` is per database — the editor asks for the one its tab is pointed at. */
export function schemasFor(dbName: string): DbSchema[] {
  if (dbName === 'shop') return SHOP_SCHEMAS;
  if (dbName === 'analytics') return ANALYTICS_SCHEMAS;
  return [];
}
