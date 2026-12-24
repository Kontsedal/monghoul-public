/**
 * The data generator.
 *
 * The feature is a **field tree over a sampled schema**, so it is **S** at both ends: the seed
 * comes from a real `connectionTree.analyzeSchema` over documents shaped to make the sampler
 * report every type the tree understands (nested object, array of objects, plain array, number,
 * boolean, date, ObjectId, an enum-valued string), and the run is a real `generate.generateDataV2`
 * whose documents this file reads back out of MongoDB with the driver. **P** for the modal and
 * for the self-close a finished task triggers, **C** for the clipboard, and **F** once: a
 * preview call that rejects, which is the only way to see `previewError` (the sidecar's own
 * generator does not fail on valid input).
 *
 * Three mechanics worth knowing before adding cases here:
 *
 *  1. **The preview is debounced by 800ms** and keyed on the enabled fields' JSON, with
 *     `staleTime: 0`. So every preview assertion waits for the documents to change rather than
 *     for a flag, and re-enabling a field really does re-generate.
 *  2. **The field tree is an override over a derived seed.** `fields` is `fieldOverrides ??
 *     seedFields`, which is what makes "delete the last field" a real empty state instead of a
 *     re-seed. The case for it deletes every field and asserts the tree stays empty.
 *  3. **A finished task closes the modal itself**, 500ms after the poll reports `completed`
 *     (`longTask`), so the generate case ends with the member gone rather than with a flag.
 *
 * The last describe is a different kind of case: **the collection's own indexes are part of the
 * contract**. A generated document that does not satisfy them fails the whole insert: a 2dsphere
 * on GeoJSON Points (`Can't extract geo keys … Point must only contain numeric elements, instead
 * got type string`) and a unique index (`E11000 duplicate key error`). They are here rather than
 * in a unit test because neither is visible until Mongo refuses the batch.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`
 *.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type { generateDataController } from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.controller';
import type { FieldNode } from '@shared/types';
import { arrangeConnection, type ConnectedCollection } from '@tests/clientIntegration/arrange';
import { refreshIndexes } from '@tests/clientIntegration/catalogReads';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openModal,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { MongoClient, type ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

type GenerateDataApi = CtrlApi<typeof generateDataController>;

const COLLECTION = 'people';
const TARGET = 'generated';
/** Behind a 2dsphere index — a generated Point has to be exactly two numbers, both in range. */
const PLACES = 'places';
/** Behind a unique index on `username` — a generated run may not repeat a value. */
const PLAYERS = 'players';
/**
 * FOUR top-level fields, so the seeded tree opens EXPANDED.
 *
 * `people` has nine and opens collapsed (`EXPAND_ALL_MAX_FIELDS = 8`), so without a second
 * collection this suite can only ever see one side of that rule — which is how it came to assert
 * the wrong side of it for a fortnight.
 */
const NARROW = 'narrow';

/**
 * Shaped for the schema sampler, not for realism: every branch of
 * `schemaToFieldNodes`' type walk needs a field whose sampled type lands on it, and the
 * repeated `tier` values are what make the sampler report `enumValues`.
 */
const SEED = Array.from({ length: 12 }, (_, i) => ({
  name: `person-${i}`,
  age: 20 + i,
  active: i % 2 === 0,
  joinedAt: new Date(2026, 0, 1 + i),
  tier: ['gold', 'silver'][i % 2],
  score: 1.5 + i,
  address: { city: `city-${i}`, zip: `${10000 + i}` },
  tags: ['a', 'b'],
  orders: [{ sku: `sku-${i}`, qty: i }]
}));

const NARROW_SEED = Array.from({ length: 12 }, (_, i) => ({
  name: `narrow-${i}`,
  age: 20 + i,
  address: { city: `city-${i}`, zip: `${10000 + i}` },
  tags: ['a', 'b']
}));

const PLACE_SEED = Array.from({ length: 12 }, (_, i) => ({
  name: `place-${i}`,
  location: { type: 'Point', coordinates: [-122.4 + i / 100, 37.7 + i / 100] }
}));

const PLAYER_SEED = Array.from({ length: 12 }, (_, i) => ({
  username: `seeded_${i}`,
  level: i
}));

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let modal: GenerateDataApi;

const open = async (collectionName: string = COLLECTION): Promise<GenerateDataApi> =>
  await openModal<GenerateDataApi, 'generate-data'>(harness, 'generate-data', {
    connectionId: target.connectionId,
    dbName: fixture.dbName,
    collectionName
  });

async function reopen(collectionName: string = COLLECTION): Promise<void> {
  harness.fakes.deps.modals?.close('generate-data');
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the modal disposed' });
  modal = await open(collectionName);
  await waitFor(() => modal.fields.peek().length > 0, { label: 'the seeded field tree' });
}

function wireCalls(path: string): number {
  return harness.faults.observed.filter((op) => op.path === path).length;
}

function field(name: string): FieldNode {
  const found = modal.fields.peek().find((node) => node.name === name);
  if (!found)
    throw new Error(`no field named ${name} in ${modal.fields.peek().map((f) => f.name)}`);
  return found;
}

/** Wait for the debounced preview to produce documents for the CURRENT field set. */
async function waitForPreview(label: string): Promise<void> {
  await waitFor(() => modal.previewDocs.peek().length > 0 || modal.previewError.peek() !== null, {
    label,
    timeoutMs: 15_000
  });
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

beforeAll(async () => {
  fixture = await seedDatabase('generatedata', {
    [COLLECTION]: SEED,
    [TARGET]: [],
    [PLACES]: PLACE_SEED,
    [PLAYERS]: PLAYER_SEED,
    [NARROW]: NARROW_SEED
  });
  // The indexes are the point of the last describe, and they have to exist in Mongo before the
  // sidecar syncs them.
  await withMongo(async (client) => {
    const db = client.db(fixture.dbName);
    await db.collection(PLACES).createIndex({ location: '2dsphere' });
    await db.collection(PLAYERS).createIndex({ username: 1 }, { unique: true });
  });
  await installModalCatalog();
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'generate-data',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  // The seed IS the sampled schema, so the analysis has to have run before the modal opens —
  // `getDbSchemas` answers from the sidecar's stored rows, not from Mongo.
  // `NARROW` needs it too: the modal builds its tree from the STORED schema, so a collection
  // nobody analyzed opens with no fields at all rather than with a small tree.
  for (const name of [COLLECTION, NARROW]) {
    await harness.trpc.connectionTree.analyzeSchema.mutate({
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: name
    });
  }
  // Same for the two constrained collections, plus an index sync — `getDbSchemas` is what tells
  // the tree which fields a unique index covers, and it answers from the sidecar's stored rows.
  for (const name of [PLACES, PLAYERS]) {
    await harness.trpc.connectionTree.analyzeSchema.mutate({
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: name
    });
    await refreshIndexes(harness.trpc, target.connectionId, fixture.dbName, name);
  }
  modal = await open();
  await waitFor(() => modal.fields.peek().length > 0, {
    label: 'the seeded field tree',
    timeoutMs: 20_000
  });
}, 180_000);

beforeEach(() => {
  harness.faults.clear();
  harness.fakes.toasts.length = 0;
});

afterAll(async () => {
  resetModalCatalog();
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('the seeded field tree', () => {
  it('turns every sampled type into the field kind that can generate it', () => {
    const byName = new Map(modal.fields.peek().map((node) => [node.name, node]));
    // `_id` is present but OFF: Mongo makes one, and generating it deliberately is the odd case.
    expect(byName.get('_id')?.enabled).toBe(false);
    expect(byName.get('name')).toMatchObject({ type: 'string', enabled: true });
    expect(byName.get('age')?.type).toBe('number');
    expect(byName.get('score')?.type).toBe('number');
    expect(byName.get('active')?.type).toBe('boolean');
    expect(byName.get('joinedAt')?.type).toBe('date');

    // An object with sampled children becomes an object node with those children.
    const address = byName.get('address');
    expect(address?.type).toBe('object');
    expect(address?.children?.map((child) => child.name).sort()).toEqual(['city', 'zip']);

    // A plain array becomes an array of its element type…
    expect(byName.get('tags')?.type).toBe('array');
    // …and an array of objects carries its element children inside `arrayConfig`.
    const orders = byName.get('orders');
    expect(orders?.type).toBe('array');
    expect(orders?.arrayConfig?.elementType).toBe('object');
    expect(orders?.arrayConfig?.elementChildren?.map((child) => child.name).sort()).toEqual([
      'qty',
      'sku'
    ]);

    // A string the sampler saw only two values for is generated from that list, not from faker.
    expect(byName.get('tier')?.valueConfig).toMatchObject({
      mode: 'list',
      valueList: expect.arrayContaining(['gold', 'silver'])
    });
    // A number gets a range instead of a faker method.
    expect(byName.get('age')?.valueConfig).toMatchObject({ mode: 'range' });

    // Every depth counts here, unlike the top-level-only set that gets sent.
    expect(modal.enabledCount.peek()).toBeGreaterThan(modal.fields.peek().length - 1);

    // `people` has nine top-level fields, one past `EXPAND_ALL_MAX_FIELDS`, so the tree opens
    // COLLAPSED — the list of names is the useful view at that width. The other side of the
    // threshold is `the collapse threshold` below, on a four-field collection.
    expect(modal.expandedNodes.peek().size).toBe(0);

    expect(modal.connectionName.peek()).toBe('generate-data');
  });

  it('previews real documents for the enabled fields, and copies them', async () => {
    await waitForPreview('the first preview');
    expect(modal.previewError.peek()).toBeNull();
    const docs = modal.previewDocs.peek() as Record<string, unknown>[];
    // Two documents, as the preview always asks for — generated by the sidecar's faker, so the
    // shape is the field tree's and the values are not the fixture's.
    expect(docs).toHaveLength(2);
    expect(Object.keys(docs[0]!)).toContain('name');
    expect(docs[0]?.['_id']).toBeUndefined();
    expect(['gold', 'silver']).toContain(docs[0]?.['tier']);
    expect(typeof docs[0]?.['age']).toBe('number');
    expect((docs[0]?.['address'] as Record<string, unknown>)?.['city']).toBeTruthy();
    expect(Array.isArray(docs[0]?.['orders'])).toBe(true);

    // The copy is the preview as pretty JSON — and the success toast comes only after the
    // clipboard write actually resolved.
    harness.fakes.clipboard.written.length = 0;
    await modal.handleCopyPreview();
    expect(JSON.parse(harness.fakes.clipboard.written[0]!)).toHaveLength(2);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Copied to clipboard'
    });
  }, 60_000);

  it('re-generates the preview when the tree changes, and asks for nothing when it is empty', async () => {
    await waitForPreview('a preview to start from');
    const before = JSON.stringify(modal.previewDocs.peek());

    // Turning a field off is a new key (the fields' JSON), and `staleTime: 0` means the answer
    // is generated again rather than replayed.
    modal.updateField(field('name').id, { enabled: false });
    await waitFor(
      () => {
        const docs = modal.previewDocs.peek() as Record<string, unknown>[];
        return docs.length === 2 && docs[0]?.['name'] === undefined;
      },
      { label: 'a preview without `name`', timeoutMs: 15_000 }
    );
    expect(JSON.stringify(modal.previewDocs.peek())).not.toBe(before);

    modal.updateField(field('name').id, { enabled: true });
    await waitFor(
      () => (modal.previewDocs.peek() as Record<string, unknown>[])[0]?.['name'] !== undefined,
      { label: 'the field back', timeoutMs: 15_000 }
    );

    // Nothing enabled is not an error and not worth a round trip: the cache answers `[]` itself.
    const enabled = modal.fields.peek().filter((node) => node.enabled);
    for (const node of enabled) modal.updateField(node.id, { enabled: false });
    await waitFor(() => modal.previewDocs.peek().length === 0, {
      label: 'an empty preview',
      timeoutMs: 15_000
    });
    const calls = wireCalls('generate.generatePreviewV2');
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(wireCalls('generate.generatePreviewV2')).toBe(calls);

    await reopen();
  }, 90_000);

  it('reports a preview that fails, and clears the documents behind it', async () => {
    await waitForPreview('a good preview first');
    // F: the generator does not fail on a valid tree, and an invalid one cannot be built through
    // the api — so the only honest way to see the error panel is to make the call reject.
    harness.faults.failAlways('generate.generatePreviewV2', new Error('faker exploded'));
    modal.updateField(field('age').id, { enabled: false });

    await waitFor(() => modal.previewError.peek() !== null, {
      label: 'the preview error',
      timeoutMs: 15_000
    });
    expect(modal.previewError.peek()).toContain('faker exploded');
    // The last good documents are hidden rather than left beside the error, where they would
    // read as current.
    expect(modal.previewDocs.peek()).toEqual([]);

    harness.faults.clear();
    await reopen();
    await waitForPreview('the preview recovering');
    expect(modal.previewError.peek()).toBeNull();
  }, 90_000);
});

describe('editing the tree', () => {
  it('adds fields at the top level, inside an object and inside an array element', async () => {
    await reopen();
    const topBefore = modal.fields.peek().length;

    modal.addField();
    expect(modal.fields.peek().length).toBe(topBefore + 1);
    const added = modal.fields.peek().at(-1)!;
    expect(added).toMatchObject({ name: 'newField', type: 'string', enabled: true });
    // A new field is expanded, so its editor is open where the user is looking.
    expect(modal.expandedNodes.peek().has(added.id)).toBe(true);

    // Into an object: the child list grows, the top level does not.
    const address = field('address');
    modal.addField(address.id);
    expect(modal.fields.peek().length).toBe(topBefore + 1);
    expect(field('address').children).toHaveLength((address.children?.length ?? 0) + 1);

    // Into an array's ELEMENT: the same call with `insertInArray`, which writes
    // `arrayConfig.elementChildren` instead of `children`.
    const orders = field('orders');
    const elementsBefore = orders.arrayConfig?.elementChildren?.length ?? 0;
    modal.addField(orders.id, true);
    expect(field('orders').arrayConfig?.elementChildren).toHaveLength(elementsBefore + 1);

    // And `insertInArray` on a node with no `arrayConfig` falls through to its children.
    modal.addField(address.id, true);
    expect(field('address').children).toHaveLength((address.children?.length ?? 0) + 2);

    // A node that is neither — a primitive — is left exactly as it was.
    const nameNode = field('name');
    modal.addField(nameNode.id);
    expect(field('name')).toEqual(nameNode);
  }, 60_000);

  it('updates a field at any depth, and the number-mode config with it', async () => {
    await reopen();
    modal.updateField(field('name').id, { name: 'fullName', nullProbability: 0.25 });
    expect(field('fullName').nullProbability).toBe(0.25);

    // A nested child: the recursive updater rebuilds only the branch it touched.
    const address = field('address');
    const city = address.children!.find((child) => child.name === 'city')!;
    modal.updateField(city.id, { enabled: false });
    expect(field('address').children!.find((child) => child.name === 'city')?.enabled).toBe(false);
    expect(field('address').id).toBe(address.id);

    // A child inside an array element, which is the other recursion.
    const orders = field('orders');
    const sku = orders.arrayConfig!.elementChildren!.find((child) => child.name === 'sku')!;
    modal.updateField(sku.id, { name: 'productSku' });
    expect(
      field('orders').arrayConfig!.elementChildren!.some((child) => child.name === 'productSku')
    ).toBe(true);

    // Switching a value config wholesale is the same call — the view's type dropdown does this.
    modal.updateField(field('age').id, {
      valueConfig: { mode: 'range', numberRange: { min: 5, max: 9, decimals: 2 } }
    });
    expect(field('age').valueConfig).toMatchObject({
      numberRange: { min: 5, max: 9, decimals: 2 }
    });
    await waitFor(
      () => {
        const docs = modal.previewDocs.peek() as Record<string, unknown>[];
        const age = docs[0]?.['age'];
        return typeof age === 'number' && age >= 5 && age <= 9;
      },
      { label: 'the preview honouring the new range', timeoutMs: 15_000 }
    );
  }, 90_000);

  it('deletes fields — including the last one, which stays deleted', async () => {
    await reopen();
    const address = field('address');
    const city = address.children!.find((child) => child.name === 'city')!;

    // A nested delete leaves the parent in place.
    modal.deleteField(city.id);
    expect(field('address').children!.some((child) => child.name === 'city')).toBe(false);

    // Deleting a node also forgets its expanded state, so a re-added id cannot inherit it.
    modal.toggleExpanded(field('orders').id);
    const orders = field('orders');
    modal.deleteField(orders.id);
    expect(modal.expandedNodes.peek().has(orders.id)).toBe(false);
    expect(modal.fields.peek().some((node) => node.name === 'orders')).toBe(false);

    // **The whole tree, one field at a time.** In the React version this was the resurrection
    // bug: the seeding effect was guarded on `fields.length === 0`, so deleting the last field
    // brought the entire schema-derived tree back. An override that can hold an EMPTY array is
    // what fixes it — and this is the assertion that would catch a regression.
    for (const node of [...modal.fields.peek()]) modal.deleteField(node.id);
    expect(modal.fields.peek()).toEqual([]);
    expect(modal.enabledCount.peek()).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(modal.fields.peek()).toEqual([]);

    // Reopening is what brings the seed back, because the override is per member.
    await reopen();
    expect(modal.fields.peek().length).toBeGreaterThan(0);
  }, 90_000);

  it('toggles a node open and closed', async () => {
    // Nine top-level fields, so this tree starts collapsed and the first toggle OPENS.
    await reopen();
    const address = field('address');
    expect(modal.expandedNodes.peek().has(address.id)).toBe(false);

    modal.toggleExpanded(address.id);
    expect(modal.expandedNodes.peek().has(address.id)).toBe(true);
    // The first toggle also turns the seeded set into an explicit one, and every other top-level
    // node keeps the state it had rather than being reset to the seed.
    expect(modal.expandedNodes.peek().has(field('orders').id)).toBe(false);

    modal.toggleExpanded(address.id);
    expect(modal.expandedNodes.peek().has(address.id)).toBe(false);
  }, 60_000);

  /**
   * The threshold itself, from both sides.
   *
   * `EXPAND_ALL_MAX_FIELDS` is 8: a small collection opens with every top-level node expanded so
   * its generation settings are in front of you, and a wide one opens as a list of names because
   * a 49-field collection expanded is ~150 controls with the names buried among them (reported
   * twice from screenshots). Only the wide side had a case, which is why the seeded-state
   * assertions above sat red from 2026-08-29 to 2026-08-30 without anyone reading them as a bug.
   */
  describe('the collapse threshold', () => {
    it('opens a narrow collection expanded, children closed', async () => {
      await reopen(NARROW);
      const byName = new Map(modal.fields.peek().map((node) => [node.name, node]));
      expect(modal.fields.peek().length).toBeLessThanOrEqual(8);

      const expanded = modal.expandedNodes.peek();
      expect(expanded.has(byName.get('address')!.id)).toBe(true);
      expect(expanded.has(byName.get('address')!.children![0]!.id)).toBe(false);
    }, 60_000);

    it('keeps the siblings of a toggled node open, on the expanded side', async () => {
      // The property the wide fixture cannot show: closing one node must not reset the rest to
      // the seed. Here they start open, so a reset would be visible.
      await reopen(NARROW);
      const address = field('address');
      expect(modal.expandedNodes.peek().has(address.id)).toBe(true);

      modal.toggleExpanded(address.id);
      expect(modal.expandedNodes.peek().has(address.id)).toBe(false);
      expect(modal.expandedNodes.peek().has(field('tags').id)).toBe(true);
    }, 60_000);
  });
});

describe('generating', () => {
  it('refuses a count that is not a count, and a tree with nothing enabled', async () => {
    await reopen();
    const before = wireCalls('generate.generateDataV2');

    for (const bad of ['', 'abc', '0', '100001']) {
      modal.documentCount.set(bad);
      await modal.handleGenerate();
      expect(harness.fakes.toasts.at(-1)).toMatchObject({
        level: 'error',
        message: 'Please enter a valid document count (1-100,000)'
      });
    }
    expect(wireCalls('generate.generateDataV2')).toBe(before);

    // A valid count with nothing to generate is the other guard.
    modal.documentCount.set('10');
    for (const node of modal.fields.peek().filter((entry) => entry.enabled)) {
      modal.updateField(node.id, { enabled: false });
    }
    await modal.handleGenerate();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Please enable at least one field'
    });
    expect(wireCalls('generate.generateDataV2')).toBe(before);
    // Neither guard started a task, so the progress bar never appeared.
    expect(modal.isGenerating.peek()).toBe(false);
  }, 90_000);

  it('generates real documents into the collection and closes itself when the task ends', async () => {
    await reopen();
    await withMongo((client) => client.db(fixture.dbName).collection(TARGET).deleteMany({}));
    // The modal is opened against the collection it writes to, the way the sidebar opens it.
    harness.fakes.deps.modals?.close('generate-data');
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the modal disposed'
    });
    modal = await openModal<GenerateDataApi, 'generate-data'>(harness, 'generate-data', {
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: TARGET
    });
    // `generated` is empty, so there is no sampled schema and no seed: the user builds the tree.
    expect(modal.fields.peek()).toEqual([]);
    modal.addField();
    modal.updateField(modal.fields.peek()[0]!.id, { name: 'label' });
    modal.documentCount.set('7');

    void modal.handleGenerate();
    // The task's seed progress is visible before the server has said anything.
    await waitFor(() => modal.isGenerating.peek() === true, { label: 'the task starting' });
    expect(modal.generateProgress.peek()?.description).toBe('Starting data generation...');

    // Seven documents, written by the sidecar's generator, read back with the driver.
    await waitForServerCount(7);

    // A completed task closes the modal itself, half a second after the poll reports it.
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the modal closing itself',
      timeoutMs: 20_000
    });
    expect(harness.fakes.modals.closed).toContain('generate-data');

    const docs = await withMongo((client) =>
      client.db(fixture.dbName).collection(TARGET).find({}).toArray()
    );
    expect(docs).toHaveLength(7);
    expect(typeof docs[0]?.['label']).toBe('string');
  }, 120_000);

  it('reports a generation the sidecar refuses, and keeps the modal open', async () => {
    modal = await open();
    await waitFor(() => modal.fields.peek().length > 0, { label: 'the seeded tree' });
    modal.documentCount.set('5');
    harness.fakes.toasts.length = 0;
    // F: `generateDataV2` starts a background task and returns immediately, so a REJECTION
    // (a connection that vanished between open and click) has no cheap real trigger.
    harness.faults.failNext('generate.generateDataV2', new Error('connection is gone'));

    await modal.handleGenerate();

    // The error travels as the toast's `detail`, not inside its message.
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Generation failed',
      detail: 'connection is gone'
    });
    // The run is reset rather than left spinning, and the modal stays open so the tree can be
    // corrected.
    expect(modal.isGenerating.peek()).toBe(false);
    expect(harness.root.api.modal.api.peek()).not.toBeNull();
    harness.faults.clear();
  }, 90_000);
});

/** Poll MongoDB until the generated collection holds `count` documents. */
async function waitForServerCount(count: number): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const found = await withMongo((client) =>
      client.db(fixture.dbName).collection(TARGET).countDocuments({})
    );
    if (found >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`the generator did not write ${count} documents`);
}

describe("the collection's own indexes", () => {
  /** Opens the modal against `collection` and waits for the sampled tree. */
  async function openOn(collection: string): Promise<GenerateDataApi> {
    harness.fakes.deps.modals?.close('generate-data');
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the modal disposed'
    });
    const api = await openModal<GenerateDataApi, 'generate-data'>(harness, 'generate-data', {
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: collection
    });
    await waitFor(() => api.fields.peek().length > 0, {
      label: `the seeded tree for ${collection}`,
      timeoutMs: 20_000
    });
    return api;
  }

  /** The documents this run wrote — everything that is not one of the seeded ids. */
  async function generatedInto(
    collection: string,
    seededIds: ObjectId[],
    expected: number
  ): Promise<Record<string, any>[]> {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const docs = await withMongo((client) =>
        client
          .db(fixture.dbName)
          .collection(collection)
          .find({ _id: { $nin: seededIds } })
          .toArray()
      );
      if (docs.length >= expected) return docs;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`${collection}: only saw fewer than ${expected} generated documents`);
  }

  it('generates GeoJSON a 2dsphere index accepts', async () => {
    const seededIds = (await withMongo((client) =>
      client.db(fixture.dbName).collection(PLACES).distinct('_id')
    )) as ObjectId[];
    modal = await openOn(PLACES);

    // The sampled `coordinates` is an array of numbers, and being a GeoJSON geometry makes it a
    // PAIR of them — the default 1-to-5 lorem words is what the index rejected.
    const location = modal.fields.peek().find((node) => node.name === 'location');
    const coordinates = location?.children?.find((child) => child.name === 'coordinates');
    expect(coordinates?.arrayConfig).toMatchObject({
      minLength: 2,
      maxLength: 2,
      elementType: 'number'
    });

    modal.documentCount.set('25');
    void modal.handleGenerate();

    const generated = await generatedInto(PLACES, seededIds, 25);
    expect(generated).toHaveLength(25);
    // A position is `[longitude, latitude]`, and each member has its own legal range: +-180 for
    // the longitude and +-90 for the latitude.
    for (const doc of generated) {
      const coords = doc['location']?.coordinates as unknown[];
      expect(coords).toHaveLength(2);
      const [longitude, latitude] = coords;
      expect(typeof longitude).toBe('number');
      expect(typeof latitude).toBe('number');
      expect(Math.abs(longitude as number)).toBeLessThanOrEqual(180);
      expect(Math.abs(latitude as number)).toBeLessThanOrEqual(90);
    }

    // The insert having succeeded is the real assertion — a 2dsphere validates on write — and the
    // index answers a geo query over the generated documents. `$geoWithin`, not `$near`: `$near`
    // sorts, and `countDocuments` runs as an aggregation, which refuses a sorting geo operator.
    const within = await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection(PLACES)
        .countDocuments({ location: { $geoWithin: { $centerSphere: [[0, 0], Math.PI] } } })
    );
    expect(within).toBeGreaterThanOrEqual(25);
  }, 120_000);

  it('generates values a unique index accepts, and marks the field it covers', async () => {
    const seededIds = (await withMongo((client) =>
      client.db(fixture.dbName).collection(PLAYERS).distinct('_id')
    )) as ObjectId[];
    modal = await openOn(PLAYERS);

    // The flag comes the whole way from Mongo: index → `syncIndexes` → `getDbSchemas` → tree.
    expect(modal.fields.peek().find((node) => node.name === 'username')?.unique).toBe(true);
    expect(modal.fields.peek().find((node) => node.name === 'level')?.unique).toBeUndefined();

    modal.documentCount.set('50');
    void modal.handleGenerate();

    const generated = await generatedInto(PLAYERS, seededIds, 50);
    expect(generated).toHaveLength(50);
    const usernames = generated.map((doc) => doc['username'] as string);
    // 50 documents, 50 usernames: a random draw over a few hundred lorem words collides here.
    expect(new Set(usernames).size).toBe(50);
    // The seeded rows are untouched, so the run added to the collection rather than replacing it.
    const total = await withMongo((client) =>
      client.db(fixture.dbName).collection(PLAYERS).countDocuments({})
    );
    expect(total).toBe(PLAYER_SEED.length + 50);
  }, 120_000);
});
