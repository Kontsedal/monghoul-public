import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import {
  createMongoQueryExecutor,
  mongoRunInput
} from '@sidecar/providers/mongodb/script/mongoQueryExecutor';
import { QueryRunCoordinator } from '@sidecar/providers/run/queryRunCoordinator';
import { MongoClient } from 'mongodb';

/**
 * Stored documents against a real MongoDB.
 *
 * A row may take a document write only when it is a stored document of the collection the result
 * names. Each script below returns rows that are not, with an `_id` that names another stored
 * document: `{ _id: 2, name: 'one' }`. An inline edit of `name` would then change document two.
 * Each must answer `documents: false`. The fixture is two documents whose `ref` names the other.
 */

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_it_result_source';
const CONNECTION = {
  id: 'c1',
  name: 'Local',
  uri: URI,
  configRevision: 1
} as unknown as ConnectionData;

let client: MongoClient;

beforeAll(async () => {
  client = new MongoClient(URI);
  await client.connect();
  await client.db(DB).dropDatabase();
  await client
    .db(DB)
    .collection('o')
    .insertMany([
      { _id: 1, ref: 2, name: 'one', items: [1, 2] },
      { _id: 2, ref: 1, name: 'two', items: [3, 4] }
    ] as never);
});

afterAll(async () => {
  await client.db(DB).dropDatabase();
  await client.close();
});

function setup() {
  const coordinator = new QueryRunCoordinator({
    workspaceModel: {
      setTabExecuting: async () => {},
      setTabResult: async () => true
    } as never,
    operationsModel: new OperationsModel()
  });
  coordinator.register(
    createMongoQueryExecutor({
      connectionPool: { getOrCreate: async () => client as never } as never
    })
  );
  return coordinator;
}

let count = 0;
async function run(text: string, writeProtection?: unknown) {
  const outcome = await setup().run(
    mongoRunInput({
      operationId: `op-${++count}`,
      connection: { ...CONNECTION, ...(writeProtection ? { writeProtection } : {}) } as never,
      database: DB,
      text,
      owner: { kind: 'user' },
      authorization: { kind: 'user' },
      policy: { sandboxOrigin: 'user', logOrigin: 'user', bypassWriteProtection: false }
    })
  );
  return outcome.result;
}

describe('rows that are not stored documents offer no document write', () => {
  const NOT_STORED: [string, string][] = [
    [
      'a find projection that renames _id',
      "db.o.find({}, { projection: { _id: '$ref', name: 1 } })"
    ],
    ["a find cursor's computed project", "db.o.find({}).project({ _id: '$ref', name: 1 })"],
    [
      'a findOne projection that renames _id',
      "db.o.findOne({ _id: 1 }, { projection: { _id: '$ref', name: 1 } })"
    ],
    [
      'a projection that slices an array',
      'db.o.find({}, { projection: { items: { $slice: -1 } } })'
    ],
    [
      'a JavaScript map after toArray',
      'const d = await db.o.find({}).toArray(); return d.map((x) => ({ _id: x.ref, name: x.name }))'
    ],
    ['a toArray then', 'db.o.find({}).toArray().then((d) => d.map((x) => ({ _id: x.ref })))'],
    [
      'a spread of a findOne',
      'const d = await db.o.findOne({ _id: 1 }); return { ...d, _id: d.ref }'
    ],
    [
      'a literal returned after a read',
      "await db.o.findOne({}); return [{ _id: 2, name: 'fake' }]"
    ],
    [
      'rows pushed by forEach',
      'const out = []; await db.o.find({}).forEach((x) => { out.push({ _id: x.ref }) }); return out'
    ],
    [
      'a stream transform',
      'const out = []; for await (const x of db.o.find({}).stream({ transform: (d) => ({ _id: d.ref }) })) out.push(x); return out'
    ],
    ['an $addFields stage', "db.o.aggregate([{ $addFields: { name: 'x' } }])"],
    ['a $project of a field path', "db.o.aggregate([{ $project: { _id: '$ref' } }])"]
  ];
  for (const [name, text] of NOT_STORED) {
    it(name, async () => {
      const result = await run(text);
      expect(result.error).toBeUndefined();
      expect(result.source?.documents).toBe(false);
    });
  }

  it("a stage added after the call is not run: the driver has the pipeline's copy", async () => {
    const result = await run(
      "const p = [{ $match: {} }]; const c = db.o.aggregate(p); p.push({ $project: { _id: '$ref' } }); return c"
    );
    expect(JSON.parse(JSON.stringify(result.value))).toEqual([
      { _id: 1, ref: 2, name: 'one', items: [1, 2] },
      { _id: 2, ref: 1, name: 'two', items: [3, 4] }
    ]);
  });
});

describe('stored documents keep their write items', () => {
  const STORED: [string, string][] = [
    ['a find', 'db.o.find({}).sort({ _id: 1 })'],
    ['a find projection that keeps fields', 'db.o.find({}, { projection: { name: 1 } })'],
    ["a find cursor's project that drops a field", 'db.o.find({}).project({ items: 0 })'],
    ['a toArray', 'await db.o.find({}).toArray()'],
    ['a findOne', 'db.o.findOne({ _id: 1 })'],
    ['an awaited findOne', 'await db.o.findOne({ _id: 1 })'],
    ['a pass-through aggregation', 'db.o.aggregate([{ $match: {} }, { $sort: { _id: 1 } }])']
  ];
  for (const [name, text] of STORED) {
    it(name, async () => {
      const result = await run(text);
      expect(result.error).toBeUndefined();
      expect(result.source?.documents).toBe(true);
    });
  }
});

describe('the write guard reads the pipeline the driver runs', () => {
  it('a $out pushed after the call writes nothing on a protected database', async () => {
    const result = await run(
      "const p = [{ $match: {} }]; const c = db.o.aggregate(p); p.push({ ['$o' + 'ut']: 'copied' }); return c",
      { enabled: true }
    );
    expect(result.error).toBeUndefined();
    const names = (await client.db(DB).listCollections({}, { nameOnly: true }).toArray()).map(
      (c) => c.name
    );
    expect(names).not.toContain('copied');
  });

  it('a database-level pipeline gets a copy too', async () => {
    const result = await run(
      "const p = [{ $documents: [{ a: 1 }] }]; const c = db.aggregate(p); p.push({ ['$o' + 'ut']: 'fromdb' }); return c",
      { enabled: true }
    );
    expect(result.error).toBeUndefined();
    const names = (await client.db(DB).listCollections({}, { nameOnly: true }).toArray()).map(
      (c) => c.name
    );
    expect(names).not.toContain('fromdb');
  });

  it("a stage's $merge target changed after the call is not the one run", async () => {
    await run(
      "const s = { $merge: { into: 'allowed' } }; const c = db.o.aggregate([s]); s.$merge.into = 'redirected'; return c.toArray()"
    );
    const names = (await client.db(DB).listCollections({}, { nameOnly: true }).toArray()).map(
      (c) => c.name
    );
    expect(names).not.toContain('redirected');
  });
});
