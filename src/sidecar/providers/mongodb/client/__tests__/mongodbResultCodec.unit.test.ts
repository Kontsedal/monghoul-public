import { describe, expect, it } from 'bun:test';
import {
  decodeStoredResult,
  MONGO_RESULT_VERSION,
  UNAVAILABLE_RESULT_TEXT,
  withResultVersion
} from '@shared/providers/mongodb/mongoResult';
import type { QueryResult } from '@shared/types';
import { mongoUtils } from '@sidecar/providers/mongodb/client/mongoSerialization';
import {
  Binary,
  BSONRegExp,
  BSONSymbol,
  Code,
  DBRef,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  ObjectId,
  Timestamp,
  UUID
} from 'bson';

/**
 * The stored MongoDB result: its payload version, and what the v1 serializer keeps of each BSON
 * type.
 */

describe('the stored payload version', () => {
  it('this build writes version 1', () => {
    expect(MONGO_RESULT_VERSION).toBe(1);
    const result: QueryResult = { value: [{ a: 1 }], executionTimeMs: 3 };
    expect(withResultVersion(result)).toEqual({
      value: [{ a: 1 }],
      executionTimeMs: 3,
      version: 1
    });
  });

  it('a tab with no result has none', () => {
    expect(decodeStoredResult(undefined)).toBeUndefined();
    expect(decodeStoredResult(null)).toBeUndefined();
  });

  it('a v1 payload (no version) decodes unchanged', () => {
    const v1 = { value: [{ $oid: 'x' }], executedAt: '2026-01-01T00:00:00.000Z', hasMore: false };
    expect(decodeStoredResult(v1)).toBe(v1 as never);
  });

  it('a version-1 payload decodes unchanged', () => {
    const v2 = { version: 1, value: 5, chartConfig: { kind: 'bar' } };
    expect(decodeStoredResult(v2)).toBe(v2 as never);
  });

  it('an unknown version reads as unavailable, with no documents', () => {
    const later = { version: 2, rows: [{ secret: 'x' }], value: { shape: 'unknown' } };
    // No version on the unavailable form: a write after this read must not tell the newer
    // build that this text is its payload.
    expect(decodeStoredResult(later)).toEqual({ error: UNAVAILABLE_RESULT_TEXT, executing: false });
    // The read builds a new object; the stored value is not touched.
    expect(later.rows).toHaveLength(1);
  });

  it('only an absent version or the number 1 is known', () => {
    for (const version of ['1', null, 0, -1, 1.5, 2, true, {}]) {
      expect(decodeStoredResult({ version, value: [{ secret: 'x' }] })).toEqual({
        error: UNAVAILABLE_RESULT_TEXT,
        executing: false
      });
    }
  });

  it('a stored value that is not an object reads as unavailable and never throws', () => {
    for (const raw of ['text', 42, true, [1, 2]]) {
      expect(decodeStoredResult(raw)).toEqual({ error: UNAVAILABLE_RESULT_TEXT, executing: false });
    }
  });
});

/** What v1's relaxed Extended JSON keeps, pinned type by type. */
const KEPT: Array<[string, unknown, unknown]> = [
  ['null', null, null],
  ['string', 's', 's'],
  ['boolean', true, true],
  ['a double with a fraction', 1.5, 1.5],
  ['NaN', { d: Number.NaN }, { d: { $numberDouble: 'NaN' } }],
  ['Infinity', { d: Number.POSITIVE_INFINITY }, { d: { $numberDouble: 'Infinity' } }],
  ['a small Long', Long.fromNumber(5), { $numberLong: '5' }],
  ['a Long past 2^53', Long.fromString('9007199254740993'), { $numberLong: '9007199254740993' }],
  ['Decimal128', Decimal128.fromString('1.10'), { $numberDecimal: '1.10' }],
  ['ObjectId', new ObjectId('64b7f0c2a1b2c3d4e5f60718'), { $oid: '64b7f0c2a1b2c3d4e5f60718' }],
  ['Date', new Date('2026-01-02T03:04:05.678Z'), { $date: '2026-01-02T03:04:05.678Z' }],
  [
    'a Date before 1970',
    new Date('1960-01-01T00:00:00Z'),
    { $date: { $numberLong: '-315619200000' } }
  ],
  ['Binary', new Binary(Buffer.from([1, 2, 3]), 0), { $binary: { base64: 'AQID', subType: '00' } }],
  [
    'UUID',
    new UUID('0f8fad5b-d9cb-469f-a165-70867728950e'),
    { $binary: { base64: 'D4+tW9nLRp+hZXCGdyiVDg==', subType: '04' } }
  ],
  ['RegExp', /ab+c/i, { $regularExpression: { pattern: 'ab+c', options: 'i' } }],
  ['BSONRegExp', new BSONRegExp('a', 'i'), { $regularExpression: { pattern: 'a', options: 'i' } }],
  ['Timestamp', new Timestamp({ t: 1, i: 2 }), { $timestamp: { t: 1, i: 2 } }],
  ['MinKey', new MinKey(), { $minKey: 1 }],
  ['MaxKey', new MaxKey(), { $maxKey: 1 }],
  ['Code', new Code('function(){}'), { $code: 'function(){}' }],
  ['Symbol', new BSONSymbol('x'), { $symbol: 'x' }],
  [
    'DBRef',
    new DBRef('c', new ObjectId('64b7f0c2a1b2c3d4e5f60718')),
    { $ref: 'c', $id: { $oid: '64b7f0c2a1b2c3d4e5f60718' } }
  ],
  ['an array', [1, 'a', null], [1, 'a', null]],
  ['a nested document', { a: { b: [{ c: 1 }] } }, { a: { b: [{ c: 1 }] } }]
];

describe('what the v1 serializer keeps', () => {
  for (const [name, input, expected] of KEPT) {
    it(name, () => {
      // Wrapped in a document where the type has no top-level form, so the case reads the same
      // way the result viewer gets it.
      expect(mongoUtils.serializeResult({ v: input })).toEqual({ v: expected } as never);
    });
  }
});

/**
 * What v1's relaxed Extended JSON loses. Keeping these would change the text the result viewer
 * shows. These cases pin today's behavior, so a fix changes them on purpose.
 */
describe('what the v1 serializer loses', () => {
  it('undefined becomes null, at the top level and inside a document or an array', () => {
    expect(mongoUtils.serializeResult(undefined)).toBeNull();
    expect(mongoUtils.serializeResult({ a: undefined, b: 'x' })).toEqual({ a: null, b: 'x' });
    expect(mongoUtils.serializeResult([undefined, 'x'])).toEqual([null, 'x']);
  });

  it('a whole-number Double reads the same as an Int32', () => {
    expect(mongoUtils.serializeResult({ d: new Double(2) })).toEqual({ d: 2 });
    expect(mongoUtils.serializeResult({ d: new Int32(2) })).toEqual({ d: 2 });
  });

  it('negative zero becomes zero', () => {
    expect(Object.is(mongoUtils.serializeResult({ d: -0 }).d, 0)).toBe(true);
  });
});
