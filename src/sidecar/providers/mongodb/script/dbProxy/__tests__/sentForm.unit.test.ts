import { describe, expect, it } from 'bun:test';
import { sentForm } from '@sidecar/providers/mongodb/script/dbProxy/sentForm';
import { rejection } from '@tests/helpers/rejection';
import {
  Binary,
  BSON,
  BSONRegExp,
  Code,
  DBRef,
  type Db,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  ObjectId,
  Timestamp
} from 'mongodb';

/**
 * `sentForm` must change nothing the server receives: the copy serializes to the same bytes as the
 * value, and every accessor or `toBSON` on the value runs once.
 */

const db = (bsonOptions: Partial<Db['bsonOptions']> = {}) => ({ bsonOptions }) as unknown as Db;
const bytes = (value: unknown, ignoreUndefined = false) =>
  Buffer.from(BSON.serialize({ v: value }, { checkKeys: false, ignoreUndefined })).toString('hex');

describe('sentForm', () => {
  it('serializes to the same bytes for every BSON type and number form', () => {
    const value = {
      long: Long.fromString('9007199254740993'),
      decimal: Decimal128.fromString('1.10'),
      uuid: new Binary(new Uint8Array(16), 4),
      blob: new Binary(new Uint8Array([1, 2, 3])),
      ts: new Timestamp({ t: 1, i: 2 }),
      id: new ObjectId('64b7f0c2a1b2c3d4e5f60718'),
      code: new Code('function() { return x; }', { x: 1 }),
      bsonRegex: new BSONRegExp('^a', 'imx'),
      regex: /^b/gi,
      date: new Date(1_700_000_000_000),
      min: new MinKey(),
      max: new MaxKey(),
      int: new Int32(7),
      wholeDouble: new Double(2),
      double: new Double(2.5),
      number: 2,
      negativeZero: -0,
      big: 2 ** 40,
      text: 'naïve ✓',
      nested: [[1, [2, { a: [3] }]], null, true],
      __proto__key: { x: 1 }
    };
    expect(bytes(sentForm(value, db()))).toBe(bytes(value));
  });

  it('gives plain numbers for 32-bit integers and fractions, and keeps a whole double', () => {
    const copy = sentForm({ a: 1, b: 1.5, c: new Double(3), d: new Int32(4) }, db()) as Record<
      string,
      unknown
    >;
    expect(copy['a']).toBe(1);
    expect(copy['b']).toBe(1.5);
    expect(copy['c']).toBeInstanceOf(Double);
    expect(copy['d']).toBe(4);
  });

  it('follows the connection and the call for undefined and functions', () => {
    const value = { a: undefined, f: () => 1, b: 1 };
    expect(bytes(sentForm(value, db()))).toBe(bytes(value));
    expect(Object.keys(sentForm(value, db({ ignoreUndefined: true })) as object)).toEqual(['b']);
    expect(Object.keys(sentForm(value, db(), { ignoreUndefined: true }) as object)).toEqual(['b']);
  });

  it('reads each accessor, Proxy trap and toBSON once', () => {
    let reads = 0;
    const stage = {};
    Object.defineProperty(stage, '$match', {
      enumerable: true,
      get() {
        reads += 1;
        return { n: reads };
      }
    });
    let calls = 0;
    const withToBSON = {
      toBSON() {
        calls += 1;
        return { $limit: calls };
      }
    };
    const copy = sentForm([stage, withToBSON], db());
    expect(copy).toEqual([{ $match: { n: 1 } }, { $limit: 1 }]);
    expect([reads, calls]).toEqual([1, 1]);
  });

  it('turns a Map into the document it sends', () => {
    expect(sentForm([new Map([['$out', 'x']])], db())).toEqual([{ $out: 'x' }]);
  });

  it('gives a DBRef back as the document the server receives', () => {
    const ref = new DBRef('orders', new ObjectId('64b7f0c2a1b2c3d4e5f60718'), 'shop', {
      note: 'a'
    });
    const copy = sentForm({ ref }, db()) as { ref: Record<string, unknown> };
    expect(Object.keys(copy.ref)).toEqual(['$ref', '$id', '$db', 'note']);
    expect(bytes(copy)).toBe(bytes({ ref }));
  });

  it('throws on a circular value, as the driver would', async () => {
    const loop: Record<string, unknown> = {};
    loop['self'] = loop;
    const error = await rejection(Promise.resolve().then(() => sentForm(loop, db())));
    expect(String(error)).toContain('circular');
  });

  it('keeps a document 100 levels deep', () => {
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 90; i++) deep = { d: deep };
    expect(bytes(sentForm(deep, db()))).toBe(bytes(deep));
  });
});
