/**
 * The home film's one take: a customer paid, their order still says pending, and a person and
 * their assistant follow it through four databases in one window.
 *
 * The person finds the order in MongoDB. The assistant, a real MCP client, reads the payment in
 * PostgreSQL, the job in Redis and the job's history in ClickHouse. It checks that every failed
 * order was paid, then asks to write the fix.
 * Every query waits for the person, and the fix lands on a write-protected database, so its card
 * asks for the override as well. The order numbers in the fix come from the PostgreSQL answer.
 *
 * The film draws the support message and the request to the assistant itself: the app has neither.
 * `oneBugWorld.ts` holds the data. Beat labels are the film's contract, as in `heroFilm.ts`.
 */
import type { Locator } from 'playwright';
import { connectTo, DEMO_URI, listCollections, listDatabases } from '../../arrange';
import {
  connectClickhouseDemo,
  connectPostgresqlDemo,
  connectRedisDemo,
  connectSqliteFile,
  sqliteDemoFile
} from '../../engines';
import type { Human } from '../../human';
import { type Assistant, attachAssistant, enableMcp } from '../../mcpDriver';
import { defineScene, encodeTreeId, test } from '../../scene';
import { clearOneBug, FIRST_ORDER, ORDER, plantOneBug, STUCK } from './oneBugWorld';

const DB = 'shop';

/** The query the app writes when a collection opens, with the filter the person types. */
const FIND = `db.collection('orders').find({ orderNumber: '${ORDER}' }).project({}).sort({ _id: -1 }).limit(100)`;

const PAYMENT = `SELECT order_number, amount, status, captured_at
FROM billing.payments
WHERE order_number = '${ORDER}'`;

const JOB = `HGETALL job:mark-order-paid:${ORDER}`;

const FAILURES = `SELECT
  toStartOfInterval(ts, INTERVAL 2 MINUTE) AS time,
  order_number,
  error
FROM ops.job_events
WHERE job = 'mark-order-paid' AND result = 'failed'
  AND ts > now() - INTERVAL 1 DAY
ORDER BY ts`;

/** Were all of them paid? The range holds the orders ClickHouse named, and no other. */
const ALL_PAID = `SELECT order_number, amount, status, captured_at
FROM billing.payments
WHERE order_number BETWEEN '${FIRST_ORDER}' AND '${ORDER}'
  AND status = 'captured'
ORDER BY order_number DESC`;

/** The write the assistant asks for: the paid orders by number, and only while still pending. */
export function fixFor(orders: readonly string[]): string {
  const rows: string[] = [];
  for (let i = 0; i < orders.length; i += 5) {
    rows.push(
      `  ${orders
        .slice(i, i + 5)
        .map((o) => `'${o}'`)
        .join(', ')}`
    );
  }
  return `const paid = [
${rows.join(',\n')}
];

return db.collection('orders').updateMany(
  { orderNumber: { $in: paid }, status: 'pending' },
  { $set: { status: 'confirmed', updatedAt: new Date() } }
);`;
}

/** Saved before the film, so the sidebar is one that somebody works in. */
const SAVED = [
  ['Orders today', "db.collection('orders').find({}).sort({ createdAt: -1 })"],
  ['Refunds this week', "db.collection('orders').find({ status: 'refunded' })"],
  ['Low stock', "db.collection('products').find({ stock: { $lt: 10 } })"]
] as const;

/** One query the assistant asks to run. */
type Request = { key: string; title: string; connectionId: string; request: object };

/** Point at a cell from its lower right corner, so the pointer does not cover the value. */
async function restBeside(a: Human, cell: Locator): Promise<void> {
  const box = await cell.boundingBox();
  if (!box) throw new Error('the cell to point at is not on screen');
  await a.moveTo({ x: box.x + box.width * 0.8, y: box.y + box.height * 0.7 });
}

/** A cell of a result that holds a text. */
const cell = (text: string): string => `.tv-cell:has-text("${text}")`;

type Beats = { opens: string; asks: string; approve: string; answer: string };

/** One request, from the card to the answer on screen. Returns the operation and its tab. */
async function askAndApprove(
  a: Human,
  assistant: Assistant,
  generation: string,
  { key, title, connectionId, request }: Request,
  beats: Beats,
  /** `shows` is on screen when the answer is. */
  read: { code: number; answer: number; shows: string; override?: boolean }
): Promise<{ operationId: string; tabId: string }> {
  const operationId = `${generation}.film-${key}`;
  // The film cuts from here to `asks`, so the tab's load is not in it.
  a.beat(beats.opens);
  const pending = assistant.ask('query_execute', {
    operationId,
    connectionId,
    request: { version: 1, ...request },
    presentation: { mode: 'tab', title }
  });
  pending.catch(() => {});

  await a.waitFor(test('mcp-approval-card'), { timeoutMs: 45_000 });
  await a.waitFor(test('review-banner'), { timeoutMs: 45_000, settle: 500 });
  a.beat(beats.asks);
  await a.read(read.code);
  if (read.override) {
    a.beat('override the protection');
    await a.click(test('mcp-approval-override-protection'));
    await a.read(700);
  }
  await a.hover(test('mcp-approval-approve'), 350);
  a.beat(beats.approve);
  await a.click(test('mcp-approval-approve'));

  const answer = JSON.parse(await pending) as { tabId?: string };
  if (!answer.tabId) throw new Error(`"${title}" answered no tab: ${JSON.stringify(answer)}`);
  await settled(assistant, operationId);
  await a.waitFor(`${read.shows} >> visible=true`, { timeoutMs: 20_000, settle: 300 });
  a.beat(beats.answer);
  await a.read(read.answer);
  return { operationId, tabId: answer.tabId };
}

/** The order numbers a result names, each once. */
const ordersIn = (answer: string): string[] => [...new Set(answer.match(/SH-\d+/g) ?? [])].sort();

/** Wait for a run, and return its whole answer as text. A failed run stops the take. */
async function settled(assistant: Assistant, operationId: string): Promise<string> {
  for (let attempt = 0; attempt < 80; attempt++) {
    const text = await assistant.ask('result_get', { operationId });
    const answer = JSON.parse(text) as {
      state?: string;
      error?: unknown;
      result?: { error?: unknown };
    };
    if (answer.state === undefined) {
      if (answer.error || !answer.result || answer.result.error)
        throw new Error(`the run failed: ${text.slice(0, 400)}`);
      return text;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('the approved query never answered');
}

export default defineScene({
  id: 'hero-film-one-bug',
  description: 'One stuck order followed through four databases, with an assistant that asks first',
  server: 'demo',
  alsoServers: ['postgresql', 'redis', 'clickhouse'],
  viewport: { width: 1280, height: 720 },
  captureScale: 2,
  pace: { pointer: 0.65, typing: 0.8 },

  async arrange({ trpc, sidecar }) {
    const orders = await connectTo(trpc, {
      name: 'Orders',
      uri: DEMO_URI,
      databases: [DB],
      autoRunOnOpen: true,
      writeProtection: { enabled: true, protectedDatabases: [DB] }
    });
    const payments = await connectPostgresqlDemo(trpc, { name: 'Payments', login: 'admin' });
    const jobs = await connectRedisDemo(trpc, { name: 'Jobs' });
    const events = await connectClickhouseDemo(trpc, { name: 'Events', login: 'admin' });
    await connectSqliteFile(trpc, sidecar, { name: 'Local copy', path: sqliteDemoFile() });

    await listDatabases(trpc, orders);
    await listCollections(trpc, orders, DB);
    await trpc.connectionTree.analyzeSchema.mutate({
      connectionId: orders,
      dbName: DB,
      collectionName: 'orders',
      sampleSize: 500
    });
    await trpc.uiState.updateExpandedTreeItems.mutate({
      items: [encodeTreeId('connection', orders), encodeTreeId('db', orders, DB)]
    });
    for (const [name, code] of SAVED) {
      await trpc.favoriteQueries.add.mutate({ name, connectionId: orders, dbName: DB, code });
    }
    const mcp = await enableMcp(trpc);
    // Last, so nothing after it can fail and leave the demo servers changed.
    await plantOneBug();
    return {
      orders,
      payments,
      jobs,
      events,
      mcp,
      assistant: { current: null as Assistant | null }
    };
  },

  async act({ a, state, page }) {
    a.beat('the workspace');
    await a.read(700);
    await a.click(test(`tree-node-${encodeTreeId('collection', state.orders, DB, 'orders')}`), {
      double: true
    });
    // Off the tree, or its hover card covers the first rows.
    await a.moveTo(test('query-editor'));
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 1800 });

    a.beat('find the order');
    await a.type(' orderN', { medianMs: 85, typoRate: 0 });
    a.beat('the editor knows the fields');
    await a.read(900);
    await a.key('Tab');
    await a.type(`: '${ORDER}`, { medianMs: 90, typoRate: 0 });
    await a.type("' ", { typoRate: 0 });
    await a.key('Escape');
    await a.read(200);
    await a.expectEditor(FIND);
    a.beat('run it');
    await a.key('Control+Enter');
    await page.getByText('1 result', { exact: true }).waitFor({ timeout: 20_000 });
    await a.read(600);
    a.beat('to the status');
    const status = page.locator('.tv-cell[data-column="status"]').first();
    await a.scroll(
      page.locator('.tv-cell[data-column="createdAt"]').first(),
      { x: 760 },
      { steps: 14 }
    );
    await restBeside(a, status);
    a.beat('still pending');
    await a.read(2200);

    const assistant = await attachAssistant(state.mcp, { name: 'assistant' });
    state.assistant.current = assistant;
    a.beat('an assistant attaches');
    await a.waitFor(test('toast-ai-marker'), { settle: 1500 });
    const generation = (
      JSON.parse(await assistant.ask('server_info', {})) as { runtimeGeneration: string }
    ).runtimeGeneration;

    await askAndApprove(
      a,
      assistant,
      generation,
      {
        key: 'payment',
        title: 'Payment',
        connectionId: state.payments,
        request: {
          providerId: 'postgresql',
          kind: 'sql',
          database: 'shop',
          schema: 'billing',
          text: PAYMENT,
          parameters: []
        }
      },
      {
        opens: 'postgresql opens',
        asks: 'postgresql asks',
        approve: 'approve postgresql',
        answer: 'the payment'
      },
      { code: 2300, answer: 2400, shows: cell('captured') }
    );

    // How it finds the job's key. A key scan is a read, so it does not ask.
    await assistant.ask('enable_tools', { categories: ['redis'] });
    const keys = await assistant.ask('redis_scan_keys', {
      connectionId: state.jobs,
      dbName: '0',
      pattern: `*${ORDER}*`
    });
    if (!keys.includes(`job:mark-order-paid:${ORDER}`)) {
      throw new Error(`the key scan did not find the job: ${keys.slice(0, 300)}`);
    }

    await askAndApprove(
      a,
      assistant,
      generation,
      {
        key: 'job',
        title: 'Job',
        connectionId: state.jobs,
        request: { providerId: 'redis', kind: 'command', database: '0', text: JOB }
      },
      { opens: 'redis opens', asks: 'redis asks', approve: 'approve redis', answer: 'the job' },
      { code: 900, answer: 3000, shows: cell('Authentication failed') }
    );

    const failures = await askAndApprove(
      a,
      assistant,
      generation,
      {
        key: 'failures',
        title: 'Failed jobs',
        connectionId: state.events,
        request: {
          providerId: 'clickhouse',
          kind: 'sql',
          database: 'ops',
          schema: null,
          text: FAILURES,
          parameters: []
        }
      },
      {
        opens: 'clickhouse opens',
        asks: 'clickhouse asks',
        approve: 'approve clickhouse',
        answer: 'the failures'
      },
      { code: 1100, answer: 2200, shows: cell('Authentication failed') }
    );
    const failed = ordersIn(await settled(assistant, failures.operationId));
    if (failed.length !== STUCK) throw new Error(`ClickHouse named ${failed.length} orders`);
    // The person's own click: `chart_set` does not take a SQL result.
    a.beat('open the chart');
    await a.click(`${test('result-view-chart')}:visible`);
    // Off the chart, or its tooltip follows the pointer.
    await a.moveTo({ x: 1090, y: 480 });
    await a.waitFor(test('result-chart'), { timeoutMs: 20_000, settle: 400 });
    a.beat('the chart');
    await a.read(2600);

    const payments = await askAndApprove(
      a,
      assistant,
      generation,
      {
        key: 'all-payments',
        title: 'All payments',
        connectionId: state.payments,
        request: {
          providerId: 'postgresql',
          kind: 'sql',
          database: 'shop',
          schema: 'billing',
          text: ALL_PAID,
          parameters: []
        }
      },
      {
        opens: 'the check opens',
        asks: 'the check asks',
        approve: 'approve the check',
        answer: 'all were paid'
      },
      { code: 1500, answer: 2400, shows: cell('captured') }
    );
    const paid = ordersIn(await settled(assistant, payments.operationId));
    if (paid.join() !== failed.join()) throw new Error('the paid orders are not the failed orders');

    const fix = await askAndApprove(
      a,
      assistant,
      generation,
      {
        key: 'fix',
        title: 'Fix the orders',
        connectionId: state.orders,
        request: {
          providerId: 'mongodb',
          kind: 'javascript',
          database: DB,
          text: fixFor(paid)
        }
      },
      {
        opens: 'the fix opens',
        asks: 'the fix asks',
        approve: 'approve the fix',
        answer: 'the orders are fixed'
      },
      { code: 4800, answer: 2600, shows: 'text=Modified Documents', override: true }
    );

    const written = await settled(assistant, fix.operationId);
    if (!new RegExp(`modifiedCount\\W+${STUCK}\\b`).test(written)) {
      throw new Error(`the fix did not change ${STUCK} orders: ${written.slice(0, 400)}`);
    }

    a.beat('back to the order');
    await a.click(page.locator('[role="tab"]').first());
    await a.waitFor('[role="tab"][aria-selected="true"]:has-text("orders")', { settle: 300 });
    await a.click(`${test('query-run-btn')}:visible`);
    const fixed = page.locator('.tv-cell[data-column="status"]', { hasText: 'confirmed' }).first();
    await fixed.waitFor({ state: 'attached', timeout: 20_000 });
    await a.read(300);
    a.beat('to the status again');
    const back = page.locator('.tv-cell[data-column="createdAt"]').first();
    await a.scroll(back, { x: 1120 }, { steps: 16 });
    await restBeside(a, fixed);
    a.beat('confirmed');
    await a.read(3000);
  },

  async cleanup(state) {
    await state.assistant.current?.close();
    await clearOneBug();
  }
});
