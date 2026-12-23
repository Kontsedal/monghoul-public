import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  type MongoKernelInput,
  runMongoKernel
} from '@sidecar/providers/mongodb/script/mongoKernel';
import { stopWarmScriptWorker } from '@sidecar/providers/mongodb/script/worker/scriptHost';
import {
  Binary,
  Code,
  DBRef,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  MongoClient,
  ObjectId,
  Timestamp,
  UUID
} from 'mongodb';

/**
 * In a script, a value the driver returned is an instance of the shell constructor of its type,
 * as in the MongoDB shell, and of no other. 2.3.0 answered false for every shell constructor,
 * because each is a function that wraps the BSON class. Against the MongoDB fixture.
 */

const URI = process.env['MONGODB_PLAIN'] ?? 'mongodb://localhost:27025';
const DB = 'monghoul_script_instanceof';
let client: MongoClient;

beforeAll(async () => {
  client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  await client.db(DB).dropDatabase();
  await client
    .db(DB)
    .collection('values')
    .insertOne({
      _id: new ObjectId(),
      dec: Decimal128.fromString('1.5'),
      long: Long.fromString('9007199254740993'),
      int: new Int32(5),
      dbl: new Double(1.5),
      bin: new Binary(Buffer.from('ab'), 0),
      uuid: new UUID(),
      ts: new Timestamp({ t: 1, i: 2 }),
      min: new MinKey(),
      max: new MaxKey(),
      code: new Code('x'),
      ref: new DBRef('c', new ObjectId())
    } as never);
  // The Node.js driver refuses to write a `_bsontype` key, so the server sets it.
  await client
    .db(DB)
    .collection<{ _id: string; inner: { x: number } }>('tagged')
    .insertOne({ _id: 'tagged', inner: { x: 1 } });
  await client
    .db(DB)
    .collection<{ _id: string }>('tagged')
    .updateOne({ _id: 'tagged' }, [
      { $set: { inner: { $setField: { field: '_bsontype', input: '$inner', value: 'Long' } } } },
      { $replaceWith: { $setField: { field: '_bsontype', input: '$$ROOT', value: 'ObjectId' } } }
    ]);
});

afterAll(async () => {
  await stopWarmScriptWorker();
  await client.db(DB).dropDatabase();
  await client.close();
});

async function answerOf(text: string): Promise<unknown> {
  const input: MongoKernelInput = {
    client,
    database: DB,
    text,
    signal: new AbortController().signal,
    timeoutMs: 20_000,
    deadlineAt: Date.now() + 20_000,
    policy: {
      sandboxOrigin: 'user',
      connectionName: 'instanceof',
      writeProtection: undefined,
      bypassWriteProtection: false
    },
    resultLimit: 100,
    autoExplain: false
  };
  const outcome = await runMongoKernel(input);
  if (outcome.status !== 'success') throw new Error(outcome.message);
  return outcome.value;
}

/** Each field of the stored document and the shell constructors that name its type. */
const CASES: Array<[string, string[]]> = [
  ['_id', ['ObjectId']],
  ['dec', ['NumberDecimal', 'Decimal128']],
  ['long', ['NumberLong', 'Long']],
  ['int', ['NumberInt', 'Int32']],
  ['dbl', ['Double']],
  ['bin', ['BinData']],
  ['uuid', ['UUID', 'BinData']],
  ['ts', ['Timestamp']],
  ['min', ['MinKey']],
  ['max', ['MaxKey']],
  ['code', ['Code']],
  ['ref', ['DBRef']]
];
const SHELL = [...new Set(CASES.flatMap(([, names]) => names))];

describe('instanceof a shell constructor in a script', () => {
  it('is true for the constructor of a driver value type, and false for every other', async () => {
    const answer = (await answerOf(`
      const d = await db.values.find({}, { promoteLongs: false, promoteValues: false }).next();
      const shell = { ${SHELL.join(', ')} };
      return Object.fromEntries(${JSON.stringify(CASES.map(([field]) => field))}.map((field) => [
        field,
        Object.keys(shell).filter((name) => d[field] instanceof shell[name])
      ]));`)) as Record<string, string[]>;
    expect(answer).toEqual(
      Object.fromEntries(CASES.map(([field, names]) => [field, [...names].sort(bySHELL)]))
    );
  });

  it('is true for a value the shell constructor made', async () => {
    expect(
      await answerOf(
        '[ObjectId() instanceof ObjectId, NumberLong(5) instanceof Long, UUID() instanceof UUID, NumberDecimal("1") instanceof Decimal128]'
      )
    ).toEqual([true, true, true, true]);
  });
});

describe('instanceof a shell constructor and a document with a _bsontype field', () => {
  it('is false for a stored document and for one the script built', async () => {
    expect(
      await answerOf(`
        const d = await db.tagged.findOne({ _id: 'tagged' });
        const built = { _bsontype: 'Binary', sub_type: 4 };
        return [
          d._bsontype,
          d instanceof ObjectId,
          d.inner instanceof Long,
          d.inner instanceof NumberLong,
          built instanceof BinData,
          built instanceof UUID
        ];`)
    ).toEqual(['ObjectId', false, false, false, false, false]);
  });
});

function bySHELL(a: string, b: string): number {
  return SHELL.indexOf(a) - SHELL.indexOf(b);
}
