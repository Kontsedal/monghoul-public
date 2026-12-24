/**
 * Arranging the workspace: a tab dragged to an edge splits the window, tabs reorder by dragging,
 * and a favourite is dragged into a folder. The sidebar arrives arranged, as after a month of use.
 */
import type { Page } from 'playwright';
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import { defineScene, encodeTreeId, test } from '../scene';

const DB = 'ecommerce';

/** Opened on camera, in this order. Three is enough to have a workspace and few enough to follow. */
const COLLECTIONS = ['orders', 'products', 'customers'];

/** Already pinned when the video starts. A sidebar somebody has been using has these. */
const PINNED = ['orders', 'products', 'reviews'];

/** Saved before the video. Two are filed; the third stays loose for the video to drag in. */
const FAVOURITES = [
  { name: 'Revenue by month', code: "db.collection('orders').find({}).limit(50)" },
  { name: 'Refunds this week', code: "db.collection('orders').find({ status: 'refunded' })" },
  { name: 'Top customers', code: "db.collection('customers').find({}).limit(50)" }
];

/** What `sidebarTree.getBySection` returns, narrowed to the fields this scene reads. */
type Node = { id: string; name: string | null; nodeType: string; itemId: string | null };

/** The tree node of a favourite, by `itemId`: a `favorite_query` node has a NULL name. */
function nodeFor(nodes: Node[], favouriteId: string): string {
  const found = nodes.find((node) => node.itemId === favouriteId);
  if (!found) throw new Error(`no sidebar node points at favourite ${favouriteId}`);
  return found.id;
}

export default defineScene({
  id: 'workspace-layout',
  description: 'Drag a tab to an edge to split the workspace, reorder the rest, pin what you keep',
  server: 'demo',
  /** At 1280 each split panel would sit near the query tab's narrow floor. */
  viewport: { width: 1440, height: 900 },
  /** Nothing is typed, so the pointer runs quick. */
  pace: { pointer: 0.62, typing: 0.75 },
  posterAtSec: 26,

  async arrange({ trpc }) {
    const connectionId = await connectTo(trpc, {
      name: 'Production',
      uri: DEMO_URI,
      databases: DEMO_DATABASES,
      autoRunOnOpen: true
    });
    await listDatabases(trpc, connectionId);
    await listCollections(trpc, connectionId, DB);

    // The arranged sidebar: pins, folders and favourites, all setup.
    for (const pin of PINNED) {
      await trpc.providerCatalog.pin.mutate({
        connectionId,
        locator: {
          providerId: 'mongodb',
          version: 1,
          kind: 'collection',
          database: DB,
          collection: pin
        }
      });
    }
    const favouriteIds: string[] = [];
    for (const favourite of FAVOURITES) {
      const saved = (await trpc.favoriteQueries.add.mutate({
        name: favourite.name,
        connectionId,
        dbName: DB,
        code: favourite.code
      })) as { id: string };
      favouriteIds.push(saved.id);
    }

    // Nested folders, which is the part a screenshot of a tidy sidebar cannot show is nested.
    const reports = (await trpc.sidebarTree.createFolder.mutate({
      section: 'favorites',
      name: 'Reports'
    })) as { id: string };
    const weekly = (await trpc.sidebarTree.createFolder.mutate({
      section: 'favorites',
      name: 'Weekly',
      parentId: reports.id
    })) as { id: string };

    const nodes = (await trpc.sidebarTree.getBySection.query({ section: 'favorites' })) as Node[];
    const filed = favouriteIds.slice(0, 2).map((id) => nodeFor(nodes, id));
    for (const node of filed) {
      await trpc.sidebarTree.moveNode.mutate({
        id: node,
        parentId: weekly.id,
        siblingIds: filed
      });
    }

    await trpc.uiState.updateExpandedTreeItems.mutate({
      items: [encodeTreeId('connection', connectionId), encodeTreeId('db', connectionId, DB)]
    });

    const loose = nodeFor(nodes, favouriteIds[2] as string);
    return { connectionId, loose, weekly: weekly.id };
  },

  async act({ a, state, page }) {
    const collection = (name: string): string =>
      test(`tree-node-${encodeTreeId('collection', state.connectionId, DB, name)}`);

    // Opened on camera, so a viewer sees where the tabs came from.
    a.beat('a few tabs, like any afternoon');
    for (const name of COLLECTIONS) {
      await a.click(collection(name), { double: true });
      await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 500 });
    }
    await a.read(900);

    // Carry the tab into the right edge to arm a split. A delta, because the split zone exists only
    // while a tab is in the air. 1395 is 45px in, inside `splitZones.ts`'s 96px `EDGE_BAND_PX`; the
    // middle of the right half would be a move. `dragBy`'s dwell covers `SPLIT_DWELL_MS`.
    const tabs = await tabIds(page);
    const carried = tabs[1];
    if (!carried) throw new Error('expected at least two tabs to drag between');

    a.beat('carry one to the edge');
    const box = await page.locator(test(carried)).boundingBox();
    if (!box) throw new Error('the tab being dragged has no box');
    await a.dragBy(test(carried), 1395 - (box.x + box.width / 2), 430 - (box.y + box.height / 2));

    // A split adds a second tab strip, which proves the gesture landed. Counted through Playwright:
    // `scripts/` has no DOM lib.
    await page.locator(test('tab-bar')).nth(1).waitFor({ state: 'visible', timeout: 15_000 });

    a.beat('and the workspace splits where you pointed');
    await a.read(2600);

    // Reorder in the panel that still has two tabs.
    const remaining = await tabIds(page);
    const moved = remaining[0];
    if (moved) {
      a.beat('put the rest in the order you want them');
      await a.dragBy(test(moved), 190, 0);
      await a.read(1900);
    }

    a.beat('the sidebar you already built');
    await a.hover(test('sidebar-section-favorites'), 1500);

    // `Top customers` is the loose favourite; dropping it on `Weekly` files it.
    a.beat('and the same gesture files a query away');
    const target = await page.locator(test(`sidebar-node-${state.weekly}`)).boundingBox();
    const source = await page.locator(test(`sidebar-node-${state.loose}`)).boundingBox();
    if (!target || !source) throw new Error('the sidebar did not arrive arranged');
    await a.dragBy(
      test(`sidebar-node-${state.loose}`),
      target.x + target.width / 2 - (source.x + source.width / 2),
      target.y + target.height / 2 - (source.y + source.height / 2)
    );
    await a.read(2200);

    a.beat('tabs, panels and the sidebar — all of it stays where you put it');
    await a.read(2400);
  }
});

/**
 * The open tabs in strip order. Ids are made per session; the filter drops each tab's
 * `tab-close-<id>` button, which shares the prefix.
 */
async function tabIds(page: Page): Promise<string[]> {
  return page.$$eval('[data-testid="tab-bar"] [data-testid^="tab-"]', (elements) =>
    elements
      .map((element) => element.getAttribute('data-testid') ?? '')
      .filter((id) => id.startsWith('tab-') && !id.startsWith('tab-close-') && id !== 'tab-add-btn')
  );
}
