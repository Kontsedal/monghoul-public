/**
 * Map a database nobody explained: scan it, confirm the one link the scan could only guess, and
 * follow a finding into the index it asks for.
 *
 * ## Why it opens on the scan
 *
 * The site's claim for this page is that the references are drawn from the data and checked
 * against it. The scan filling the map in is the proof of the first half, and the inspector's
 * evidence of the second, so the video starts at the first-run screen and not on a finished map.
 *
 * ## What the demo data gives it
 *
 * `scripts/lib/demoSeeds/ecommerce.ts` seeds one reference with a name that points at no
 * collection, `inventory_logs.source`, which the map can only call Likely, and it leaves
 * `reviews.customerId` without an index, which the map lists as a finding. Both are there for this
 * scene.
 *
 * ## What it changes, and puts back
 *
 * Confirming the link writes only the temporary sidecar database. Creating the index writes the
 * demo MongoDB, so `cleanup` drops it again: a second take has the finding to follow.
 *
 * FEATURES.md §9.6.
 */
import { MongoClient } from 'mongodb';
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import { defineScene, encodeTreeId, menuItem, test } from '../scene';

const DB = 'ecommerce';
const INDEX = 'customerId_1';

export default defineScene({
  id: 'database-map',
  description: 'Scan a database, confirm a guessed reference, and index what the findings ask for',
  server: 'demo',
  posterAtSec: 16,

  async arrange({ trpc }) {
    const connectionId = await connectTo(trpc, {
      name: 'Production',
      uri: DEMO_URI,
      databases: DEMO_DATABASES
    });
    await listDatabases(trpc, connectionId);
    await listCollections(trpc, connectionId, DB);
    await trpc.uiState.updateExpandedTreeItems.mutate({
      items: [encodeTreeId('connection', connectionId)]
    });
    return { connectionId };
  },

  async act({ a, state }) {
    const database = test(`tree-node-${encodeTreeId('db', state.connectionId, DB)}`);

    a.beat('a database you did not design');
    await a.click(database, { button: 'right' });
    await a.waitFor(test('context-menu'), { settle: 500 });
    await a.click(menuItem('database-map'));
    await a.waitFor(test('map-first-run'), { settle: 1400 });

    a.beat('scan it: a sample of every collection, checked against the data');
    await a.click(test('map-start-scan'));
    // The map fills in as each collection finishes; the scan's own button reads Scan again once
    // it is done.
    await a.waitFor('button[aria-label="Scan"]', { timeoutMs: 90_000, settle: 1800 });
    // One step closer: the fit leaves the six boxes small in the middle of the canvas, and the
    // site plays this at 720px, where their fields were too small to read (site audit, 2026-11-09).
    await a.click('button[aria-label="Zoom in"]');
    await a.read(1600);

    a.beat('one link the scan could only guess');
    await a.click('[aria-label="Relationship from inventory_logs.source"]');
    await a.read(2600);

    a.beat('you know it is right: confirm it');
    await a.click(test('map-confirm'));
    await a.read(1400);

    a.beat('what the sample showed');
    await a.click('input[aria-label^="Findings"] + label');
    await a.waitFor(test('map-findings'), { settle: 1200 });
    await a.read(1800);

    a.beat('follow a finding into the index it asks for');
    await a.click(`${test('finding-no-index:reviews:customerId')} button`);
    await a.waitFor(test('create-index-modal'), { settle: 1200 });
    await a.read(900);
    await a.click(test('create-index-submit'));
    await a.read(1600);

    a.beat('scan again, and the finding is gone');
    await a.click('button[aria-label="Scan"]');
    await a.waitFor('button[aria-label="Scan"]', { timeoutMs: 90_000, settle: 1600 });
    await a.read(2200);
  },

  async cleanup() {
    const client = new MongoClient(DEMO_URI);
    try {
      await client.connect();
      await client
        .db(DB)
        .collection('reviews')
        .dropIndex(INDEX)
        .catch(() => undefined);
    } finally {
      await client.close();
    }
  }
});
