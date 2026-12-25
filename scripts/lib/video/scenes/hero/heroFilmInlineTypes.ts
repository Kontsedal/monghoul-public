/**
 * Three cells of one customer edited in the table, each with the editor its type asks for: an
 * enum from the values the collection holds, a boolean as true or false, and a date with a
 * calendar. Made for the home film (the website's `motion/src/hero/`).
 *
 * `inline-edit-types` makes the same claim on orders, but orders have no boolean field. A customer
 * has all three: `tier` (bronze, silver, gold, platinum), `isVerified` and `lastLoginAt`. The query
 * projects those fields, so the three cells sit side by side in a 16:9 window.
 *
 * It writes to the demo database, so `arrange` and `cleanup` put the row back, as
 * `inlineEdit.ts` does for its order.
 */
import { MongoClient, type ObjectId } from 'mongodb';
import type { Page } from 'playwright';
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../../arrange';
import type { Human } from '../../human';
import { defineScene, encodeTreeId, test } from '../../scene';

const DB = 'ecommerce';
const COLLECTION = 'customers';
// The editor runs the Node driver, so the projection is `.project()`, not find's second argument.
const QUERY =
  'db.customers.find({}).project({ firstName: 1, tier: 1, isVerified: 1, lastLoginAt: 1 }).sort({ _id: -1 })';

/** The newest customer, row one under the query's sort, and the values it starts from. */
const ROW = {
  tier: 'silver',
  isVerified: true,
  lastLoginAt: new Date('2026-08-24T22:19:15.071Z')
};

export default defineScene({
  id: 'hero-film-inline-types',
  description: 'Edit an enum, a boolean and a date in the table, each with its own editor',
  server: 'demo',
  viewport: { width: 1600, height: 900 },
  captureScale: 2,
  pace: { pointer: 0.85, typing: 0.8 },

  async arrange({ trpc }) {
    await resetTheRow();
    const connectionId = await connectTo(trpc, {
      name: 'Production',
      uri: DEMO_URI,
      databases: DEMO_DATABASES,
      autoRunOnOpen: true
    });
    await listDatabases(trpc, connectionId);
    await listCollections(trpc, connectionId, DB);
    // The enum list comes from the schema analysis, which the app runs in the background.
    await trpc.connectionTree.analyzeSchema.mutate({
      connectionId,
      dbName: DB,
      collectionName: COLLECTION,
      sampleSize: 200
    });
    await trpc.uiState.updateExpandedTreeItems.mutate({
      items: [encodeTreeId('connection', connectionId), encodeTreeId('db', connectionId, DB)]
    });
    return { connectionId };
  },

  async act({ a, state, page }) {
    a.beat('customers, three fields of three types');
    await a.click(
      test(`tree-node-${encodeTreeId('collection', state.connectionId, DB, COLLECTION)}`),
      { double: true }
    );
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 900 });
    await a.click(test('query-editor'));
    await a.key('Control+a');
    await a.type(QUERY, { typoRate: 0 });
    await a.key('Escape');
    await a.click(test('query-run-btn'));
    await a.waitFor(test('query-execution-time'), { settle: 1200 });

    // The box opens holding the current value and filters on it, so it is cleared first: then
    // the list offers the four tiers the analysis found.
    a.beat('an enum: the values the collection holds');
    await openCell(a, page, 'tier');
    await a.read(900);
    await a.click(test('edit-value'));
    await a.key('Control+a');
    await a.key('Backspace');
    await a.read(1400);
    await a.click(test('edit-enum-option-gold'));
    await a.read(700);
    await a.key('Enter');
    await a.read(1600);

    a.beat('a boolean: true or false');
    await openCell(a, page, 'isVerified');
    await a.read(1000);
    // The cell editor shows true and false as one row of two; an older layout used a select.
    const segment = page.locator(test('edit-boolean-false'));
    if ((await segment.count()) > 0) {
      await a.click(segment.first());
    } else {
      await a.click(test('edit-boolean'));
      await a.click(page.getByRole('option', { name: 'false' }).first());
    }
    await a.read(700);
    await a.key('Enter');
    await a.read(1600);

    a.beat('a date: a calendar, not a timestamp to type');
    await openCell(a, page, 'lastLoginAt');
    await a.waitFor(test('edit-calendar'), { timeoutMs: 15_000, settle: 600 });
    await a.read(1400);
    await a.click(test('edit-date-preset-Start of month'));
    await a.read(900);
    await a.key('Enter');
    await a.read(1800);

    a.beat('three types, three editors, no query written');
    await a.read(1500);
  },

  async cleanup() {
    await resetTheRow();
  }
});

/** Open the first row's cell for one field, by the field's name (see `inlineEdit.ts`). */
async function openCell(a: Human, page: Page, field: string): Promise<void> {
  const cell = page.locator(`.tv-cell[data-column="${field}"]`).first();
  await cell.waitFor({ state: 'visible', timeout: 20_000 });
  await a.click(cell, { double: true, dwellMs: 220 });
}

/** Put the newest customer back, so every take edits the same values. */
async function resetTheRow(): Promise<void> {
  const client = new MongoClient(DEMO_URI);
  try {
    await client.connect();
    const collection = client.db(DB).collection<{ _id: ObjectId }>(COLLECTION);
    const newest = await collection.find({}).sort({ _id: -1 }).limit(1).next();
    if (newest) await collection.updateOne({ _id: newest._id }, { $set: ROW });
  } finally {
    await client.close();
  }
}
