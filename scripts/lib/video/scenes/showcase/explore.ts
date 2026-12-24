/**
 * Showcase, segment 1: the editor knows your data, and an id in a result leads to its document.
 * A collection opens populated, the editor completes a field and then its values, ids chain from
 * an order to its customer and on, the result is edited in place, and the Database Map shows where
 * the links came from.
 */
import { MongoClient } from 'mongodb';
import { DEMO_URI } from '../../arrange';
import { defineScene, encodeTreeId, menuItem, test } from '../../scene';
import { startLoad } from './load';
import { arrangeWorkspace, DB } from './workspace';

const COLLECTION = 'orders';

/** Absurd at a glance, and still inside `total: { $gt: 400 }`. */
const WRONG_TOTAL = 99_999.99;

/** The featured order's real total in `demoSeeds/shop.ts`. */
const RIGHT_TOTAL = '1249.5';

/** `plantARowToFix` forces `delivered` back before each take. */
const NEW_STATUS = 'refunded';

/** A preset, never a calendar day: `Now` is the same instruction on every re-record. */
const DATE_PRESET = 'Now';

/** How far after `createdAt` `plantARowToFix` puts `updatedAt`, so `Now` visibly moves it. */
const UPDATED_AFTER_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * What gets typed. Opening a collection writes and runs a scaffold query with the caret inside
 * `find({})`, so the film fills in the filter and leaves the rest on screen.
 */
const QUERY = {
  /** Stops short so the field list shows. The leading space keeps `{ status` readable. */
  field: ' stat',
  /**
   * Starts with `'` to type over Monaco's auto-closed quote, or the rest would land inside the
   * string. It closes `$gt` only: `find`'s brace was written by the app.
   */
  rest: "', total: { $gt: 400 } "
};

/** The scaffold with the filter. The check ignores whitespace and a trailing `;`. */
const EXPECTED =
  "db.collection('orders').find({ status: 'delivered', total: { $gt: 400 } })" +
  '.project({}).sort({ _id: -1 }).limit(100);';

/** A peek, by its depth in the stack: 0 opened from the result, 1 from inside peek 0. */
const peek = (level: number) => `[data-testid="reference-peek"][data-peek-level="${level}"]`;

const peekField = (level: number, field: string) =>
  `${peek(level)} li.peek-row:has(span[title="${field}"])`;

const treeRow = (path: string) => `${test('tree-row')}[data-path="${path}"]`;

export default defineScene({
  id: 'showcase-explore',
  description: 'Showcase 1 — the editor completes your data, and an id in a result leads somewhere',
  server: 'demo',
  /** Every stitched segment shares one shape, and the split in later ones needs the width. */
  viewport: { width: 1440, height: 900 },
  /** The pauses are `read()` calls at the completions, not slow keys. */
  pace: { pointer: 0.5, typing: 0.92 },

  // No em dashes: the captions are burned into a video on a site whose copy rules ban them.
  captions: {
    'the workspace': 'Your workspace, as you left it.',
    'what is in there': "Hover a collection to see what's inside.",
    'open orders': 'Open it, and the documents are already there.',
    'write a query': 'It suggests field names from your documents.',
    'the values that field holds': 'And the values stored in that field.',
    'run it': 'Ctrl+Enter runs it.',
    'an id opens its document': 'Click an id to open the document it points to.',
    'and the next one': 'And keep going: the customer who referred them.',
    'one of these is wrong': 'That total looks wrong.',
    'fix it in place': 'Fix it in the cell. It saves to the database.',
    'a status from its values': 'Pick a status from the values already in use.',
    'a date from a calendar': 'Dates get a calendar, with time and timezone.',
    'read it as a tree': 'The same result, as a tree.',
    'deep inside a document': 'Ids inside nested documents are links too.',
    'where the links come from': 'One scan maps how your collections connect.',
    'and the cluster it runs on': 'And here is the cluster it all runs on.',
    'every second': 'Live server stats, updated every second.'
  },

  async arrange({ trpc }) {
    const workspace = await arrangeWorkspace(trpc);
    await plantARowToFix();
    // The same traffic as segment 2, started before the browser, so the numbers match at the cut.
    const load = await startLoad();
    return { ...workspace, load };
  },

  async cleanup(state) {
    await state.load.stop();
  },

  async act({ a, page, state }) {
    const collection = test(
      `tree-node-${encodeTreeId('collection', state.connectionId, DB, COLLECTION)}`
    );

    // The establishing shot: a workspace that looks used, held long enough to read.
    a.beat('the workspace');
    // Long enough for the opening caption's minimum hold, or the caption is merged away.
    await a.read(2600);

    // Hovering a collection shows its document count, size and indexes.
    a.beat('what is in there');
    await a.hover(collection, 900);
    await a.waitFor(test('sidebar-preview-card'), { settle: 400 });
    await a.read(1700);

    a.beat('open orders');
    await a.click(collection, { double: true });
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 1100 });
    await a.read(700);

    // Click the filter's line, then `End` and two `ArrowLeft`s to land inside `({|})`
    // wherever the click fell.
    a.beat('write a query');
    await a.click(`${test('query-editor')} .view-line:has-text("find({})")`);
    await a.key('End');
    await a.key('ArrowLeft');
    await a.key('ArrowLeft');
    await a.type(QUERY.field, { typoRate: 0 });

    await a.key('Control+Space');
    await a.read(1000);
    await a.key('Tab');

    // A long pause: these are the values the field actually holds.
    await a.type(": '", { typoRate: 0 });
    a.beat('the values that field holds');
    await a.key('Control+Space');
    await a.read(1800);
    await a.type('deliv', { medianMs: 112, typoRate: 0 });
    await a.read(450);
    await a.key('Tab');

    // Decided text is typed faster, but not under about 60ms, which reads as a paste.
    await a.type(QUERY.rest, { medianMs: 98, typoRate: 0 });
    await a.key('Escape');
    await a.read(400);

    // No `Ctrl+S`: the formatter would join these two lines. Segment 2 formats instead.
    await a.expectEditor(EXPECTED);
    await a.read(500);

    a.beat('run it');
    await a.key('Control+Enter');
    await a.waitFor(test('query-execution-time'), { settle: 1200 });

    //
    // Row 1 is the featured order. Its `customerId` link shows only under the pointer, so the hand
    // rests on the cell first. `.tv-ref-link` draws the link in every view.
    a.beat('an id opens its document');
    const customerCell = page.locator('.tv-cell[data-column="customerId"]').first();
    await a.hover(customerCell, 700);
    await a.click(customerCell.locator('.tv-ref-link'));
    await a.waitFor(peek(0), { settle: 700 });
    await a.read(1800);

    // `referral` is an embedded document; its `customerId` opens a second peek beside the first.
    a.beat('and the next one');
    await a.click(`${peekField(0, 'referral')} button[aria-expanded="false"]`);
    await a.read(700);
    await a.click(`${peek(0)} .tv-ref-link`);
    await a.waitFor(peek(1), { settle: 700 });
    await a.read(2800);

    await a.key('Escape');
    await a.read(350);
    await a.key('Escape');
    await a.read(600);

    // By `data-column`, not index: the column order is the result's and may change.
    a.beat('one of these is wrong');
    const totalCell = page.locator('.tv-cell[data-column="total"].tv-cell--editable').first();
    await a.click(totalCell, { double: true, dwellMs: 220 });
    await a.read(700);

    a.beat('fix it in place');
    await a.key('Control+a');
    await a.type(RIGHT_TOTAL, { medianMs: 140, typoRate: 0 });
    await a.read(400);
    await a.key('Enter');
    await a.read(1500);

    // The cell editor knows the enum too. The list filters on the box, so it shows all six values
    // only once cleared. A save patches the result in place, so the row stays.
    a.beat('a status from its values');
    const statusCell = page.locator('.tv-cell[data-column="status"].tv-cell--editable').first();
    await a.click(statusCell, { double: true, dwellMs: 220 });
    await a.read(600);
    await a.click(test('edit-value'));
    await a.key('Control+a');
    await a.key('Backspace');
    await a.read(1800);
    await a.click(test(`edit-enum-option-${NEW_STATUS}`));
    await a.read(600);
    await a.key('Enter');
    await a.read(1300);

    // `updatedAt` is just past the right edge, so the wheel brings it in on camera.
    a.beat('a date from a calendar');
    await a.scroll(statusCell, { x: 400 });
    const updatedCell = page.locator('.tv-cell[data-column="updatedAt"].tv-cell--editable').first();
    await a.click(updatedCell, { double: true, dwellMs: 220 });
    // The date editor opens with its calendar showing.
    await a.waitFor(test('edit-calendar'), { settle: 1600 });
    await a.click(test(`edit-date-preset-${DATE_PRESET}`));
    await a.read(900);
    // The Save button: Enter is handled on the value input, and the focus is in the calendar.
    // `:visible` because narrow panels render a second Save.
    await a.click(`${test('edit-save')}:visible`);
    await a.read(1400);

    a.beat('read it as a tree');
    await a.click(test('result-view-tree'));
    // A tree row exists only once the tree has drawn.
    await page.waitForSelector(`${test('tree-row')}:visible`, { timeout: 15_000 });
    await a.read(1200);

    // Only the top level arrives open, so three clicks reach the embedded `product`, whose `_id`
    // links to a product, then its category.
    a.beat('deep inside a document');
    await a.click(treeRow('doc[0].items'));
    await a.read(500);
    await a.click(treeRow('doc[0].items[0]'));
    await a.read(400);
    await a.click(treeRow('doc[0].items[0].product'));
    await a.read(600);
    const productId = treeRow('doc[0].items[0].product._id');
    await a.hover(productId, 600);
    await a.click(`${productId} .tv-ref-link`);
    await a.waitFor(peek(0), { settle: 700 });
    await a.read(1500);
    await a.click(`${peekField(0, 'categoryId')} .tv-ref-link`);
    await a.waitFor(peek(1), { settle: 700 });
    await a.read(2400);
    await a.key('Escape');
    await a.read(350);
    await a.key('Escape');
    await a.read(500);

    // The arranged scan opens the map drawn. Ctrl+B first: next to the sidebar the canvas draws the
    // boxes too small to read, and the map refits when its panel grows. All fields, not Keys,
    // because the schema is half the shot.
    a.beat('where the links come from');
    await a.click(test(`tree-node-${encodeTreeId('db', state.connectionId, DB)}`), {
      button: 'right'
    });
    await a.waitFor(test('context-menu'), { settle: 500 });
    await a.click(menuItem('database-map'));
    await a.waitFor(test('map-box-orders'), { timeoutMs: 30_000, settle: 900 });
    // Leave the tree first, or the pointer opens a hover card over the sidebar.
    await a.moveTo(test('map-box-orders'));
    await a.key('Control+b');
    await a.read(1700);
    await a.click(`${test('map-box-orders')} button[aria-label="Select collection orders"]`);
    await a.read(2600);
    await a.key('Control+b');
    await a.read(700);

    // The segment ends on a full-width monitor. An arranged query tab has no result and would blink
    // at the cut; a monitor polls and draws itself, and the next segment splits it.
    a.beat('and the cluster it runs on');
    await a.click(test(`tree-node-${encodeTreeId('connection', state.connectionId)}`), {
      button: 'right'
    });
    await a.waitFor(test('context-menu'), { settle: 500 });
    await a.click(menuItem('cluster-monitor'));
    await a.waitFor(test('monitor-lifetime-totals'), { timeoutMs: 60_000, settle: 1400 });

    // The label, not the test id: the id sits on a 1px `sr-only` radio, so a click misses.
    a.beat('every second');
    await a.click(`${test('monitor-interval-1s')} + label`);
    await a.read(4200);
  }
});

/**
 * Reset the row the film edits: the segment writes to the demo database, and a second take must
 * still have a wrong total to fix. The row is the featured order: it matches the query's
 * `total: { $gt: 400 }` sort, and its status is forced to `delivered` so it stays in the result.
 * `updatedAt` goes back to two days after the order, so `Now` visibly moves it.
 */
async function plantARowToFix(): Promise<void> {
  const client = new MongoClient(DEMO_URI);
  try {
    await client.connect();
    const orders = client.db(DB).collection<{ createdAt?: unknown }>(COLLECTION);
    const target = await orders.findOne(
      { total: { $gt: 400 } },
      { projection: { _id: 1, createdAt: 1 }, sort: { _id: -1 } }
    );
    if (!target || !(target.createdAt instanceof Date)) {
      throw new Error(
        `no ${DB}.${COLLECTION} document has a total over 400 and a createdAt — is the demo data ` +
          'seeded? `bun run demo:seed`'
      );
    }
    await orders.updateOne(
      { _id: target._id },
      {
        $set: {
          total: WRONG_TOTAL,
          status: 'delivered',
          updatedAt: new Date(target.createdAt.getTime() + UPDATED_AFTER_MS)
        }
      }
    );
  } finally {
    await client.close().catch(() => {});
  }
}
