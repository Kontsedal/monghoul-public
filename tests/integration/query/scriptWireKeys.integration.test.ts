import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  type MongoKernelInput,
  runMongoKernel
} from '@sidecar/providers/mongodb/script/mongoKernel';
import { endScriptWorkers } from '@sidecar/providers/mongodb/script/worker/scriptPool';
import { BSON, Long, MongoClient, ObjectId } from 'mongodb';

/**
 * A document whose keys are the ones the worker's crossing has used crosses as itself, against a
 * real MongoDB: read by a script, written by a script, and read and written back. The keys are
 * plain field names; nothing in a document may read as the crossing's own marks.
 */

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_it_wire_keys';
const OID_HEX = '64b7f0c2a1b2c3d4e5f60718';

let client: MongoClient;

function input(text: string): MongoKernelInput {
  return {
    client,
    database: DB,
    text,
    signal: new AbortController().signal,
    timeoutMs: 10_000,
    deadlineAt: Date.now() + 10_000,
    resultLimit: 50,
    autoExplain: false,
    policy: {
      sandboxOrigin: 'user',
      connectionName: 'Local',
      writeProtection: undefined,
      bypassWriteProtection: false
    }
  };
}

/** Documents whose keys the old crossing took for its marks, each with a sibling field. */
const DOCS = [
  { _id: 1, __monghoulOid: OID_HEX, name: 'an ObjectId mark' },
  { _id: 2, nested: { __monghoulBson: '{"v":{"$numberLong":"7"}}', keep: 'a BSON mark' } },
  { _id: 3, __monghoulScriptObject: { x: 1 }, keep: 'a script-object mark' },
  { _id: 4, __monghoulClass: 'BulkWriteResult', fields: { insertedCount: 9 }, keep: 'a class' },
  { _id: 5, list: [{ __monghoulOid: 'zz', n: Long.fromNumber(5) }], keep: 'in an array' },
  { _id: 6, __monghoulOid: new ObjectId(OID_HEX), keep: 'an ObjectId under the key' }
];

beforeAll(async () => {
  client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  await client.connect();
  await client.db(DB).dropDatabase();
  await client
    .db(DB)
    .collection('source')
    .insertMany(DOCS as never[]);
  // The Node.js driver refuses to write a `_bsontype` key; the server sets one.
  await client
    .db(DB)
    .collection<{ _id: number }>('source')
    .updateOne({ _id: 6 }, [
      {
        $replaceWith: { $setField: { field: '_bsontype', input: '$$ROOT', value: 'ObjectId' } }
      }
    ]);
});

afterAll(async () => {
  await endScriptWorkers();
  await client.db(DB).dropDatabase();
  await client.close();
});

const stored = async (collection: string): Promise<Record<string, unknown>[]> =>
  client.db(DB).collection(collection).find().sort({ _id: 1 }).toArray();

describe('a document with a key the crossing uses, on a real server', () => {
  it('reaches a script whole through findOne, which crosses as values', async () => {
    const source = await stored('source');
    for (const doc of source) {
      const outcome = await runMongoKernel(
        input(
          `const d = await db.source.findOne({ _id: ${doc['_id']} }); return { keys: Object.keys(d), same: '_bsontype' in d ? null : d }`
        )
      );
      if (outcome.status !== 'success') throw new Error(`${doc['_id']}: ${outcome.message}`);
      const value = outcome.value as { keys: string[]; same: unknown };
      expect(value.keys).toEqual(Object.keys(doc));
      if (doc['_bsontype'] === undefined) {
        expect(value.same).toEqual(BSON.EJSON.serialize(doc, { relaxed: true }));
      }
    }
  });

  it('is copied by a script, read with findOne and with find, exactly as stored', async () => {
    // The `_bsontype` document is left out: the driver refuses to write that key from any realm.
    const outcome = await runMongoKernel(
      input(`
        for (const d of await db.source.find({ _id: { $lt: 6 } }).toArray()) await db.viaFind.insertOne(d);
        for (let id = 1; id <= 5; id++) await db.viaFindOne.insertOne(await db.source.findOne({ _id: id }));
        return 'copied';
      `)
    );
    expect(outcome).toMatchObject({ status: 'success', value: 'copied' });
    const source = (await stored('source')).slice(0, 5);
    expect(await stored('viaFind')).toEqual(source);
    expect(await stored('viaFindOne')).toEqual(source);
  });

  it('is written by a script as the script wrote it', async () => {
    const outcome = await runMongoKernel(
      input(`
        await db.written.insertOne({ _id: 1, __monghoulOid: '${OID_HEX}', name: 'kept' });
        await db.written.insertOne({ _id: 2, a: { __monghoulClass: 'WriteError', fields: {} } });
        await db.written.insertOne({ _id: 3, __monghoulBson: 'not json', b: [{ __monghoulScriptObject: 1 }] });
        return 'written';
      `)
    );
    expect(outcome).toMatchObject({ status: 'success', value: 'written' });
    expect(await stored('written')).toEqual([
      { _id: 1, __monghoulOid: OID_HEX, name: 'kept' },
      { _id: 2, a: { __monghoulClass: 'WriteError', fields: {} } },
      { _id: 3, __monghoulBson: 'not json', b: [{ __monghoulScriptObject: 1 }] }
    ]);
  });
});
