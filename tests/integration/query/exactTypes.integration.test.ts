import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { QueryTab } from '@shared/types';
import { TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { Double, Int32, Long, MongoClient } from 'mongodb';

/**
 * Exact result types through a real run: a returned cursor keeps its Int32, Double and Long for the
 * marks, the stored value stays what v1 stores, and a script's own reads see promoted numbers as
 * before.
 */

const URI = `mongodb://localhost:${TEST_PORTS.MONGODB_PLAIN}`;
const DB = 'monghoul_exact_types_test';
const COLLECTION = 'numbers';

let mongo: MongoClient;
let app: TestApp;
let connectionId: string;

beforeAll(async () => {
  await waitForMongo(TEST_PORTS.MONGODB_PLAIN);
  mongo = new MongoClient(URI);
  await mongo.connect();
  const collection = mongo.db(DB).collection(COLLECTION);
  await collection.deleteMany({});
  await collection.insertOne({
    _id: 1,
    d: new Double(2),
    i: new Int32(2),
    f: new Double(1.5),
    z: new Double(-0),
    l: Long.fromNumber(5),
    big: Long.fromString('9223372036854775807')
  } as never);
  // A field named __proto__ is a legal field.
  await mongo
    .db(DB)
    .collection('proto')
    .insertOne(JSON.parse('{"_id": 2, "a": 1, "__proto__": {"x": 1}}'));
  // More marks than the bound: 2,001 documents of five whole-number Doubles.
  const many = Array.from({ length: 2001 }, (_, n) => ({
    _id: n,
    a: new Double(1),
    b: new Double(2),
    c: new Double(3),
    d: new Double(4),
    e: new Double(5)
  }));
  await mongo
    .db(DB)
    .collection('many')
    .insertMany(many as never[]);
});

afterAll(async () => {
  await mongo.db(DB).dropDatabase();
  await mongo.close();
});

beforeEach(async () => {
  app = await createTestApp(`exact-types-${Math.random().toString(36).slice(2, 8)}`);
  const { profile } = await app.runtime.profileService.create({ name: 'Exact', uri: URI });
  connectionId = profile.id;
});
afterEach(() => app.cleanup());

async function run(code: string, id = 'op', resultLimit?: number) {
  const tab = await app.caller.tab.addQuery({
    connectionId,
    dbName: DB,
    code,
    title: 'exact',
    panelId: app.defaultPanelId
  } as never);
  await app.caller.tab.execute({
    id: tab.id,
    operationId: `${id}-${tab.id}`,
    ...(resultLimit === undefined ? {} : { resultLimit })
  });
  return ((await app.caller.tab.get({ id: tab.id })) as QueryTab).result;
}

describe('a returned cursor keeps its exact types', () => {
  it('stores the v1 value and marks the whole-number Double, -0 and the small Long', async () => {
    const result = await run(`db.collection('${COLLECTION}').find({})`);

    expect(result?.value).toEqual([
      {
        _id: 1,
        d: 2,
        i: 2,
        f: 1.5,
        // Stored as JSON, -0 reads back as 0: the loss the mark below keeps.
        z: 0,
        l: 5,
        big: { $numberLong: '9223372036854775807' }
      }
    ] as never);
    expect(result?.exactTypes).toEqual([
      { path: [0, 'd'], type: 'double' },
      { path: [0, 'z'], type: 'negZero' },
      { path: [0, 'l'], type: 'long', value: '5' }
    ]);
  });

  it('an aggregation cursor too', async () => {
    const result = await run(`db.collection('${COLLECTION}').aggregate([{ $project: { d: 1 } }])`);
    expect(result?.exactTypes).toEqual([{ path: [0, 'd'], type: 'double' }]);
  });
});

describe('returned cursors, __proto__ and the mark bound', () => {
  it('a returned cursor with its own limit is read raw too', async () => {
    const result = await run(`db.collection('${COLLECTION}').find({}).limit(1)`);
    expect(result?.exactTypes?.map((mark) => mark.type)).toEqual(['double', 'negZero', 'long']);
  });

  it('a cursor with its own promotion options returns what v1 returned', async () => {
    const bigint = await run(
      `db.collection('${COLLECTION}').find({}, { useBigInt64: true, batchSize: 5 })`
    );
    expect(bigint?.error).toBeUndefined();
    // Not read raw: only -0, which a promoted number shows as 0, is marked.
    expect(bigint?.exactTypes).toEqual([{ path: [0, 'z'], type: 'negZero' }]);
    const longs = await run(
      `db.collection('${COLLECTION}').aggregate([], { promoteLongs: false })`
    );
    expect((longs?.value as Record<string, unknown>[] | undefined)?.[0]?.['l']).toEqual({
      $numberLong: '5'
    });
    expect(longs?.exactTypes).toEqual([{ path: [0, 'z'], type: 'negZero' }]);
  });

  it('keeps a field named __proto__', async () => {
    const result = await run(`db.collection('proto').find({})`);
    expect(JSON.stringify(result?.value)).toBe('[{"_id":2,"a":1,"__proto__":{"x":1}}]');
  });

  it('a Long inside an object the script built keeps v1 text, and its digits in a mark', async () => {
    const result = await run(
      `const docs = await db.collection('${COLLECTION}').find({}).toArray(); return { docs };`
    );
    const doc = (result?.value as { docs: Record<string, unknown>[] } | undefined)?.docs[0] ?? {};
    expect(doc['big']).toBe(9223372036854776000);
    expect(result?.exactTypes).toContainEqual({
      path: ['docs', 0, 'big'],
      type: 'long',
      value: '9223372036854775807'
    });
  });

  it('past the bound the marks are dropped and the result says so', async () => {
    const result = await run(`db.collection('many').find({})`, 'many', 3000);
    expect((result?.value as unknown[] | undefined)?.length).toBe(2001);
    expect(result?.exactTypes).toBeUndefined();
    expect(result?.exactTypesTruncated).toBe(true);
  });
});

describe("the script's own reads stay promoted", () => {
  it('findOne, toArray, next and a mapped cursor see plain numbers', async () => {
    const result = await run(
      `const one = await db.collection('${COLLECTION}').findOne({});
       const all = await db.collection('${COLLECTION}').find({}).toArray();
       const cursor = db.collection('${COLLECTION}').find({});
       const next = await cursor.next();
       await cursor.close();
       const mapped = await db.collection('${COLLECTION}').find({}).map((doc) => typeof doc.d).toArray();
       return [typeof one.d, typeof all[0].d, typeof next.d, mapped[0], one.d === 2];`
    );
    expect(result?.value).toEqual(['number', 'number', 'number', 'number', true] as never);
  });

  it('a returned toArray is promoted, so only -0 is marked', async () => {
    const result = await run(`await db.collection('${COLLECTION}').find({}).toArray()`);
    expect(result?.exactTypes).toEqual([{ path: [0, 'z'], type: 'negZero' }]);
  });

  it('a returned mapped cursor is read promoted', async () => {
    const result = await run(
      `db.collection('${COLLECTION}').find({}).map((doc) => ({ d: doc.d }))`
    );
    expect(result?.value).toEqual([{ d: 2 }] as never);
    expect(result?.exactTypes).toBeUndefined();
  });
});

describe('storage', () => {
  it('with result storage off, the marks come back from the session overlay', async () => {
    const read = await app.runtime.connectionService.getById(connectionId);
    if (!read) throw new Error('the profile did not read back');
    await app.runtime.profileService.edit({ ...read, storeResultDocs: 'off' } as never);

    const result = await run(`db.collection('${COLLECTION}').find({})`, 'off');

    expect(result?.exactTypes?.map((mark) => mark.type)).toEqual(['double', 'negZero', 'long']);
    // On disk, the row holds the run but neither the documents nor the marks.
    const rows = app.sqlite.query('SELECT result FROM tab_results').all() as { result: string }[];
    expect(rows.some(({ result }) => result.includes('executedAt'))).toBe(true);
    for (const { result } of rows) expect(result).not.toContain('exactTypes');
  });
});
