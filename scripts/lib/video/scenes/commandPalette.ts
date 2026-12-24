/**
 * One box that searches everything you have open and everything you could open.
 *
 * ## Why this one is a video and the rest of `/product/workspace` is not
 *
 * Panels, detached windows and hover previews are states, and a screenshot of a state is the whole
 * of it. The palette is not a state. What it is FOR is the narrowing: fifty rows across two
 * connections become four as you type, grouped by what they are, and then one keystroke puts you
 * inside one of them. A still of an open palette shows a list. It cannot show that the list came
 * from nowhere and went somewhere.
 *
 * So the scene is built around the two things a still cannot carry:
 *
 * 1. The list SHRINKING, from every collection in two connections down to the ones that match.
 * 2. The LANDING. Enter, and a tab is open on the collection with its documents in it — no tree
 *    to expand, no connection to pick.
 *
 * The `>` prefix is in the middle because it answers the question the first half raises: the same
 * box reaches the commands too, so there is nothing else to learn.
 *
 * Two connections rather than one, because "searches across your connections" is a
 * claim that needs two to be visible at all.
 *
 * FEATURES.md §2.5 (the command palette).
 */
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import { defineScene, encodeTreeId, test } from '../scene';

const DB = 'ecommerce';

/**
 * Typed in two halves so the narrowing happens twice, on camera.
 *
 * `or` matches broadly — orders, reorders, several databases — and `ders` cuts it to one thing.
 * One long word typed straight through narrows once at the end and shows a list appearing rather
 * than a list closing in.
 */
const SEARCH = { first: 'or', rest: 'ders' };

/** The databases both connections have expanded. `orders` exists in two of them, which is the point. */
const SYNCED = ['ecommerce', 'blog_cms'];

export default defineScene({
  id: 'command-palette',
  description: 'One box over every connection, database, collection and tab, and one keystroke in',
  server: 'demo',
  posterAtSec: 12,

  async arrange({ trpc }) {
    // Two connections against the same instance, named and coloured as a person's would be. The
    // palette's rows carry the connection's colour, which is what makes "across your connections"
    // readable rather than asserted.
    const production = await connectTo(trpc, {
      name: 'Production',
      uri: DEMO_URI,
      color: '#e0533d',
      databases: DEMO_DATABASES,
      autoRunOnOpen: true
    });
    const staging = await connectTo(trpc, {
      name: 'Staging',
      uri: DEMO_URI,
      color: '#3d8ae0',
      databases: DEMO_DATABASES,
      autoRunOnOpen: true
    });

    // The palette searches the CACHED tree, so a database nobody has expanded has no collections
    // to find. Syncing here is what a person's second day looks like, and without it the video
    // would demonstrate an empty index.
    for (const connectionId of [production, staging]) {
      await listDatabases(trpc, connectionId);
      for (const dbName of SYNCED) {
        await listCollections(trpc, connectionId, dbName);
      }
    }

    // The palette draws a PREVIEW beside the highlighted row, and with nothing cached it reads
    // "No stats or schema cached for this collection yet" — a panel apologising, on camera, in the
    // one frame the video holds longest. Every row the search can highlight is warmed here.
    for (const connectionId of [production, staging]) {
      for (const dbName of SYNCED) {
        await trpc.connectionTree.calculateCollectionStats
          .mutate({ connectionId, dbName, collectionName: 'orders' })
          .catch(() => undefined);
        await trpc.connectionTree.analyzeSchema
          .mutate({
            connectionId,
            dbName,
            collectionName: 'orders',
            sampleSize: 100
          })
          .catch(() => undefined);
      }
    }

    await trpc.uiState.updateExpandedTreeItems.mutate({
      items: [encodeTreeId('connection', production), encodeTreeId('db', production, DB)]
    });

    return { production, staging };
  },

  async act({ a, state }) {
    // Two tabs open BEFORE the palette, and they are not decoration. "Everything you have open"
    // is half the claim, and with an empty workspace the Open Tabs group does not exist — the
    // first take searched a workspace with nothing in it and proved only that it can list
    // collections. It also means the video opens on the app rather than on a blank panel.
    a.beat('a workspace with two clusters in it');
    await a.click(test(`tree-node-${encodeTreeId('collection', state.production, DB, 'orders')}`), {
      double: true
    });
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 700 });
    await a.click(
      test(`tree-node-${encodeTreeId('collection', state.production, DB, 'products')}`),
      { double: true }
    );
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 1100 });

    a.beat('one box for all of it');
    await a.key('Control+k');
    await a.waitFor(test('command-palette'), { settle: 1100 });

    a.beat('start typing');
    await a.type(SEARCH.first, { medianMs: 150, typoRate: 0 });
    await a.read(1300);

    a.beat('and it narrows — collections, tabs, databases, grouped');
    await a.type(SEARCH.rest, { medianMs: 150, typoRate: 0 });
    await a.read(1900);

    a.beat('or keep only one kind');
    await a.click(test('command-palette-pill-Objects'));
    await a.read(1600);

    // The prefix is the palette's second half and the reason it replaces two things rather than
    // one. Select-all first: the search box holds `orders` and typing would append to it.
    a.beat('the same box reaches the commands');
    await a.key('Control+a');
    await a.type('>', { typoRate: 0 });
    await a.read(1500);
    // `tab`, and it has to be a word the catalog actually holds. A first take typed `theme` and
    // filmed "No results found" — there is no theme command, because the theme control is in the
    // footer and was never given a chord. `tab` returns five rows with their real shortcuts, which
    // is what the prefix is for.
    await a.type('tab', { medianMs: 150, typoRate: 0 });
    await a.read(1900);

    a.beat('back to where we were');
    await a.key('Control+a');
    await a.type('orders', { medianMs: 140, typoRate: 0 });
    await a.read(1200);

    // Enter takes the highlighted row, which is the top one. The keyboard path is the point: from
    // "I want orders" to a populated table without the pointer moving once.
    a.beat('one keystroke in');
    await a.key('Enter');
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 1400 });
    await a.read(2200);
  }
});
