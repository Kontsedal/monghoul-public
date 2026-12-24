/**
 * Two real orders from one customer, compared in the diff modal.
 *
 * ## Why this still exists at all
 *
 * `monghoul.com` publishes this picture. A Storybook fixture would hand the modal one order and a
 * copy of it with fields changed, and both copies would carry the SAME `_id`, which one collection
 * cannot produce. The picture has to come from real documents in a real collection, and that is
 * what a still is for.
 *
 * ## Why two orders from one customer
 *
 * A diff of two unrelated documents is a wall of changed lines, which shows the control and says
 * nothing. Two orders from one customer share the customer fields and the currency, and differ in
 * the items, the total, the status and the dates, so the picture shows what a diff is FOR.
 *
 * ## Why the pair is found rather than named
 *
 * Any change to the seed files moves every document seeded after it, so a hard-coded id would
 * break on the next such change. `arrange` asks the database instead, over the app's own tRPC
 * client, and the query sorts so that one seeding gives one answer.
 */
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import { encodeTreeId, test } from '../scene';
import { defineStill } from '../still';

const DB = 'ecommerce';
const COLLECTION = 'orders';

/**
 * Two orders of one customer, each with the same number of line items.
 *
 * The item count is matched because the diff draws a hatched block for the lines one side does
 * not have, and against two orders of different length that block took a third of the picture.
 * Two equal-length orders align field for field, which is what the image is there to show.
 *
 * Sorted by the email, so one seeding gives one answer whatever order documents come back in.
 * `$toString` because the two ids are typed back into the editor.
 */
const ITEMS_PER_ORDER = 2;

const FIND_PAIR = `db.collection('${COLLECTION}').aggregate([
  { $match: { $expr: { $eq: [{ $size: '$items' }, ${ITEMS_PER_ORDER}] } } },
  { $group: { _id: '$customerEmail', ids: { $push: '$_id' }, orders: { $sum: 1 } } },
  { $match: { orders: { $gte: 2 } } },
  { $sort: { _id: 1 } },
  { $limit: 1 },
  { $project: { ids: { $map: { input: { $slice: ['$ids', 2] }, in: { $toString: '$$this' } } } } }
])`;

export default defineStill({
  id: 'document-diff',
  description: 'Two orders from one customer, compared field by field',
  server: 'demo',
  viewport: { width: 1000, height: 640 },
  clip: { selector: '[role="dialog"]' },

  async arrange({ trpc }) {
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

    const found = await trpc.tab.executePreview.mutate({
      connectionId,
      dbName: DB,
      code: FIND_PAIR
    });
    const ids = (found.result as { ids?: string[] }[] | undefined)?.[0]?.ids;
    if (ids?.length !== 2) {
      throw new Error(
        `no customer in ${DB}.${COLLECTION} has two orders of ${ITEMS_PER_ORDER} items. ` +
          'Run `bun run demo:up` first.'
      );
    }

    return { connectionId, ids };
  },

  async pose({ page, state }) {
    const collection = test(
      `tree-node-${encodeTreeId('collection', state.connectionId, DB, COLLECTION)}`
    );
    await page.dblclick(collection);
    await page.waitForSelector(test('result-viewer'), { timeout: 45_000 });

    // Through the editor, as a person would. `Control+a` first, because the tab opens holding the
    // generated `find({})` and typing would otherwise append to it.
    await page.click(test('query-editor'));
    await page.keyboard.press('Control+a');
    // The two ids by name, so the query and the picture say the same thing. A filter on the
    // customer would return their other orders too, and the two rows the pose selects would then
    // depend on the order the driver returned them in.
    const [left, right] = state.ids;
    await page.keyboard.type(
      `db.collection('${COLLECTION}').find({ _id: { $in: [ObjectId('${left}'), ObjectId('${right}')] } })`,
      { delay: 15 }
    );
    // The completion list is open on the last token and would sit over the editor in the picture.
    await page.keyboard.press('Escape');

    await page.click(test('query-run-btn'));
    await page.waitForSelector(test('query-execution-time'), { timeout: 45_000 });

    /*
     * Two rows, selected by their index cells.
     *
     * `aria-rowindex` counts the header, so the first document is 2. The table sets
     * `plainClickSelects`, so a plain click on the index cell toggles the row: no modifier, which
     * also means the two clicks are independent and neither depends on an anchor.
     */
    await page.click('[role="row"][aria-rowindex="2"] .tv-cell--idx-select');
    await page.click('[role="row"][aria-rowindex="3"] .tv-cell--idx-select');
    await page.waitForSelector(test('selection-bar'), { timeout: 10_000 });

    await page.click(test('selection-diff-btn'));
    // Monaco's diff editor is lazy-loaded and counts the changes after it renders. The count is
    // the last thing to arrive, so waiting on it waits for the whole modal.
    await page.waitForSelector(test('diff-change-count'), { timeout: 30_000 });
  }
});
