/**
 * The first minutes on a ClickHouse server: open a table, write a read, filter from a cell.
 *
 * ## What it has to prove
 *
 * `/databases/clickhouse` first says that Monghoul lists the tables, runs a query and shows the
 * rows. `clickhouse-explain` proves a later claim, the plan. This scene proves the first one, in
 * the order a new user works: a table opened from the tree with a double-click, a statement typed
 * over the one the app wrote, the answer in the grid, and Filter by This Value on a cell.
 *
 * The filter goes into the statement's WHERE with the value as a `{name:Type}` parameter, and the
 * Query parameters strip shows above the editor. The scene only reads. The numbers are the seed's
 * (`docker/clickhouse-demo/initdb/20-events.sql`): three million events of four kinds, one every
 * seven seconds from 2026-01-01.
 */
import type { Locator, Page } from 'playwright';
import {
  clickhouseResourceRowId,
  clickhouseRevealPath
} from '../../../../src/shared/providers/clickhouse/clickhouseNavigation';
import { addMongoNeighbour, connectClickhouseDemo } from '../engines';
import { defineScene, menuItem, test } from '../scene';

const TABLE = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'table',
  database: 'demo',
  name: 'events'
} as const;

const LINES = [
  'SELECT toDate(event_time) AS day, kind, count() AS events',
  'FROM demo.events',
  'GROUP BY day, kind',
  'ORDER BY day, events DESC'
];

export default defineScene({
  id: 'clickhouse-browse-query',
  description: 'A ClickHouse table opened from the tree, a read typed and run, a cell filtered',
  server: 'clickhouse',
  pace: { pointer: 0.9, typing: 0.85 },
  posterAtSec: 43,

  async arrange({ trpc }) {
    await addMongoNeighbour(trpc);
    const connectionId = await connectClickhouseDemo(trpc, {
      name: 'Events',
      login: 'admin',
      color: '#f59e0b'
    });
    const path = clickhouseRevealPath(connectionId, TABLE);
    const [root, ...rows] = path.open;
    await trpc.uiState.updateExpandedTreeItems.mutate({ items: root ? [root] : [] });
    await trpc.uiState.setProviderNavigation.mutate({ connectionId, expanded: rows });
    return { tableRow: clickhouseResourceRowId(connectionId, TABLE) };
  },

  async act({ a, state, page }) {
    a.beat('a ClickHouse table, opened from the tree');
    await a.click(test(`tree-node-${state.tableRow}`), { double: true });
    await a.waitFor(test('provider-result-grid'), { timeoutMs: 45_000, settle: 1000 });
    // Off the tree, or the table's hover card stays over the grid while the scene reads it.
    await a.hover(test('provider-result-grid'), 1400);

    a.beat('count three million events by day and kind');
    await a.click(`${test('sql-editor')} .view-lines`);
    await a.key('Control+a');
    await a.key('Backspace');
    for (const [i, line] of LINES.entries()) {
      if (i > 0) await a.newline();
      await a.type(line, { typoRate: 0 });
    }
    await a.key('Escape');
    await a.expectEditor(LINES.join('\n'));
    await a.read(500);

    a.beat('run it');
    await a.click(test('query-run-btn'));
    await cellOf(page, 'day', 1).waitFor({ state: 'visible', timeout: 45_000 });
    await a.hover(cellOf(page, 'events', 1), 1800);

    a.beat('filter by a value from the result');
    const cell = cellOf(page, 'kind', 2);
    await a.click(cell, { button: 'right' });
    await a.waitFor(test('context-menu'), { settle: 500 });
    await a.click(menuItem('grid.filterByValue'));
    // The statement runs again with the condition, and the strip holds the value.
    await a.waitFor(test('parameter-bar'), { timeoutMs: 45_000, settle: 1200 });
    await a.hover(test('parameter-bar'), 1600);
    await a.hover(`${test('sql-editor')} .view-lines`, 2400);
    await a.hover(cellOf(page, 'events', 1), 2200);
  }
});

/** One cell of the 1-based row `row`, by its column NAME (`providerGridRow.tsx`). */
function cellOf(page: Page, column: string, row: number): Locator {
  return page.locator(test(`cell ${column}, row ${row}`));
}
