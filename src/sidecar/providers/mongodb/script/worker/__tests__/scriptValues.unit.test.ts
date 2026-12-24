import { afterAll, describe, expect, it } from 'bun:test';
import vm from 'node:vm';
import {
  Binary,
  BSON,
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
} from '@sidecar/providers/mongodb/client/bson';
import {
  runScript,
  type ScriptWorkerLike
} from '@sidecar/providers/mongodb/script/worker/scriptHost';
import { endScriptWorkers } from '@sidecar/providers/mongodb/script/worker/scriptPool';
import { fromWire, toWire } from '@sidecar/providers/mongodb/script/worker/scriptValues';

/**
 * A document crosses between a script's worker and the sidecar as it is, whatever its keys. The
 * crossing marks BSON values and the script's own objects, and no key of a document may read as
 * such a mark: a document with a key the encoding uses keeps that key, its value and its siblings.
 * Each case builds documents from every key the encoding has used, at the top, nested and in an
 * array, beside a value of each BSON type, and crosses them as `postMessage` would.
 */

afterAll(async () => {
  await endScriptWorkers();
});

/** Every key the crossing has read as a mark, and the field names next to them. */
const MARKER_KEYS = [
  '__monghoulBson',
  '__monghoulOid',
  '__monghoulScriptObject',
  '__monghoulClass',
  'fields',
  '_bsontype',
  'v'
];

const OID_HEX = '64b7f0c2a1b2c3d4e5f60718';

/** Values a marker key may hold: ones the old reader took for a mark, and ones that broke it. */
const MARKER_VALUES: unknown[] = [
  OID_HEX,
  'not hex',
  JSON.stringify({ v: { $numberLong: '7' } }),
  '{"broken',
  'BulkWriteResult',
  'WriteError',
  'ObjectId',
  'Long',
  { nested: 1 },
  { $oid: OID_HEX },
  [1, 2],
  0,
  null
];

/** One value of each BSON type, and the plain types a document holds. */
const BSON_VALUES: Record<string, unknown> = {
  objectId: new ObjectId(OID_HEX),
  long: Long.fromString('9007199254740993'),
  int32: new Int32(5),
  double: new Double(1.5),
  decimal: Decimal128.fromString('1.10'),
  binary: new Binary(new Uint8Array([1, 2, 3]), 0),
  uuid: new UUID('0f8fad5b-d9cb-469f-a165-70867728950e'),
  timestamp: new Timestamp({ t: 1, i: 2 }),
  minKey: new MinKey(),
  maxKey: new MaxKey(),
  regex: new BSON.BSONRegExp('^a', 'i'),
  code: new Code('function () { return 1; }'),
  dbRef: new DBRef('orders', new ObjectId(OID_HEX)),
  symbol: new BSON.BSONSymbol('s'),
  date: new Date('2024-01-02T03:04:05.000Z'),
  jsRegex: /^b/m,
  string: 'text',
  number: 3,
  boolean: true,
  nil: null
};

/** Documents with `key` set to `value`, in each place a key can sit. */
function shapes(key: string, value: unknown): Array<[string, unknown]> {
  const siblings = { ...BSON_VALUES };
  return [
    ['alone', { [key]: value }],
    ['with siblings', { [key]: value, ...siblings }],
    ['nested', { outer: { [key]: value, ...siblings }, after: 1 }],
    ['in an array', { list: [{ [key]: value, ...siblings }, { [key]: value }] }],
    ['under itself', { [key]: { [key]: value, sibling: new ObjectId(OID_HEX) } }]
  ];
}

const CASES: Array<[string, unknown]> = [];
for (const key of MARKER_KEYS) {
  for (const value of MARKER_VALUES) {
    for (const [place, doc] of shapes(key, value)) {
      CASES.push([`${key} = ${JSON.stringify(value)}, ${place}`, doc]);
    }
  }
}
for (const [name, value] of Object.entries(BSON_VALUES)) {
  for (const key of MARKER_KEYS) {
    CASES.push([`${key} holding a ${name}`, { [key]: value, keep: 1 }]);
  }
}

/** The value as the other side reads it: `toWire`, the structured clone, `fromWire`. */
function crossed(value: unknown): unknown {
  return fromWire(structuredClone(toWire(value)));
}

/** A copy that a crossing cannot have touched, since `fromWire` decodes in place. */
function expected(value: unknown): unknown {
  return structuredCloneKeepingBson(value);
}

function structuredCloneKeepingBson(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (typeof (value as { _bsontype?: unknown })._bsontype === 'string') {
    if (Object.getPrototypeOf(value) !== Object.prototype) return value;
  }
  if (value instanceof Date || value instanceof RegExp) return value;
  if (Array.isArray(value)) return value.map(structuredCloneKeepingBson);
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, structuredCloneKeepingBson(item)])
  );
}

describe('a document with a key the crossing uses', () => {
  it(`crosses as itself, in ${CASES.length} shapes`, () => {
    const broken: string[] = [];
    for (const [label, doc] of CASES) {
      const want = expected(doc);
      try {
        const got = crossed(doc);
        if (!Bun.deepEquals(got, want, true)) broken.push(`${label}: ${Bun.inspect(got)}`);
      } catch (error) {
        broken.push(`${label}: threw ${(error as Error).message}`);
      }
    }
    expect(broken.slice(0, 10)).toEqual([]);
    expect(broken).toHaveLength(0);
  });

  it('keeps the class of each BSON value beside such a key', () => {
    const got = crossed({ __monghoulOid: OID_HEX, ...BSON_VALUES }) as Record<string, unknown>;
    for (const [name, value] of Object.entries(BSON_VALUES)) {
      const want = (value as { _bsontype?: string } | null)?._bsontype;
      if (want !== undefined) {
        expect([name, (got[name] as { _bsontype?: string })._bsontype]).toEqual([name, want]);
      }
    }
    expect(got['__monghoulOid']).toBe(OID_HEX);
  });
});

describe('the values that cross as marks', () => {
  it('a Map and a Set keep their class, and the BSON values inside them', () => {
    const id = new ObjectId(OID_HEX);
    const got = crossed({
      map: new Map<unknown, unknown>([
        ['id', id],
        ['n', Long.fromNumber(3)]
      ]),
      set: new Set([id, 'x'])
    }) as { map: Map<string, unknown>; set: Set<unknown> };
    expect(got.map).toBeInstanceOf(Map);
    expect((got.map.get('id') as { _bsontype?: string })._bsontype).toBe('ObjectId');
    expect((got.map.get('n') as { _bsontype?: string })._bsontype).toBe('Long');
    expect(got.set).toBeInstanceOf(Set);
    expect([...got.set].map((item) => (item as { _bsontype?: string })._bsontype ?? item)).toEqual([
      'ObjectId',
      'x'
    ]);
  });

  it('a cycle stays a cycle, through a plain object and through a Map', () => {
    const doc: Record<string, unknown> = { a: 1 };
    doc['self'] = doc;
    const map = new Map<string, unknown>();
    map.set('again', map);
    const got = crossed({ doc, map }) as {
      doc: Record<string, unknown>;
      map: Map<string, unknown>;
    };
    expect(got.doc['self']).toBe(got.doc);
    expect(got.map.get('again')).toBe(got.map);
  });

  it("a script's object comes back as an object of another realm, with its fields", () => {
    const made = vm.runInNewContext('({ a: 1, inner: { b: 2 } })') as Record<string, unknown>;
    const got = crossed(made) as Record<string, unknown>;
    expect(Object.getPrototypeOf(got)).not.toBe(Object.prototype);
    expect(JSON.parse(JSON.stringify(got))).toEqual({ a: 1, inner: { b: 2 } });
  });

  it('a mark of no known kind, or with data of the wrong kind, is refused', () => {
    for (const forged of [
      new Map([['eval', 'x']]),
      new Map([['oid', 7]]),
      new Map([['class', ['Function', {}]]]),
      new Map([
        ['oid', OID_HEX],
        ['bson', '{}']
      ])
    ]) {
      expect(() => fromWire(forged)).toThrow('in a form the app does not read');
    }
  });
});

/** A worker the test plays, so a value crosses the host's real handlers. */
function playedWorker() {
  const listeners = new Map<string, Array<(value: unknown) => void>>();
  const sent: Array<Record<string, unknown>> = [];
  const worker: ScriptWorkerLike = {
    postMessage: (message: unknown) => {
      sent.push(structuredClone(message) as Record<string, unknown>);
    },
    on: ((event: string, listener: (value: unknown) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return worker;
    }) as ScriptWorkerLike['on'],
    terminate: async () => 0
  };
  const send = (message: unknown) => {
    for (const listener of listeners.get('message') ?? []) listener(structuredClone(message));
  };
  return { worker, send, sent };
}

describe('both ways across the host', () => {
  const sample: Array<[string, unknown]> = [
    ['an ObjectId mark with a sibling', { __monghoulOid: OID_HEX, name: 'kept' }],
    ['a BSON mark nested', { a: { __monghoulBson: '{"v":{"$numberLong":"7"}}', b: 2 } }],
    ['a script-object mark', { __monghoulScriptObject: { x: 1 }, y: 2 }],
    ['a class mark', { __monghoulClass: 'BulkWriteResult', fields: { insertedCount: 9 } }],
    ['a _bsontype key', { _bsontype: 'ObjectId', id: 'x' }],
    ['marks in an array', { list: [{ __monghoulOid: 'zz' }, { __monghoulClass: 'WriteError' }] }]
  ];

  it('a write argument from the script reaches the driver as the script wrote it', async () => {
    const received: unknown[] = [];
    const db = {
      databaseName: 'shop',
      collection: () => ({
        insertOne: async (doc: unknown) => {
          received.push(doc);
          return { acknowledged: true };
        }
      })
    };
    const played = playedWorker();
    const run = runScript({
      db,
      database: 'shop',
      onLog: () => {},
      data: { code: '1', database: 'shop', origin: 'user', timeoutMs: 1000 },
      worker: async () => played.worker
    });
    run.ended.catch(() => {});
    await Bun.sleep(5);
    sample.forEach(([, doc], index) => {
      played.send({
        t: 'call',
        seq: index + 1,
        target: { kind: 'collection', db: 'shop', collection: 'c' },
        method: 'insertOne',
        args: [toWire(doc)]
      });
    });
    await Bun.sleep(20);
    run.terminate();
    expect(received).toEqual(sample.map(([, doc]) => expected(doc)));
  });

  it('a document the driver answered reaches the script as the server sent it', async () => {
    let next = 0;
    const db = {
      databaseName: 'shop',
      collection: () => ({ findOne: async () => sample[next++]?.[1] })
    };
    const played = playedWorker();
    const run = runScript({
      db,
      database: 'shop',
      onLog: () => {},
      data: { code: '1', database: 'shop', origin: 'user', timeoutMs: 1000 },
      worker: async () => played.worker
    });
    run.ended.catch(() => {});
    await Bun.sleep(5);
    const want = sample.map(([, doc]) => expected(doc));
    for (let seq = 1; seq <= sample.length; seq++) {
      played.send({
        t: 'call',
        seq,
        target: { kind: 'collection', db: 'shop', collection: 'c' },
        method: 'findOne',
        args: []
      });
      await Bun.sleep(2);
    }
    await Bun.sleep(20);
    run.terminate();
    const replies = played.sent.filter((message) => message['t'] === 'reply');
    expect(replies.map((reply) => (reply['ok'] ? fromWire(reply['value']) : reply))).toEqual(want);
  });
});
