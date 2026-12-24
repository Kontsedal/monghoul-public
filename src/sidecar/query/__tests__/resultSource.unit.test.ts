import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import {
  pipelineKeepsDocuments,
  readsStoredDocuments,
  reshapingCursorMethod
} from '@sidecar/providers/mongodb/script/dbProxy/sourceDocuments';
import {
  createMongoQueryExecutor,
  mongoRunInput
} from '@sidecar/providers/mongodb/script/mongoQueryExecutor';
import { QueryRunCoordinator } from '@sidecar/providers/run/queryRunCoordinator';

/**
 * The source of a result.
 *
 * A successful run carries `source`: the profile, the database of the one collection it read,
 * its operation ID, its configuration revision, and whether its rows are stored documents of
 * that collection. A document write in the result menus goes there, and only for stored
 * documents. The client is a stand-in that answers every read with one document.
 */

const CONNECTION = {
  id: 'c1',
  name: 'Local',
  uri: 'mongodb://198.51.100.1:27017',
  configRevision: 7
} as unknown as ConnectionData;

function fakeCursor(docs: unknown[]): Record<string, unknown> {
  let index = 0;
  const cursor: Record<string, unknown> = {
    next: async () => (index < docs.length ? docs[index++] : null),
    toArray: async () => docs.slice(index),
    close: async () => {},
    clone: () => ({ explain: async () => ({}), close: async () => {} })
  };
  // The chain methods return the cursor, as the driver's do.
  for (const method of ['map', 'match', 'sort', 'group', 'project', 'unwind', 'lookup']) {
    cursor[method] = () => cursor;
  }
  return cursor;
}

function fakeClient() {
  return {
    db: (name: string) => ({
      databaseName: name,
      aggregate: () => fakeCursor([{ _id: 'db-level' }]),
      collection: (collectionName: string) => ({
        collectionName,
        find: () => fakeCursor([{ _id: 'a', db: name }]),
        findOne: async () => ({ _id: 'a', db: name }),
        aggregate: () => fakeCursor([{ _id: 'a', db: name }]),
        countDocuments: async () => 1,
        insertOne: async () => ({ acknowledged: true })
      })
    })
  };
}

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
      connectionPool: { getOrCreate: async () => fakeClient() as never } as never
    })
  );
  let count = 0;
  return (text: string) =>
    coordinator.run(
      mongoRunInput({
        operationId: `op-${++count}`,
        connection: CONNECTION,
        database: 'shop',
        text,
        owner: { kind: 'user' },
        authorization: { kind: 'user' },
        policy: { sandboxOrigin: 'user', logOrigin: 'user', bypassWriteProtection: false }
      })
    );
}

/** The `documents` verdict of one run of `text`. */
async function documentsOf(text: string): Promise<boolean | undefined> {
  const outcome = await setup()(text);
  return outcome.result.source?.documents;
}

describe('the source stamp of a run', () => {
  it('names the profile, the database, the operation and the revision', async () => {
    const outcome = await setup()("db.collection('orders').find({})");

    expect(outcome.result.collectionName).toBe('orders');
    expect(outcome.result.source).toEqual({
      connectionId: 'c1',
      database: 'shop',
      operationId: 'op-1',
      configRevision: 7,
      documents: true
    });
  });

  it('names the sibling database the collection was read from', async () => {
    const outcome = await setup()("db.getSiblingDB('archive').collection('orders').find({})");

    expect(outcome.result.source).toMatchObject({ database: 'archive', documents: true });
  });

  it('a failed run carries no source', async () => {
    const outcome = await setup()("throw new Error('boom')");

    expect(outcome.result.error).toBeDefined();
    expect(outcome.result.source).toBeUndefined();
  });

  it('a run of two collections has the run database and no stored documents', async () => {
    const outcome = await setup()(
      "await db.collection('a').find({}).toArray(); return db.collection('b').find({})"
    );

    expect(outcome.result.collectionName).toBeUndefined();
    expect(outcome.result.source).toMatchObject({ database: 'shop', documents: false });
  });

  it('one collection name in two databases is not one source', async () => {
    const outcome = await setup()(
      "await db.collection('a').find({}).toArray(); return db.getSiblingDB('x').collection('a').find({})"
    );

    expect(outcome.result.source).toMatchObject({ database: 'shop', documents: false });
  });
});

describe('stored documents', () => {
  it('a find, a findOne and a pass-through aggregation are stored documents', async () => {
    expect(await documentsOf("db.collection('o').find({})")).toBe(true);
    expect(await documentsOf("db.collection('o').findOne({})")).toBe(true);
    expect(
      await documentsOf(
        "db.collection('o').aggregate([{ $match: {} }, { $sort: { a: 1 } }, { $skip: 1 }, { $limit: 2 }, { $sample: { size: 1 } }])"
      )
    ).toBe(true);
    expect(await documentsOf("db.collection('o').find({}).sort({ a: 1 })")).toBe(true);
  });

  it('a projection that only keeps or drops fields keeps stored documents', async () => {
    expect(await documentsOf("db.collection('o').find({}).project({ a: 1 })")).toBe(true);
    expect(
      await documentsOf("db.collection('o').aggregate([{ $project: { a: 1, _id: true } }])")
    ).toBe(true);
    expect(await documentsOf("db.collection('o').aggregate([{ $unset: 'a' }])")).toBe(true);
    expect(await documentsOf("db.collection('o').aggregate([{ $unset: ['a', 'b'] }])")).toBe(true);
  });

  it('a $group, a computed field and a join are not stored documents', async () => {
    expect(
      await documentsOf("db.collection('o').aggregate([{ $group: { _id: '$region' } }])")
    ).toBe(false);
    expect(
      await documentsOf(
        "db.collection('o').aggregate([{ $project: { name: { $toUpper: '$name' } } }])"
      )
    ).toBe(false);
    expect(
      await documentsOf(
        "db.collection('o').aggregate([{ $lookup: { from: 'x', localField: 'a', foreignField: 'b', as: 'c' } }])"
      )
    ).toBe(false);
  });

  it('a cursor map and a reshaping stage builder are not stored documents', async () => {
    expect(await documentsOf("db.collection('o').find({}).map((d) => d)")).toBe(false);
    expect(await documentsOf("db.collection('o').aggregate([]).group({ _id: '$region' })")).toBe(
      false
    );
    expect(await documentsOf("db.collection('o').aggregate([]).project({ a: 1 })")).toBe(false);
    expect(await documentsOf("db.collection('o').aggregate([]).match({ a: 1 })")).toBe(true);
  });

  it('a database-level pipeline, a count and a write are not stored documents', async () => {
    expect(await documentsOf('db.aggregate([{ $documents: [{ a: 1 }] }])')).toBe(false);
    expect(await documentsOf("db.collection('o').countDocuments({})")).toBe(false);
    expect(
      await documentsOf(
        "await db.collection('o').insertOne({ a: 1 }); return db.collection('o').find({})"
      )
    ).toBe(false);
  });
});

describe('only what the proxy answered is stored documents', () => {
  it('a cursor, its toArray and a findOne document are', async () => {
    expect(await documentsOf("db.collection('o').find({})")).toBe(true);
    expect(await documentsOf("await db.collection('o').find({}).toArray()")).toBe(true);
    expect(await documentsOf("await db.collection('o').findOne({})")).toBe(true);
  });

  it('a value the script built is not', async () => {
    expect(
      await documentsOf(
        "const d = await db.collection('o').find({}).toArray(); return d.map((x) => ({ ...x }))"
      )
    ).toBe(false);
    expect(
      await documentsOf("const d = await db.collection('o').findOne({}); return { ...d }")
    ).toBe(false);
    expect(await documentsOf("await db.collection('o').findOne({}); return [{ _id: 'a' }]")).toBe(
      false
    );
  });

  it('a projection that renames, computes or slices reshapes; one that picks does not', async () => {
    expect(await documentsOf("db.collection('o').find({}, { projection: { _id: '$ref' } })")).toBe(
      false
    );
    expect(
      await documentsOf("db.collection('o').findOne({}, { projection: { a: { $slice: 1 } } })")
    ).toBe(false);
    expect(await documentsOf("db.collection('o').find({}).project({ _id: '$ref' })")).toBe(false);
    expect(await documentsOf("db.collection('o').find({}, { projection: { a: 1 } })")).toBe(true);
    expect(await documentsOf("db.collection('o').find({}).project({ a: 0 })")).toBe(true);
  });
});

describe('the rules', () => {
  it('a pipeline keeps documents only when every outer stage does', () => {
    expect(pipelineKeepsDocuments([])).toBe(true);
    expect(pipelineKeepsDocuments([{ $match: {} }])).toBe(true);
    expect(pipelineKeepsDocuments('not a pipeline')).toBe(false);
    expect(pipelineKeepsDocuments([null])).toBe(false);
    expect(pipelineKeepsDocuments([{ $match: {}, $sort: { a: 1 } }])).toBe(false);
    expect(pipelineKeepsDocuments([{ $project: ['a'] }])).toBe(false);
    expect(pipelineKeepsDocuments([{ $project: null }])).toBe(false);
    expect(pipelineKeepsDocuments([{ $project: { a: 0, b: false } }])).toBe(true);
    expect(pipelineKeepsDocuments([{ $unset: 3 }])).toBe(false);
    expect(pipelineKeepsDocuments([{ $unset: ['a', 1] }])).toBe(false);
    expect(pipelineKeepsDocuments([{ $out: 'x' }])).toBe(false);
    // A field path or a new field is a computed value.
    expect(pipelineKeepsDocuments([{ $project: { _id: '$ref' } }])).toBe(false);
    expect(pipelineKeepsDocuments([{ $addFields: { a: 1 } }])).toBe(false);
  });

  it('a reshape, a method that is not a read or no read is not stored documents', () => {
    const read = { operations: ['find'], reshaped: false };
    expect(readsStoredDocuments(read)).toBe(true);
    expect(readsStoredDocuments({ ...read, reshaped: true })).toBe(false);
    expect(readsStoredDocuments({ ...read, operations: ['find', 'insertOne'] })).toBe(false);
    expect(readsStoredDocuments({ ...read, operations: [] })).toBe(false);
    expect(readsStoredDocuments({ ...read, operations: ['find', 'distinct'] })).toBe(false);
  });

  it("a find cursor's project is a projection; an aggregation cursor's is a stage", () => {
    expect(reshapingCursorMethod('project', false)).toBe(false);
    expect(reshapingCursorMethod('project', true)).toBe(true);
    expect(reshapingCursorMethod('map', false)).toBe(true);
    expect(reshapingCursorMethod('sort', true)).toBe(false);
  });
});
