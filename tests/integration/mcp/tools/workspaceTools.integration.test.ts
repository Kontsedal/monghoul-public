import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { AtomicEvent } from '@shared/events';
import { subscribe } from '@sidecar/platform/eventBus';
import { activityRows } from '@tests/helpers/app/activityRows';
import { logThroughOwner } from '@tests/helpers/app/logRows';
import { panelTabs } from '@tests/helpers/app/panelOps';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * The workspace half of the MCP surface — tabs, panels, detached windows, favourites, pinned
 * collections, the operation log and the two one-liners (`toast_show`, `chart_set`).
 *
 * These tools are the assistant's hands on the app the user is watching, and almost all of them
 * are a thin call into `WorkspaceModel` — so the thing worth asserting is what the WORKSPACE
 * looks like afterwards, read back through the tRPC caller the renderer uses. Anything the two
 * disagree about is a bug in one of them.
 */
describe('MCP workspace tools', () => {
  let app: TestApp;
  let mcp: Client;
  let connectionId: string;

  beforeEach(async () => {
    app = await createTestApp('mcp-workspace-tools');
    // Destructive tools are gated by default (2026-08-24), so an ungated harness is a deliberate
    // choice: this file drives the TOOLS, and a hold window here is a 55s wait for a human who is
    // not there. `approvalFlow.integration.test.ts` owns the gate itself.
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    mcp = await app.connectMCP();
    connectionId = seedConnection(app, { name: 'ws-conn', uri: 'mongodb://localhost:27025' });
  });

  afterEach(() => app.cleanup());

  /**
   * A query tab's `favoriteId`, narrowed. `Tab` is a union and only `QueryTab` / `MarkdownTab`
   * carry the field, so reading it off the union does not compile.
   */
  async function favoriteIdOf(tabId: string): Promise<string | undefined> {
    const tab = await app.caller.tab.get({ id: tabId });
    return tab?.type === 'query' ? tab.favoriteId : undefined;
  }

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = (await mcp.callTool({ name, arguments: args })) as {
      content: Array<{ text?: string }>;
      isError?: boolean;
    };
    return { text: result.content[0]?.text ?? '', isError: result.isError === true };
  }

  /**
   * Parse a successful tool's JSON answer.
   *
   * Pass the type argument when the result goes straight into `toEqual`. `bun:test`'s first
   * `expect` overload is `(actual?: never) => Matchers<undefined>`, and an `any` argument
   * selects it — so `expect(await json('x')).toEqual([])` does not compile, with an error that
   * blames the `[]` rather than the `any`.
   */
  async function json<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    return JSON.parse(await ok(name, args));
  }

  /**
   * Call a tool that must succeed, and hand back its text.
   *
   * `call` alone is not enough for a "do a thing" step: an argument the tool's schema does not
   * accept comes back as an ordinary `isError` result, so a test that ignores the return value
   * silently asserts nothing at all — three of these went green against tools that had rejected
   * every call before this helper existed.
   */
  async function ok(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const { text, isError } = await call(name, args);
    if (isError) throw new Error(`Tool ${name} refused: ${text}`);
    return text;
  }

  const newQueryTab = (overrides: Record<string, unknown> = {}) =>
    json('workspace_open', {
      connectionId,
      dbName: 'shop',
      code: "db.collection('orders').find()",
      ...overrides
    });

  // Tabs

  describe('tabs', () => {
    it('creates a query tab the app can see', async () => {
      const tab = await newQueryTab({ title: 'From the assistant' });

      expect(tab.type).toBe('query');
      const seen = await app.caller.tab.get({ id: tab.id });
      expect(seen?.title).toBe('From the assistant');
      expect((seen as { code?: string })?.code).toBe("db.collection('orders').find()");
    });

    it('defaults the title when none is given', async () => {
      expect((await newQueryTab()).title).toBe('New Query');
      expect((await json('tab_open_markdown', { content: '# hi' })).title).toBe('Markdown');
    });

    it('creates a markdown tab with a source label', async () => {
      const tab = await json('tab_open_markdown', {
        content: '# Report',
        title: 'Notes',
        sourceLabel: 'generated'
      });

      const seen = (await app.caller.tab.get({ id: tab.id })) as Record<string, any>;
      expect(seen['type']).toBe('markdown');
      expect(seen['content']).toBe('# Report');
      expect(seen['sourceLabel']).toBe('generated');
    });

    it('reads a tab back in full, and says so when there is none', async () => {
      const tab = await newQueryTab({ title: 'readable' });

      expect((await json('tab_get', { tabId: tab.id })).title).toBe('readable');
      expect(await call('tab_get', { tabId: 'nope' })).toEqual({
        text: 'Tab not found',
        isError: true
      });
    });

    it('describes the workspace: panels, their tabs, and the layout', async () => {
      const tab = await newQueryTab();

      const workspace = await json('workspace_get');

      expect(workspace.panels[app.defaultPanelId].tabIds).toContain(tab.id);
      expect(workspace.windows[0].layout).toEqual({
        type: 'panel',
        panelId: app.defaultPanelId
      });
      // Results are deliberately left out of the workspace snapshot.
      expect(workspace.tabs[tab.id].result).toBeUndefined();
    });

    /*
     * A panel carrying an `activeTabId` naming a tab in neither its own `tabIds` nor the
     * workspace's `tabs` was seen once over a live session, with an unrestricted scope, and
     * nothing reproduced it. The renderer falls back and is unharmed; `workspace_get` is where
     * the harm is, because it hands the id to an assistant as fact and `tab_activate` on it then
     * fails for no legible reason. The payload drops the id rather than reporting a wrong one.
     */
    it('does not report an activeTabId naming a tab the panel does not hold', async () => {
      const tab = await newQueryTab();
      // Written straight into the row, because nothing in the app writes one on purpose — that is
      // the whole point of the entry. `tab_close` on the active tab reassigns correctly.
      app.sqlite.run('UPDATE panels SET active_tab_id = ? WHERE id = ?', [
        '00000000-0000-4000-8000-000000000000',
        app.defaultPanelId
      ]);

      // The row really does hold it, so the assertion below is about the payload, not the seed.
      expect(
        (
          app.sqlite
            .query('SELECT active_tab_id AS a FROM panels WHERE id = ?')
            .get(app.defaultPanelId) as { a: string }
        ).a
      ).toBe('00000000-0000-4000-8000-000000000000');

      const workspace = await json('workspace_get');

      expect(workspace.panels[app.defaultPanelId].activeTabId).toBeUndefined();
      // ...and the tabs it does hold are untouched, none of them marked active.
      expect(workspace.panels[app.defaultPanelId].tabIds).toContain(tab.id);
      expect(workspace.tabs[tab.id].active).toBe(false);
    });

    it('updates the code of a tab', async () => {
      const tab = await newQueryTab();

      await ok('workspace_update', { tabId: tab.id, code: "db.collection('x').countDocuments()" });

      expect(((await app.caller.tab.get({ id: tab.id })) as { code?: string })?.code).toBe(
        "db.collection('x').countDocuments()"
      );
    });

    it('each code update raises the revision and sends it with the code; a markdown tab is refused', async () => {
      const tab = await newQueryTab();
      const markdown = await json('tab_open_markdown', { content: '# hi' });
      const events: Array<{ type: string; payload?: unknown }> = [];
      const off = subscribe((event) => events.push(event));
      await ok('workspace_update', { tabId: tab.id, code: 'db.a.find()' });
      await ok('workspace_update', { tabId: tab.id, code: 'db.b.find()' });
      off();

      const seen = (await app.caller.tab.get({ id: tab.id })) as Record<string, any>;
      expect([seen['code'], seen['codeRevision']]).toEqual(['db.b.find()', 2]);
      expect(
        events.filter((e) => e.type === 'workspace:tab-updated').map((e) => e.payload)
      ).toEqual([
        { tabId: tab.id, changes: { code: 'db.a.find()', codeRevision: 1 } },
        { tabId: tab.id, changes: { code: 'db.b.find()', codeRevision: 2 } }
      ]);
      expect(await call('workspace_update', { tabId: markdown.id, code: 'x' })).toEqual({
        text: 'Not a query tab',
        isError: true
      });
    });

    it('sets the editor split and the fullscreen mode, refusing anything but a query tab', async () => {
      const query = await newQueryTab();
      const markdown = await json('tab_open_markdown', { content: '# hi' });

      await ok('tab_set_split', { tabId: query.id, editorSplitSize: 25 });
      await ok('tab_set_fullscreen', { tabId: query.id, mode: 'window' });

      const seen = (await app.caller.tab.get({ id: query.id })) as Record<string, any>;
      expect(seen['editorSplitSize']).toBe(25);
      expect(seen['resultFullscreen']).toBe('window');

      expect(await call('tab_set_split', { tabId: markdown.id, editorSplitSize: 25 })).toEqual({
        text: 'Not a query tab',
        isError: true
      });
      expect(await call('tab_set_fullscreen', { tabId: markdown.id, mode: 'tab' })).toEqual({
        text: 'Not a query tab',
        isError: true
      });
      expect(await call('tab_set_split', { tabId: 'nope', editorSplitSize: 25 })).toEqual({
        text: 'Tab not found',
        isError: true
      });
      expect(await call('tab_set_fullscreen', { tabId: 'nope', mode: null })).toEqual({
        text: 'Tab not found',
        isError: true
      });
    });

    it('exits fullscreen when handed null', async () => {
      const tab = await newQueryTab();
      await ok('tab_set_fullscreen', { tabId: tab.id, mode: 'tab' });

      const { text } = await call('tab_set_fullscreen', { tabId: tab.id, mode: null });

      expect(text).toBe('Result fullscreen disabled');
      // Cleared rather than stored as an explicit null — the tab reads back without the field.
      expect(
        ((await app.caller.tab.get({ id: tab.id })) as Record<string, any>)['resultFullscreen']
      ).toBeUndefined();
    });

    it('activates, clones, reorders and removes tabs', async () => {
      const first = await newQueryTab({ title: 'first' });
      const second = await newQueryTab({ title: 'second' });

      await ok('tab_activate', { tabId: first.id });
      expect((await app.caller.workspace.get()).panels[app.defaultPanelId]?.activeTabId).toBe(
        first.id
      );

      const clone = await json('tab_clone', { tabId: first.id });
      expect(clone.title).toBe('first (copy)');

      await ok('tab_reorder', {
        panelId: app.defaultPanelId,
        tabIds: [second.id, clone.id, first.id]
      });
      const ordered = await panelTabs(app, { panelId: app.defaultPanelId });
      expect(ordered.map((t) => t.id)).toEqual([second.id, clone.id, first.id]);

      await ok('tab_close', { tabId: clone.id });
      expect((await app.caller.workspace.get()).panels[app.defaultPanelId]?.tabIds).not.toContain(
        clone.id
      );
    });

    it("tab_search and tab_clone show a SQL draft's parameter names, never a value", async () => {
      const { id: pgId } = await app.caller.providerProfiles.create({
        profile: {
          providerId: 'postgresql',
          name: 'pg',
          color: null,
          storeResultDocs: null,
          writeProtection: null,
          savePassword: false,
          config: {
            version: 1,
            host: '127.0.0.1',
            port: 1,
            database: 'shop',
            username: 'reader',
            tls: { mode: 'disable' },
            connectTimeoutMs: 5000,
            queryTimeoutMs: 30_000,
            resultCap: 1000,
            accessMode: 'read-only'
          },
          secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
        }
      });
      const draft = await app.caller.providerTabs.create({
        connectionId: pgId,
        title: 'secret draft',
        request: {
          version: 1,
          providerId: 'postgresql',
          kind: 'sql',
          database: 'shop',
          schema: 'public',
          text: 'SELECT * FROM users WHERE token = $1',
          parameters: [{ name: '1', typeOid: null, text: 's3cret' }]
        }
      });
      const found = await call('tab_search', {});
      expect(found.text).toContain('"name":"1"');
      expect(found.text).not.toContain('s3cret');
      const clone = await call('tab_clone', { tabId: draft.id });
      expect(clone.text).toContain('"name":"1"');
      expect(clone.text).not.toContain('s3cret');
    });

    it('refuses to activate or clone a tab that is not there', async () => {
      expect(await call('tab_activate', { tabId: 'nope' })).toEqual({
        text: 'Tab not found',
        isError: true
      });
      expect(await call('tab_clone', { tabId: 'nope' })).toEqual({
        text: 'Tab nope not found',
        isError: true
      });
    });

    it('searches tabs and restores a closed one', async () => {
      const keeper = await newQueryTab({ title: 'invoices by month' });
      const doomed = await newQueryTab({ title: 'scratch' });
      await ok('tab_close', { tabId: doomed.id });

      expect((await json('tab_search', { query: 'invoices' })).map((t: any) => t.id)).toEqual([
        keeper.id
      ]);
      const closed = await json('tab_search', { status: 'closed' });
      expect(closed.map((t: any) => t.id)).toEqual([doomed.id]);

      const restored = await json('tab_restore', { tabId: doomed.id });
      expect(restored).toEqual({ restored: true, tabId: doomed.id });
      expect((await app.caller.workspace.get()).panels[app.defaultPanelId]?.tabIds).toContain(
        doomed.id
      );
    });
  });

  // Panels

  describe('panels', () => {
    it('splits a panel, moves a tab into it, and removes it again', async () => {
      const stay = await newQueryTab({ title: 'stay' });
      const move = await newQueryTab({ title: 'move' });

      const split = await json('panel_split', {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      expect(split.newPanelId).toBeString();

      await ok('panel_move_tab', { tabId: move.id, targetPanelId: split.newPanelId });
      let workspace = await app.caller.workspace.get();
      expect(workspace.panels[split.newPanelId]?.tabIds).toEqual([move.id]);
      expect(workspace.panels[app.defaultPanelId]?.tabIds).toEqual([stay.id]);

      await ok('panel_remove', { panelId: split.newPanelId });
      workspace = await app.caller.workspace.get();
      expect(workspace.panels[split.newPanelId]).toBeUndefined();
      expect(workspace.panels[app.defaultPanelId]?.tabIds.sort()).toEqual(
        [stay.id, move.id].sort()
      );
    });

    it('splits and moves in one step', async () => {
      const stay = await newQueryTab({ title: 'stay' });
      const move = await newQueryTab({ title: 'move' });

      const split = await json('panel_split', {
        panelId: app.defaultPanelId,
        direction: 'vertical',
        tabId: move.id
      });

      const workspace = await app.caller.workspace.get();
      expect(workspace.panels[split.newPanelId]?.tabIds).toEqual([move.id]);
      expect(workspace.panels[app.defaultPanelId]?.tabIds).toEqual([stay.id]);
    });

    it('resizes a split', async () => {
      await newQueryTab();
      const split = await json('panel_split', {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      await ok('panel_resize', {
        panelIds: [app.defaultPanelId, split.newPanelId],
        sizes: [30, 70]
      });

      const workspace = await app.caller.workspace.get();
      const layout = workspace.windows.find((w) => w.type === 'main')?.layout as {
        sizes: number[];
      };
      expect(layout.sizes).toEqual([30, 70]);
    });

    it('refuses a panel or tab it does not know', async () => {
      expect(await call('panel_split', { panelId: 'nope', direction: 'horizontal' })).toEqual({
        text: 'Panel not found',
        isError: true
      });
      expect(
        await call('panel_split', {
          panelId: 'nope',
          direction: 'horizontal',
          tabId: 'x'
        })
      ).toEqual({ text: 'Panel not found', isError: true });
      expect(
        await call('panel_move_tab', { tabId: 'nope', targetPanelId: app.defaultPanelId })
      ).toEqual({ text: 'Tab not found', isError: true });
    });
  });

  // Detached windows

  describe('detached windows', () => {
    it('detaches a tab, moves its window, and reattaches it', async () => {
      const tab = await newQueryTab();

      const detached = await json('window_detach', { tabId: tab.id });
      expect(detached.tabId).toBe(tab.id);

      let windows = await json('window_list');
      expect(windows).toHaveLength(1);

      await ok('window_set_bounds', {
        windowId: detached.id,
        x: 5,
        y: 6,
        width: 700,
        height: 500
      });
      windows = await json('window_list');
      expect(windows[0].bounds).toEqual({ x: 5, y: 6, width: 700, height: 500 });

      await ok('window_reattach', { tabId: tab.id });
      expect(await json<unknown[]>('window_list')).toEqual([]);
      expect((await app.caller.workspace.get()).panels[app.defaultPanelId]?.tabIds).toContain(
        tab.id
      );
    });

    it('refuses to detach a tab that is not there', async () => {
      expect((await call('window_detach', { tabId: 'nope' })).isError).toBe(true);
    });
  });

  // Favourites and pinned collections

  describe('favourites', () => {
    it('saves, lists and removes a favourite query', async () => {
      const saved = await json('favorite_save', {
        name: 'Recent orders',
        connectionId,
        dbName: 'shop',
        code: "db.collection('orders').find().sort({ _id: -1 })"
      });

      const listed = await json('favorite_list');
      expect(listed.map((f: any) => f.name)).toEqual(['Recent orders']);
      expect(await app.caller.favoriteQueries.getAll()).toHaveLength(1);

      await ok('favorite_remove', { id: saved.id });
      expect(await json<unknown[]>('favorite_list')).toEqual([]);
    });

    /**
     * `favorite_remove` clears the tab links, as the tRPC `favoriteQueries.remove` does.
     * `tabs.favorite_id` carries no foreign key, so a removal that skipped them would leave every
     * linked tab pointing at a row that no longer exists: the user's toolbar would keep the tab
     * marked as favorited, and its "update favorite" action would write to a dead id.
     *
     * The case is written the way this file's header asks: do it through MCP, read it back
     * through the tRPC caller the renderer uses. The two disagreeing is the whole point.
     */
    it('clears the link off a tab that pointed at the favourite it removes', async () => {
      const tab = await app.caller.tab.addQuery({
        connectionId,
        dbName: 'shop',
        code: "db.collection('orders').find()",
        title: 'orders',
        panelId: app.defaultPanelId
      });
      const favorite = await app.caller.favoriteQueries.addFromTab({
        tabId: tab.id,
        name: 'Orders'
      });
      expect(await favoriteIdOf(tab.id)).toBe(favorite.id);

      await ok('favorite_remove', { id: favorite.id });

      expect(await favoriteIdOf(tab.id)).toBeUndefined();
    });
  });

  describe('pinned collections', () => {
    it('pins, lists and unpins a collection', async () => {
      await ok('pin_set', { connectionId, dbName: 'shop', collectionName: 'orders', pinned: true });

      const pinned = await json('pin_list');
      expect(pinned).toHaveLength(1);
      expect(pinned[0].collectionName).toBe('orders');

      // The pin's sidebar node came with it.
      const pinNodes = () =>
        app.sqlite
          .query("SELECT item_id AS itemId FROM sidebar_tree_nodes WHERE section = 'pinned'")
          .all();
      expect(pinNodes()).toEqual([{ itemId: pinned[0].id }]);

      await ok('pin_set', {
        connectionId,
        dbName: 'shop',
        collectionName: 'orders',
        pinned: false
      });
      expect(await json<unknown[]>('pin_list')).toEqual([]);
      // The unpin removed the node in its transaction. A read hides a leftover node, so only the
      // stored rows show it.
      expect(pinNodes()).toEqual([]);
    });

    it('a re-pin sends no event, an unpin names its collection, and an unpin of nothing removes nothing', async () => {
      await ok('pin_set', { connectionId, dbName: 'shop', collectionName: 'orders', pinned: true });
      await ok('pin_set', { connectionId, dbName: 'shop', collectionName: 'users', pinned: true });
      const events: Array<{ type: string; payload?: unknown }> = [];
      const off = subscribe((event) => events.push(event));

      await ok('pin_set', { connectionId, dbName: 'shop', collectionName: 'orders', pinned: true });
      await ok('pin_set', { connectionId, dbName: 'shop', collectionName: 'gone', pinned: false });
      await ok('pin_set', { connectionId, dbName: 'shop', collectionName: 'users', pinned: false });
      off();

      expect(events.filter((e) => e.type === 'pinnedCollections:added')).toEqual([]);
      expect(events.filter((e) => e.type === 'pinnedCollections:removed').at(-1)).toEqual({
        type: 'pinnedCollections:removed',
        payload: { connectionId, dbName: 'shop', collectionName: 'users' }
      });
      const left = await json('pin_list');
      expect(left.map((p: any) => p.collectionName)).toEqual(['orders']);
    });
  });

  // Charts, toasts, logs

  describe('charts', () => {
    /**
     * A tab with a result, without a server: the connection this file seeds points at a port
     * nothing is listening on, so the rows go in through the same model method `tab.execute`
     * writes them with. `chart_set` reads `tab.result.value` and nothing else.
     */
    const tabWithRows = async (value: unknown[]) => {
      const tab = await newQueryTab();
      await app.mcpModels.workspaceModel.setTabResult(tab.id, { value: value as never });
      return tab;
    };

    it('saves a chart config onto a query tab', async () => {
      const tab = await tabWithRows([{ month: 'January' }, { month: 'February' }]);

      await ok('chart_set', {
        tabId: tab.id,
        chartType: 'bar',
        xAxisField: 'month',
        aggregation: 'count',
        title: 'Orders by month'
      });

      const seen = (await app.caller.tab.get({ id: tab.id })) as Record<string, any>;
      expect(seen['result']?.chartConfig).toEqual({
        chartType: 'bar',
        xAxisField: 'month',
        aggregation: 'count',
        title: 'Orders by month'
      });
    });

    /**
     * The four refusals the tool grew, and the reason this file's chart case went red without
     * anyone noticing: it charted a tab that had never run. Each answer says what to do next,
     * because a success string for a chart that can only render empty is worse than an error —
     * the assistant reports a chart it did not make.
     */
    it.each([
      ['has no result yet', () => newQueryTab(), 'month', 'has no result yet'],
      ['result is an object', () => tabWithRows({ count: 2 } as never), 'month', 'needs an array'],
      ['returned no documents', () => tabWithRows([]), 'month', 'nothing to chart'],
      [
        'names a field no document has',
        () => tabWithRows([{ month: 'January' }]),
        'quarter',
        'quarter'
      ]
    ])('refuses a chart whose tab %s', async (_name, makeTab, xAxisField, expected) => {
      const tab = await makeTab();

      const { text, isError } = await call('chart_set', {
        tabId: tab.id,
        chartType: 'bar',
        xAxisField,
        aggregation: 'count'
      });

      expect(isError).toBe(true);
      expect(text).toContain(expected);
    });

    /**
     * The chart rule: a measured field that holds a Long beyond 2^53 or a Decimal128 is drawn
     * rounded, and the answer says so, as the chart view's note does. A count measures no value, so
     * it has no note.
     */
    it('saves a chart that rounds a value, and says so', async () => {
      const tab = await tabWithRows([
        { month: 'January', total: { $numberDecimal: '284.90' } },
        { month: 'February', total: { $numberDecimal: '12.10' } }
      ]);

      const { text, isError } = await call('chart_set', {
        tabId: tab.id,
        chartType: 'bar',
        xAxisField: 'month',
        yAxisField: 'total',
        aggregation: 'sum'
      });
      expect(isError).toBe(false);
      expect(text).toContain('The chart rounds "total": it holds Decimal128 values');
      const seen = (await app.caller.tab.get({ id: tab.id })) as Record<string, any>;
      expect(seen['result']?.chartConfig).toMatchObject({ yAxisField: 'total' });

      expect(
        await ok('chart_set', {
          tabId: tab.id,
          chartType: 'bar',
          xAxisField: 'month',
          yAxisField: 'total',
          aggregation: 'count'
        })
      ).toBe('Chart configuration saved.');
    });

    it('takes a field that first shows in row 60, as the chart editor offers it', async () => {
      const rows: Record<string, unknown>[] = Array.from({ length: 60 }, (_, i) => ({
        month: `m${i % 6}`,
        total: i
      }));
      rows[59] = { month: 'm5', total: 59, discount: 3, region: 'eu', tier: 'gold' };
      const tab = await tabWithRows(rows);

      for (const config of [
        { chartType: 'bar', xAxisField: 'month', yAxisFields: ['discount'], aggregation: 'sum' },
        {
          chartType: 'bar',
          xAxisField: 'month',
          yAxisFields: ['total'],
          groupByFields: ['region'],
          aggregation: 'sum'
        },
        {
          chartType: 'heatmap',
          xAxisField: 'month',
          yAxisFields: ['total'],
          yCategoryField: 'tier',
          aggregation: 'sum'
        }
      ]) {
        expect(await ok('chart_set', { tabId: tab.id, ...config })).toBe(
          'Chart configuration saved.'
        );
      }
      const { text, isError } = await call('chart_set', {
        tabId: tab.id,
        chartType: 'bar',
        xAxisField: 'month',
        yAxisFields: ['total'],
        yCategoryField: 'nowhere',
        aggregation: 'sum'
      });
      expect(isError).toBe(true);
      expect(text).toContain("No document has 'nowhere'");
      expect(text).toContain('discount');
    });

    it('reads every measured field over every row, not the sample', async () => {
      const rows = Array.from({ length: 60 }, (_, i) => ({ month: `m${i}`, total: i, tax: i }));
      rows[59] = { month: 'm59', total: 59, tax: { $numberDecimal: '0.5' } as never };
      const tab = await tabWithRows(rows);

      const { text, isError } = await call('chart_set', {
        tabId: tab.id,
        chartType: 'line',
        xAxisField: 'month',
        yAxisField: 'total',
        yAxisFields: ['total', 'tax'],
        aggregation: 'sum'
      });
      expect(isError).toBe(false);
      expect(text).toContain('The chart rounds "tax"');
    });

    it('notes a wide Long on the X axis of a scatter chart', async () => {
      const tab = await tabWithRows([
        { at: { $numberLong: '9007199254740993' }, total: 1 },
        { at: { $numberLong: '9007199254740995' }, total: 2 }
      ]);
      const scatter = (chartType: string) =>
        call('chart_set', {
          tabId: tab.id,
          chartType,
          xAxisField: 'at',
          yAxisField: 'total',
          aggregation: 'none'
        });

      const rounded = await scatter('scatter');
      expect(rounded.isError).toBe(false);
      expect(rounded.text).toContain('The chart rounds "at"');
      // A bar chart shows the same field as a label, which keeps the digits.
      expect((await scatter('bar')).text).toBe('Chart configuration saved.');
    });

    it('notes a plain number the stored marks show is a rounded Long', async () => {
      const tab = await newQueryTab();
      await app.mcpModels.workspaceModel.setTabResult(tab.id, {
        // The stored result of a script that built `{ total: aLong }`: the text has the rounded
        // number, and the mark keeps the digits.
        value: [{ month: 'January', total: 9007199254740992 }] as never,
        exactTypes: [{ path: [0, 'total'], type: 'long', value: '9007199254740993' }]
      } as never);

      const { text, isError } = await call('chart_set', {
        tabId: tab.id,
        chartType: 'bar',
        xAxisField: 'month',
        yAxisField: 'total',
        aggregation: 'sum'
      });
      expect(isError).toBe(false);
      expect(text).toContain('The chart rounds "total": it holds 64-bit integers beyond 2^53');
    });
  });

  describe('toast_show', () => {
    it('accepts each of the three levels the event carries', async () => {
      for (const level of ['info', 'success', 'error']) {
        expect(await ok('toast_show', { message: `a ${level}`, level })).toBe('Toast shown');
      }
    });

    /**
     * The toast the renderer paints has to say who asked for it. Without `source: 'mcp'` on the
     * broadcast, a message an assistant sent is pixel-identical to one the user's own action
     * produced — which is the whole reason the field exists.
     */
    it('tags its broadcast as coming from the AI', async () => {
      const seen: AtomicEvent[] = [];
      const stop = subscribe((event) => seen.push(event as AtomicEvent));
      try {
        await ok('toast_show', { message: 'from the assistant', level: 'info' });
      } finally {
        stop();
      }

      const toast = seen.find((event) => event.type === 'toast:show');
      expect(toast?.payload).toEqual({
        message: 'from the assistant',
        level: 'info',
        source: 'mcp'
      });
    });

    it('refuses a level the toast event has no room for', async () => {
      const { isError } = await call('toast_show', { message: 'careful', level: 'warning' });
      expect(isError).toBe(true);
    });
  });

  describe('operation logs', () => {
    it('lists nothing before anything has run, and reports the storage config', async () => {
      expect(await json<{ rows: unknown[]; nextCursor: string | null }>('activity_list')).toEqual({
        rows: [],
        nextCursor: null
      });

      const config = await json('activity_capture_get');
      expect(config.mode).toBeString();
      expect(config.maxSizeKb).toBeNumber();
    });

    it('changes the response storage config and reads it back', async () => {
      await ok('activity_capture_set', { mode: 'full', maxSizeKb: 32 });

      const config = await json('activity_capture_get');
      expect(config).toEqual({ mode: 'full', maxSizeKb: 32 });
      expect(await app.caller.operationLogs.getResponseStorageConfig()).toEqual({
        mode: 'full',
        maxSizeKb: 32
      });
    });

    it('clears the log', async () => {
      await logThroughOwner(app.operationLogsModel.owner, app.sqlite, {
        connectionId,
        database: 'shop'
      });
      expect((await json<{ rows: unknown[] }>('activity_list')).rows).toHaveLength(1);

      await ok('activity_clear');

      expect((await json<{ rows: unknown[] }>('activity_list')).rows).toEqual([]);
      expect(await activityRows(app.caller.operationLogs)).toEqual([]);
    });
  });
});
