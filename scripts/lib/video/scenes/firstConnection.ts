/**
 * A fresh install to a first result: add a connection, test it, and query something.
 *
 * ## Why this one arranges NOTHING
 *
 * Every other scene starts from a connection that `arrange` made over tRPC, because a connection
 * dialog is a form and no video should open on one. This scene is the exception, and it is the
 * exception for the reason the others are the rule: `/docs/start/install/` is the page a person
 * reads BEFORE they have a connection, and the only thing they want to know is how long it is
 * between finishing the download and seeing their own data.
 *
 * So the world here is what a real first launch is — an empty workspace with nothing in the
 * sidebar — and everything from the dialog onward happens on camera. That includes the parts a
 * demo usually skips: the connection string typed out, the test that says whether it worked before
 * anything is saved, and the tree arriving with the real databases in it.
 *
 * ## What this scene cannot tidy
 *
 * Every other scene passes `DEMO_DATABASES` as the connection's allow-list, so the tree on camera
 * is the seeded set and nothing else — a development machine's demo instance collects databases
 * nobody remembers, and on camera they read as a product that cannot keep its own house tidy. This
 * scene creates its connection ON CAMERA, so it has no `arrange` in which to pass one, and the
 * dialog's own database filter cannot help: its list offers only names the app has already read
 * off a SAVED connection, so before Save there is nothing to choose and `AutocompleteInput` takes
 * a selection rather than free text. The tree here is therefore whatever is on the instance.
 *
 * FEATURES.md §1 and §2.
 */
import type { Page } from 'playwright';
import { defineScene, encodeTreeId, test } from '../scene';

const DB = 'ecommerce';
const COLLECTION = 'orders';

/** The demo instance, typed out in full because that is what a person does with a URI. */
const URI = 'mongodb://localhost:27099';

export default defineScene({
  id: 'first-connection',
  description: 'A fresh install to a first result: add a connection, test it, and query something',
  server: 'demo',
  viewport: { width: 1280, height: 800 },
  /**
   * The typing stays near the default here, unlike the other layout scenes. A connection string is
   * the one thing in this video a viewer is reading rather than watching, because they are about
   * to type their own.
   */
  pace: { pointer: 0.8, typing: 0.95 },
  /**
   * On the result table. 29 caught the query mid-run in the 1.13.0 take, with Stop on the button
   * and a 0.0s spinner in the pane, because the table painted at 29.5. A take's timing moves by
   * about a second between runs, so the poster sits well inside the result, not at its edge.
   */
  posterAtSec: 29.5,

  /**
   * Nothing. Deliberately, and it is the whole point of the scene — see the header.
   *
   * The sidecar still boots into a fresh temp data dir like every other take, so this is a real
   * first run rather than a workspace that has been emptied.
   */
  async arrange() {
    return {};
  },

  async act({ a, page }) {
    a.beat('a fresh install, and nothing in it yet');
    await a.read(1400);

    // The empty state's own button, not the sidebar's `+`. On a first run this is the thing on
    // screen, and it is what the docs page tells someone to press.
    a.beat('add a connection');
    await a.click(test('empty-state-add-connection-btn'));
    await a.waitFor(test('connection-modal'), { settle: 800 });

    a.beat('name it, and paste the string your cluster gave you');
    await a.click(test('connection-name-input'));
    await a.type('Local', { typoRate: 0 });
    await a.read(500);

    await a.click(test('connection-uri-input'));
    await a.key('Control+a');
    await a.type(URI, { typoRate: 0 });
    await a.read(700);

    // The test is the beat worth having. It answers "did that work" BEFORE anything is saved,
    // which is the question every first connection actually asks — and it is the one step a
    // shorter cut of this video should keep.
    a.beat('find out before you save it');
    await a.click(test('connection-test-btn'));
    await a.waitFor(test('connection-test-status'), { timeoutMs: 30_000, settle: 2000 });

    a.beat('save, and it connects');
    await a.click(test('connection-save-btn'));

    // The tree arriving IS the payoff of the dialog: real databases, read off the server, without
    // anything else being asked for.
    await a.waitFor(test('sidebar-section-connections'), { timeoutMs: 45_000, settle: 1600 });

    a.beat('your databases, straight off the server');
    await a.read(1600);

    // Expanded on camera rather than arranged, because this is the part a first-time reader is
    // learning: the tree is how you get to a collection.
    await a.click(test(`tree-toggle-${await connectionNode(page)}`));
    await a.read(900);
    await a.click(test(`tree-toggle-${await databaseNode(page, DB)}`));
    await a.read(1100);

    // Opening a collection writes the query; it does not run it. Other scenes turn `autoRunOnOpen`
    // on in `arrange` so a double-click lands straight on a populated table, and this one must not:
    // a first run has that setting off, and pressing Run is the step the page after this one is
    // named for. A take that waited for a result without clicking Run waited for something the app
    // was right not to do.
    a.beat('open one, and there is your query');
    await a.click(test(`tree-node-${await collectionNode(page, DB, COLLECTION)}`), {
      double: true
    });
    await a.waitFor(test('query-editor'), { timeoutMs: 45_000, settle: 1400 });

    a.beat('run it');
    await a.click(test('query-run-btn'));
    await a.waitFor(test('query-execution-time'), { timeoutMs: 45_000, settle: 1800 });

    a.beat('from a fresh install to your own data');
    await a.read(2800);
  }
});

/**
 * The connection's tree id, read off the DOM.
 *
 * Every other scene knows its connection id because `arrange` created it. This one does not — the
 * connection is made on camera and the app mints the id — so the tree is asked instead. It is the
 * only honest way for a scene that arranges nothing to address what it just made.
 */
async function connectionNode(page: Page): Promise<string> {
  const id = await page.$eval('[data-testid^="tree-toggle-connection:"]', (element) =>
    (element.getAttribute('data-testid') ?? '').replace('tree-toggle-', '')
  );
  if (!id) throw new Error('the sidebar has no connection after saving one');
  return id;
}

/** The database node under the connection this take created. */
async function databaseNode(page: Page, dbName: string): Promise<string> {
  const connection = (await connectionNode(page)).replace('connection:', '');
  return encodeTreeId('db', connection, dbName);
}

/** The collection node under that database. */
async function collectionNode(page: Page, dbName: string, collectionName: string): Promise<string> {
  const connection = (await connectionNode(page)).replace('connection:', '');
  return encodeTreeId('collection', connection, dbName, collectionName);
}
