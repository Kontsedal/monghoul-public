/**
 * A Redis hash found by a SCAN pattern, one field edited, and the draft applied.
 *
 * ## What it has to prove
 *
 * `/databases/redis` says that the key browser scans with a pattern, shows a key by its type, and
 * holds an edit as a draft until Apply. A still shows a hash. The sequence shows the rest: a
 * pattern narrowing 327 keys to eleven, a hash opened as a table of fields, one value changed in
 * place, the strip counting the change, and Apply writing it.
 *
 * `user:7` is one of the 200 user hashes of the demo seed (`scripts/lib/demoSeeds/redisDemo.ts`).
 * Its `plan` is one of `free`, `pro` and `team`. Apply changes the demo server, so each take reads
 * the field first and types a plan it does not hold. `bun run demo:seed` writes the seed again.
 */
import type { Locator, Page } from 'playwright';
import {
  redisEntryRowId,
  redisResourceRowId
} from '../../../../src/shared/providers/redis/redisNavigation';
import { addMongoNeighbour, connectRedisDemo } from '../engines';
import { defineScene, test } from '../scene';

const KEY = 'user:7';
const PLANS = ['free', 'pro', 'team'];

/** A key row's id in the key list: `k:` and the key's bytes in base64 (`redisBrowser.rows.ts`). */
const keyRow = (key: string): string => `tree-node-k:${Buffer.from(key).toString('base64')}`;

export default defineScene({
  id: 'redis-key-edit',
  description: 'A Redis hash found with a SCAN pattern, one field edited, and the change applied',
  server: 'redis',
  pace: { pointer: 0.9, typing: 0.85 },
  posterAtSec: 20,

  async arrange({ trpc }) {
    await addMongoNeighbour(trpc);
    const connectionId = await connectRedisDemo(trpc, { name: 'Shop cache', color: '#ef4444' });
    const database = redisResourceRowId(connectionId, {
      version: 1,
      providerId: 'redis',
      kind: 'database',
      database: 0
    });
    await trpc.uiState.updateExpandedTreeItems.mutate({ items: [`connection:${connectionId}`] });
    await trpc.uiState.setProviderNavigation.mutate({ connectionId, expanded: [database] });
    return { browseRow: redisEntryRowId(connectionId, 0, 'browse') };
  },

  async act({ a, state, page }) {
    a.beat('a Redis database, opened in the key browser');
    await a.click(test(`tree-node-${state.browseRow}`), { double: true });
    await a.waitFor(test('redis-key-browser'), { timeoutMs: 30_000, settle: 1200 });
    await a.read(900);

    a.beat('scan for one group of users');
    await a.click(test('redis-pattern-input'));
    await a.key('Control+a');
    await a.type('user:7*', { typoRate: 0 });
    await a.key('Enter');
    // The browser opened in List mode in every take, so a click on List films a click that does
    // nothing.
    await a.waitFor(test(keyRow('user:70')), { timeoutMs: 30_000, settle: 600 });
    await a.read(1200);

    a.beat('open the hash');
    await a.click(test(keyRow(KEY)));
    await a.waitFor(test('redis-table-value'), { timeoutMs: 20_000, settle: 1200 });
    await a.read(1200);

    a.beat('change one field in place');
    const cell = planCell(page);
    await cell.waitFor({ state: 'visible', timeout: 15_000 });
    const now = (await cell.innerText()).trim();
    const plan = PLANS.find((p) => p !== now) as string;
    await a.click(cell, { double: true, dwellMs: 200 });
    await a.waitFor(test('edit-value'), { timeoutMs: 15_000, settle: 500 });
    await a.key('Control+a');
    await a.type(plan, { typoRate: 0 });
    await a.read(400);
    await a.key('Enter');
    await a.read(1400);

    a.beat('a draft, until Apply');
    await a.hover(test('redis-draft-strip'), 900);
    await a.click(test('redis-draft-apply'));
    await a.waitFor(test('redis-draft-outcome'), { timeoutMs: 30_000, settle: 1000 });

    a.beat('written to the server');
    await page.locator(test('redis-table-value')).getByText(plan, { exact: true }).waitFor();
    await a.hover(planCell(page), 2600);
  }
});

/** The value cell of the `plan` field: the cell in the row whose `field` cell reads `plan`. */
function planCell(page: Page): Locator {
  return page
    .locator(`${test('redis-table-value')} [role="row"]`)
    .filter({ has: page.getByText('plan', { exact: true }) })
    .locator('[data-testid^="cell value"]');
}
