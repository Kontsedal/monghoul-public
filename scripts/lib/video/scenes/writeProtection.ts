/**
 * A delete refused twice: once by the dialog that read the query, once by the driver that did not.
 *
 * ## What it has to prove
 *
 * `/product/security` makes one claim that is harder than the rest: "the confirmation is raised by
 * reading your query, but the block is enforced at the driver, so a destructive call the text
 * cannot show is still refused." Every client can pattern-match `.deleteMany(` and put a dialog in
 * front of it. What separates a warning from a safeguard is what happens when the text says
 * nothing.
 *
 * So the video runs the SAME delete twice, spelled two ways:
 *
 * 1. `db.orders.deleteMany({ … })` — the scan sees it, and a dialog names the operation and the
 *    target before anything runs. Cancel.
 * 2. `db.orders['deleteMany']({ … })` — the same call, and there is no `.deleteMany(` anywhere in
 *    the text. No dialog. The query runs, reaches the driver proxy, and is refused there.
 *
 * The second spelling is not invented for the video. It is the first example in
 * `src/sidecar/providers/mongodb/script/dbProxy/writeGuard.ts`'s own header, which is the file that refuses it.
 *
 * It ends on the error rather than on a success, which is unusual for a demo and correct here: the
 * error IS the feature. Nothing is deleted in either half, so the collection is unchanged
 * afterwards — the only scene that writes nothing.
 *
 * FEATURES.md §1.4 (write protection).
 */
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import { defineScene, encodeTreeId, test } from '../scene';

const DB = 'ecommerce';
const COLLECTION = 'orders';

const FILTER = "{ status: 'cancelled' }";
/** What the source-text scan recognises. */
const PLAIN = `db.orders.deleteMany(${FILTER})`;
/** The same call, with the method name as a string. The scan has no pattern for it. */
const COMPUTED = `db.orders['deleteMany'](${FILTER})`;

export default defineScene({
  id: 'write-protection',
  description: 'A delete stopped by the dialog, then the same delete stopped by the driver',
  server: 'demo',
  /** The dialog, naming the operation and the connection. 11 landed mid-way through typing. */
  posterAtSec: 15,

  async arrange({ trpc }) {
    const connectionId = await connectTo(trpc, {
      name: 'Production',
      uri: DEMO_URI,
      databases: DEMO_DATABASES,
      autoRunOnOpen: true,
      // The whole database, so the tab's own collection is covered and the video does not have to
      // explain which collections are in scope before it can show anything.
      writeProtection: { enabled: true, protectedDatabases: [DB] }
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

    a.beat('a production database, write-protected');
    await a.click(collection, { double: true });
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 900 });

    a.beat('delete every cancelled order');
    await a.click(test('query-editor'));
    await a.key('Control+a');
    await a.type(PLAIN, { typoRate: 0 });
    await a.key('Escape');
    await a.read(500);

    await a.click(test('query-run-btn'));

    a.beat('the app read the query and asked first');
    await a.waitFor(test('confirm-modal'), { settle: 1600 });
    await a.read(1400);

    a.beat('no');
    await a.click(`${test('confirm-modal')} ${test('modal-cancel-btn')}`);
    await a.read(900);

    // The same call, spelled so the scan has nothing to match. A person doing this on purpose is
    // the rare case; a person doing it by accident — a method name held in a variable, a helper
    // that builds the call — is the common one, and neither gets a dialog.
    a.beat('now the same delete, written another way');
    await a.click(test('query-editor'));
    await a.key('Control+a');
    await a.type(COMPUTED, { typoRate: 0 });
    await a.key('Escape');
    await a.read(700);

    a.beat('no dialog this time — the text says nothing');
    await a.click(test('query-run-btn'));
    await a.read(900);

    a.beat('and the driver refuses it anyway');
    await a.waitFor(test('result-error'), { timeoutMs: 30_000, settle: 2400 });
    await a.read(2200);
  }
});
