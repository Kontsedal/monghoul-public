/**
 * The hero: open a collection, write a query with field and value completions read from the data,
 * format it, run it, and fix a value in place. The connection and the schema analysis are arranged.
 */
import { MongoClient } from 'mongodb';
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../../arrange';
import { defineScene, encodeTreeId, test } from '../../scene';

const DB = 'ecommerce';
const COLLECTION = 'orders';

/** What the query filters on, and what `arrange` needs to plant the wrong total inside. */
const FILTER = { status: 'delivered', total: { $gt: 400 } };

/** Deliberately absurd, and deliberately still inside `total: { $gt: 400 }`. */
const WRONG_TOTAL = 99_999.99;

/** What the video corrects it to. */
const RIGHT_TOTAL = '1249.5';

/**
 * The query as typed: three flush-left lines with Enter between, so `Ctrl+S` has indentation to
 * add. It stops mid-field and after the opening quote, so the two completion lists can be seen.
 */
const QUERY = {
  line1: "db.collection('orders')",
  field: '.find({ stat',
  /**
   * Starts with `'` to type over Monaco's auto-closed quote, or the rest of the query would land
   * inside the string.
   */
  rest: "', total: { $gt: 400 } })",
  line3: '.project({ orderNumber: 1, status: 1, total: 1 })'
};

/** What the editor should be holding once the completions have been accepted. */
const EXPECTED =
  "db.collection('orders')\n.find({ status: 'delivered', total: { $gt: 400 } })\n" +
  '.project({ orderNumber: 1, status: 1, total: 1 })';

export default defineScene({
  id: 'hero',
  description: 'Open a collection, write a query with real completions, run it, edit a value',
  server: 'demo',
  posterAtSec: 20,

  async arrange({ trpc }) {
    const connectionId = await connectTo(trpc, {
      name: 'Production',
      uri: DEMO_URI,
      databases: DEMO_DATABASES,
      autoRunOnOpen: true
    });

    // The same sync the app runs on connect, so the recording never opens on a spinner.
    await listDatabases(trpc, connectionId);
    await listCollections(trpc, connectionId, DB);

    // The completions come from this analysis. The value rules make `status` list its values, and
    // they are saved before the analysis runs.
    await trpc.connectionTree.editSchemaCuration.mutate({
      connectionId,
      dbName: DB,
      collectionName: COLLECTION,
      edit: {
        kind: 'setRules',
        rules: {
          enabled: true,
          maxValues: 30,
          maxRatio: 0.2,
          includeNumbers: false,
          // Off, so the world matches the one the film was recorded in.
          includeArrayItems: false
        }
      }
    });
    await trpc.connectionTree.analyzeSchema.mutate({
      connectionId,
      dbName: DB,
      collectionName: COLLECTION,
      sampleSize: 500
    });

    // Open with the connection and database expanded.
    await trpc.uiState.updateExpandedTreeItems.mutate({
      items: [encodeTreeId('connection', connectionId), encodeTreeId('db', connectionId, DB)]
    });

    await plantAWrongTotal();

    return { connectionId };
  },

  async act({ a, page, state }) {
    const collection = test(
      `tree-node-${encodeTreeId('collection', state.connectionId, DB, COLLECTION)}`
    );

    a.beat('the workspace');
    await a.read(650);

    a.beat('open orders');
    await a.click(collection, { double: true });
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 1100 });

    a.beat('a real collection, already on screen');
    await a.scroll(test('result-viewer'), 300);
    await a.read(550);

    a.beat('write a query');
    await a.click(test('query-editor'));
    await a.key('Control+a');
    await a.type(QUERY.line1, { typoRate: 0 });
    await a.newline();
    await a.type(QUERY.field, { typoRate: 0 });

    a.beat('the editor knows the fields');
    await a.key('Control+Space');
    await a.read(1000);
    await a.key('Tab');

    // The one long pause: the six values this field actually holds.
    await a.type(": '", { typoRate: 0 });
    a.beat('and the values that field actually holds');
    await a.key('Control+Space');
    await a.read(1700);
    await a.type('deliv', { medianMs: 112, typoRate: 0 });
    await a.read(450);
    await a.key('Tab');

    // Decided text is typed faster, but not under about 60 ms, which reads as a paste.
    await a.type(QUERY.rest, { medianMs: 100, typoRate: 0 });
    await a.newline();
    await a.type(QUERY.line3, { medianMs: 100, typoRate: 0 });
    await a.key('Escape');
    await a.read(400);

    a.beat('one keystroke to format it');
    await a.key('Control+s');
    await a.read(1000);
    await a.expectEditor(EXPECTED);

    a.beat('run it');
    await a.click(test('query-run-btn'));
    await a.waitFor(test('query-execution-time'), { settle: 1100 });

    // `total` is the only editable numeric column in the projection, so no index is needed.
    a.beat('one of these totals is wrong');
    const totalCell = page.locator('.tv-cell--editable.tv-cell--numeric').first();
    await a.click(totalCell, { double: true, dwellMs: 220 });
    await a.read(650);

    a.beat('fix it in place');
    await a.key('Control+a');
    await a.type(RIGHT_TOTAL, { medianMs: 150, typoRate: 0 });
    await a.read(450);
    await a.key('Enter');

    a.beat('written straight back to the collection');
    await a.read(1700);
  }
});

/**
 * Plant an obviously wrong total on the first row, because the hero writes its fix to the demo
 * database and a second take would type the value it already holds. It stays above the query's
 * `$gt: 400`. Found with the query's own filter, so it is row 1; replacing a double with a double
 * does not move the document.
 */
async function plantAWrongTotal(): Promise<void> {
  const client = new MongoClient(DEMO_URI);
  try {
    await client.connect();
    const orders = client.db(DB).collection(COLLECTION);
    const first = await orders.findOne(FILTER, { projection: { _id: 1 } });
    if (!first) {
      throw new Error(
        `no ${DB}.${COLLECTION} document matches ${JSON.stringify(FILTER)} — is the demo data ` +
          'seeded? `bun run demo:seed`'
      );
    }
    await orders.updateOne({ _id: first._id }, { $set: { total: WRONG_TOTAL } });
  } finally {
    await client.close().catch(() => {});
  }
}
