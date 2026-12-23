/**
 * One whole workspace per engine: the tree open, a read in the draft, its rows in the grid.
 *
 * ## What each one has to prove
 *
 * The lead picture of `/databases/<engine>/` on the site answers the first question of a person
 * who looks for a client for that engine: does it list my tables, run my query and show the rows.
 * The Storybook stories of a draft show one pane with a hand-written fixture. `Tab Views/Clickhouse
 * Draft` is a table of value types with three rows, which proves the grid keeps every digit and
 * nothing else. These stills show the whole window on the demo servers, so the tree, the statement
 * and the rows belong together.
 *
 * Each still only reads. The SQL engines run one SELECT, and Redis scans and opens one key.
 */
import type { Page } from 'playwright';
import {
  clickhouseResourceRowId,
  clickhouseRevealPath
} from '../../../../src/shared/providers/clickhouse/clickhouseNavigation';
import {
  postgresqlResourceRowId,
  postgresqlRevealPath
} from '../../../../src/shared/providers/postgresql/postgresqlNavigation';
import {
  redisEntryRowId,
  redisResourceRowId
} from '../../../../src/shared/providers/redis/redisNavigation';
import { sqliteResourceRowId } from '../../../../src/shared/providers/sqlite/sqliteNavigation';
import {
  addMongoNeighbour,
  connectClickhouseDemo,
  connectPostgresqlDemo,
  connectRedisDemo,
  connectSqliteFile,
  sqliteDemoFile
} from '../engines';
import { test } from '../scene';
import { defineStill } from '../still';

/**
 * Open a table from the tree, replace the draft's text, run it, and wait for the answer.
 *
 * Each line goes in as one paste, so the editor closes no bracket. After Enter the editor repeats
 * the indent of the line before, so the helper deletes that indent and each line keeps its own.
 * `answerHeader` is a column that only the new statement returns, because the grid of the first
 * read stays on screen while the second one runs.
 */
async function runInDraft(
  page: Page,
  tableRow: string,
  lines: string[],
  answerHeader: string
): Promise<void> {
  await page.dblclick(test(`tree-node-${tableRow}`));
  await page.waitForSelector(test('provider-result-grid'), { timeout: 45_000 });
  await page.click(`${test('sql-editor')} .view-lines`);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  for (const [i, line] of lines.entries()) {
    if (i > 0) {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Shift+Home');
      await page.keyboard.press('Delete');
    }
    await page.keyboard.insertText(line);
  }
  await page.keyboard.press('Escape');
  await page.click(test('query-run-btn'));
  await page
    .getByTestId('provider-result-grid')
    .getByText(answerHeader)
    .first()
    .waitFor({ timeout: 45_000 });
  // The grid paints its rows a moment after the header.
  await page.waitForTimeout(600);
}

const CLICKHOUSE_TABLE = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'table',
  database: 'demo',
  name: 'events'
} as const;

const CLICKHOUSE_READ = [
  'SELECT toDate(event_time) AS day, kind, count() AS events,',
  '  uniq(user_id) AS users, round(sum(amount), 2) AS revenue',
  'FROM demo.events',
  "WHERE event_time >= '2026-03-01'",
  'GROUP BY day, kind',
  'ORDER BY day, events DESC'
];

export const clickhouseWorkspaceStill = defineStill({
  id: 'clickhouse-workspace',
  description: 'ClickHouse: the demo tree open, events counted by day and kind, rows in the grid',
  server: 'clickhouse',

  async arrange({ trpc }) {
    await addMongoNeighbour(trpc);
    const connectionId = await connectClickhouseDemo(trpc, {
      name: 'Events',
      login: 'admin',
      color: '#f59e0b'
    });
    const path = clickhouseRevealPath(connectionId, CLICKHOUSE_TABLE);
    const [root, ...rows] = path.open;
    const tableRow = clickhouseResourceRowId(connectionId, CLICKHOUSE_TABLE);
    await trpc.uiState.updateExpandedTreeItems.mutate({ items: root ? [root] : [] });
    // The table row is open too, so the tree shows the columns with their key marks.
    await trpc.uiState.setProviderNavigation.mutate({
      connectionId,
      expanded: [...rows, tableRow]
    });
    return { tableRow };
  },

  async pose({ page, state }) {
    await runInDraft(page, state.tableRow, CLICKHOUSE_READ, 'revenue');
  }
});

const POSTGRESQL_TABLE = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'sales',
  name: 'orders'
} as const;

const POSTGRESQL_READ = [
  'SELECT c.name, c.country, count(*) AS orders, sum(o.total) AS spent',
  'FROM sales.orders o',
  'JOIN sales.customers c ON c.id = o.customer_id',
  "WHERE o.status <> 'cancelled'",
  'GROUP BY c.id',
  'ORDER BY spent DESC'
];

export const postgresqlWorkspaceStill = defineStill({
  id: 'postgresql-workspace',
  description: 'PostgreSQL: the sales schema open, orders joined to customers, rows in the grid',
  server: 'postgresql',

  async arrange({ trpc }) {
    await addMongoNeighbour(trpc);
    const connectionId = await connectPostgresqlDemo(trpc, {
      name: 'Shop',
      login: 'admin',
      color: '#3b82f6'
    });
    const path = postgresqlRevealPath(connectionId, POSTGRESQL_TABLE);
    const [root, ...rows] = path.open;
    const tableRow = postgresqlResourceRowId(connectionId, POSTGRESQL_TABLE);
    await trpc.uiState.updateExpandedTreeItems.mutate({ items: root ? [root] : [] });
    await trpc.uiState.setProviderNavigation.mutate({
      connectionId,
      expanded: [...rows, tableRow]
    });
    return { tableRow };
  },

  async pose({ page, state }) {
    await runInDraft(page, state.tableRow, POSTGRESQL_READ, 'spent');
  }
});

const SQLITE_READ = [
  'SELECT c.name, c.country, count(*) AS orders, round(sum(o.total), 2) AS spent',
  'FROM orders o',
  'JOIN customers c ON c.id = o.customer_id',
  "WHERE o.status <> 'cancelled'",
  'GROUP BY c.id',
  'ORDER BY spent DESC'
];

const SQLITE_TABLE = { version: 1, providerId: 'sqlite', kind: 'table', name: 'orders' } as const;

export const sqliteWorkspaceStill = defineStill({
  id: 'sqlite-workspace',
  description:
    'SQLite: the file’s tables in the tree, orders joined to customers, rows in the grid',
  server: 'sqlite',

  async arrange({ trpc, sidecar }) {
    await addMongoNeighbour(trpc);
    const connectionId = await connectSqliteFile(trpc, sidecar, {
      name: 'shop.sqlite',
      path: sqliteDemoFile(),
      color: '#10b981'
    });
    const tableRow = sqliteResourceRowId(connectionId, SQLITE_TABLE);
    await trpc.uiState.updateExpandedTreeItems.mutate({ items: [`connection:${connectionId}`] });
    await trpc.uiState.setProviderNavigation.mutate({ connectionId, expanded: [tableRow] });
    return { tableRow };
  },

  async pose({ page, state }) {
    await runInDraft(page, state.tableRow, SQLITE_READ, 'spent');
  }
});

/** A key row's id in the key list: `k:` and the key's bytes in base64 (`redisBrowser.rows.ts`). */
const keyRow = (key: string): string => `tree-node-k:${Buffer.from(key).toString('base64')}`;

export const redisWorkspaceStill = defineStill({
  id: 'redis-workspace',
  description: 'Redis: db0 in folders by the separator, and the sorted set leaderboard:global open',
  server: 'redis',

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

  async pose({ page, state }) {
    await page.dblclick(test(`tree-node-${state.browseRow}`));
    await page.waitForSelector(test('redis-key-browser'), { timeout: 30_000 });
    // The browser scans by itself when it opens. The list draws only the rows in view.
    await page.getByTestId('redis-key-list').getByText('hash').first().waitFor({ timeout: 30_000 });
    // The segment's test id is on its hidden radio input, so the still clicks the label.
    await page.getByTestId('redis-list-head').getByText('Grouped', { exact: true }).click();
    // A folder row's id is `g:` and its prefix with the separator, in base64. A click gives it the
    // focus, and the right arrow opens it, as in every tree of the app.
    await page.click(test(`tree-node-g:${Buffer.from('leaderboard:').toString('base64')}`));
    await page.keyboard.press('ArrowRight');
    await page.click(test(keyRow('leaderboard:global')));
    await page.waitForSelector(test('redis-table-value'), { timeout: 20_000 });
  }
});
