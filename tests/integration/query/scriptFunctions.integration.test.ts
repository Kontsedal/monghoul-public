import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  type MongoKernelInput,
  runMongoKernel
} from '@sidecar/providers/mongodb/script/mongoKernel';
import { stopWarmScriptWorker } from '@sidecar/providers/mongodb/script/worker/scriptHost';
import { MongoClient } from 'mongodb';

/**
 * A script may pass a JavaScript function where the server runs JavaScript: `$where`, the body of
 * `$function`, the parts of `$accumulator`, and the functions of a `mapReduce` command. The driver
 * leaves a function out of a document, so the script sends its source instead, or the run fails
 * with a clear error. Against the MongoDB fixture.
 */

const URI = process.env['MONGODB_PLAIN'] ?? 'mongodb://localhost:27025';
const DB = 'monghoul_script_functions';
let client: MongoClient;

beforeAll(async () => {
  client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  await client.db(DB).dropDatabase();
  await client
    .db(DB)
    .collection<{ _id: number; n: number; tag: string }>('items')
    .insertMany(
      Array.from({ length: 6 }, (_, i) => ({ _id: i, n: i, tag: i % 2 ? 'odd' : 'even' }))
    );
});

afterAll(async () => {
  await stopWarmScriptWorker();
  await client.db(DB).dropDatabase();
  await client.close();
});

async function run(text: string) {
  const input: MongoKernelInput = {
    client,
    database: DB,
    text,
    signal: new AbortController().signal,
    timeoutMs: 20_000,
    deadlineAt: Date.now() + 20_000,
    policy: {
      sandboxOrigin: 'user',
      connectionName: 'functions',
      writeProtection: undefined,
      bypassWriteProtection: false
    },
    resultLimit: 100,
    autoExplain: false
  };
  const outcome = await runMongoKernel(input);
  return outcome.status === 'success'
    ? { status: outcome.status, value: outcome.value }
    : { status: outcome.status, message: outcome.message };
}

describe('a function where the server runs JavaScript', () => {
  it('$where with a function matches what the function says, not every document', async () => {
    const answer = await run(
      'return (await db.items.find({ $where: function () { return this.n > 3 } }).toArray()).map((d) => d.n)'
    );
    expect(answer).toEqual({ status: 'success', value: [4, 5] });
  });

  it('$where with a function deletes only the matching documents', async () => {
    await client.db(DB).collection('scratch').deleteMany({});
    await client
      .db(DB)
      .collection<{ n: number }>('scratch')
      .insertMany([{ n: 1 }, { n: 2 }, { n: 3 }]);
    const answer = await run(
      'return (await db.scratch.deleteMany({ $where: function () { return this.n > 1 } })).deletedCount'
    );
    expect(answer).toEqual({ status: 'success', value: 2 });
    const left = await client
      .db(DB)
      .collection('scratch')
      .find({}, { projection: { _id: 0 } })
      .toArray();
    expect(left.map((d) => d['n'])).toEqual([1]);
  });

  it('$function runs the body it was given', async () => {
    const answer = await run(
      'return (await db.items.aggregate([{ $match: { n: { $lt: 3 } } }, { $project: { _id: 0, twice: { $function: { body: function (n) { return n * 2 }, args: ["$n"], lang: "js" } } } }]).toArray()).map((d) => d.twice)'
    );
    expect(answer).toEqual({ status: 'success', value: [0, 2, 4] });
  });

  it('$accumulator runs each of its parts', async () => {
    const answer = await run(`return await db.items.aggregate([
      { $group: { _id: '$tag', total: { $accumulator: {
        init: function () { return 0 },
        accumulate: function (state, n) { return state + n },
        accumulateArgs: ['$n'],
        merge: function (a, b) { return a + b },
        finalize: function (state) { return state * 10 },
        lang: 'js'
      } } } },
      { $sort: { _id: 1 } }
    ]).toArray()`);
    expect(answer).toEqual({
      status: 'success',
      value: [
        { _id: 'even', total: 60 },
        { _id: 'odd', total: 90 }
      ]
    });
  });

  it('a mapReduce command runs its map, reduce and finalize functions', async () => {
    const answer = await run(`const out = await db.runCommand({
      mapReduce: 'items',
      map: function () { emit(this.tag, this.n) },
      reduce: function (key, values) { return Array.sum(values) },
      finalize: function (key, value) { return value + 100 },
      out: { inline: 1 }
    });
    return out.results.sort((a, b) => (a._id < b._id ? -1 : 1))`);
    expect(answer).toEqual({
      status: 'success',
      value: [
        { _id: 'even', value: 106 },
        { _id: 'odd', value: 109 }
      ]
    });
  });

  it('refuses a method written in short form, whose source is not a function the server can read', async () => {
    const answer = await run(
      'return await db.items.find({ $where() { return this.n > 3 } }).toArray()'
    );
    expect(answer.status).toBe('error');
    expect((answer as { message: string }).message).toContain('$where');
    expect((answer as { message: string }).message).toContain('function');
  });

  it('refuses a built-in function, whose source the script cannot read', async () => {
    const answer = await run('return await db.items.find({ $where: Math.max }).toArray()');
    expect(answer.status).toBe('error');
    expect((answer as { message: string }).message).toContain('$where');
  });
});
