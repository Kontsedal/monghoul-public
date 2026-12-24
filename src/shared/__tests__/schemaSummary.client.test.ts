import { passesFilter } from '@renderer/features/modals/collection/schemaModal/schemaModal.helpers';
import type { CollectionSchema, SchemaField } from '@shared/connectionTypes';
import {
  isKnownSparse,
  isMixed,
  OLD_AFTER_MS,
  percentLabel,
  presenceOf,
  REFRESH_AFTER_MS,
  schemaFreshness,
  summarizeSchema,
  typeShares
} from '@shared/schemaSummary';
import { describe, expect, it } from 'vitest';

const NOW = Date.parse('2026-09-30T12:00:00.000Z');

describe('presenceOf', () => {
  it('uses the v2 counts when a field has them', () => {
    const items: SchemaField = { name: 'items', types: ['array<object>'], count: 2 };
    const sku: SchemaField = { name: 'sku', types: ['string'], count: 2, present: 3, eligible: 4 };
    expect(presenceOf(sku, items, 2)).toEqual({ present: 3, of: 4, unit: 'items' });
  });

  it('compares an older field with its parent, or with the sample at the root', () => {
    const address: SchemaField = { name: 'address', types: ['object'], count: 80 };
    const city: SchemaField = { name: 'city', types: ['string'], count: 80 };
    expect(presenceOf(city, address, 100)).toEqual({ present: 80, of: 80, unit: 'documents' });
    expect(presenceOf(address, undefined, 100)).toEqual({
      present: 80,
      of: 100,
      unit: 'documents'
    });
  });
});

describe('percentLabel', () => {
  it('never rounds a part up to 100% or down to 0%', () => {
    expect(percentLabel(499, 500)).toBe('99%');
    expect(percentLabel(1, 500)).toBe('1%');
    expect(percentLabel(500, 500)).toBe('100%');
    expect(percentLabel(118, 500)).toBe('24%');
  });
});

describe('isMixed and typeShares', () => {
  it('counts every JS number type as one kind, Decimal128 apart, and a null as none', () => {
    // The Node driver writes `10` as Int32 and `10.5` as Double, so one price field holds both.
    expect(isMixed({ name: 'q', types: ['Double', 'Int32'], count: 1 })).toBe(false);
    expect(isMixed({ name: 'p', types: ['Decimal128', 'Double'], count: 1 })).toBe(true);
    expect(isMixed({ name: 'z', types: ['Int32', 'string'], count: 1 })).toBe(true);
    expect(isMixed({ name: 'd', types: ['Date', 'null'], count: 1 })).toBe(false);
    expect(isMixed({ name: 't', types: ['array<Int32>', 'array<string>'], count: 1 })).toBe(false);
  });

  it('orders the types by share', () => {
    const field: SchemaField = {
      name: 'shippedAt',
      types: ['Date', 'null'],
      count: 100,
      typeCounts: { Date: 62, null: 38 }
    };
    expect(typeShares(field)).toEqual([
      { type: 'Date', count: 62, share: 0.62 },
      { type: 'null', count: 38, share: 0.38 }
    ]);
    expect(typeShares({ name: 'x', types: ['string'], count: 1 })).toEqual([{ type: 'string' }]);
  });
});

describe('summarizeSchema', () => {
  it('counts sparse, mixed, valued and indexed fields the same way everywhere', () => {
    const schema: CollectionSchema = {
      sampleSize: 500,
      analyzedAt: '2026-09-30T00:00:00.000Z',
      fields: [
        { name: '_id', types: ['ObjectId'], count: 500 },
        { name: 'couponCode', types: ['string'], count: 118 },
        { name: 'status', types: ['string'], count: 500, enumValues: ['a', 'b'] },
        {
          name: 'address',
          types: ['object'],
          count: 400,
          // Counted against its parent, not the whole sample, so the hover card and the modal
          // agree.
          nested: [{ name: 'city', types: ['string'], count: 400 }]
        },
        // One JS number, so not mixed. `zip` is.
        { name: 'qty', types: ['Double', 'Int32'], count: 500 },
        { name: 'zip', types: ['Int32', 'string'], count: 500 }
      ]
    };
    expect(
      summarizeSchema(schema, [{ keys: { _id: 1 } }, { keys: { status: 1, 'address.city': 1 } }])
    ).toEqual({
      fields: 7,
      sparse: 2,
      mixed: 1,
      withValues: 1,
      indexed: 3
    });
  });
});

describe('a column with unknown statistics', () => {
  it('counts as no NULLs in the chip and the filter: [1, Infinity] came as [1, NULL]', () => {
    const ratio: SchemaField = {
      name: 'ratio',
      types: ['double precision'],
      count: 1,
      present: 1,
      eligible: 2,
      statsUnknown: true
    };
    const nulls: SchemaField = { name: 'note', types: ['text'], count: 1, present: 1, eligible: 2 };
    expect(isKnownSparse(ratio, undefined, 2)).toBe(false);
    expect(isKnownSparse(nulls, undefined, 2)).toBe(true);
    const schema = { fields: [ratio, nulls], sampleSize: 2 } as unknown as CollectionSchema;
    expect(summarizeSchema(schema).sparse).toBe(1);
    const context = {
      parent: undefined,
      path: ['ratio'],
      sampleSize: 2,
      indexed: new Set<string>()
    };
    expect(passesFilter(ratio, 'sparse', context)).toBe(false);
    expect(passesFilter(nulls, 'sparse', { ...context, path: ['note'] })).toBe(true);
  });
});

describe('schemaFreshness', () => {
  const base: CollectionSchema = {
    sampleSize: 100,
    analyzedAt: new Date(NOW - 60_000).toISOString(),
    fields: [{ name: 'a', types: ['string'], count: 100 }],
    documentCount: 1000
  };

  it('says nothing about a fresh schema', () => {
    expect(schemaFreshness(base, { now: NOW, documentCount: 1010 })).toEqual({
      reason: null,
      refreshDue: false,
      documentDelta: 10
    });
  });

  it('flags a write from Monghoul, a count that moved 20%, and an old schema', () => {
    expect(schemaFreshness({ ...base, changedAt: base.analyzedAt }, { now: NOW }).reason).toBe(
      'written'
    );
    expect(schemaFreshness(base, { now: NOW, documentCount: 1300 }).reason).toBe('grown');
    const old = { ...base, analyzedAt: new Date(NOW - OLD_AFTER_MS).toISOString() };
    expect(schemaFreshness(old, { now: NOW }).reason).toBe('old');
  });

  it('asks for a background refresh after a day, before it flags anything', () => {
    const day = { ...base, analyzedAt: new Date(NOW - REFRESH_AFTER_MS).toISOString() };
    expect(schemaFreshness(day, { now: NOW })).toEqual({ reason: null, refreshDue: true });
  });

  it('treats a collection with no stored fields as missing, not stale', () => {
    expect(schemaFreshness({ ...base, fields: [] }, { now: NOW }).refreshDue).toBe(false);
  });
});
