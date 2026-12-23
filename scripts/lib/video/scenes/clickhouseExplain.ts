/**
 * A ClickHouse read explained twice: once off the sorting key, once on it.
 *
 * ## What it has to prove
 *
 * `/databases/clickhouse` says that Explain shows what the primary key skipped, in parts and
 * granules. A still can show one plan. The claim is the difference between two: the same read of
 * `demo.events`, filtered on `user_id`, reads 368 of 371 granules, because `user_id` is the second
 * column of the sorting key. Filtered on one day of `event_time`, the first column and the
 * partition key, it reads 1 of 11 parts and 3 granules. The viewer sees the plan change under one
 * edited line.
 *
 * Explain runs `EXPLAIN indexes = 1` on the server, so nothing is read and nothing is written. The
 * numbers are the seed's (`docker/clickhouse-demo/initdb/20-events.sql`): three million events
 * from 2026-01-01, one every seven seconds.
 */
import {
  clickhouseResourceRowId,
  clickhouseRevealPath
} from '../../../../src/shared/providers/clickhouse/clickhouseNavigation';
import { addMongoNeighbour, connectClickhouseDemo } from '../engines';
import { defineScene, test } from '../scene';

const TABLE = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'table',
  database: 'demo',
  name: 'events'
} as const;

const OFF_KEY = 'WHERE user_id = 42';
const ON_KEY = "WHERE event_time >= '2026-03-14' AND event_time < '2026-03-15'";

/** The query, line by line. The third line is the one the scene changes. */
const LINES = ['SELECT kind, count() AS events', 'FROM demo.events', OFF_KEY, 'GROUP BY kind'];

export default defineScene({
  id: 'clickhouse-explain',
  description: 'A ClickHouse read explained off and on the sorting key: 368 granules, then 3',
  server: 'clickhouse',
  pace: { pointer: 0.9, typing: 0.85 },
  posterAtSec: 46,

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
    a.beat('three million events in ClickHouse');
    await a.click(test(`tree-node-${state.tableRow}`), { double: true });
    await a.waitFor(test('provider-result-grid'), { timeoutMs: 45_000, settle: 1000 });
    await a.read(800);

    a.beat('count them by kind for one user');
    await a.click(`${test('sql-editor')} .view-lines`);
    await a.key('Control+a');
    await a.key('Backspace');
    for (const [i, line] of LINES.entries()) {
      if (i > 0) await a.newline();
      await a.type(line, { typoRate: 0 });
    }
    await a.key('Escape');
    await a.expectEditor(LINES.join('\n'));
    await a.read(600);

    a.beat('explain it: the key cannot skip much');
    await a.click(test('query-explain-btn'));
    await a.waitFor(test('plan-tree'), { timeoutMs: 30_000, settle: 1200 });
    await page
      .getByTestId('plan-tree')
      .getByText(/[\d,]+ \/ [\d,]+/)
      .first()
      .waitFor();
    await a.read(1600);
    await a.hover(test('explain-insights'), 2200);

    a.beat('filter on the first column of the key instead');
    await a.click(`${test('sql-editor')} .view-lines`);
    await a.key('Control+Home');
    await a.key('ArrowDown');
    await a.key('ArrowDown');
    await a.key('Home');
    await a.key('Shift+End');
    await a.read(500);
    await a.type(ON_KEY, { typoRate: 0 });
    await a.key('Escape');
    await a.expectEditor([LINES[0], LINES[1], ON_KEY, LINES[3]].join('\n'));
    await a.read(600);

    a.beat('one part, a few granules');
    await a.click(test('query-explain-btn'));
    await a.waitFor(test('plan-tree'), { timeoutMs: 30_000, settle: 1200 });
    await page
      .getByTestId('plan-tree')
      .getByText(/[\d,]+ \/ [\d,]+/)
      .first()
      .waitFor();
    await a.read(1800);
    await a.hover(test('explain-insights'), 2800);
  }
});
