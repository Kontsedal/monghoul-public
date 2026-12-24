/**
 * Editing a document in the table, and the editor changing shape with the type it is editing.
 *
 * ## What it has to prove
 *
 * `/product/results` claims six ways to read a result, and inline editing is the one that turns
 * reading into working: you found the wrong row, so fix it here rather than writing an `updateOne`
 * for a value you are looking at.
 *
 * The claim a still cannot make is that **the editor is typed**. A cell opens with a type dropdown
 * beside its value, and what sits in the value slot depends on what the field is:
 *
 * - a **string** gets a text box;
 * - a field whose values the schema analysis recognised as an enum gets those values to choose
 *   from, so `status` offers the six it actually holds rather than a blank box;
 * - a **date** gets a date box with a calendar beside it, because nobody types
 *   `2026-03-14T09:20:00.000Z` from memory;
 * - and changing the TYPE changes the input under it — pick Boolean and the text box becomes
 *   true/false.
 *
 * Four cells, four different editors, one table. That is a sequence, and it is why this is a
 * recording rather than a fifth screenshot on that page.
 *
 * ## It writes, and that is the point
 *
 * Every edit here goes to the real demo database. `arrange` puts the row back first so a second
 * take starts where the first did — the same reason the hero plants a wrong total.
 *
 * FEATURES.md §5.
 */
import { MongoClient } from 'mongodb';
import type { Page } from 'playwright';
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import type { Human } from '../human';
import { defineScene, encodeTreeId, test } from '../scene';

const DB = 'ecommerce';
const COLLECTION = 'orders';

/**
 * The row the video edits, and why it is pinned to one document.
 *
 * The table is sorted by `_id` descending, so the newest order is row one and stays row one. Every
 * edit lands on it, `arrange` resets it, and the video is repeatable.
 */
const NOTE = 'Customer called — check the shipping address before dispatch.';

export default defineScene({
  /**
   * `inline-edit-types`, not `inline-edit`: the site already has a SCREENSHOT called `inline-edit`,
   * and an id that names two different pictures is a trap the `hero` pair walked into — the same
   * word showing the Storybook still on one page and a recording's poster on another.
   */
  id: 'inline-edit-types',
  description: 'Edit a document in the table, with an editor that changes shape with the type',
  server: 'demo',
  /** Wide enough that four columns of the orders table are readable at once. */
  viewport: { width: 1440, height: 860 },
  pace: { pointer: 0.85, typing: 0.85 },
  posterAtSec: 30,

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

    // The enum offer is not magic and it is not a guess: it comes from the schema analysis, which
    // is what turns the `status` cell from a text box into a list of the six values the collection
    // actually holds. Arranged, because the app does it in the background and filming a progress
    // bar is not the demonstration.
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
    a.beat('a result you can work in');
    await a.click(
      test(`tree-node-${encodeTreeId('collection', state.connectionId, DB, COLLECTION)}`),
      { double: true }
    );
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 1200 });

    // 1. A null becoming a string. The type dropdown is the first thing the editor shows, and a
    // `null` cell is where it earns its place: there is no text box to type into until the type
    // says there should be one. A first take assumed a text box was always there and waited thirty
    // seconds for one that the app was right not to render.
    a.beat('double-click a cell and it opens with its TYPE');
    await openCell(a, page, 'notes');
    await a.read(1600);

    a.beat('null today — make it a string');
    await a.click(test('edit-type'));
    await a.read(800);
    await a.click(test('edit-type-option-string'));
    await a.waitFor(test('edit-value'), { timeoutMs: 15_000, settle: 900 });
    await a.type(NOTE, { medianMs: 105, typoRate: 0 });
    await a.read(800);
    await a.key('Enter');
    await a.read(1800);

    // 2. An enum. The editor offers the values the collection actually holds, because the schema
    // analysis found them — the same mechanism behind the completions in the query editor.
    // Cleared before the list is read. The combobox FILTERS on what is in the box, and the box
    // opens holding the cell's current value — so a take that clicked straight in saw a list of
    // one, `pending`, and filmed the feature looking like it had nothing to offer. Empty, it
    // offers the six values the analysis actually found.
    a.beat('a field whose values the app already learned');
    await openCell(a, page, 'status');
    await a.read(1200);
    await a.click(test('edit-value'));
    await a.key('Control+a');
    await a.key('Backspace');
    await a.read(1400);
    await a.click(test('edit-enum-option-refunded'));
    await a.read(900);
    await a.key('Enter');
    await a.read(1800);

    // 3. A date. Nobody types an ISO timestamp from memory, so there is a calendar beside the box.
    a.beat('and a date gets a calendar, not a text box to guess in');
    await openCell(a, page, 'updatedAt');
    // Since 2.0 the date editor opens with its calendar showing, so there is no button to press.
    await a.waitFor(test('edit-calendar'), { timeoutMs: 15_000, settle: 600 });
    await a.read(1200);
    await a.hover(test('edit-date-preset-Start of month'));
    await a.read(2400);

    a.beat('one table, four kinds of value, no query written');
    await a.key('Escape');
    await a.read(2400);
  },

  /** Put the row back, so the next take starts where this one did. */
  async cleanup() {
    await resetTheRow();
  }
});

/**
 * Open the newest order's cell for one field, by the field's NAME.
 *
 * `.tv-cell[data-column="…"]` rather than an index, because the column order is the projection's
 * and it changes — an index would silently start editing a different field, which is the failure
 * that cannot be seen in a frame. `data-column` was added to the cell for this.
 *
 * A double click needs `clickCount: 2` on the second press: two ordinary clicks synthesize no
 * `dblclick` and the cell simply does not open.
 */
async function openCell(a: Human, page: Page, field: string): Promise<void> {
  const cell = page.locator(`.tv-cell[data-column="${field}"]`).first();
  await cell.waitFor({ state: 'visible', timeout: 20_000 });
  await a.click(cell, { double: true, dwellMs: 220 });
}

/**
 * Reset the document this video edits.
 *
 * The scene WRITES — that is the claim — so without this the second take opens on the first take's
 * values and every edit types what is already there. The hero learned the same lesson.
 */
async function resetTheRow(): Promise<void> {
  const client = new MongoClient(DEMO_URI);
  try {
    await client.connect();
    const collection = client.db(DB).collection(COLLECTION);
    const newest = await collection.find({}).sort({ _id: -1 }).limit(1).next();
    if (newest) {
      await collection.updateOne(
        { _id: newest._id },
        {
          $set: { notes: null, status: 'pending', updatedAt: new Date('2026-02-14T09:20:00.000Z') }
        }
      );
    }
  } finally {
    await client.close();
  }
}
