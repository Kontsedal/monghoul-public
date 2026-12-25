/**
 * The AI take of the home film (the website's `motion/src/hero/`): one request, three approvals,
 * and a window of charts and a report.
 *
 * The film draws the request itself ("Where does our revenue go? Chart it and write a report.") in
 * front of the idle app, while this take holds the quiet workspace and the assistant attaches. The
 * app has no prompt field, so the request is the film's, and the take is what an assistant does
 * with it: the same three questions, charts and report as `mcp-approval` (`mcpApproval.ts`), then
 * a 2x2 layout with the sidebar hidden.
 *
 * It is a scene of its own, and not `forFilm(mcpApproval)`, for two reasons:
 *
 * - The film cuts by beat label, and `mcp-approval` repeats two labels on its second and third
 *   rounds. `render-hero.mjs` finds only the first of two equal labels, so each round here has
 *   its own.
 * - The film gives the second and third approvals two bars each, so those rounds rest less: the
 *   card, the click and the chart have to fit in about five seconds of take.
 *
 * Every `query_execute` still stops for a person. The card withholds "Allow for session" from that
 * tool, so a take where a later query ran without a card would show a product that does not exist.
 *
 * Beat labels are the film's contract: renaming one breaks `heroCuts.ts` in the site repo.
 */
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../../arrange';
import { type Assistant, attachAssistant, enableMcp } from '../../mcpDriver';
import { defineScene, encodeTreeId, test } from '../../scene';
import { CATEGORIES, chart, collectRows, QUESTIONS, type Row, reportFrom } from '../mcpApproval';

const DB = 'ecommerce';

/** The beats of each round, in order. The film's cuts name them. */
const ROUNDS = [
  { asks: 'the first query asks', approve: 'approve the first', chart: 'the first chart' },
  { asks: 'the second query asks', approve: 'approve the second', chart: 'the second chart' },
  { asks: 'the third query asks', approve: 'approve the third', chart: 'the third chart' }
] as const;

export default defineScene({
  id: 'hero-film-ai',
  description: 'An assistant asks three times, then charts, reports and lays out a dashboard',
  server: 'demo',
  // The AI panel takes about 480 px, so the query beside it needs 1680 px. 16:9 for the film.
  viewport: { width: 1680, height: 945 },
  captureScale: 2,
  // A person who has approved one query moves to the next card without a long travel.
  pace: { pointer: 0.7 },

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
    const mcp = await enableMcp(trpc);
    return { connectionId, mcp, assistant: { current: null as Assistant | null } };
  },

  async act({ a, state }) {
    // The film types its request over these seconds, so the workspace rests and the assistant
    // attaches while it does.
    a.beat('a quiet workspace');
    await a.read(1500);

    const assistant = await attachAssistant(state.mcp, { name: 'claude-code' });
    state.assistant.current = assistant;
    a.beat('an assistant attaches');
    await a.waitFor(test('toast-ai-marker'), { settle: 3200 });

    const answers: Record<string, Row[]> = {};
    const tabs: Record<string, string> = {};
    const generation = (
      JSON.parse(await assistant.ask('server_info', {})) as { runtimeGeneration: string }
    ).runtimeGeneration;

    for (const [index, question] of QUESTIONS.entries()) {
      const first = index === 0;
      const round = ROUNDS[index];
      if (!round) throw new Error(`no beats for question ${index + 1}`);

      const operationId = `${generation}.film-${question.key}`;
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

      await a.waitFor(test('mcp-approval-card'), { timeoutMs: 45_000 });
      await a.waitFor(test('review-banner'), { timeoutMs: 45_000, settle: first ? 600 : 100 });
      a.beat(round.asks);

      // The first query gets a look at the code and the card; the user found a longer read slow
      // (2026-11-12). The other two go straight to the click.
      if (first) {
        a.beat('read the query and the card');
        await a.hover(test('query-editor'), 1200);
        await a.hover(test('mcp-approval-title'), 600);
      }

      a.beat(round.approve);
      await a.click(test('mcp-approval-approve'));
      await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: first ? 1100 : 200 });

      const approved = JSON.parse(await pending) as { tabId?: string };
      if (!approved.tabId) throw new Error(`"${question.title}" reported no tab to work on`);
      tabs[question.key] = approved.tabId;
      answers[question.key] = await collectRows(assistant, operationId);

      if (first) await assistant.ask('enable_tools', { categories: [...CATEGORIES, 'sidebar'] });

      await chart(assistant, approved.tabId, question);
      await a.waitFor(test('chart-display'), { timeoutMs: 20_000, settle: first ? 1800 : 1000 });
      a.beat(round.chart);
      await a.read(first ? 400 : 200);
    }

    a.beat('the report opens');
    const report = JSON.parse(
      await assistant.ask('tab_open_markdown', {
        title: 'Where the revenue goes',
        sourceLabel: 'claude-code',
        content: reportFrom(answers)
      })
    ) as { id: string; panelId: string };
    await a.read(3000);

    // The same 2x2 as `mcp-approval`, and in the same order: the vertical split first gives the
    // bottom row its own full width.
    a.beat('the panels split');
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
    await a.read(900);
    for (const [panelId, key] of [
      [top, 'outcomes'],
      [bottom, 'lost']
    ] as const) {
      await assistant.ask('panel_split', {
        panelId,
        direction: 'horizontal',
        tabId: tabs[key] as string
      });
      await a.read(900);
    }

    // The four panes take the sidebar's width. A `workspace` write, so nothing asks.
    a.beat('the sidebar hides');
    await assistant.ask('sidebar_set_visible', { action: 'hide' });
    await a.read(1500);

    a.beat('the window at rest');
    await a.read(3000);
  },

  async cleanup(state) {
    // The tool stores the sidebar's state, so the next take must not open with it hidden.
    await state.assistant.current?.ask('sidebar_set_visible', { action: 'show' }).catch(() => {});
    await state.assistant.current?.close();
  }
});
