/**
 * Data generation: the field list arrives filled from the schema, each field opens on the Faker
 * generator its name suggests, a change rewrites the preview, and Generate writes 500 documents.
 * `notes` has no name rule, so it is the field changed on camera.
 */
import { MongoClient } from 'mongodb';
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import type { Human } from '../human';
import { defineScene, encodeTreeId, menuItem, test } from '../scene';

const DB = 'ecommerce';
/** The scene's own collection, rebuilt each take, so takes do not pile junk into shared data. */
const COLLECTION = 'customers_sample';
/** Where its shape comes from. Real documents, so the schema is a real schema. */
const SOURCE = 'customers';

/** The field opened to show its name-picked generator. */
const NAMED = { field: 'email' };
const PICK = { field: 'notes', category: 'lorem', method: 'sentence', label: 'sentence' };

export default defineScene({
  id: 'generate-data',
  description: 'Generate documents shaped like the collection, previewed before they are written',
  server: 'demo',
  posterAtSec: 26,

  async arrange({ trpc }) {
    await rebuildSampleCollection();

    const connectionId = await connectTo(trpc, {
      name: 'Production',
      uri: DEMO_URI,
      databases: DEMO_DATABASES,
      autoRunOnOpen: true
    });
    await listDatabases(trpc, connectionId);
    await listCollections(trpc, connectionId, DB);

    // Without an analysis the generator opens empty; arranging it removes the background wait.
    await trpc.connectionTree.analyzeSchema.mutate({
      connectionId,
      dbName: DB,
      collectionName: COLLECTION,
      sampleSize: 100
    });

    await trpc.uiState.updateExpandedTreeItems.mutate({
      items: [encodeTreeId('connection', connectionId), encodeTreeId('db', connectionId, DB)]
    });
    return { connectionId };
  },

  async act({ a, state }) {
    const collection = test(
      `tree-node-${encodeTreeId('collection', state.connectionId, DB, COLLECTION)}`
    );

    a.beat('a collection with a couple of hundred rows in it');
    await a.click(collection, { double: true });
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 1000 });

    a.beat('fill it out');
    await a.click(collection, { button: 'right' });
    await a.waitFor(test('context-menu'), { settle: 450 });
    await a.click(menuItem('generate-data'));
    await a.waitFor(test('generate-modal'), { settle: 1000 });

    a.beat('every field the collection has, in its own type');
    await a.read(2200);

    a.beat('and the documents it would write');
    await a.waitFor(test('generate-preview'), { timeoutMs: 20_000, settle: 1800 });

    // A field opens on the generator its name asks for.
    a.beat('email is already an email, from its name');
    await a.click(test(`generate-field-expand-${NAMED.field}`));
    await a.read(2600);

    a.beat(`give ${PICK.field} a ${PICK.label}`);
    await pickGenerator(a, PICK);
    a.beat('and the preview follows');
    await a.read(2600);

    a.beat('five hundred of them');
    await a.click(test('generate-count'));
    await a.key('Control+a');
    await a.type('500', { medianMs: 150, typoRate: 0 });
    await a.read(800);

    await a.click(test('generate-start-btn'));
    await a.read(2600);

    a.beat('and there they are');
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 1000 });
    await a.click(test('query-run-btn'));
    await a.waitFor(test('query-execution-time'), { settle: 1400 });
    await a.read(2200);
  },

  /**
   * Drop the sample collection: every other scene films the same instance. `arrange` rebuilds it.
   */
  async cleanup() {
    const client = new MongoClient(DEMO_URI);
    try {
      await client.connect();
      await client
        .db(DB)
        .collection(COLLECTION)
        .drop()
        .catch(() => undefined);
    } finally {
      await client.close();
    }
  }
});

/**
 * Choose a field's Faker category and method by clicking options. Escape closes the modal, not
 * the dropdown, so it must not be used here.
 */
async function pickGenerator(
  a: Human,
  pick: { field: string; category: string; method: string }
): Promise<void> {
  await a.click(test(`generate-field-expand-${pick.field}`));
  await a.read(700);

  await a.click(test(`generate-field-category-${pick.field}`));
  await a.read(700);
  await a.click(test(`generate-field-category-${pick.field}-option-${pick.category}`));
  await a.read(800);

  await a.click(test(`generate-field-method-${pick.field}`));
  await a.read(700);
  await a.click(test(`generate-field-method-${pick.field}-option-${pick.method}`));
  await a.read(600);
}

async function rebuildSampleCollection(): Promise<void> {
  const client = new MongoClient(DEMO_URI);
  try {
    await client.connect();
    const db = client.db(DB);
    await db
      .collection(COLLECTION)
      .drop()
      .catch(() => undefined);
    const seed = await db.collection(SOURCE).find({}).limit(200).toArray();
    if (seed.length > 0) {
      await db.collection(COLLECTION).insertMany(seed.map(({ _id, ...rest }) => rest));
    }
  } finally {
    await client.close();
  }
}
