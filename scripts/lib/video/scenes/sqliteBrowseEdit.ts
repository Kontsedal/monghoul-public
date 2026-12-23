/**
 * A SQLite file browsed and edited in the grid, applied, and read again.
 *
 * ## What it has to prove
 *
 * `/databases/sqlite` says that a SQLite file opens as a connection, with the same tree, grid and
 * draft as a server. A still shows a table. The sequence shows the rest: a table opened from the
 * file's tree, two cells changed in place, the strip counting them, Apply writing them into the
 * file, and the read that follows Apply showing the new values from the file.
 *
 * The file is a new copy of the demo shop for each take (`sqliteDemoFile`), so a take always edits
 * the seed's values and never changes `demo-data/shop.sqlite`. `products` is a STRICT table with a
 * CHECK on `price`, and its `id` is the rowid, so each row is editable by its key.
 */
import type { Locator, Page } from 'playwright';
import { sqliteResourceRowId } from '../../../../src/shared/providers/sqlite/sqliteNavigation';
import { addMongoNeighbour, connectSqliteFile, sqliteDemoFile } from '../engines';
import type { Human } from '../human';
import { defineScene, test } from '../scene';

const TABLE = { version: 1, providerId: 'sqlite', kind: 'table', name: 'products' } as const;

export default defineScene({
  id: 'sqlite-browse-edit',
  description: 'A SQLite file browsed, two cells edited, applied, and read back from the file',
  server: 'sqlite',
  pace: { pointer: 0.9, typing: 0.85 },
  posterAtSec: 22,

  async arrange({ trpc, sidecar }) {
    await addMongoNeighbour(trpc);
    const connectionId = await connectSqliteFile(trpc, sidecar, {
      name: 'shop.sqlite',
      path: sqliteDemoFile(),
      color: '#10b981'
    });
    // A SQLite tree is one list under the connection, so only the root is opened.
    await trpc.uiState.updateExpandedTreeItems.mutate({ items: [`connection:${connectionId}`] });
    return { tableRow: sqliteResourceRowId(connectionId, TABLE) };
  },

  async act({ a, state, page }) {
    a.beat('a SQLite file, opened like a server');
    await a.click(test(`tree-node-${state.tableRow}`), { double: true });
    await a.waitFor(test('provider-result-grid'), { timeoutMs: 45_000, settle: 600 });
    // Off the tree, or the table's hover card stays over the grid while the scene reads it.
    await a.hover(test('provider-result-grid'), 1000);

    a.beat('a new price');
    await editCell(a, cellOf(page, 'price', 1), '24.99');
    await a.read(1000);

    a.beat('and a new name');
    await editCell(a, cellOf(page, 'name', 2), 'Spiral Notebook A');
    await a.read(1400);

    a.beat('two changes in the draft, then Apply');
    await a.hover(test('draft-strip'), 900);
    await a.click(test('draft-apply'));
    await a.waitFor(test('apply-outcome'), { timeoutMs: 30_000, settle: 1000 });

    // Apply reads the rows again from the file, so the grid after it is the file's own answer.
    a.beat('the file holds the new values');
    await cellOf(page, 'name', 2).getByText('Spiral Notebook A').waitFor({ timeout: 15_000 });
    await a.hover(cellOf(page, 'price', 1), 1600);
    await a.hover(cellOf(page, 'name', 2), 2200);
  }
});

/** One cell of the 1-based row `row`, by its column NAME (`providerGridRow.tsx`). */
function cellOf(page: Page, column: string, row: number): Locator {
  return page.locator(test(`cell ${column}, row ${row}`));
}

/** Open the cell, replace its text, and stage it with Enter. */
async function editCell(a: Human, cell: Locator, value: string): Promise<void> {
  await cell.waitFor({ state: 'visible', timeout: 20_000 });
  await a.click(cell, { double: true, dwellMs: 200 });
  await a.waitFor(test('edit-value'), { timeoutMs: 15_000, settle: 500 });
  await a.key('Control+a');
  await a.type(value, { typoRate: 0 });
  await a.read(400);
  await a.key('Enter');
}
