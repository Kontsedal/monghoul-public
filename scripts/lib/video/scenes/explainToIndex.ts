/**
 * A read graded, indexed, and graded again — the same query, twice, with the grade as the answer.
 *
 * ## What it has to prove
 *
 * `/product/results` claims "six ways to read a result, and a performance grade on every read that
 * returns a cursor". The six views are six states and screenshots show them. The grade is not a
 * state, it is a REACTION: it says something about the query you just ran, and the only way to
 * show that it means anything is to change the query's world and watch the grade change with it.
 *
 * So the spine is three moments:
 *
 * 1. A find on a nested field comes back, and the plan says collection scan — 500 documents
 *    examined to return a handful.
 * 2. The plan does not stop at the diagnosis. It names the index, and the index is one click.
 * 3. The same query, run again. Same result, different plan, and the grade has turned.
 *
 * The second run is the whole video. A still of a red grade proves the app can complain; a still
 * of a green one proves nothing at all. The pair proves the app told you what to do and was right.
 *
 * FEATURES.md §5.5 (Explain and the plan view) and §9.4 (index management).
 */
import { MongoClient } from 'mongodb';
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import { defineScene, encodeTreeId, test } from '../scene';

const DB = 'ecommerce';
const COLLECTION = 'orders';

/**
 * A nested path, and the reason it is nested.
 *
 * A top-level field is the obvious choice and the weaker demonstration. Half the audience already
 * believes a client can index `status`; the interesting claim is that the plan reads a path INSIDE
 * a subdocument, names it in the `createIndex` command with its dots intact, and builds the right
 * thing.
 *
 * `shippingAddress.state` is the one field in the demo orders that fits. `shipping` is a number
 * (the postage), `shippingAddress.country` is `US` on all 1500 documents, and `status`,
 * `payment.method` and `total` are indexed already. The state is nested, unindexed, and holds
 * about thirty documents per value — so the plan reads 1500 to return 30, which is a collection
 * scan anybody can see the cost of.
 */
const FIELD = 'shippingAddress.state';
const VALUE = 'OR';

const QUERY = `db.orders.find({ '${FIELD}': '${VALUE}' })`;

export default defineScene({
  id: 'explain-to-index',
  description: 'Read the plan, build the index it names, and watch the grade turn',
  server: 'demo',
  /**
   * The plan with its verdict on it: COLLSCAN, 2.0% efficient, 1 500 examined to return 30, and
   * the `createIndex` that fixes it — every claim `/product/results` makes, in one frame. The
   * final green plan is the better ending and the worse still, because a plan reading "Optimal"
   * says nothing about why anyone should care.
   */
  posterAtSec: 27,

  async arrange({ trpc }) {
    // The scene BUILDS this index on camera, so a take that follows another take would open on a
    // query that is already optimal and demonstrate nothing. Dropping it first is what makes the
    // recording repeatable, and it is the same reasoning as the hero planting a wrong total.
    await dropTheIndex();

    const connectionId = await connectTo(trpc, {
      name: 'Production',
      uri: DEMO_URI,
      databases: DEMO_DATABASES,
      autoRunOnOpen: true
    });
    await listDatabases(trpc, connectionId);
    await listCollections(trpc, connectionId, DB);
    await trpc.uiState.updateExpandedTreeItems.mutate({
      items: [encodeTreeId('connection', connectionId), encodeTreeId('db', connectionId, DB)]
    });
    return { connectionId };
  },

  async act({ a, state }) {
    const collection = test(
      `tree-node-${encodeTreeId('collection', state.connectionId, DB, COLLECTION)}`
    );

    a.beat('open orders');
    await a.click(collection, { double: true });
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 900 });

    a.beat('a find on a field inside the shipping address');
    await a.click(test('query-editor'));
    await a.key('Control+a');
    await a.type(QUERY, { typoRate: 0 });
    await a.key('Escape');
    await a.read(500);

    await a.click(test('query-run-btn'));
    await a.waitFor(test('query-execution-time'), { settle: 1200 });

    // The grade is already there, beside the row count, and nobody asked for it: auto-explain
    // collects the plan for every read that returns a cursor. Hovering it is the whole of the
    // free half of this claim — 30 rows in a few ms, and the app saying it read 1500 to get them.
    a.beat('the grade was collected for you');
    await a.hover(test('scan-badge'), 2400);

    a.beat('collection scan — every document read to return thirty');
    await a.read(1400);

    a.beat('open the whole plan');
    await a.click(test('query-explain-btn'));
    await a.waitFor(test('explain-view'), { timeoutMs: 45_000, settle: 1600 });

    // The plan view: the readout and the findings sit above the table, and the first finding is the
    // collection scan. Show step on it opens the scan's step, whose panel holds the `createIndex`
    // command and Create index.
    a.beat('and it names the index that would fix it');
    await a.click(test('plan-finding-show'));
    await a.waitFor(test('plan-create-index'), { settle: 900 });
    await a.hover(test('plan-create-index'), 900);
    await a.read(1800);

    a.beat('build it');
    await a.click(test('plan-create-index'));
    await a.waitFor(test('create-index-modal'), { settle: 900 });
    // The modal opens pre-filled from the suggestion, so the field and its direction are already
    // right. That is the point of coming here from the plan rather than from the tree.
    await a.read(1000);
    await a.click(test('create-index-submit'));
    await a.read(1800);

    a.beat('same query, again');
    await a.click(test('query-run-btn'));
    await a.waitFor(test('query-execution-time'), { settle: 1400 });

    // The badge is the payoff, and it is a single word: COLLSCAN in red became IXSCAN in green,
    // with the name of the index the plan asked for printed beside it.
    a.beat('same rows, and the grade has turned');
    await a.hover(test('scan-badge'), 2600);
    await a.read(1200);

    a.beat('and the plan agrees');
    await a.click(test('query-explain-btn'));
    await a.waitFor(test('explain-view'), { timeoutMs: 45_000, settle: 1600 });
    await a.read(2400);
  }
});

/**
 * Remove the index this scene creates, so the next take starts where the first one did.
 *
 * Over the driver rather than over tRPC: the connection does not exist yet at this point, and
 * asking the app to undo the thing the video is about would be the wrong shape even if it did.
 * A missing index is not an error here — the first run on a fresh machine has none.
 */
async function dropTheIndex(): Promise<void> {
  const client = new MongoClient(DEMO_URI);
  try {
    await client.connect();
    const collection = client.db(DB).collection(COLLECTION);
    for (const index of await collection.indexes()) {
      if (index.name && index.name !== '_id_' && FIELD in (index.key ?? {})) {
        await collection.dropIndex(index.name);
      }
    }
  } finally {
    await client.close();
  }
}
