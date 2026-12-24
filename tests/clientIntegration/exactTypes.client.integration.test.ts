/**
 * Exact result types through a real sidecar: a query's documents keep the text every view shows,
 * and Edit Document, Clone, Copy Document and inline edit carry the types that text loses, so an
 * edit writes back what it read.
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
import { Double, Long, MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const EXACT = 'exact';

const EXACT_DOC = {
  _id: 1,
  label: 'exact',
  d: new Double(2),
  z: new Double(-0),
  l: Long.fromNumber(5),
  nested: { x: new Double(3) },
  plain: 7
};

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;

function viewer(): ResultViewerApi {
  return queryTabMember(harness, tabId).resultViewer;
}

function documents(): Record<string, unknown>[] {
  return (viewer().tab.peek().result?.value ?? []) as Record<string, unknown>[];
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

async function storedTypes(filter: Record<string, unknown>): Promise<Record<string, string>> {
  const fields = ['d', 'z', 'l', 'nested.x', 'plain'];
  const projection = Object.fromEntries(
    fields.map((f) => [f.replace('.', '_'), { $type: `$${f}` }])
  );
  const [row] = await withMongo((client) =>
    client
      .db(fixture.dbName)
      .collection(EXACT)
      .aggregate([{ $match: filter }, { $project: projection }])
      .toArray()
  );
  if (!row) throw new Error(`no document matched ${JSON.stringify(filter)}`);
  return row as unknown as Record<string, string>;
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

async function runOriginal(): Promise<void> {
  await executeQueryTab(harness, tabId, {
    code: `db.collection('${EXACT}').find({ _id: 1 })`,
    until: () => viewer().documentCount.peek() === 1,
    label: 'the exact document'
  });
}

beforeAll(async () => {
  fixture = await seedDatabase('exacttypes', {
    [EXACT]: [EXACT_DOC, { _id: 2, d: new Double(4) }, { _id: 3, d: 5 }]
  });
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'exact-types',
    dbName: fixture.dbName,
    collectionName: EXACT
  });
  tabId = await openCollectionTab(harness, target);
  await runOriginal();
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('exact result types', () => {
  it('the result keeps the text the views show today', () => {
    const doc = documents()[0]!;
    expect(doc['d']).toBe(2);
    expect(doc['z']).toBe(0);
    expect(doc['l']).toBe(5);
    expect(
      viewer()
        .tab.peek()
        .result?.exactTypes?.map((m) => m.type)
        .sort()
    ).toEqual(['double', 'double', 'long', 'negZero']);
  });

  it('Edit Document writes the exact types back', async () => {
    const before = tabKeys();
    viewer().onEditDocument(0, documents()[0]!);
    const edit = await openedTab(before);
    expect(edit.code).toContain('Double(2)');
    expect(edit.code).toContain('Double(-0)');
    expect(edit.code).toContain(`Long('5')`);
    expect(edit.code).toContain('Double(3)');

    const edited = queryTabMember(harness, edit.id).resultViewer;
    await executeQueryTab(harness, edit.id, {
      until: () => edited.resultType.peek() === ResultType.UPDATE_RESULT,
      label: 'the generated update'
    });
    expect(await storedTypes({ _id: 1 })).toMatchObject({
      d: 'double',
      z: 'double',
      l: 'long',
      nested_x: 'double',
      plain: 'int'
    });
    const stored = await withMongo((client) =>
      client.db(fixture.dbName).collection<{ _id: number; z?: number }>(EXACT).findOne({ _id: 1 })
    );
    expect(Object.is(stored?.['z'], -0)).toBe(true);
    await harness.trpc.tab.remove.mutate({ id: edit.id });
  });

  it('Clone writes the exact types too', async () => {
    await runOriginal();
    const before = tabKeys();
    viewer().onCloneDocument(0, documents()[0]!);
    const clone = await openedTab(before);
    const cloned = queryTabMember(harness, clone.id).resultViewer;
    await executeQueryTab(harness, clone.id, {
      until: () => cloned.resultType.peek() === ResultType.INSERT_ONE_RESULT,
      label: 'the generated insert'
    });
    expect(await storedTypes({ _id: { $nin: [1, 2, 3] } })).toMatchObject({
      d: 'double',
      l: 'long',
      nested_x: 'double'
    });
    await harness.trpc.tab.remove.mutate({ id: clone.id });
    await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection<{ _id: number }>(EXACT)
        .deleteMany({ _id: { $nin: [1, 2, 3] } })
    );
  });

  it('Copy Document writes the marked values as Extended JSON', async () => {
    await runOriginal();
    const text = documentCopyText(documents()[0]!);
    expect(JSON.parse(text)).toMatchObject({
      d: { $numberDouble: '2.0' },
      z: { $numberDouble: '-0.0' },
      l: { $numberLong: '5' },
      nested: { x: { $numberDouble: '3.0' } },
      plain: 7
    });
  });

  it('inline edit reads the mark of the row it edits, not the first row', async () => {
    await executeQueryTab(harness, tabId, {
      code: `db.collection('${EXACT}').find({}).sort({ _id: 1 })`,
      until: () => viewer().documentCount.peek() === 3,
      label: 'the three documents'
    });
    viewer().onValueEdit('doc[1].d', documents()[1]!['d']);
    await waitFor(() => viewer().editingState.peek() !== null, { label: 'the second edit' });
    expect(viewer().editingState.peek()?.currentType).toBe('double');
    viewer().onCancelEdit();
    viewer().onValueEdit('doc[2].d', documents()[2]!['d']);
    await waitFor(() => viewer().editingState.peek() !== null, { label: 'the third edit' });
    expect(viewer().editingState.peek()?.currentType).toBe('int32');
    viewer().onCancelEdit();
  });

  it('inline edit starts a marked whole number as a Double', async () => {
    await runOriginal();
    viewer().onValueEdit('doc[0].d', documents()[0]!['d']);
    await waitFor(() => viewer().editingState.peek() !== null, { label: 'the edit state' });
    expect(viewer().editingState.peek()?.currentType).toBe('double');
    viewer().onCancelEdit();
  });
});
