import { collectEnumValues } from '@renderer/editor/mongodb/completion/completionHelpers';
import {
  collectAllFieldPaths,
  collectFieldPathsWithInfo
} from '@renderer/editor/mongodb/completion/fieldPaths';
import type { CollectionSchema, SchemaField } from '@shared/types';

/**
 * A database a real person would have open, for the tests that ask what a real person gets.
 *
 * `emptyDatasets` in `completionHarness.ts` has no collections, field paths, enums or typed
 * fields, so it answers only "is this operator offered here". This world is the other half: two
 * collections that join to each other, fields nested two levels deep, enum values on three of
 * them, the four types the ranking rules branch on (ObjectId, date, number, array) and a
 * compound index for the stage editor's `$sort` hints. It is small enough that a test can assert
 * the whole list instead of a membership check.
 */

const f = (name: string, types: string[], extra: Partial<SchemaField> = {}): SchemaField => ({
  name,
  types,
  count: 100,
  ...extra
});

/** An order: what the app's own demo data looks like, minus the parts nothing branches on. */
const ORDERS_FIELDS: SchemaField[] = [
  f('_id', ['ObjectId']),
  f('orderNumber', ['string']),
  f('status', ['string'], { enumValues: ['pending', 'paid', 'shipped', 'cancelled'] }),
  f('currency', ['string'], { enumValues: ['USD', 'EUR', 'GBP'] }),
  f('total', ['number']),
  f('createdAt', ['date']),
  f('customerId', ['ObjectId']),
  f('items', ['array<object>'], {
    nested: [f('sku', ['string']), f('qty', ['number']), f('price', ['number'])]
  }),
  f('shipping', ['object'], {
    nested: [
      f('city', ['string']),
      f('country', ['string'], { enumValues: ['US', 'DE', 'GB'] }),
      f('postcode', ['string'])
    ]
  }),
  f('notes', ['string', 'null'])
];

/** The collection an `orders` pipeline joins to: `$lookup.from` needs somewhere to point. */
const USERS_FIELDS: SchemaField[] = [
  f('_id', ['ObjectId']),
  f('email', ['string']),
  f('name', ['string']),
  f('role', ['string'], { enumValues: ['admin', 'editor', 'viewer'] }),
  f('active', ['boolean']),
  f('createdAt', ['date']),
  f('profile', ['object'], {
    nested: [f('firstName', ['string']), f('lastName', ['string']), f('country', ['string'])]
  })
];

const schemaOf = (fields: SchemaField[]): CollectionSchema => ({
  fields,
  sampleSize: 100,
  analyzedAt: '2026-09-01T00:00:00.000Z'
});

/**
 * `status` and `createdAt` are a COMPOUND index in that order, which is the only shape the stage
 * editor's "next in index" hint fires for.
 */
export const dbSchemas = [
  {
    collectionName: 'orders',
    schema: schemaOf(ORDERS_FIELDS),
    indexes: [
      { name: '_id_', keys: { _id: 1 } },
      { name: 'status_1_createdAt_-1', keys: { status: 1, createdAt: -1 } },
      { name: 'customerId_1', keys: { customerId: 1 } }
    ]
  },
  {
    collectionName: 'users',
    schema: schemaOf(USERS_FIELDS),
    indexes: [{ name: '_id_', keys: { _id: 1 } }]
  }
];

/** Every top-level field of `orders`, in schema order: the whole answer at a key position. */
export const ORDERS_TOP_LEVEL = [
  '_id',
  'orderNumber',
  'status',
  'currency',
  'total',
  'createdAt',
  'customerId',
  'items',
  'shipping',
  'notes'
];

/** Every top-level field of `users`. */
export const USERS_TOP_LEVEL = ['_id', 'email', 'name', 'role', 'active', 'createdAt', 'profile'];

export const ORDERS_FIELD_PATHS = collectAllFieldPaths(ORDERS_FIELDS);
export const USERS_FIELD_PATHS = collectAllFieldPaths(USERS_FIELDS);

/**
 * Built the way `queryEditor.tsx` builds them, from the same three collectors, so a fixture
 * cannot drift from what production hands the provider.
 */
export const everydayDatasets = {
  dbSchemas,
  allCollectionNames: dbSchemas.map((s) => s.collectionName).sort(),
  allFieldPaths: [...new Set([...ORDERS_FIELD_PATHS, ...USERS_FIELD_PATHS])].sort(),
  fieldPathsByCollection: new Map([
    ['orders', ORDERS_FIELD_PATHS],
    ['users', USERS_FIELD_PATHS]
  ]),
  typedFieldsByCollection: new Map([
    ['orders', collectFieldPathsWithInfo(ORDERS_FIELDS)],
    ['users', collectFieldPathsWithInfo(USERS_FIELDS)]
  ]),
  enumsByCollection: new Map([
    ['orders', collectEnumValues(ORDERS_FIELDS)],
    ['users', collectEnumValues(USERS_FIELDS)]
  ]),
  allEnumValues: (() => {
    const merged = new Map<string, string[]>();
    for (const fields of [ORDERS_FIELDS, USERS_FIELDS]) {
      for (const [path, values] of collectEnumValues(fields)) {
        const existing = merged.get(path);
        if (!existing) merged.set(path, [...values]);
        else for (const v of values) if (!existing.includes(v)) existing.push(v);
      }
    }
    return merged;
  })()
};

/**
 * The stage editor's per-editor context for the same world. It is told its stage and its field
 * paths rather than reading them off an `aggregate()` call, so it is the same `orders` schema
 * through the other door, which makes a parity assertion between the two editors mean something.
 */
export const ordersStageContext = {
  fieldPaths: ORDERS_FIELD_PATHS,
  enumValues: collectEnumValues(ORDERS_FIELDS),
  indexedFields: new Set(['_id', 'status', 'createdAt', 'customerId']),
  indexes: dbSchemas[0]!.indexes,
  collectionNames: ['orders', 'users']
};

/**
 * Every top-level field of both collections, sorted: what the provider falls back to when the
 * query does not say which collection it is about. A test that expects this where it expected
 * `ORDERS_TOP_LEVEL` has caught the collection scope being lost.
 */
export const MERGED_TOP_LEVEL = [...new Set([...ORDERS_TOP_LEVEL, ...USERS_TOP_LEVEL])].sort();
