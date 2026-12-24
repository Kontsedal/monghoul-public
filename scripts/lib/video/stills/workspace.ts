/**
 * The app as a person leaves it: a connection open, a collection on screen, results in the table.
 *
 * This is the default world for `bun run scene:shot`, so it is the picture every ad-hoc capture
 * starts from. That makes its job breadth rather than a claim: the sidebar has a real tree in it,
 * the tab strip has a tab, and the result table has rows, so a `--do` step can reach almost
 * anything from here without the still having to arrange its own world first.
 *
 * `analyzeSchema` is deliberately NOT run. The hero video needs it because its whole subject is
 * the completions the analysis buys, and it costs several seconds against 500 sampled documents.
 * Nothing in a still of the workspace shows it, and this world is opened dozens of times in a
 * session of interface repair.
 */
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import { encodeTreeId, test } from '../scene';
import { defineStill } from '../still';

const DB = 'ecommerce';
const COLLECTION = 'orders';

export default defineStill({
  id: 'workspace',
  description: 'A connection open on ecommerce.orders, with results in the table',
  server: 'demo',

  async arrange({ trpc }) {
    const connectionId = await connectTo(trpc, {
      name: 'Production',
      uri: DEMO_URI,
      databases: DEMO_DATABASES,
      autoRunOnOpen: true
    });

    // The same sync the app runs on connect. Doing it here means the capture never opens on a
    // spinner, which is the one state no screenshot should show by accident.
    await listDatabases(trpc, connectionId);
    await listCollections(trpc, connectionId, DB);

    await trpc.uiState.updateExpandedTreeItems.mutate({
      items: [encodeTreeId('connection', connectionId), encodeTreeId('db', connectionId, DB)]
    });

    return { connectionId };
  },

  async pose({ page, state }) {
    const collection = test(
      `tree-node-${encodeTreeId('collection', state.connectionId, DB, COLLECTION)}`
    );
    // No tRPC call opens a tab. Every scene reaches this state by clicking, and so does this.
    await page.dblclick(collection);
    // 45s, matching the hero scene: the first query on a cold connection pays for the driver's
    // own handshake as well as the find.
    await page.waitForSelector(test('result-viewer'), { timeout: 45_000 });
  }
});
