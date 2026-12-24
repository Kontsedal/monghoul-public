/**
 * Documents whose keys look like a type tag, through a real sidecar: `_bsontype`, every Extended
 * JSON wrapper key and the app's own transport keys. MongoDB stores each as a field. A query shows
 * each as the document it is, and Edit Document, Clone and inline edit write back what they read
 * or refuse. None of them turns a sub-document into the BSON value its key names.
 */

import type { ResultViewerApi } from '@renderer/results/resultViewer.controller';
import { documentCopyText } from '@renderer/results/values/exactTypeIndex';
import { ResultType } from '@renderer/results/values/resultTypes';
import {
  arrangeConnection,
  type ConnectedCollection,
  executeQueryTab,
  openCollectionTab,
  queryTabMember
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { BSON, MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const TAGS = 'tags';
const HEX = '64b7f0c2a1b2c3d4e5f60718';

/** Each value a sub-document whose one key is a wrapper key, valid-looking or not. */
const LITERALS = {
  oid: { $oid: HEX },
  oidBad: { $oid: 'abc' },
  date: { $date: '2024-01-02T03:04:05Z' },
  dateBad: { $date: 'nope' },
  dateLong: { $date: { $numberLong: '5' } },
  long: { $numberLong: '5' },
  decimal: { $numberDecimal: '1.5' },
  int: { $numberInt: '7' },
  double: { $numberDouble: '2.0' },
  binary: { $binary: { base64: 'AA==', subType: '00' } },
  regex: { $regularExpression: { pattern: 'a', options: 'i' } },
  timestamp: { $timestamp: { t: 1, i: 2 } },
  min: { $minKey: 1 },
  max: { $maxKey: 1 },
  symbol: { $symbol: 's' },
  code: { $code: 'f()' },
  pointer: { $dbPointer: 'c' },
  undef: { $undefined: true },
  uuid: { $uuid: '00000000-0000-4000-8000-000000000000' },
  twoKeys: { $oid: HEX, x: 1 },
  inArray: [{ $oid: HEX }, { $date: 'nope' }, { $numberLong: 'x' }],
  deep: { a: { $numberLong: 'not digits' } },
  appDate: { __date: '2024-01-02T03:04:05.000Z' },
  appPlain: { __plain: { x: 1 } },
  appType: { __type: 'objectId', value: HEX }
};

const LITERAL_DOC = { _id: 1, label: 'literal', ...LITERALS };
/** A top-level wrapper key, which MongoDB 5.0 and later store. */
const TOP_LEVEL_DOC = { _id: 3, $oid: HEX, label: 'top' };

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;

function viewer(): ResultViewerApi {
  return queryTabMember(harness, tabId).resultViewer;
}

function documents(): Record<string, unknown>[] {
  const value = viewer().tab.peek().result?.value;
  return (Array.isArray(value) ? value : [value]) as Record<string, unknown>[];
}

async function withMongo<T>(fn: (client: MongoClient) => Promise<T>): Promise<T> {
  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.close();
  }
}

/** The stored document's BSON bytes, which name every type and every key. */
async function storedBytes(id: unknown): Promise<string> {
  const doc = await withMongo((client) =>
    client
      .db(fixture.dbName)
      .collection(TAGS)
      .findOne({ _id: id as never }, { raw: true })
  );
  return Buffer.from(doc as unknown as Uint8Array).toString('hex');
}

/** The stored document as canonical Extended JSON, for a document with no `_bsontype` key. */
async function storedCanonical(id: unknown): Promise<Record<string, unknown>> {
  const doc = await withMongo((client) =>
    client
      .db(fixture.dbName)
      .collection(TAGS)
      .findOne({ _id: id as never })
  );
  return JSON.parse(BSON.EJSON.stringify(doc, { relaxed: false }));
}

const tabKeys = () => new Set(harness.root.api.tabs.items.peek().map((item) => item.key));

async function openedTab(before: Set<string>): Promise<{ id: string; code: string }> {
  await waitFor(() => harness.root.api.tabs.items.peek().some((item) => !before.has(item.key)), {
    label: 'the generated tab'
  });
  const added = harness.root.api.tabs.items.peek().find((item) => !before.has(item.key))!;
  const record = await harness.trpc.tab.get.query({ id: added.key });
  return { id: added.key, code: record?.type === 'query' ? record.code : '' };
}

/** Run `code` and wait for its result: `count` documents, the first with `_id` `firstId`. */
async function run(code: string, count: number, firstId = 1): Promise<void> {
  const before = viewer().tab.peek().result;
  await executeQueryTab(harness, tabId, {
    code,
    until: () => {
      const result = viewer().tab.peek().result;
      if (result === undefined || result === before) return false;
      if (result.error !== undefined) return true;
      if (documents()[0]?.['_id'] !== firstId) return false;
      return count === 1
        ? viewer().resultType.peek() === ResultType.SINGLE_DOCUMENT ||
            viewer().documentCount.peek() === 1
        : viewer().documentCount.peek() === count;
    },
    label: code
  });
}

beforeAll(async () => {
  fixture = await seedDatabase('tagkeys', {
    [TAGS]: [LITERAL_DOC, { _id: 2, x: 1, inner: { y: 1 } }, TOP_LEVEL_DOC]
  });
  // The Node.js driver refuses to write a `_bsontype` key, so the server sets it.
  await withMongo(async (client) => {
    await client
      .db(fixture.dbName)
      .collection<{ _id: number }>(TAGS)
      .updateOne({ _id: 2 }, [
        { $set: { inner: { $setField: { field: '_bsontype', input: '$inner', value: 'Long' } } } },
        {
          $replaceWith: { $setField: { field: '_bsontype', input: '$$ROOT', value: 'ObjectId' } }
        }
      ]);
  });
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'tag-keys',
    dbName: fixture.dbName,
    collectionName: TAGS
  });
  tabId = await openCollectionTab(harness, target);
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

const BSONTYPE_DOC = { _id: 2, x: 1, inner: { y: 1, _bsontype: 'Long' }, _bsontype: 'ObjectId' };

describe('a document with tag keys, read', () => {
  it('find shows every document as stored', async () => {
    await run(`db.collection('${TAGS}').find({}).sort({ _id: 1 })`, 3);
    expect(viewer().tab.peek().result?.error).toBeUndefined();
    expect(documents()).toEqual([LITERAL_DOC, BSONTYPE_DOC, TOP_LEVEL_DOC]);
  });

  it('findOne shows a document with a _bsontype field as stored', async () => {
    await run(`db.collection('${TAGS}').findOne({ _id: 2 })`, 1, 2);
    expect(viewer().tab.peek().result?.value).toEqual(BSONTYPE_DOC);
  });

  it('an aggregation shows them too', async () => {
    await run(`db.collection('${TAGS}').aggregate([{ $sort: { _id: 1 } }])`, 3);
    expect(documents()).toEqual([LITERAL_DOC, BSONTYPE_DOC, TOP_LEVEL_DOC]);
  });

  it('Copy Document writes the literal sub-documents as they read', async () => {
    await run(`db.collection('${TAGS}').find({ _id: 1 })`, 1);
    expect(JSON.parse(documentCopyText(documents()[0]!))).toEqual(LITERAL_DOC);
  });
});

describe('a document with tag keys, written back', () => {
  it('Edit Document writes back each literal sub-document as a sub-document', async () => {
    const before = await storedBytes(1);
    await run(`db.collection('${TAGS}').find({ _id: 1 })`, 1);
    const opened = tabKeys();
    viewer().onEditDocument(0, documents()[0]!);
    const edit = await openedTab(opened);
    expect(edit.code).not.toContain('ObjectId(');
    const edited = queryTabMember(harness, edit.id).resultViewer;
    await executeQueryTab(harness, edit.id, {
      until: () => edited.resultType.peek() === ResultType.UPDATE_RESULT,
      label: 'the generated update'
    });
    expect(await storedBytes(1)).toBe(before);
    await harness.trpc.tab.remove.mutate({ id: edit.id });
  });

  it('Clone inserts the literal sub-documents as sub-documents', async () => {
    await run(`db.collection('${TAGS}').find({ _id: 1 })`, 1);
    const opened = tabKeys();
    viewer().onCloneDocument(0, documents()[0]!);
    const clone = await openedTab(opened);
    const cloned = queryTabMember(harness, clone.id).resultViewer;
    await executeQueryTab(harness, clone.id, {
      until: () => cloned.resultType.peek() === ResultType.INSERT_ONE_RESULT,
      label: 'the generated insert'
    });
    const copy = await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection(TAGS)
        .findOne({ _id: { $nin: [1, 2, 3] } } as never)
    );
    const { _id: _ignored, ...copyFields } = copy ?? {};
    const { _id: _original, ...originalFields } = await storedCanonical(1);
    expect(JSON.parse(BSON.EJSON.stringify(copyFields, { relaxed: false }))).toEqual(
      originalFields
    );
    await harness.trpc.tab.remove.mutate({ id: clone.id });
    await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection(TAGS)
        .deleteMany({ _id: { $nin: [1, 2, 3] } } as never)
    );
  });

  it('inline edit refuses a literal sub-document and writes nothing', async () => {
    const before = await storedBytes(1);
    await run(`db.collection('${TAGS}').find({ _id: 1 })`, 1);
    for (const field of ['oid', 'date', 'long', 'decimal', 'int', 'double']) {
      harness.fakes.toasts.length = 0;
      viewer().onValueEdit(`doc[0].${field}`, documents()[0]![field]);
      const opened = viewer().editingState.peek();
      viewer().onCancelEdit();
      expect(opened).toBeNull();
      expect(harness.fakes.toasts.at(-1)).toMatchObject({ message: 'Editing unavailable' });
    }
    expect(await storedBytes(1)).toBe(before);
  });

  it('inline edit of a sibling field leaves the literal sub-documents alone', async () => {
    await run(`db.collection('${TAGS}').find({ _id: 1 })`, 1);
    viewer().onValueEdit('doc[0].label', 'literal');
    viewer().onEditValueChange('edited');
    await viewer().onSaveAndClose();
    const [types] = await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection(TAGS)
        .aggregate([
          { $match: { _id: 1 } },
          {
            $project: {
              label: 1,
              oid: { $type: '$oid' },
              date: { $type: '$date' },
              long: { $type: '$long' }
            }
          }
        ])
        .toArray()
    );
    expect(types).toEqual({
      _id: 1,
      label: 'edited',
      oid: 'object',
      date: 'object',
      long: 'object'
    });
  });

  it('a whole-document edit of a _bsontype document fails with an error, not in silence', async () => {
    const before = await storedBytes(2);
    await run(`db.collection('${TAGS}').find({ _id: 2 })`, 1, 2);
    const opened = tabKeys();
    viewer().onEditDocument(0, documents()[0]!);
    const edit = await openedTab(opened);
    const member = queryTabMember(harness, edit.id);
    await executeQueryTab(harness, edit.id, {
      until: () => member.resultViewer.tab.peek().result?.error !== undefined,
      label: 'the refused update'
    });
    expect(member.resultViewer.tab.peek().result?.error).toContain('BSON');
    expect(await storedBytes(2)).toBe(before);
    await harness.trpc.tab.remove.mutate({ id: edit.id });
  });

  it('Clone of a _bsontype document fails with an error and inserts nothing', async () => {
    await run(`db.collection('${TAGS}').find({ _id: 2 })`, 1, 2);
    const opened = tabKeys();
    viewer().onCloneDocument(0, documents()[0]!);
    const clone = await openedTab(opened);
    const member = queryTabMember(harness, clone.id);
    await executeQueryTab(harness, clone.id, {
      until: () => member.resultViewer.tab.peek().result?.error !== undefined,
      label: 'the refused insert'
    });
    const count = await withMongo((client) =>
      client.db(fixture.dbName).collection(TAGS).countDocuments()
    );
    expect(count).toBe(3);
    await harness.trpc.tab.remove.mutate({ id: clone.id });
  });

  it('inline edit of another field of a _bsontype document saves it', async () => {
    await run(`db.collection('${TAGS}').find({ _id: 2 })`, 1, 2);
    harness.fakes.toasts.length = 0;
    viewer().onValueEdit('doc[0].x', 1);
    expect(viewer().editingState.peek()).not.toBeNull();
    viewer().onEditValueChange('2');
    await viewer().onSaveAndClose();
    expect(harness.fakes.toasts.map((toast) => toast.message)).toEqual(['Saved']);
    const [stored] = await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection(TAGS)
        .aggregate([{ $match: { _id: 2 } }, { $project: { x: 1, tag: '$_bsontype' } }])
        .toArray()
    );
    expect(stored).toEqual({ _id: 2, x: 2, tag: 'ObjectId' });
  });
});
