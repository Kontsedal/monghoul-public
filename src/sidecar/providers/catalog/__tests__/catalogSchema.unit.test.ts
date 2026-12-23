import { describe, expect, it } from 'bun:test';
import { mongoCatalogItemId } from '@shared/providers/mongodb/mongoCatalog';
import {
  catalogPageSchema,
  mongoCatalogRequestSchema,
  mongoLocatorSchema
} from '@sidecar/providers/catalog/catalogSchema';

/** The strict schemas of the MongoDB catalog contracts. */

const db = { providerId: 'mongodb', version: 1, kind: 'database', database: 'shop' } as const;
const coll = { ...db, kind: 'collection', collection: 'orders.2026' } as const;

describe('mongoLocatorSchema', () => {
  it('round-trips a database and a collection locator', () => {
    expect(mongoLocatorSchema.parse(db)).toEqual(db);
    expect(mongoLocatorSchema.parse(coll)).toEqual(coll);
  });

  it('refuses an unknown field, another provider, another version and an empty name', () => {
    for (const bad of [
      { ...db, extra: 1 },
      { ...db, providerId: 'postgresql' },
      { ...db, version: 2 },
      { ...db, database: '' },
      { ...coll, collection: '' }
    ]) {
      expect(mongoLocatorSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('a collection locator needs its database', () => {
    const { database: _omitted, ...noDatabase } = coll;
    expect(mongoLocatorSchema.safeParse(noDatabase).success).toBe(false);
  });

  it('a database locator carries no collection', () => {
    expect(mongoLocatorSchema.safeParse({ ...db, collection: 'x' }).success).toBe(false);
  });
});

describe('catalogPageSchema', () => {
  const page = {
    items: [
      {
        id: mongoCatalogItemId('c1', db),
        locator: db,
        kind: 'database',
        name: 'shop',
        parentId: null,
        hasChildren: true
      },
      {
        id: mongoCatalogItemId('c1', coll),
        locator: coll,
        kind: 'collection',
        name: 'orders.2026',
        parentId: mongoCatalogItemId('c1', db),
        hasChildren: false,
        metadata: { collectionType: 'view' }
      }
    ],
    nextToken: null,
    observedAt: 1,
    complete: true,
    listing: { state: 'complete', listedAt: 1 }
  };

  it('accepts a page with each listing state', () => {
    for (const state of ['never', 'complete', 'stale', 'unverified'] as const) {
      const listedAt = state === 'never' ? null : 5;
      expect(catalogPageSchema.safeParse({ ...page, listing: { state, listedAt } }).success).toBe(
        true
      );
    }
  });

  it('refuses an unknown listing state, a collection with no type and an unknown field', () => {
    expect(
      catalogPageSchema.safeParse({ ...page, listing: { state: 'partial', listedAt: 1 } }).success
    ).toBe(false);
    const [first, second] = page.items;
    const { metadata: _m, ...untyped } = second!;
    expect(catalogPageSchema.safeParse({ ...page, items: [first, untyped] }).success).toBe(false);
    expect(catalogPageSchema.safeParse({ ...page, extra: true }).success).toBe(false);
  });
});

describe('mongoCatalogRequestSchema', () => {
  it('takes the databases listing and a database parent, and no collection parent', () => {
    const base = { connectionId: 'c1', refresh: false, pageSize: 100 };
    expect(mongoCatalogRequestSchema.safeParse({ ...base, parent: null }).success).toBe(true);
    expect(mongoCatalogRequestSchema.safeParse({ ...base, parent: db }).success).toBe(true);
    expect(mongoCatalogRequestSchema.safeParse({ ...base, parent: coll }).success).toBe(false);
  });

  it('bounds the page size to 1-500', () => {
    const base = { connectionId: 'c1', refresh: false, parent: null };
    expect(mongoCatalogRequestSchema.safeParse({ ...base, pageSize: 0 }).success).toBe(false);
    expect(mongoCatalogRequestSchema.safeParse({ ...base, pageSize: 501 }).success).toBe(false);
    expect(mongoCatalogRequestSchema.safeParse({ ...base, pageSize: 500 }).success).toBe(true);
  });
});
