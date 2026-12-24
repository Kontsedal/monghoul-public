import { describe, expect, it } from 'bun:test';
import { runInNewContext } from 'node:vm';
import {
  collectExactTypes,
  MAX_EXACT_TYPES,
  readCursorRaw,
  serializeResultExact
} from '@sidecar/platform/exactTypes';
import { mongoUtils } from '@sidecar/providers/mongodb/client/mongoSerialization';
import { BSONSymbol, Code, DBRef, Double, Int32, Long, ObjectId } from 'bson';
import { MongoClient } from 'mongodb';

/**
 * The exact types a result's relaxed value loses. The value stays what v1 stores; the marks name
 * what its text loses.
 */

const DEFAULTS = {
  fieldsAsRaw: {},
  useBigInt64: false,
  promoteValues: true,
  promoteBuffers: false,
  promoteLongs: true,
  bsonRegExp: false,
  raw: false
};

describe('serializeResultExact: the value', () => {
  it('serializes a result the kernel did not read raw exactly as v1', () => {
    const scriptValues = [
      Long.fromNumber(5),
      [Long.fromNumber(5)],
      { l: Long.fromNumber(5) },
      [{ l: Long.fromNumber(5), s: new BSONSymbol('s') }],
      new BSONSymbol('s'),
      { n: 1 }
    ];
    for (const value of scriptValues) {
      expect(JSON.stringify(serializeResultExact(value).value)).toBe(
        JSON.stringify(mongoUtils.serializeResult(value))
      );
    }
  });

  it('promotes raw documents the way the driver does', () => {
    const raw = [
      {
        d: new Double(2),
        i: new Int32(2),
        z: new Double(-0),
        small: Long.fromNumber(5),
        atBound: Long.fromString('9007199254740992'),
        pastBound: Long.fromString('9007199254740993'),
        sym: new BSONSymbol('s'),
        ref: new DBRef('c', new ObjectId('64b7f0c2a1b2c3d4e5f60718'), undefined, {
          extra: new BSONSymbol('q')
        }),
        code: new Code('f()', { s: new BSONSymbol('q') })
      }
    ];
    const { value } = serializeResultExact(raw, true);
    const doc = (value as Record<string, unknown>[])[0]!;
    expect(doc['d']).toBe(2);
    expect(doc['i']).toBe(2);
    expect(doc['small']).toBe(5);
    expect(doc['atBound']).toBe(9007199254740992);
    expect(doc['pastBound']).toEqual({ $numberLong: '9007199254740993' });
    expect(doc['sym']).toBe('s');
    expect(JSON.stringify(doc['ref'])).toContain('"extra":"q"');
    expect(JSON.stringify(doc['code'])).toContain('"s":"q"');
  });

  it('keeps a field named __proto__', () => {
    const raw = [JSON.parse('{"_id":2,"a":1,"__proto__":{"x":1}}')];
    const { value } = serializeResultExact(raw, true);
    expect(JSON.stringify(value)).toBe('[{"_id":2,"a":1,"__proto__":{"x":1}}]');
  });

  it('leaves the marks out when there are none, and flags a dropped list', () => {
    expect(serializeResultExact([{ a: 1 }])).toEqual({ value: [{ a: 1 }] });
    const many = Array.from({ length: MAX_EXACT_TYPES + 1 }, () => new Double(1));
    const truncated = serializeResultExact(many, true);
    expect(truncated.exactTypes).toBeUndefined();
    expect(truncated.exactTypesTruncated).toBe(true);
  });
});

describe('collectExactTypes', () => {
  it('marks each type the text loses, at its path', () => {
    const marks = collectExactTypes(
      [
        {
          d: new Double(2),
          z: new Double(-0),
          n: -0,
          l: Long.fromNumber(5),
          u: undefined,
          lit: { $oid: 'abc' },
          nested: { list: [new Double(3)] }
        }
      ],
      true
    );
    expect(marks).toEqual([
      { path: [0, 'd'], type: 'double' },
      { path: [0, 'z'], type: 'negZero' },
      { path: [0, 'n'], type: 'negZero' },
      { path: [0, 'l'], type: 'long', value: '5' },
      { path: [0, 'u'], type: 'undefined' },
      { path: [0, 'lit'], type: 'literalKey' },
      { path: [0, 'nested', 'list', 0], type: 'double' }
    ]);
  });

  it('marks nothing the text keeps', () => {
    expect(
      collectExactTypes(
        {
          i: new Int32(2),
          f: new Double(1.5),
          big: Long.fromString('9223372036854775807'),
          s: 'x',
          two: { $a: 1, b: 2 },
          n: 0
        },
        true
      )
    ).toEqual([]);
    // A small Long in a result the kernel did not read raw keeps its {$numberLong} text.
    expect(collectExactTypes({ l: Long.fromNumber(5) })).toEqual([]);
  });

  it('marks a Long inside an object the script built, which v1 rounds', () => {
    const built = runInNewContext('({ docs: [{ big: big }] })', {
      big: Long.fromString('9223372036854775807')
    });
    expect(collectExactTypes(built)).toEqual([
      { path: ['docs', 0, 'big'], type: 'long', value: '9223372036854775807' }
    ]);
  });

  it("walks an object the script built in the sandbox's realm", () => {
    const built = runInNewContext('({ n: -0, u: undefined, lit: { $oid: "x" } })');
    expect(collectExactTypes([built])).toEqual([
      { path: [0, 'n'], type: 'negZero' },
      { path: [0, 'u'], type: 'undefined' },
      { path: [0, 'lit'], type: 'literalKey' }
    ]);
  });

  it('trusts no user field named _bsontype', () => {
    expect(() => collectExactTypes([{ f: { _bsontype: 'Long' } }], true)).not.toThrow();
    expect(collectExactTypes([{ f: { _bsontype: 'Double', value: 2 } }], true)).toEqual([]);
  });

  it('marks nothing for a result that is undefined itself', () => {
    expect(collectExactTypes(undefined)).toEqual([]);
  });

  it('drops the list past the bound', () => {
    const many = Array.from({ length: MAX_EXACT_TYPES + 1 }, () => new Double(1));
    expect(collectExactTypes(many)).toBeUndefined();
    expect(collectExactTypes(many.slice(1))).toHaveLength(MAX_EXACT_TYPES);
  });
});

describe('readCursorRaw', () => {
  it('turns the promotion off on a driver cursor nothing has read (the driver pin)', async () => {
    // No connection is made: a cursor is built lazily and closed unread.
    const client = new MongoClient('mongodb://127.0.0.1:1', { serverSelectionTimeoutMS: 1 });
    const collection = client.db('a').collection('b');
    const cursor = collection.find({});
    const fields = cursor as unknown as {
      initialized: boolean;
      deserializationOptions: Record<string, unknown>;
    };
    expect(fields.initialized).toBe(false);
    expect(fields.deserializationOptions).toMatchObject(DEFAULTS);

    expect(readCursorRaw(cursor)).toBe(true);
    expect(fields.deserializationOptions['promoteValues']).toBe(false);

    expect(readCursorRaw(collection.find({}).map((doc) => doc))).toBe(false);
    // A script that asked for its own promotion keeps it.
    expect(readCursorRaw(collection.find({}, { useBigInt64: true }))).toBe(false);
    expect(readCursorRaw(collection.aggregate([], { promoteLongs: false }))).toBe(false);
    await client.close();
  });

  it('leaves a cursor that was read, a mapped one, one with its own options, and anything else', () => {
    const fresh = () => ({ ...DEFAULTS });
    expect(readCursorRaw({ initialized: true, deserializationOptions: fresh() })).toBe(false);
    expect(
      readCursorRaw({ initialized: false, transform: () => {}, deserializationOptions: fresh() })
    ).toBe(false);
    expect(readCursorRaw({ deserializationOptions: fresh() })).toBe(false);
    for (const [key, value] of [
      ['promoteBuffers', true],
      ['bsonRegExp', true],
      ['raw', true],
      ['fieldsAsRaw', { a: true }]
    ] as const) {
      const options = { ...fresh(), [key]: value };
      expect(readCursorRaw({ initialized: false, deserializationOptions: options })).toBe(false);
    }
    expect(readCursorRaw({ initialized: false })).toBe(false);
    expect(readCursorRaw(null)).toBe(false);
    expect(readCursorRaw({ initialized: false, deserializationOptions: fresh() })).toBe(true);
  });
});
