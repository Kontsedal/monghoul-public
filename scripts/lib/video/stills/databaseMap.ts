/**
 * The Database Map of the demo `ecommerce` database, after a real scan.
 *
 * ## Why stills and not stories
 *
 * The map's lines, tiers and evidence are inferences from the data. A fixture is written by hand,
 * so a story could draw a map the product would never infer, and the site publishes these as the
 * picture of what the scan finds. The DATA is the claim, which is the second reason
 * `.wiki/guides/scene-stills.md` gives for a still. First run, scanning, Collections and the
 * export dialog are states, and stay stories.
 *
 * The three share one arrange and one scan; each pose ends in its own state.
 */
import type { Page } from 'playwright';
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import { type ArrangeContext, encodeTreeId, menuItem, test } from '../scene';
import { defineStill } from '../still';

const DB = 'ecommerce';

type State = { connectionId: string };

async function arrange({ trpc }: ArrangeContext): Promise<State> {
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
}

/**
 * Open the map from the database's menu and run the scan to its end.
 *
 * `wide` hides the connection tree (Mod+B) first. At a 1280px window the tree, the rail and the
 * inspector leave the map about 560px, and a four-column map fitted into that is drawn at half
 * size in the top third of its canvas.
 */
async function scanned(page: Page, state: State, wide = false) {
  await page.click(test(`tree-node-${encodeTreeId('db', state.connectionId, DB)}`), {
    button: 'right'
  });
  await page.waitForSelector(test('context-menu'));
  await page.click(menuItem('database-map'));
  await page.waitForSelector(test('map-start-scan'), { timeout: 30_000 });
  await page.click(test('map-start-scan'));
  await page.waitForSelector('button[aria-label="Scan"]', { timeout: 90_000 });
  // The layout loads on demand and the boxes settle after it.
  await page.waitForSelector(test('map-box-orders'), { timeout: 30_000 });
  if (wide) {
    await page.keyboard.press('Control+b');
    await page.waitForTimeout(600);
  }
}

export const databaseMapStill = defineStill<State>({
  // Not `database-map`: that is the video scene's id, and `scene:shot` resolves both names.
  id: 'database-map-scanned',
  description: "The demo shop's map after a real scan, with the scan's summary beside it",
  server: 'demo',
  viewport: { width: 1280, height: 800 },
  arrange,
  async pose({ page, state }) {
    await scanned(page, state, true);
  }
});

export const databaseMapInspectorStill = defineStill<State>({
  id: 'database-map-inspector',
  description: 'A verified reference selected: its evidence line by line and its $lookup',
  server: 'demo',
  viewport: { width: 1280, height: 800 },
  arrange,
  async pose({ page, state }) {
    await scanned(page, state, true);
    await page.click('[aria-label="Relationship from orders.customerId"]');
    await page.waitForSelector(test('map-inspector-relationship'), { timeout: 10_000 });
  }
});

export const databaseMapFindingsStill = defineStill<State>({
  id: 'database-map-findings',
  description: 'What the scan found worth a look, each with how much it looked at',
  server: 'demo',
  viewport: { width: 1280, height: 800 },
  clip: { selector: test('database-map') },
  arrange,
  async pose({ page, state }) {
    await scanned(page, state);
    await page.click('input[aria-label^="Findings"] + label');
    await page.waitForSelector(test('map-findings'), { timeout: 10_000 });
  }
});
