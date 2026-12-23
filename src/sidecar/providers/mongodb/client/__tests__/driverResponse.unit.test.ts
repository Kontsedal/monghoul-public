/**
 * Reading a driver response by checking it rather than asserting it. Casting a `listCollections`
 * entry or a `collStats` reply to `any` fails quietly in two ways:
 *
 *  - `(options?.validationLevel as 'off' | 'moderate' | 'strict')` is an assertion. The `?? 'off'`
 *    beside it catches `undefined` and nothing else, so any other value reaches the UI as if it
 *    were one of the three.
 *  - `stats.size || 0` turns an absent field into a zero, and `collStats` is deprecated from
 *    MongoDB 6.2 with a reply that is not identical across versions or Atlas tiers.
 *
 * The defaults are unchanged on a healthy server: the check replaces a claim without changing
 * what any caller sees.
 */
import { describe, expect, it } from 'bun:test';
import {
  collectionSizeStats,
  collectionValidation,
  hasValidator,
  indexUsage
} from '@sidecar/providers/mongodb/client/driverResponse';

describe('collectionValidation', () => {
  it('reads the three fields a collection with a validator carries', () => {
    expect(
      collectionValidation({
        name: 'orders',
        options: {
          validator: { $jsonSchema: { required: ['_id'] } },
          validationLevel: 'moderate',
          validationAction: 'warn'
        }
      })
    ).toEqual({
      validator: { $jsonSchema: { required: ['_id'] } },
      validationLevel: 'moderate',
      validationAction: 'warn'
    });
  });

  it('takes the defaults for a collection with no validator', () => {
    expect(collectionValidation({ name: 'orders', options: {} })).toEqual({
      validator: null,
      validationLevel: 'off',
      validationAction: 'error'
    });
  });

  /** `collections[0]` on an empty array. */
  it('takes the defaults when there is no entry at all', () => {
    expect(collectionValidation(undefined).validationLevel).toBe('off');
    expect(collectionValidation(null).validator).toBeNull();
  });

  /*
   * The case the cast could not catch. A server answering a fourth level put that string into the
   * UI as though it were one of the three, and every downstream comparison against 'off' /
   * 'moderate' / 'strict' then missed.
   */
  it('refuses a validation level it does not know', () => {
    expect(collectionValidation({ options: { validationLevel: 'paranoid' } }).validationLevel).toBe(
      'off'
    );
  });

  it('refuses a validation action it does not know', () => {
    expect(
      collectionValidation({ options: { validationAction: 'explode' } }).validationAction
    ).toBe('error');
  });

  it('refuses a level that is not a string at all', () => {
    expect(collectionValidation({ options: { validationLevel: 3 } }).validationLevel).toBe('off');
  });

  it('refuses a validator that is not a document', () => {
    expect(collectionValidation({ options: { validator: 'yes' } }).validator).toBeNull();
    expect(collectionValidation({ options: { validator: [] } }).validator).toBeNull();
  });
});

describe('hasValidator', () => {
  it('is false for no validator and for an empty one', () => {
    expect(hasValidator({ options: {} })).toBe(false);
    expect(hasValidator({ options: { validator: {} } })).toBe(false);
  });

  it('is true for a validator with a rule in it', () => {
    expect(hasValidator({ options: { validator: { $jsonSchema: {} } } })).toBe(true);
  });
});

describe('collectionSizeStats', () => {
  it('reads a full collStats reply', () => {
    expect(
      collectionSizeStats(
        {
          size: 4096,
          storageSize: 8192,
          count: 12,
          avgObjSize: 341,
          totalIndexSize: 2048,
          nindexes: 2,
          ns: 'shop.orders'
        },
        'orders'
      )
    ).toMatchObject({
      dataSize: 4096,
      storageSize: 8192,
      documentCount: 12,
      avgDocumentSize: 341,
      totalIndexSize: 2048,
      indexCount: 2
    });
  });

  /** The driver hands back a BSON Long for a large count, which `|| 0` would turn into 0. */
  it('reads a count that arrived as a BSON Long', () => {
    const long = { toNumber: () => 5_000_000_000 };
    expect(collectionSizeStats({ count: long, size: 1 }, 'orders').documentCount).toBe(
      5_000_000_000
    );
  });

  it('reports zero for a field the reply did not carry', () => {
    const stats = collectionSizeStats({ size: 4096, storageSize: 8192 }, 'orders');
    expect(stats.dataSize).toBe(4096);
    expect(stats.documentCount).toBe(0);
    expect(stats.indexCount).toBe(0);
  });

  it('survives a reply that is not a document', () => {
    expect(collectionSizeStats(null, 'orders').dataSize).toBe(0);
    expect(collectionSizeStats('nope', 'orders').documentCount).toBe(0);
  });

  it('stamps the time it was calculated', () => {
    const stats = collectionSizeStats({ size: 1 }, 'orders');
    expect(Number.isNaN(Date.parse(stats.calculatedAt))).toBe(false);
  });

  /** An empty collection carries no `avgObjSize`, and that is not a shape problem. */
  it('reads an empty collection without complaint', () => {
    expect(
      collectionSizeStats(
        { size: 0, storageSize: 4096, count: 0, totalIndexSize: 4096, nindexes: 1 },
        'orders'
      ).avgDocumentSize
    ).toBe(0);
  });
});

/**
 * `$indexStats` rows are read without a cast. Two of these cases matter beyond tidiness: `ops`
 * arrives as a BSON Long on a busy index, and `since` arrives as a `Date`, so neither is the
 * plain field a cast would imply.
 */
describe('indexUsage', () => {
  it('reads the row a healthy server sends', () => {
    const since = new Date('2026-03-01T12:00:00.000Z');
    const usage = indexUsage({ name: 'placedAt_-1', accesses: { ops: 4021, since } });
    expect(usage).toEqual({
      name: 'placedAt_-1',
      ops: 4021,
      since: '2026-03-01T12:00:00.000Z'
    });
  });

  /** A busy index passes its operation count as a BSON Long, which is an object with `toNumber`. */
  it('converts an operation count that came back as a Long', () => {
    const usage = indexUsage({
      name: 'ts_-1',
      accesses: { ops: { toNumber: () => 9_007_199_254 }, since: new Date(0) }
    });
    expect(usage?.ops).toBe(9_007_199_254);
  });

  it('skips a row carrying no name or no accesses', () => {
    expect(indexUsage({ accesses: { ops: 1, since: new Date() } })).toBeNull();
    expect(indexUsage({ name: 'orders_1' })).toBeNull();
    expect(indexUsage({ name: 42, accesses: {} })).toBeNull();
  });

  it('survives a row that is not a document', () => {
    expect(indexUsage(null)).toBeNull();
    expect(indexUsage('nope')).toBeNull();
    expect(indexUsage([])).toBeNull();
  });

  /** An index never used since the server started carries no `ops`; zero is the honest reading. */
  it('reports an unused index as zero rather than dropping it', () => {
    const usage = indexUsage({ name: '_id_', accesses: { since: new Date('2026-01-01') } });
    expect(usage?.name).toBe('_id_');
    expect(usage?.ops).toBe(0);
  });

  /** `since` absent is not a reason to lose the row, so it falls back to now and stays parseable. */
  it('stamps a row whose since field is missing', () => {
    const usage = indexUsage({ name: '_id_', accesses: { ops: 3 } });
    expect(Number.isNaN(Date.parse(usage?.since ?? ''))).toBe(false);
  });
});
