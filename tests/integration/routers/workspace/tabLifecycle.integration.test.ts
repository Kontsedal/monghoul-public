import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { addProviderTab } from '@sidecar/workspace/tabs/providerTabWrites';
import {
  detachedWindows,
  panelTabs,
  removePanel,
  splitPanel,
  updateLayout
} from '@tests/helpers/app/panelOps';
import { deleteConnection } from '@tests/helpers/app/profileRoutes';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * The half of `WorkspaceModel` the layout and basic-CRUD suites do not reach: closing and
 * restoring a tab, searching the tab table, the per-tab view state the result panel writes on
 * nearly every interaction, cluster-monitor / user-management tabs, and the detached-window
 * lifecycle. Driven through the tRPC caller, because the interesting behaviour is in what the
 * model does to its NEIGHBOURS — the panel's active tab, the layout, the closed-tab list —
 * rather than in the row it was asked to write.
 */
describe('tab lifecycle', () => {
  let app: TestApp;
  let connectionId: string;

  beforeEach(async () => {
    app = await createTestApp('tab-lifecycle');
    connectionId = seedConnection(app, { name: 'c1', uri: 'mongodb://localhost:27025' });
  });

  afterEach(() => app.cleanup());

  let counter = 0;
  const addQuery = (overrides: Record<string, unknown> = {}) => {
    counter += 1;
    return app.caller.tab.addQuery({
      connectionId,
      dbName: 'testdb',
      code: `db.collection('c').find({ n: ${counter} })`,
      title: `q${counter}`,
      panelId: app.defaultPanelId,
      ...overrides
    } as never);
  };

  const panelOf = async (panelId: string) => (await app.caller.workspace.get()).panels[panelId];

  // Closing and restoring

  describe('restore', () => {
    it('brings back the most recently closed tab, with its code', async () => {
      const first = await addQuery({ title: 'older' });
      const second = await addQuery({ title: 'newer' });
      await app.caller.tab.remove({ id: first.id });
      await app.caller.tab.remove({ id: second.id });

      const restoredId = await app.caller.tab.restoreTab({});

      expect(restoredId).toBe(second.id);
      const restored = await app.caller.tab.get({ id: second.id });
      expect(restored?.title).toBe('newer');
      expect((restored as { code?: string })?.code).toBe(second.code);
      expect((await panelOf(app.defaultPanelId))?.tabIds).toContain(second.id);
    });

    it('restores a named tab rather than the newest one', async () => {
      const first = await addQuery({ title: 'older' });
      const second = await addQuery({ title: 'newer' });
      await app.caller.tab.remove({ id: first.id });
      await app.caller.tab.remove({ id: second.id });

      expect(await app.caller.tab.restoreTab({ tabId: first.id })).toBe(first.id);
      expect((await panelOf(app.defaultPanelId))?.tabIds).toContain(first.id);
      expect((await panelOf(app.defaultPanelId))?.tabIds).not.toContain(second.id);
    });

    it('makes the restored tab the panel active tab', async () => {
      const first = await addQuery();
      const second = await addQuery();
      await app.caller.tab.remove({ id: first.id });

      await app.caller.tab.restoreTab({});

      const panel = await panelOf(app.defaultPanelId);
      expect(panel?.activeTabId).toBe(first.id);
      expect(panel?.tabIds).toContain(second.id);
    });

    it('restores into a named panel', async () => {
      const tab = await addQuery();
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      await app.caller.tab.remove({ id: tab.id });

      await app.caller.tab.restoreTab({ panelId: newPanelId });

      expect((await panelOf(newPanelId))?.tabIds).toEqual([tab.id]);
    });

    it('refuses when there is nothing to restore', async () => {
      const error = await rejection(app.caller.tab.restoreTab({}));
      expect(error.message).toBe('No closed tabs to restore');
    });

    it('appends the restored tab after the tabs already in the panel', async () => {
      const first = await addQuery();
      await app.caller.tab.remove({ id: first.id });
      const second = await addQuery();
      const third = await addQuery();

      await app.caller.tab.restoreTab({});

      const tabs = await panelTabs(app, { panelId: app.defaultPanelId });
      expect(tabs.map((t) => t.id)).toEqual([second.id, third.id, first.id]);
    });

    /**
     * The id is checked against the row: an id that does not exist must not "restore" and become
     * the panel's ACTIVE tab, a panel pointing at something `tab.get` answers `undefined` for. Not
     * reachable from the tab strip, but MCP and a second window both are.
     */
    it('refuses a tabId that does not exist, and leaves the panel alone', async () => {
      const open = await addQuery();
      const before = await panelOf(app.defaultPanelId);

      const error = await rejection(
        app.caller.tab.restoreTab({ tabId: '11111111-2222-3333-4444-555555555555' })
      );

      expect(error.message).toContain('is not a closed tab');
      const panel = await panelOf(app.defaultPanelId);
      expect(panel?.activeTabId).toBe(before?.activeTabId);
      expect(panel?.tabIds).toEqual([open.id]);
    });

    it('refuses a tab that is open rather than closed', async () => {
      const open = await addQuery();

      const error = await rejection(app.caller.tab.restoreTab({ tabId: open.id }));

      expect(error.message).toContain('is not a closed tab');
    });
  });

  describe('listClosedTabs', () => {
    it('lists closed tabs and leaves the open ones out', async () => {
      const open = await addQuery({ title: 'still open' });
      const closed = await addQuery({ title: 'gone' });
      await app.caller.tab.remove({ id: closed.id });

      const list = await app.caller.tab.listClosedTabs();

      expect(list.map((t) => t.id)).toEqual([closed.id]);
      expect(list.map((t) => t.id)).not.toContain(open.id);
    });

    it('is empty before anything is closed', async () => {
      await addQuery();
      expect(await app.caller.tab.listClosedTabs()).toEqual([]);
    });
  });

  // Search

  describe('search', () => {
    it('matches on the title', async () => {
      await addQuery({ title: 'orders by region' });
      await addQuery({ title: 'users' });

      const found = await app.caller.tab.search({ query: 'region' });

      expect(found.map((t) => t.title)).toEqual(['orders by region']);
    });

    it('matches on the query code, not only the title', async () => {
      await addQuery({ title: 'nondescript', code: "db.collection('invoices').find()" });
      await addQuery({ title: 'other', code: "db.collection('users').find()" });

      const found = await app.caller.tab.search({ query: 'invoices' });

      expect(found.map((t) => t.title)).toEqual(['nondescript']);
    });

    it('filters by connection and by database', async () => {
      const other = seedConnection(app, { name: 'c2', uri: 'mongodb://localhost:27025' });
      await addQuery({ title: 'mine', dbName: 'alpha' });
      await addQuery({ title: 'theirs', connectionId: other, dbName: 'beta' });

      expect((await app.caller.tab.search({ connectionId })).map((t) => t.title)).toEqual(['mine']);
      expect((await app.caller.tab.search({ dbName: 'beta' })).map((t) => t.title)).toEqual([
        'theirs'
      ]);
    });

    it('finds a SQL draft by its SQL and its database, and answers its text as code', async () => {
      await addProviderTab(app.workspaceRepo, {
        connectionId,
        title: 'draft',
        request: {
          version: 1,
          providerId: 'postgresql',
          kind: 'sql',
          database: 'warehouse',
          schema: null,
          text: 'SELECT total FROM invoices_pg',
          parameters: []
        }
      });
      await addQuery({ title: 'other', dbName: 'alpha' });

      const byText = await app.caller.tab.search({ query: 'invoices_pg' });
      expect(byText.map((t) => [t.title, t.code])).toEqual([
        ['draft', 'SELECT total FROM invoices_pg']
      ]);
      expect((await app.caller.tab.search({ dbName: 'warehouse' })).map((t) => t.title)).toEqual([
        'draft'
      ]);
    });

    it('filters by type', async () => {
      await addQuery({ title: 'a query' });
      await app.caller.tab.addMarkdown({ content: '# hi', title: 'a note' });

      expect((await app.caller.tab.search({ type: 'markdown' })).map((t) => t.title)).toEqual([
        'a note'
      ]);
    });

    /**
     * `hasChart` looks on the tab's RESULT, in the separate `tab_results` table, where a chart
     * lives, not in the `data` column. This filter is also what the MCP `tab_search` tool offers to
     * an assistant.
     */
    it('filters to tabs that carry a chart', async () => {
      await addQuery({ title: 'plain' });
      const charted = await addQuery({ title: 'charted' });
      await app.caller.tab.saveChartConfig({
        tabId: charted.id,
        chartConfig: { chartType: 'bar', xAxisField: 'n', aggregation: 'count' }
      });

      const found = await app.caller.tab.search({ hasChart: true });

      expect(found.map((t) => t.title)).toEqual(['charted']);
    });

    it('leaves a tab out again once its chart is gone', async () => {
      const charted = await addQuery({ title: 'charted' });
      await app.caller.tab.saveChartConfig({
        tabId: charted.id,
        chartConfig: { chartType: 'bar', xAxisField: 'n', aggregation: 'count' }
      });
      expect(await app.caller.tab.search({ hasChart: true })).toHaveLength(1);

      // Closing the tab deletes its result row, chart and all.
      await app.caller.tab.remove({ id: charted.id });

      expect(await app.caller.tab.search({ hasChart: true, status: 'all' })).toEqual([]);
    });

    it('honours status and limit', async () => {
      const a = await addQuery({ title: 'a' });
      await addQuery({ title: 'b' });
      await addQuery({ title: 'c' });
      await app.caller.tab.remove({ id: a.id });

      expect(
        (await app.caller.tab.search({ status: 'active' })).map((t) => t.title).sort()
      ).toEqual(['b', 'c']);
      expect((await app.caller.tab.search({ status: 'closed' })).map((t) => t.title)).toEqual([
        'a'
      ]);
      expect(await app.caller.tab.search({ status: 'all' })).toHaveLength(3);
      expect(await app.caller.tab.search({ limit: 2 })).toHaveLength(2);
    });
  });

  // Per-tab view state

  describe('per-tab view state', () => {
    it('round-trips every setter the result panel writes', async () => {
      const tab = await addQuery();

      await app.caller.tab.setViewType({ id: tab.id, viewType: 'table' });
      await app.caller.tab.setPinnedColumns({ id: tab.id, pinnedColumns: ['_id', 'n'] });
      await app.caller.tab.setTreeConfig({ id: tab.id, treeConfig: { keyColWidth: 240 } });
      await app.caller.tab.setPreviewDrawer({
        id: tab.id,
        previewDrawer: { open: true, width: 320 }
      });
      await app.caller.tab.setPageSize({ id: tab.id, pageSize: 50 });
      await app.caller.tab.setEditorSplitSize({ id: tab.id, editorSplitSize: 40 });
      await app.caller.tab.setEditorMode({ id: tab.id, editorMode: 'builder' });
      await app.caller.tab.setResultFullscreen({ id: tab.id, resultFullscreen: 'window' });

      const after = (await app.caller.tab.get({ id: tab.id })) as Record<string, any>;
      expect(after['viewType']).toBe('table');
      expect(after['pinnedColumns']).toEqual(['_id', 'n']);
      expect(after['treeConfig']).toEqual({ keyColWidth: 240 });
      expect(after['previewDrawer']).toEqual({ open: true, width: 320 });
      expect(after['pageSize']).toBe(50);
      expect(after['editorSplitSize']).toBe(40);
      expect(after['editorMode']).toBe('builder');
      expect(after['resultFullscreen']).toBe('window');
    });

    it('mirrors tableConfig.pinnedColumns onto the legacy field', async () => {
      const tab = await addQuery();

      await app.caller.tab.setTableConfig({
        id: tab.id,
        tableConfig: { pinnedColumns: ['a'], columnWidths: { a: 120 }, sortColumn: 'a' }
      });

      const after = (await app.caller.tab.get({ id: tab.id })) as Record<string, any>;
      expect(after['tableConfig']).toEqual({
        pinnedColumns: ['a'],
        columnWidths: { a: 120 },
        sortColumn: 'a'
      });
      expect(after['pinnedColumns']).toEqual(['a']);
    });

    it('stores the aggregation builder stages', async () => {
      const tab = await addQuery();
      const stages = [
        { id: 's1', operator: '$match', body: '{ n: 1 }', enabled: true, collapsed: false }
      ];

      await app.caller.tab.setBuilderState({
        id: tab.id,
        builderStages: stages,
        builderCollectionName: 'orders'
      });

      const after = (await app.caller.tab.get({ id: tab.id })) as Record<string, any>;
      expect(after['builderStages']).toEqual(stages);
      expect(after['builderCollectionName']).toBe('orders');
    });

    it('leaves a non-query tab alone', async () => {
      const md = await app.caller.tab.addMarkdown({ content: '# hi', title: 'note' });

      await app.caller.tab.setViewType({ id: md.id, viewType: 'table' });
      await app.caller.tab.setPageSize({ id: md.id, pageSize: 50 });
      await app.caller.tab.saveChartConfig({
        tabId: md.id,
        chartConfig: { chartType: 'bar', xAxisField: 'n', aggregation: 'count' }
      });

      const after = (await app.caller.tab.get({ id: md.id })) as Record<string, any>;
      expect(after['viewType']).toBeUndefined();
      expect(after['pageSize']).toBeUndefined();
      expect(after['result']).toBeUndefined();
    });

    it('keeps the chart config when a new result is written', async () => {
      const tab = await addQuery();
      await app.caller.tab.saveChartConfig({
        tabId: tab.id,
        chartConfig: { chartType: 'pie', xAxisField: 'tag', aggregation: 'count' }
      });

      // What the execution service writes when a run finishes.
      await app.caller.tab.setContent({ id: tab.id, content: 'ignored for a query tab' });
      const before = (await app.caller.tab.get({ id: tab.id })) as Record<string, any>;
      expect(before['result']?.chartConfig?.chartType).toBe('pie');
    });

    it('setContent writes to a markdown tab', async () => {
      const md = await app.caller.tab.addMarkdown({ content: 'first', title: 'note' });

      await app.caller.tab.setContent({ id: md.id, content: 'second' });

      expect(((await app.caller.tab.get({ id: md.id })) as { content?: string })?.content).toBe(
        'second'
      );
    });
  });

  // Other tab types

  describe('cluster monitor and user management tabs', () => {
    it('creates a cluster-monitor tab and updates its poll interval', async () => {
      const tab = await app.caller.tab.addClusterMonitor({
        connectionId,
        title: 'monitor',
        pollIntervalMs: 5000
      });
      expect(tab.type).toBe('cluster-monitor');

      await app.caller.tab.setPollInterval({ id: tab.id, pollIntervalMs: 10000 });

      const after = (await app.caller.tab.get({ id: tab.id })) as Record<string, any>;
      expect(after['pollIntervalMs']).toBe(10000);
    });

    it('ignores a poll interval set on a tab that is not a monitor', async () => {
      const tab = await addQuery();

      await app.caller.tab.setPollInterval({ id: tab.id, pollIntervalMs: 10000 });

      const after = (await app.caller.tab.get({ id: tab.id })) as Record<string, any>;
      expect(after['pollIntervalMs']).toBeUndefined();
    });

    it('creates a user-management tab', async () => {
      const tab = await app.caller.tab.addUserManagement({ connectionId, title: 'users' });

      expect(tab.type).toBe('user-management');
      expect((await app.caller.tab.get({ id: tab.id }))?.type).toBe('user-management');
    });
  });

  // Insertion position

  describe('insertAfterTabId', () => {
    it('drops the new tab in right after the one named', async () => {
      const a = await addQuery({ title: 'a' });
      const b = await addQuery({ title: 'b' });
      const c = await addQuery({ title: 'c' });

      const inserted = await addQuery({ title: 'a2', insertAfterTabId: a.id });

      const tabs = await panelTabs(app, { panelId: app.defaultPanelId });
      expect(tabs.map((t) => t.id)).toEqual([a.id, inserted.id, b.id, c.id]);
    });

    it('takes the panel from the tab it is inserting after', async () => {
      const a = await addQuery({ title: 'a' });
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      const moved = await addQuery({ title: 'moved', panelId: newPanelId });

      const inserted = await app.caller.tab.addQuery({
        connectionId,
        dbName: 'testdb',
        code: "db.collection('c').find()",
        title: 'after-moved',
        insertAfterTabId: moved.id
      });

      expect(inserted.panelId).toBe(newPanelId);
      expect((await panelOf(newPanelId))?.tabIds).toEqual([moved.id, inserted.id]);
      expect((await panelOf(app.defaultPanelId))?.tabIds).toEqual([a.id]);
    });

    it('appends when the named tab is in another panel than the one asked for', async () => {
      const a = await addQuery({ title: 'a' });
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      const elsewhere = await addQuery({ title: 'elsewhere', panelId: newPanelId });
      const b = await addQuery({ title: 'b' });

      const inserted = await addQuery({ title: 'c', insertAfterTabId: elsewhere.id });

      const tabs = await panelTabs(app, { panelId: app.defaultPanelId });
      expect(tabs.map((t) => t.id)).toEqual([a.id, b.id, inserted.id]);
    });
  });

  // Reorder

  describe('reorder', () => {
    it('ignores ids that are not in the panel', async () => {
      const a = await addQuery();
      const b = await addQuery();

      await app.caller.tab.reorder({
        panelId: app.defaultPanelId,
        tabIds: [b.id, 'not-a-tab', a.id]
      });

      const tabs = await panelTabs(app, { panelId: app.defaultPanelId });
      expect(tabs.map((t) => t.id)).toEqual([b.id, a.id]);
    });

    /**
     * A partial list renumbers the tabs it OMITS too, so no two tabs share a position (two tabs at
     * the same position would be ordered by SQLite's tiebreak, which can differ between two reads).
     * The renderer always sends the whole panel; MCP and a second window do not.
     */
    it('appends the tabs a partial list left out, without colliding orders', async () => {
      const a = await addQuery({ title: 'a' });
      const b = await addQuery({ title: 'b' });
      const c = await addQuery({ title: 'c' });

      await app.caller.tab.reorder({ panelId: app.defaultPanelId, tabIds: [c.id, a.id] });

      const rows = app.sqlite
        .query('SELECT id, "order" FROM tabs WHERE panel_id = ? ORDER BY "order"')
        .all(app.defaultPanelId) as Array<{ id: string; order: number }>;
      expect(rows.map((r) => r.order)).toEqual([0, 1, 2]);
      // The named ones first, in the order given; the omitted one after, where it was.
      expect(rows.map((r) => r.id)).toEqual([c.id, a.id, b.id]);
      const listed = await panelTabs(app, { panelId: app.defaultPanelId });
      expect(listed.map((t) => t.id)).toEqual([c.id, a.id, b.id]);
    });
  });

  // Panels

  describe('panels', () => {
    it('renames a panel, trimming the name', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'vertical'
      });

      await app.caller.panel.rename({ panelId: newPanelId, name: '  Reports  ' });

      expect((await panelOf(newPanelId))?.name).toBe('Reports');
    });

    it('splitAndMoveTab carries the tab into the new panel and clears the empty source', async () => {
      const a = await addQuery({ title: 'a' });
      const { newPanelId: first } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      const lone = await addQuery({ title: 'lone', panelId: first });

      const { newPanelId: second } = await app.caller.panel.splitAndMoveTab({
        panelId: first,
        direction: 'vertical',
        tabId: lone.id
      });

      const workspace = await app.caller.workspace.get();
      expect(workspace.panels[second]?.tabIds).toEqual([lone.id]);
      // `first` held only that tab, so it is gone again.
      expect(workspace.panels[first]).toBeUndefined();
      expect(workspace.panels[app.defaultPanelId]?.tabIds).toEqual([a.id]);
    });

    it('splitAndMoveTab keeps a source panel that still has tabs', async () => {
      const a = await addQuery({ title: 'a' });
      const b = await addQuery({ title: 'b' });

      const { newPanelId } = await app.caller.panel.splitAndMoveTab({
        panelId: app.defaultPanelId,
        direction: 'horizontal',
        tabId: b.id
      });

      const workspace = await app.caller.workspace.get();
      expect(workspace.panels[newPanelId]?.tabIds).toEqual([b.id]);
      expect(workspace.panels[app.defaultPanelId]?.tabIds).toEqual([a.id]);
    });

    it('splitAndMoveTab hands the source panel a new active tab', async () => {
      const a = await addQuery({ title: 'a' });
      const b = await addQuery({ title: 'b' });
      expect((await panelOf(app.defaultPanelId))?.activeTabId).toBe(b.id);

      await app.caller.panel.splitAndMoveTab({
        panelId: app.defaultPanelId,
        direction: 'horizontal',
        tabId: b.id
      });

      expect((await panelOf(app.defaultPanelId))?.activeTabId).toBe(a.id);
    });

    it('writes a layout tree straight through', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      await updateLayout(app, {
        layout: {
          type: 'split',
          direction: 'vertical',
          children: [
            { type: 'panel', panelId: newPanelId },
            { type: 'panel', panelId: app.defaultPanelId }
          ],
          sizes: [70, 30]
        }
      });

      const workspace = await app.caller.workspace.get();
      const main = workspace.windows.find((w) => w.type === 'main');
      expect(main?.layout).toEqual({
        type: 'split',
        direction: 'vertical',
        children: [
          { type: 'panel', panelId: newPanelId },
          { type: 'panel', panelId: app.defaultPanelId }
        ],
        sizes: [70, 30]
      });
    });

    /**
     * The tabs were moved with a bare repository write, so the receiving panel's `activeTabId`
     * was never touched: closing a panel while the default one was empty handed it a tab strip
     * over a blank body until the user clicked something (fixed 2026-08-19).
     */
    it('activates a tab in the panel that receives them', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      const first = await addQuery({ title: 'first', panelId: newPanelId });
      const second = await addQuery({ title: 'second', panelId: newPanelId });
      await app.caller.tab.activate({ id: first.id });
      expect((await panelOf(app.defaultPanelId))?.tabIds).toEqual([]);

      await removePanel(app, { panelId: newPanelId });

      const panel = await panelOf(app.defaultPanelId);
      expect(panel?.tabIds.sort()).toEqual([first.id, second.id].sort());
      // The tab that was active in the panel being closed stays the active one.
      expect(panel?.activeTabId).toBe(first.id);
    });

    it('leaves the receiving panel’s own active tab alone', async () => {
      const staying = await addQuery({ title: 'staying' });
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      const moved = await addQuery({ title: 'moved', panelId: newPanelId });
      await app.caller.tab.activate({ id: staying.id });

      await removePanel(app, { panelId: newPanelId });

      const panel = await panelOf(app.defaultPanelId);
      expect(panel?.tabIds.sort()).toEqual([staying.id, moved.id].sort());
      expect(panel?.activeTabId).toBe(staying.id);
    });
  });

  // Detached windows

  describe('detached windows', () => {
    it('updates the bounds of a detached window', async () => {
      const tab = await addQuery();
      const detached = await app.caller.window.detachTab({ tabId: tab.id });

      await app.caller.window.updateBounds({
        windowId: detached!.id,
        bounds: { x: 10, y: 20, width: 900, height: 700 }
      });

      const windows = await detachedWindows(app);
      expect(windows[0]?.bounds).toEqual({ x: 10, y: 20, width: 900, height: 700 });
    });

    it('reports a tab that does not exist as NOT_FOUND', async () => {
      const error = await rejection(app.caller.window.detachTab({ tabId: 'nope' }));
      expect(error.message).toBe('Tab nope not found');
    });

    it('hands the source panel a new active tab when the detached one was active', async () => {
      const a = await addQuery({ title: 'a' });
      const b = await addQuery({ title: 'b' });

      await app.caller.window.detachTab({ tabId: b.id });

      expect((await panelOf(app.defaultPanelId))?.activeTabId).toBe(a.id);
    });

    /**
     * Closing the window is the most reflexive way to close a detached tab, so it closes the same
     * way the tab strip's own close does: the tab reaches the closed-tab list and `restoreTab` can
     * find it, rather than being HARD-deleted.
     */
    it('closes the tab rather than destroying it, so it can be restored', async () => {
      const tab = await addQuery({ title: 'detached' });
      const detached = await app.caller.window.detachTab({ tabId: tab.id });

      await app.caller.window.close({ windowId: detached!.id });

      expect((await app.caller.tab.listClosedTabs()).map((t) => t.id)).toContain(tab.id);
      expect(await app.caller.tab.restoreTab({})).toBe(tab.id);
      const restored = await app.caller.tab.get({ id: tab.id });
      expect(restored?.title).toBe('detached');
      expect((restored as { code?: string })?.code).toBe(tab.code);
      expect((await panelOf(app.defaultPanelId))?.tabIds).toContain(tab.id);
    });

    it('takes the window with it, leaving no detached window behind', async () => {
      const tab = await addQuery({ title: 'detached' });
      const detached = await app.caller.window.detachTab({ tabId: tab.id });

      await app.caller.window.close({ windowId: detached!.id });

      expect(await detachedWindows(app)).toEqual([]);
      // And the closed tab is not in a panel until it is restored.
      expect((await panelOf(app.defaultPanelId))?.tabIds).not.toContain(tab.id);
    });
  });

  // Connection teardown

  describe('favorite links', () => {
    it('links the tab to the favorite it was saved as', async () => {
      const tab = await addQuery({ title: 'saved' });

      const favorite = await app.caller.favoriteQueries.addFromTab({
        tabId: tab.id,
        name: 'My favourite'
      });

      const after = (await app.caller.tab.get({ id: tab.id })) as Record<string, any>;
      expect(after['favoriteId']).toBe(favorite.id);
    });

    it('unlinks every tab when the favorite is deleted', async () => {
      const one = await addQuery({ title: 'one' });
      const favorite = await app.caller.favoriteQueries.addFromTab({
        tabId: one.id,
        name: 'shared'
      });
      const two = await addQuery({ title: 'two' });
      await app.caller.tab.addQuery({
        connectionId,
        dbName: 'testdb',
        code: "db.collection('c').find()",
        title: 'three',
        panelId: app.defaultPanelId,
        favoriteId: favorite.id
      });

      await app.caller.favoriteQueries.remove({ id: favorite.id });

      const first = (await app.caller.tab.get({ id: one.id })) as Record<string, any>;
      expect(first['favoriteId']).toBeUndefined();
      const second = (await app.caller.tab.get({ id: two.id })) as Record<string, any>;
      expect(second['favoriteId']).toBeUndefined();
    });

    it('renaming a linked tab renames the favorite with it', async () => {
      const tab = await addQuery({ title: 'before' });
      const favorite = await app.caller.favoriteQueries.addFromTab({
        tabId: tab.id,
        name: 'before'
      });

      await app.caller.tab.updateTitle({ id: tab.id, title: 'after' });

      const favorites = await app.caller.favoriteQueries.getAll();
      expect(favorites.find((f) => f.id === favorite.id)?.name).toBe('after');
    });
  });

  describe('the closed-tab cap', () => {
    it('an ordinary close keeps the 100 most recent closed tabs', async () => {
      const now = Date.now();
      for (let i = 0; i < 100; i++) {
        app.sqlite
          .query(
            'INSERT INTO tabs (id, type, title, "order", data, closed_at, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?)'
          )
          .run(`closed-${i}`, 'markdown', `note ${i}`, '{"content":""}', now - i, now, now);
      }
      const tab = await addQuery({ title: 'closing' });

      await app.caller.tab.remove({ id: tab.id });

      const closedCount = (
        app.sqlite.query('SELECT count(*) AS n FROM tabs WHERE closed_at IS NOT NULL').get() as {
          n: number;
        }
      ).n;
      expect(closedCount).toBe(100);
    });
  });

  describe('removing a connection', () => {
    it('closes its monitor tab and keeps its query tabs open', async () => {
      const other = seedConnection(app, { name: 'c2', uri: 'mongodb://localhost:27025' });
      const kept = await addQuery({ title: 'kept' });
      const monitor = await app.caller.tab.addClusterMonitor({
        connectionId,
        title: 'monitor',
        pollIntervalMs: 5000
      });
      const survivor = await addQuery({ title: 'survivor', connectionId: other });

      await deleteConnection(app.caller, { id: connectionId });

      const panel = await panelOf(app.defaultPanelId);
      expect(panel?.tabIds).toEqual([kept.id, survivor.id]);
      // The monitor's row goes, so the closed list cannot bring it back.
      expect(await app.caller.tab.listClosedTabs()).toEqual([]);
      expect((await app.caller.tab.get({ id: monitor.id })) ?? null).toBeNull();
    });
  });
});
