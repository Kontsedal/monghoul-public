/**
 * Analyse a collection's real shape, then build the index that shape asks for.
 *
 * ## Why the two halves are one video
 *
 * Schema analysis on its own is a pretty panel. What makes it worth having is that it tells you
 * something you then act on: this field is in every document and this one is in a third of them,
 * these are the types actually present as opposed to the ones you meant. The index at the end is
 * what turns the panel from a report into a tool, and the two together are a minute of work that
 * would otherwise be a shell session and a guess.
 *
 * FEATURES.md §9.
 */
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import { defineScene, encodeTreeId, menuItem, test } from '../scene';

const DB = 'ecommerce';
const COLLECTION = 'products';

export default defineScene({
  id: 'schema-index',
  description: "Analyse a collection's real shape, then index what it shows",
  server: 'demo',
  posterAtSec: 14,

  async arrange({ trpc }) {
    const connectionId = await connectTo(trpc, {
      name: 'Production',
      uri: DEMO_URI,
      databases: DEMO_DATABASES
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

    a.beat('what is actually in products?');
    await a.click(collection, { button: 'right' });
    await a.waitFor(test('context-menu'), { settle: 500 });

    a.beat('analyse the schema');
    await a.click(menuItem('analyze-schema'));
    await a.waitFor(test('schema-modal'), { settle: 900 });

    // The analysis samples documents from the real collection, so this genuinely takes a moment.
    await a.click(test('schema-analyze-btn'));
    await a.waitFor(test('schema-field-tree'), { timeoutMs: 60_000, settle: 1600 });

    a.beat('every field, and the types really present');
    await a.scroll(test('schema-field-tree'), 300);
    await a.read(1500);
    await a.scroll(test('schema-field-tree'), 320);
    await a.read(1400);

    a.beat('close it, and act on what it said');
    await a.key('Escape');
    await a.read(700);

    a.beat('index the field the analysis pointed at');
    await a.click(collection, { button: 'right' });
    await a.waitFor(test('context-menu'), { settle: 450 });
    await a.click(menuItem('create-index'));
    await a.waitFor(test('create-index-modal'), { settle: 800 });

    // The first field row is already there; it wants a name and a direction.
    await a.click(`${test('create-index-modal')} input`);
    await a.type('stock', { medianMs: 135 });
    await a.read(900);

    a.beat('create it');
    await a.click(test('create-index-submit'));
    await a.read(1800);

    // End on the thing itself rather than on a toast. Expanding the collection shows the index
    // list, which is where the index now is — the claim, rather than a message about the claim.
    a.beat('and there it is');
    await a.click(
      test(`tree-toggle-${encodeTreeId('collection', state.connectionId, DB, COLLECTION)}`)
    );
    await a.read(2200);
  }
});
