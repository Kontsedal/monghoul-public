/**
 * A PostgreSQL table edited in the result grid, reviewed as a diff, and applied.
 *
 * ## What it has to prove
 *
 * `/databases/postgresql` says that a grid edit is a draft: nothing reaches the server until the
 * user reads the change and applies it, and Apply runs the batch in one transaction. A still shows
 * the review table. It cannot show the order of events: a cell changed in place, the strip
 * counting the changes, the review naming each old value beside its new one, one change dropped
 * there, and the rest written.
 *
 * The table is `scratch.tickets`, which the demo seed made for grid edits. The login is
 * `demo_writer`, which may write in `scratch` only, so the tree on camera is a writer's tree.
 *
 * ## The scene writes, so each take reads before it types
 *
 * Apply changes two rows of the demo server, and a second take opens on the first take's values.
 * A take that types the value already in a cell films an edit that changes nothing. So `nextValue`
 * reads the cell and picks a value that differs from it. Every write goes through the app, on
 * camera; `bun run demo:up` brings back the seed's rows.
 */
import type { Locator, Page } from 'playwright';
import {
  postgresqlResourceRowId,
  postgresqlRevealPath
} from '../../../../src/shared/providers/postgresql/postgresqlNavigation';
import { addMongoNeighbour, connectPostgresqlDemo } from '../engines';
import type { Human } from '../human';
import { defineScene, test } from '../scene';

const TABLE = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'scratch',
  name: 'tickets'
} as const;

/** Two titles for the first row. A take types the one the cell does not hold. */
const TITLES = ['Update the winter price list', 'Update the spring price list'];

export default defineScene({
  id: 'postgresql-grid-edit',
  description:
    'PostgreSQL rows edited in the grid, reviewed as a diff, one dropped, the rest applied',
  server: 'postgresql',
  pace: { pointer: 0.9, typing: 0.85 },
  posterAtSec: 20,

  async arrange({ trpc }) {
    await addMongoNeighbour(trpc);
    const connectionId = await connectPostgresqlDemo(trpc, {
      name: 'Shop (writer)',
      login: 'writer',
      color: '#3b82f6'
    });
    // The root row is saved with every other tree row. The database and schema rows are a SQL
    // connection's own navigation rows, which the sidebar saves under the connection.
    const path = postgresqlRevealPath(connectionId, TABLE);
    const [root, ...rows] = path.open;
    await trpc.uiState.updateExpandedTreeItems.mutate({ items: root ? [root] : [] });
    await trpc.uiState.setProviderNavigation.mutate({ connectionId, expanded: rows });
    return { tableRow: postgresqlResourceRowId(connectionId, TABLE) };
  },

  async act({ a, state, page }) {
    a.beat('a PostgreSQL table, opened from the tree');
    await a.click(test(`tree-node-${state.tableRow}`), { double: true });
    await a.waitFor(test('provider-result-grid'), { timeoutMs: 45_000, settle: 1000 });

    // Browse reads with no ORDER BY, and PostgreSQL gives an updated row back last. Without the
    // order, the second take opened on T-1003, and after Apply the read moved the edited rows
    // below the fold, so the last frame showed no change at all.
    a.beat('sorted by its key');
    await a.click(`${test('sql-editor')} .view-lines`);
    await a.key('Control+End');
    await a.newline();
    await a.type('ORDER BY code', { typoRate: 0 });
    await a.key('Escape');
    await a.key('Control+Enter');
    await page.locator(test('cell code, row 1')).getByText('T-1001').waitFor({ timeout: 30_000 });
    await a.read(1000);

    a.beat('change a title in place');
    const title = cellOf(page, 'title', 1);
    await editCell(a, title, await nextValue(title, (now) => TITLES.find((t) => t !== now)));
    await a.read(1200);

    a.beat('and two priorities');
    const first = cellOf(page, 'priority', 2);
    await editCell(a, first, await nextValue(first, otherPriority));
    await a.read(500);
    const second = cellOf(page, 'priority', 3);
    await editCell(a, second, await nextValue(second, otherPriority));
    await a.read(1400);

    a.beat('nothing is written yet: review the draft');
    await a.click(test('draft-review'));
    await a.waitFor(test('review-table'), { timeoutMs: 20_000, settle: 1400 });
    await a.read(2600);

    a.beat('drop one change');
    await a.click(test('review-discard 2'));
    await a.read(2000);

    a.beat('apply the rest in one transaction');
    await a.click(test('review-apply'));
    await a.waitFor(test('apply-outcome'), { timeoutMs: 30_000, settle: 1400 });
    await a.read(1200);

    a.beat('the table reads the new values');
    await a.hover(cellOf(page, 'title', 1), 1600);
    await a.hover(cellOf(page, 'priority', 2), 1800);
  }
});

/**
 * One cell of the 1-based row `row`, by its column NAME: `providerGridRow.tsx` names a cell
 * `cell <column>, row <n>`. A name, not an index, because the column order is the result's.
 */
function cellOf(page: Page, column: string, row: number): Locator {
  return page.locator(test(`cell ${column}, row ${row}`));
}

/** A priority from 1 to 5 that is not the one in the cell. */
function otherPriority(now: string): string {
  const value = Number.parseInt(now, 10);
  return String(Number.isNaN(value) ? 1 : (value % 5) + 1);
}

/** The value to type, picked from the cell's text now. */
async function nextValue(
  cell: Locator,
  pick: (now: string) => string | undefined
): Promise<string> {
  await cell.waitFor({ state: 'visible', timeout: 20_000 });
  const now = (await cell.innerText()).trim();
  const value = pick(now);
  if (value === undefined) throw new Error(`no value to type over "${now}"`);
  return value;
}

/** Open the cell, replace its text, and stage it with Enter. */
async function editCell(a: Human, cell: Locator, value: string): Promise<void> {
  await a.click(cell, { double: true, dwellMs: 200 });
  await a.waitFor(test('edit-value'), { timeoutMs: 15_000, settle: 500 });
  await a.key('Control+a');
  await a.type(value, { typoRate: 0 });
  await a.read(400);
  await a.key('Enter');
}
