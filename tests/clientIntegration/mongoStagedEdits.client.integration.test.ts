/**
 * The staged edits of a MongoDB result, end to end: a profile with Stage edits on, two inline
 * edits and a delete staged in the real result viewer, the review (the fake `mutationReview` at the
 * `ctx.deps` seam answers Apply), one generated script through the real sidecar into a real
 * MongoDB, and the documents read back with the driver. The cached result and the draft follow.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml) and `bun run test:client:integration`.
 */
import type { ResultViewerApi } from '@renderer/results/resultViewer.controller';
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
import { editConnection, profileRecords } from '@tests/clientIntegration/profileRoutes';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const COLLECTION = 'orders';
const DOCS = [
  { _id: 'o1', name: 'first', qty: 1 },
  { _id: 'o2', name: 'second', qty: 2 },
  { _id: 'o3', name: 'third', qty: 3 },
  { _id: 'o4', name: 'fourth', qty: 4 }
];

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;

const viewer = (): ResultViewerApi => queryTabMember(harness, tabId).resultViewer;
const documents = () => (viewer().tab.peek().result?.value ?? []) as Record<string, unknown>[];

beforeAll(async () => {
  fixture = await seedDatabase('stagededits', { [COLLECTION]: DOCS });
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'staged-edits',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  // Stage edits on: a `view` key, so the revision stays.
  const row = (await profileRecords(harness.trpc)).find((r) => r.id === target.connectionId)!;
  await editConnection(harness.trpc, {
    id: target.connectionId,
    name: row.name,
    uri: (row as unknown as { uri: string }).uri,
    stageEdits: true
  } as never);
  await harness.root.api.refetchConnections();
  tabId = await openCollectionTab(harness, target);
  await executeQueryTab(harness, tabId, {
    code: `db.collection('${COLLECTION}').find({}).sort({ _id: 1 })`,
    until: () => documents().length === DOCS.length,
    label: 'the seeded orders'
  });
  await waitFor(() => viewer().staging.staging.peek(), { label: 'the result stages' });
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await fixture?.drop();
  await stopSharedSidecar();
});

describe('staged MongoDB edits, end to end', () => {
  it('stages two edits and a delete, applies them in one script, and the server holds them', async () => {
    const edit = async (index: number, value: string) => {
      viewer().onValueEdit(`doc[${index}].name`, documents()[index]!['name']);
      viewer().onEditValueChange(value);
      await viewer().onSaveAndClose();
    };
    await edit(0, 'first-staged');
    await edit(1, 'second-staged');
    await viewer().onDeleteDocument(3, documents()[3]!);
    expect(viewer().staging.count.peek()).toBe(3);

    // Nothing is written while the changes are staged.
    const client = new MongoClient(MONGO_URI);
    await client.connect();
    try {
      const orders = client.db(fixture.dbName).collection(COLLECTION);
      expect(await orders.countDocuments()).toBe(4);
      expect((await orders.findOne({ _id: 'o1' as never }))?.['name']).toBe('first');

      // A draft with a delete opens the review, and its Apply writes.
      harness.fakes.mutationReview.answers.push('apply');
      await viewer().stagedApply.applyNow();
      const shown = harness.fakes.mutationReview.shown.at(-1);
      expect(shown?.changes.map((change) => change.kind)).toEqual(['delete', 'update', 'update']);
      await waitFor(() => viewer().stagedApply.outcome.peek() !== null, { label: 'the outcome' });
      expect(viewer().stagedApply.outcome.peek()).toEqual({ kind: 'applied', count: 3 });

      const after = await orders.find({}).sort({ _id: 1 }).toArray();
      expect(after.map((doc) => [doc['_id'], doc['name']])).toEqual([
        ['o1', 'first-staged'],
        ['o2', 'second-staged'],
        ['o3', 'third']
      ]);
      // The cached result shows what was written, and the draft is empty.
      expect(documents().map((doc) => doc['name'])).toEqual([
        'first-staged',
        'second-staged',
        'third'
      ]);
      expect(viewer().staging.count.peek()).toBe(0);
      expect(viewer().staging.stale.peek()).toBe(false);
    } finally {
      await client.close();
    }
  });
});
