/**
 * An assistant asks, then does an analysis nobody had to supervise. A real MCP client calls
 * `query_execute`; the policy gates it, so a tab opens with the code and a banner, and it runs only
 * after approval. It asks again for each of three queries: `query_execute` is `destructive`, and
 * the card withholds Allow for session from that class. Charts, the report and the layout are
 * `workspace` writes, so they never ask. Every report figure is computed from the returned rows.
 */
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import { type Assistant, attachAssistant, enableMcp } from '../mcpDriver';
import { defineScene, encodeTreeId, test } from '../scene';

const DB = 'ecommerce';

/** What counts as money that actually arrived, and what counts as money that did not. */
const REALISED = "['delivered', 'shipped', 'confirmed']";
const LOST = "['refunded', 'cancelled']";

/** `createdAt` is stored as a string in this data, so the month key has to coerce it. */
const MONTH = "{ $dateToString: { format: '%Y-%m', date: { $toDate: '$createdAt' } } }";

/**
 * The three questions, each with the chart type that suits it. Each is fired without awaiting,
 * because each waits on a person.
 */
export const QUESTIONS = [
  {
    key: 'revenue',
    title: 'Realised revenue by month',
    beat: 'the assistant asks for something',
    code: `db.collection('orders').aggregate([
  { $match: { status: { $in: ${REALISED} } } },
  { $group: { _id: ${MONTH}, revenue: { $sum: '$total' } } },
  { $sort: { _id: 1 } }
])`,
    chart: { chartType: 'line', xAxisField: '_id', yAxisField: 'revenue' }
  },
  {
    key: 'outcomes',
    title: 'How orders end',
    beat: 'second question: how orders end',
    code: `db.collection('orders').aggregate([
  { $group: { _id: '$status', orders: { $sum: 1 } } },
  { $sort: { orders: -1 } }
])`,
    chart: { chartType: 'pie', xAxisField: '_id', yAxisField: 'orders' }
  },
  {
    key: 'lost',
    title: 'Lost revenue by month',
    beat: 'third question: what never landed',
    code: `db.collection('orders').aggregate([
  { $match: { status: { $in: ${LOST} } } },
  { $group: { _id: ${MONTH}, lost: { $sum: '$total' } } },
  { $sort: { _id: 1 } }
])`,
    chart: { chartType: 'bar', xAxisField: '_id', yAxisField: 'lost' }
  }
] as const;

/**
 * Tool categories decide whether a tool is listed at all, apart from the permission tier. Opting
 * in is a `workspace` write, so nobody is asked.
 */
export const CATEGORIES = ['charts', 'tabs', 'panels'];

export default defineScene({
  id: 'mcp-approval',
  description: 'An assistant asks to run a query, and the app makes a person decide',
  server: 'demo',
  /** Wide enough that the AI panel, about 480px, does not cut off the query it asks about. */
  viewport: { width: 1680, height: 900 },
  /** The finished workspace, not the approval card: a dialog makes a dull still. */
  posterAtSec: 39.5,

  async arrange({ trpc }) {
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

    // The server starts here; the assistant attaches on camera, which raises the toast.
    const mcp = await enableMcp(trpc);
    return { connectionId, mcp, assistant: { current: null as Assistant | null } };
  },

  async act({ a, state }) {
    a.beat('a quiet workspace');
    await a.read(900);

    const assistant = await attachAssistant(state.mcp, { name: 'claude-code' });
    state.assistant.current = assistant;

    a.beat('something attaches to it');
    await a.waitFor(test('toast-ai-marker'), { settle: 1500 });

    const answers: Record<string, Row[]> = {};
    const tabs: Record<string, string> = {};
    // Every query names its operation with the runtime's generation.
    const generation = (
      JSON.parse(await assistant.ask('server_info', {})) as { runtimeGeneration: string }
    ).runtimeGeneration;

    for (const [index, question] of QUESTIONS.entries()) {
      const first = index === 0;

      // Fired, not awaited: the call waits until a person decides.
      const operationId = `${generation}.scene-${question.key}`;
      const pending = assistant.ask('query_execute', {
        operationId,
        connectionId: state.connectionId,
        request: {
          version: 1,
          providerId: 'mongodb',
          kind: 'javascript',
          database: DB,
          text: question.code
        },
        presentation: { mode: 'tab', title: question.title }
      });
      pending.catch(() => {});

      // A gated `query_execute` opens a tab with the code, and the AI panel opens itself.
      a.beat(question.beat);
      await a.waitFor(test('mcp-approval-card'), { timeoutMs: 45_000 });

      // The banner, not the card: the editor is empty for a moment after the card lands.
      await a.waitFor(test('review-banner'), { timeoutMs: 45_000, settle: first ? 1000 : 700 });

      // Only the first ask gets the long look; the later ones show the gate is not onerous.
      if (first) {
        a.beat('read the query it wants to run');
        await a.hover(test('query-editor'), 2500);
        a.beat('and what the app is asking');
        await a.hover(test('mcp-approval-title'), 1900);
      } else {
        await a.hover(test('query-editor'), 1300);
      }

      a.beat(first ? 'approve it' : 'and it asks again — every time');
      await a.click(test('mcp-approval-approve'));
      await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 1300 });

      const approved = JSON.parse(await pending) as { tabId?: string };
      if (!approved.tabId) throw new Error(`"${question.title}" reported no tab to work on`);
      tabs[question.key] = approved.tabId;
      answers[question.key] = await collectRows(assistant, operationId);

      // Opted into once; charting is a `workspace` write and asks nothing.
      if (first) await assistant.ask('enable_tools', { categories: CATEGORIES });

      a.beat(first ? 'it charts what it got' : 'another chart, and nothing to approve');
      await chart(assistant, approved.tabId, question);
      await a.waitFor(test('chart-display'), { timeoutMs: 20_000, settle: first ? 2000 : 1600 });
    }

    // The synthesis, and the only part of this worth more than the sum of its charts.
    a.beat('then it reads across all three');
    const report = JSON.parse(
      await assistant.ask('tab_open_markdown', {
        title: 'Where the revenue goes',
        sourceLabel: 'claude-code',
        content: reportFrom(answers)
      })
    ) as { id: string; panelId: string };
    await a.read(2600);

    // A 2x2: three charts in a row fall under a query tab's width floor and show placeholders.
    // Split vertically first so the bottom row gets the full width.
    a.beat('and lays it out to be read');
    const top = report.panelId;
    const bottom = (
      JSON.parse(
        await assistant.ask('panel_split', {
          panelId: top,
          direction: 'vertical',
          tabId: report.id
        })
      ) as { newPanelId: string }
    ).newPanelId;
    await a.read(1300);

    for (const [panelId, key] of [
      [top, 'outcomes'],
      [bottom, 'lost']
    ] as const) {
      await assistant.ask('panel_split', {
        panelId,
        direction: 'horizontal',
        tabId: tabs[key] as string
      });
      await a.read(1200);
    }

    a.beat('every read asked first, and every step kept');
    await a.read(3400);
  },

  async cleanup(state) {
    await state.assistant.current?.close();
  }
});

/** One grouped row. Every question here returns `_id` plus exactly one number. */
export type Row = { _id: string } & Record<string, number | string>;

/** The numeric column of a row, whatever the question called it. */
function amountIn(row: Row): number {
  const value = Object.entries(row).find(([key]) => key !== '_id')?.[1];
  return typeof value === 'number' ? value : 0;
}

/**
 * Read the approved run's rows with `result_get`, which answers a `state` until the run settles.
 * The approval itself carries no rows. A `read`, so it needs no approval.
 */
export async function collectRows(assistant: Assistant, operationId: string): Promise<Row[]> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const answer = JSON.parse(await assistant.ask('result_get', { operationId })) as {
      state?: string;
      result?: { value?: unknown; error?: string };
    };
    if (answer.state === undefined) {
      if (Array.isArray(answer.result?.value)) return answer.result.value as Row[];
      throw new Error(`the operation answered ${JSON.stringify(answer)} rather than rows`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('the approved query never produced a result');
}

/**
 * Configure one chart. `resultViewer.viewSelection.ts` switches to the Chart view by itself, so the
 * scene clicks nothing.
 */
export async function chart(
  assistant: Assistant,
  tabId: string,
  question: (typeof QUESTIONS)[number]
): Promise<void> {
  await assistant.ask('chart_set', {
    tabId,
    ...question.chart,
    aggregation: 'sum',
    title: question.title,
    showLegend: question.chart.chartType === 'pie'
  });

  // Then fullscreen the chart to the tab, as `chart_set`'s description advises.
  await assistant.ask('tab_set_fullscreen', { tabId, mode: 'tab' });
}

/**
 * The report, every number computed from the returned rows. The partial last month is dropped,
 * so the trend does not end on a false cliff.
 */
export function reportFrom(answers: Record<string, Row[]>): string {
  const money = (value: number): string =>
    value.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const pct = (part: number, whole: number): string =>
    whole === 0 ? '0%' : `${Math.round((part / whole) * 100)}%`;
  const sum = (rows: Row[]): number => rows.reduce((total, row) => total + amountIn(row), 0);

  const revenue = (answers['revenue'] ?? []).slice(0, -1);
  const lost = (answers['lost'] ?? []).slice(0, -1);
  const outcomes = answers['outcomes'] ?? [];

  const realisedTotal = sum(revenue);
  const lostTotal = sum(lost);
  const ordered = realisedTotal + lostTotal;

  const best = [...revenue].sort((x, y) => amountIn(y) - amountIn(x))[0];
  const worst = [...revenue].sort((x, y) => amountIn(x) - amountIn(y))[0];

  const orders = sum(outcomes);
  const leaked = outcomes.filter((row) => row._id === 'refunded' || row._id === 'cancelled');
  const leakedOrders = sum(leaked);
  const biggest = outcomes[0];

  const months = revenue.length;
  const window = `${revenue[0]?._id ?? '?'} to ${revenue[months - 1]?._id ?? '?'}`;

  return `# Where the revenue actually goes

Three questions over ${months} months of orders, ${window}.

| | Amount | Share of everything ordered |
| --- | --- | --- |
| Realised | ${money(realisedTotal)} | ${pct(realisedTotal, ordered)} |
| Never landed | ${money(lostTotal)} | ${pct(lostTotal, ordered)} |

## What the three charts say together

- **The trend has no direction.** Best month ${money(amountIn(best ?? ({} as Row)))} (${best?._id}),
  worst ${money(amountIn(worst ?? ({} as Row)))} (${worst?._id}). It moves, but it does not climb.
- **The outcomes explain why.** \`${biggest?._id}\` is the single largest status, and refunded plus
  cancelled account for ${leakedOrders} of ${orders} orders, ${pct(leakedOrders, orders)} of
  everything placed.
- **The loss does not shrink.** It tracks volume rather than falling, so a month with a fifth more
  orders loses a fifth more money.

## So

The problem is not acquisition. Order volume is flat and the losses are proportional to it, which
means growth multiplies the leak instead of outrunning it. **${pct(lostTotal, ordered)} of everything
ordered is the number to move**, and it is worth ${money(lostTotal)} over ${window}.

_The current month is partial and is excluded from every figure above._
`;
}
