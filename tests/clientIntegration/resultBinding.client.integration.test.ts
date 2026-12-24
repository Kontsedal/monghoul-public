/**
 * The result actions bind the result they came from.
 *
 * Each case runs against a real sidecar and a real MongoDB, because a binding mistake here
 * changes the wrong documents:
 *
 *  - A document action takes the connection and the database of its result, not of the tab at
 *    the click: after the tab's database changes, Delete Document and an inline edit still act in
 *    the result's database.
 *  - A selection does not survive a run, even one that stays on page 1, so a bulk action cannot
 *    act on new documents at old positions.
 *  - The inline editor keeps the `_id` it opened with, and does not read it again from the
 *    current result when it saves.
 *  - A bulk delete checks every `_id`: a document with no `_id` would put `{}` into the `$or`,
 *    and `{}` matches every document. The inline edit keeps a string `_id` of 24 hex digits a
 *    string, so the edit matches.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`.
 */

import type { TrpcClient } from '@renderer/platform/deps';
import type { ResultViewerApi } from '@renderer/results/resultViewer.controller';
import { ViewType } from '@renderer/results/values/resultTypes';
import type { TableViewApi } from '@renderer/results/views/tableView/tableView.controller';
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
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const COLLECTION = 'docs';
/** A string `_id` of 24 hex digits: it is a string, not an ObjectId. */
const HEX_STRING_ID = '0123456789abcdef01234567';

/** Database A, where the query runs. */
const DOCS_A = [
  { _id: 'same', name: 'in-a', rank: 1 },
  { _id: 'other', name: 'other-a', rank: 2 },
  { _id: HEX_STRING_ID, name: 'hex-a', rank: 3 }
];
/** Database B: the same `_id`s, other documents. */
const DOCS_B = [
  { _id: 'same', name: 'in-b', rank: 1 },
  { _id: 'other', name: 'other-b', rank: 2 }
];

let fixtureA: SeededCollection;
let fixtureB: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;

function viewer(): ResultViewerApi {
  return queryTabMember(harness, tabId).resultViewer;
}

function documents(): Record<string, unknown>[] {
  return (viewer().tab.peek().result?.value ?? []) as Record<string, unknown>[];
}

function indexOfId(id: unknown): number {
  const at = documents().findIndex((doc) => doc['_id'] === id);
  if (at === -1) throw new Error(`no document with _id ${String(id)} in the result`);
  return at;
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

/** The stored document of `dbName` with `_id`. */
function stored(dbName: string, id: unknown): Promise<Record<string, unknown> | null> {
  return withMongo((client) =>
    client
      .db(dbName)
      .collection<Record<string, unknown>>(COLLECTION)
      .findOne({ _id: id as never })
  );
}

/** Put both databases back to their seeds. */
async function reseed(): Promise<void> {
  await withMongo(async (client) => {
    for (const [dbName, docs] of [
      [fixtureA.dbName, DOCS_A],
      [fixtureB.dbName, DOCS_B]
    ] as const) {
      const collection = client.db(dbName).collection<Record<string, unknown>>(COLLECTION);
      await collection.deleteMany({});
      await collection.insertMany(docs.map((doc) => ({ ...doc })) as never);
    }
  });
}

/** Run `code` on the tab and wait for this run's result. */
async function run(code: string, until: () => boolean, label: string): Promise<void> {
  await executeQueryTab(harness, tabId, {
    code,
    until: () => !queryTabMember(harness, tabId).queryToolbar.isExecuting.peek() && until(),
    label
  });
}

/** The tab's target, changed the way the toolbar's database picker changes it. */
async function retarget(trpc: TrpcClient, dbName: string): Promise<void> {
  await trpc.tab.updateTarget.mutate({ id: tabId, connectionId: target.connectionId, dbName });
  await waitFor(() => viewer().tab.peek().dbName === dbName, { label: `the tab on ${dbName}` });
}

/** Run the sorted find on database A and leave the tab on A. */
async function runOnA(): Promise<void> {
  if (viewer().tab.peek().dbName !== fixtureA.dbName) await retarget(harness.trpc, fixtureA.dbName);
  await run(
    `db.collection('${COLLECTION}').find({}).sort({ rank: 1 })`,
    () => documents().length === DOCS_A.length && documents()[0]?.['name'] === 'in-a',
    'the documents of A'
  );
}

/** Switch to the table and hand back its member. */
async function openTable(): Promise<TableViewApi> {
  viewer().onViewChange(ViewType.TABLE);
  await waitFor(
    () =>
      viewer()
        .views.items.peek()
        .some((m) => m.key === ViewType.TABLE),
    {
      label: 'the table member'
    }
  );
  return viewer()
    .views.items.peek()
    .find((m) => m.key === ViewType.TABLE)?.api as unknown as TableViewApi;
}

beforeAll(async () => {
  fixtureA = await seedDatabase('bind_a', { [COLLECTION]: DOCS_A });
  fixtureB = await seedDatabase('bind_b', { [COLLECTION]: DOCS_B });
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'result-binding',
    dbName: fixtureA.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);
  viewer().setConfirmDelete(async () => true);
  await runOnA();
}, 120_000);

beforeEach(async () => {
  await reseed();
  await runOnA();
  harness.fakes.toasts.length = 0;
});

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixtureA?.drop();
  await fixtureB?.drop();
});

describe('a document action writes where its result came from', () => {
  it('deletes the document of A after the tab moved to B', async () => {
    const doc = documents()[indexOfId('same')]!;
    await retarget(harness.trpc, fixtureB.dbName);

    const outcome = await viewer().onDeleteDocument(indexOfId('same'), doc);

    expect(outcome).toEqual({ deleted: true });
    expect(await stored(fixtureA.dbName, 'same')).toBeNull();
    expect(await stored(fixtureB.dbName, 'same')).toMatchObject({ name: 'in-b' });
  });

  it('saves an inline edit to A after the tab moved to B', async () => {
    const at = indexOfId('same');
    viewer().onValueEdit(`doc[${at}].name`, 'in-a');
    viewer().onEditValueChange('edited-in-a');
    await retarget(harness.trpc, fixtureB.dbName);

    await viewer().onSaveAndClose();

    expect(await stored(fixtureA.dbName, 'same')).toMatchObject({ name: 'edited-in-a' });
    expect(await stored(fixtureB.dbName, 'same')).toMatchObject({ name: 'in-b' });
  });

  it('opens the generated Edit Document tab on A after the tab moved to B', async () => {
    const doc = documents()[indexOfId('same')]!;
    await retarget(harness.trpc, fixtureB.dbName);
    const before = new Set(harness.root.api.tabs.items.peek().map((item) => item.key));

    viewer().onEditDocument(indexOfId('same'), doc);

    await waitFor(() => harness.root.api.tabs.items.peek().some((item) => !before.has(item.key)), {
      label: 'the generated tab'
    });
    const added = harness.root.api.tabs.items.peek().find((item) => !before.has(item.key))!;
    const record = await harness.trpc.tab.get.query({ id: added.key });
    expect(record?.type === 'query' ? record.dbName : undefined).toBe(fixtureA.dbName);
    await harness.trpc.tab.remove.mutate({ id: added.key });
  });
});

describe('a new result clears the selection', () => {
  it('leaves no row selected after a run that stays on page 1', async () => {
    const table = await openTable();
    table.selection.add(0);
    table.selection.add(1);
    expect(table.selection.count.peek()).toBe(2);

    // The same query sorted the other way: the old positions now hold other documents.
    await run(
      `db.collection('${COLLECTION}').find({}).sort({ rank: -1 })`,
      () => documents()[0]?.['name'] === 'hex-a',
      'the documents of A, reversed'
    );

    expect(table.selection.count.peek()).toBe(0);
  });
});

describe('the inline editor keeps the document it opened on', () => {
  it('writes nothing to another document when the result changed under the editor', async () => {
    const at = indexOfId('same');
    viewer().onValueEdit(`doc[${at}].name`, 'in-a');
    viewer().onEditValueChange('edited-after-a-run');

    // A run that puts another document at the editor's position. The hex `_id` stays out: an
    // edit addressed by it matched nothing at the baseline, which hid this defect.
    await run(
      `db.collection('${COLLECTION}').find({ _id: { $ne: '${HEX_STRING_ID}' } }).sort({ rank: -1 })`,
      () => documents()[at]?.['_id'] === 'other' && documents().length === 2,
      'another document at the position'
    );
    await viewer().onSaveAndClose();

    const written = await withMongo((client) =>
      client
        .db(fixtureA.dbName)
        .collection(COLLECTION)
        .countDocuments({ name: 'edited-after-a-run' })
    );
    expect(written).toBe(0);
    expect(viewer().editingState.peek()).toBeNull();
  });
});

describe('one _id rule for every write', () => {
  it('deletes nothing when the selected documents have no _id', async () => {
    await run(
      `db.collection('${COLLECTION}').find({}, { projection: { _id: 0 } }).sort({ rank: 1 })`,
      () => documents().length === DOCS_A.length && documents()[0]?.['_id'] === undefined,
      'the documents of A without _id'
    );

    await viewer().onDeleteDocuments(documents().slice(0, 2));

    const left = await withMongo((client) =>
      client.db(fixtureA.dbName).collection(COLLECTION).countDocuments({})
    );
    expect(left).toBe(DOCS_A.length);
  });

  it('saves an inline edit of a document whose _id is a string of 24 hex digits', async () => {
    const at = indexOfId(HEX_STRING_ID);
    viewer().onValueEdit(`doc[${at}].name`, 'hex-a');
    viewer().onEditValueChange('hex-edited');

    await viewer().onSaveAndClose();

    await waitForServer(
      async () => (await stored(fixtureA.dbName, HEX_STRING_ID))?.['name'] === 'hex-edited',
      { label: 'the edit of the string _id' }
    );
  });
});
