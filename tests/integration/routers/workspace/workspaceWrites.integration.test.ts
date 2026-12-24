import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { LayoutNode, MainWindow, QueryTab } from '@shared/types';
import { PanelNotEmptyError } from '@sidecar/workspace/structureWrites';
import { detachedWindows, panelTabs, removePanel, splitPanel } from '@tests/helpers/app/panelOps';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * The structural workspace writes under concurrency and failure: the write lock in `WorkspaceModel`
 * (`workspaceWrites.ts`) and the transactions in `structureWrites.ts`. Each case sends its calls at
 * the same time, as a tRPC batch, "close others" or an MCP tool does, or makes one statement fail,
 * and then checks that the workspace still holds together.
 */
describe('workspace structural writes', () => {
  let app: TestApp;
  let connectionId: string;

  beforeEach(async () => {
    app = await createTestApp('workspace-writes');
    connectionId = seedConnection(app, { name: 'c1', uri: 'mongodb://localhost:27025' });
  });

  afterEach(() => app.cleanup());

  it('the test app starts with the workspace a fresh install writes', async () => {
    // `createTestApp` seeds through `ensureDefaultWorkspace`: one panel named Panel 1, and it is
    // the active panel. Its own seed named no panel and set no active panel.
    expect(app.sqlite.query('SELECT id, name FROM panels').all()).toEqual([
      { id: app.defaultPanelId, name: 'Panel 1' }
    ]);
    expect(app.sqlite.query('SELECT active_panel_id AS active FROM workspace').all()).toEqual([
      { active: app.defaultPanelId }
    ]);
    expect((await app.caller.workspace.get()).activePanelId).toBe(app.defaultPanelId);
  });

  let counter = 0;
  const addQuery = (panelId: string = app.defaultPanelId) => {
    counter += 1;
    return app.caller.tab.addQuery({
      connectionId,
      dbName: 'testdb',
      code: `db.collection('c').find({ n: ${counter} })`,
      title: `q${counter}`,
      panelId
    } as never);
  };

  const layoutIds = (node: LayoutNode): string[] =>
    node.type === 'panel' ? [node.panelId] : node.children.flatMap(layoutIds);

  /**
   * The rules every structural write keeps: the layout names each panel row and no other, a
   * panel's active tab is one of its tabs, the active panel exists, and each open tab is in a
   * panel or in a detached window.
   */
  async function expectConsistent(): Promise<void> {
    const ws = await app.caller.workspace.get();
    const main = ws.windows.find((w): w is MainWindow => w.type === 'main')!;
    expect(layoutIds(main.layout).sort()).toEqual(Object.keys(ws.panels).sort());
    for (const panel of Object.values(ws.panels)) {
      if (panel.activeTabId !== undefined) expect(panel.tabIds).toContain(panel.activeTabId);
    }
    const closedActive = app.sqlite
      .query(
        `SELECT p.id FROM panels p JOIN tabs t ON t.id = p.active_tab_id
           WHERE t.closed_at IS NOT NULL`
      )
      .all();
    expect(closedActive).toEqual([]);
    if (ws.activePanelId !== undefined) expect(Object.keys(ws.panels)).toContain(ws.activePanelId);
    const lost = app.sqlite
      .query(
        `SELECT id FROM tabs WHERE closed_at IS NULL AND panel_id IS NULL
           AND id NOT IN (SELECT tab_id FROM detached_windows)`
      )
      .all();
    expect(lost).toEqual([]);
  }

  const openRow = (tabId: string) =>
    app.sqlite.query('SELECT panel_id, closed_at FROM tabs WHERE id = ?').get(tabId) as {
      panel_id: string | null;
      closed_at: number | null;
    } | null;

  describe('reattach', () => {
    it('refuses window.reattachTab with a wrong panel ID, and changes nothing', async () => {
      const tab = await addQuery();
      const second = await addQuery();
      await app.caller.window.detachTab({ tabId: tab.id });
      const before = await app.caller.workspace.get();

      const error = await rejection(
        app.caller.window.reattachTab({ tabId: tab.id, targetPanelId: 'no-such-panel' })
      );
      expect(error.message).toContain('Panel no-such-panel not found');

      const windows = await detachedWindows(app);
      expect(windows.map((w) => w.tabId)).toEqual([tab.id]);
      expect(openRow(tab.id)).toEqual({ panel_id: null, closed_at: null });
      const after = await app.caller.workspace.get();
      expect(after.activePanelId).toBe(before.activePanelId!);
      expect(after.panels[app.defaultPanelId]?.activeTabId).toBe(second.id);
      await expectConsistent();
    });

    it('refuses MCP window_reattach with a wrong panel ID, and changes nothing', async () => {
      await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
      });
      const mcp = await app.connectMCP();
      const tab = await addQuery();
      await app.caller.window.detachTab({ tabId: tab.id });
      const before = await app.caller.workspace.get();

      const result = (await mcp.callTool({
        name: 'window_reattach',
        arguments: { tabId: tab.id, targetPanelId: 'stale-panel' }
      })) as { isError?: boolean; content: Array<{ text?: string }> };
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text ?? '').toContain('Panel stale-panel not found');

      expect((await detachedWindows(app)).map((w) => w.tabId)).toEqual([tab.id]);
      expect(openRow(tab.id)).toEqual({ panel_id: null, closed_at: null });
      expect((await app.caller.workspace.get()).activePanelId).toBe(before.activePanelId!);
      await expectConsistent();
    });
  });

  describe('the tab a window write names', () => {
    it('refuses a reattach of a tab that is in a panel, and changes nothing', async () => {
      const { newPanelId: right } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      const tab = await addQuery();
      await addQuery(right);
      const error = await rejection(
        app.caller.window.reattachTab({ tabId: tab.id, targetPanelId: right })
      );
      expect(error.message).toContain('is not detached');
      expect(openRow(tab.id)?.panel_id).toBe(app.defaultPanelId);
      await expectConsistent();
    });

    it('refuses a reattach of a closed tab, and changes nothing', async () => {
      const tab = await addQuery();
      await addQuery();
      await app.caller.window.detachTab({ tabId: tab.id });
      // The window goes with its tab's close; the closed tab is then named again.
      const [window] = await detachedWindows(app);
      await app.caller.window.close({ windowId: window!.id });
      const error = await rejection(
        app.caller.window.reattachTab({ tabId: tab.id, targetPanelId: app.defaultPanelId })
      );
      expect(error.message).toContain('is closed');
      expect(openRow(tab.id)?.panel_id).toBeNull();
      await expectConsistent();
    });

    it('refuses a detach of a closed tab, and makes no window', async () => {
      const tab = await addQuery();
      await addQuery();
      await app.caller.tab.remove({ id: tab.id });
      const error = await rejection(app.caller.window.detachTab({ tabId: tab.id }));
      expect(error.message).toContain('is closed');
      expect(await detachedWindows(app)).toEqual([]);
      await expectConsistent();
    });

    it('refuses a restore into a panel that does not exist, by name', async () => {
      const tab = await addQuery();
      await addQuery();
      await app.caller.tab.remove({ id: tab.id });
      const error = await rejection(
        app.mcpModels.workspaceModel.restoreTab({ tabId: tab.id, panelId: 'no-such-panel' })
      );
      expect(error.message).toContain('Panel no-such-panel not found');
      expect(openRow(tab.id)?.closed_at).not.toBeNull();
      await expectConsistent();
    });
  });

  describe('layout', () => {
    it('keeps every live panel in the layout when splits and resizes arrive at once', async () => {
      const { newPanelId: right } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      const leftMoving = await addQuery();
      await addQuery();
      const rightMoving = await addQuery(right);
      await addQuery(right);
      const resize = (sizes: number[]) =>
        app.caller.workspace.updateLayoutSizes({ panelIds: [app.defaultPanelId, right], sizes });

      const [leftSplit, , rightSplit] = await Promise.all([
        app.caller.panel.splitAndMoveTab({
          panelId: app.defaultPanelId,
          direction: 'vertical',
          tabId: leftMoving.id
        }),
        resize([30, 70]),
        app.caller.panel.splitAndMoveTab({
          panelId: right,
          direction: 'vertical',
          tabId: rightMoving.id
        }),
        resize([40, 60])
      ]);

      const ws = await app.caller.workspace.get();
      const main = ws.windows.find((w): w is MainWindow => w.type === 'main')!;
      expect(layoutIds(main.layout)).toContain(leftSplit.newPanelId);
      expect(layoutIds(main.layout)).toContain(rightSplit.newPanelId);
      expect(ws.panels[leftSplit.newPanelId]?.tabIds).toEqual([leftMoving.id]);
      expect(ws.panels[rightSplit.newPanelId]?.tabIds).toEqual([rightMoving.id]);
      await expectConsistent();
    });

    it('removes the panel "close all" empties, and leaves no active tab that is closed', async () => {
      const { newPanelId: right } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      await addQuery();
      const tabs = [await addQuery(right), await addQuery(right), await addQuery(right)];
      await addQuery(right).then((t) => tabs.push(t));

      await Promise.all(tabs.map((t) => app.caller.tab.remove({ id: t.id })));

      const ws = await app.caller.workspace.get();
      expect(ws.panels[right]).toBeUndefined();
      await expectConsistent();
    });

    it('does not lose a tab added to a panel while the panel is removed, in either order', async () => {
      const model = app.mcpModels.workspaceModel;
      const addTo = (panelId: string) =>
        model.addQueryTab({
          connectionId,
          dbName: 'testdb',
          code: 'db.c.find({})',
          title: 't',
          panelId
        });

      for (const addFirst of [true, false]) {
        const { newPanelId: right } = await splitPanel(app, {
          panelId: app.defaultPanelId,
          direction: 'horizontal'
        });
        await addQuery(right);

        const [added] = addFirst
          ? await Promise.all([addTo(right), removePanel(app, { panelId: right })])
          : await Promise.all([
              removePanel(app, { panelId: right }).then(() => undefined),
              addTo(right)
            ]).then(([, tab]) => [tab]);

        const ws = await app.caller.workspace.get();
        expect(ws.panels[right]).toBeUndefined();
        expect(ws.panels[app.defaultPanelId]?.tabIds).toContain(added.id);
        // Added after the removal, the tab lands in the focused panel and the answer says so.
        if (!addFirst) expect(added.panelId).toBe(app.defaultPanelId);
        await expectConsistent();
      }
    });

    it('refuses to delete a panel that holds an open tab, and the tab keeps its panel', async () => {
      const { newPanelId: right } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      const tab = await addQuery(right);

      const error = await rejection(app.workspaceRepo.deletePanel(right));
      expect(error).toBeInstanceOf(PanelNotEmptyError);
      expect(openRow(tab.id)).toEqual({ panel_id: right, closed_at: null });
      await expectConsistent();
    });

    it('moves the active panel to the fallback when the active panel is removed', async () => {
      const { newPanelId: right } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      const tab = await addQuery(right);
      expect((await app.caller.workspace.get()).activePanelId).toBe(right);

      await removePanel(app, { panelId: right });

      const ws = await app.caller.workspace.get();
      expect(ws.activePanelId).toBe(app.defaultPanelId);
      expect(ws.panels[app.defaultPanelId]?.tabIds).toContain(tab.id);
      await expectConsistent();
    });
  });

  describe('windows', () => {
    it('keeps the window and its tab when the approval rejection of a close throws', async () => {
      const tab = await addQuery();
      const window = await app.caller.window.detachTab({ tabId: tab.id });
      app.mcpModels.workspaceModel.bindReviews({
        findByTabId: (tabId: string) =>
          (tabId === tab.id ? { id: 'review-1', status: 'pending' } : undefined) as never,
        resolve: async () => {
          throw new Error('broker down');
        }
      });

      const error = await rejection(app.caller.window.close({ windowId: window.id }));
      expect(error.message).toContain('broker down');

      expect((await detachedWindows(app)).map((w) => w.id)).toEqual([window.id]);
      expect(openRow(tab.id)).toEqual({ panel_id: null, closed_at: null });
      await expectConsistent();
    });

    it('leaves the tab in its panel when the window insert of a detach fails', async () => {
      const tab = await addQuery();
      await addQuery();
      app.sqlite.exec(
        "CREATE TRIGGER refuse_window BEFORE INSERT ON detached_windows BEGIN SELECT RAISE(ABORT, 'no window'); END;"
      );

      const error = await rejection(app.caller.window.detachTab({ tabId: tab.id }));
      expect(error.message).toContain('no window');
      expect(openRow(tab.id)).toEqual({ panel_id: app.defaultPanelId, closed_at: null });
      await expectConsistent();
    });
  });

  describe('profile tabs', () => {
    it('closes the other tabs of a deleted profile when one close fails, and reports it', async () => {
      const add = (title: string) =>
        app.caller.tab.addClusterMonitor({ connectionId, title, panelId: app.defaultPanelId });
      const [first, failing, last] = [await add('m1'), await add('m2'), await add('m3')];
      app.mcpModels.workspaceModel.bindReviews({
        findByTabId: (tabId: string) =>
          (tabId === failing.id ? { id: 'review-2', status: 'pending' } : undefined) as never,
        resolve: async () => {
          throw new Error('broker down');
        }
      });

      const error = await rejection<AggregateError>(
        app.mcpModels.workspaceModel.closeProfileTabs(connectionId)
      );
      expect(error).toBeInstanceOf(AggregateError);
      expect(error.errors).toHaveLength(1);
      expect(String((error.errors[0] as Error).message)).toContain(failing.id);

      for (const tab of [first, failing, last]) expect(openRow(tab.id)).toBeNull();
      await expectConsistent();
    });

    it('leaves no empty panel when the failed close was its last tab', async () => {
      const keep = await addQuery();
      const { newPanelId: right } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      const failing = await app.caller.tab.addClusterMonitor({
        connectionId,
        title: 'only',
        panelId: right
      });
      app.mcpModels.workspaceModel.bindReviews({
        findByTabId: (tabId: string) =>
          (tabId === failing.id ? { id: 'review-x', status: 'pending' } : undefined) as never,
        resolve: async () => {
          throw new Error('broker down');
        }
      });
      await rejection(app.mcpModels.workspaceModel.closeProfileTabs(connectionId));
      const ws = await app.caller.workspace.get();
      expect(ws.panels[app.defaultPanelId]).toBeDefined();
      expect(ws.panels[right]).toBeUndefined();
      expect(openRow(keep.id)?.panel_id).toBe(app.defaultPanelId);
      await expectConsistent();
    });
  });

  describe('tab order', () => {
    const orders = async () =>
      (await panelTabs(app, { panelId: app.defaultPanelId })).map((t) => t.order);

    it('keeps the order values unique and contiguous under concurrent reorders and adds', async () => {
      const [a, b, c] = [await addQuery(), await addQuery(), await addQuery()];

      await Promise.all([
        app.caller.tab.reorder({ panelId: app.defaultPanelId, tabIds: [c.id, b.id, a.id] }),
        addQuery(),
        addQuery(),
        app.caller.tab.reorder({ panelId: app.defaultPanelId, tabIds: [b.id, a.id, c.id] }),
        addQuery(),
        app.caller.tab.clone({ id: a.id })
      ]);

      const values = await orders();
      expect(values).toHaveLength(7);
      expect([...values].sort((x, y) => x - y)).toEqual([0, 1, 2, 3, 4, 5, 6]);
      await expectConsistent();
    });

    it('gives an added tab its own order after a close in the middle of the strip', async () => {
      await addQuery();
      const middle = await addQuery();
      await addQuery();
      await app.caller.tab.remove({ id: middle.id });

      await addQuery();

      const values = await orders();
      expect(new Set(values).size).toBe(values.length);
    });

    it('leaves the strip as it was when one write of a reorder fails', async () => {
      const [a, b, c] = [await addQuery(), await addQuery(), await addQuery()];
      app.sqlite.exec(
        `CREATE TRIGGER refuse_order BEFORE UPDATE OF "order" ON tabs WHEN NEW.id = '${a.id}'
           BEGIN SELECT RAISE(ABORT, 'no order'); END;`
      );

      const error = await rejection(
        app.caller.tab.reorder({ panelId: app.defaultPanelId, tabIds: [c.id, b.id, a.id] })
      );
      expect(error.message).toContain('no order');
      const ids = (await panelTabs(app, { panelId: app.defaultPanelId })).map((t) => t.id);
      expect(ids).toEqual([a.id, b.id, c.id]);
      expect(await orders()).toEqual([0, 1, 2]);
    });
  });

  describe('tab rows', () => {
    it('writes no tab row when the result insert of a create fails', async () => {
      app.sqlite.exec(
        "CREATE TRIGGER refuse_result BEFORE INSERT ON tab_results BEGIN SELECT RAISE(ABORT, 'no result'); END;"
      );
      const tab: QueryTab = {
        id: crypto.randomUUID(),
        type: 'query',
        title: 'with a chart',
        panelId: app.defaultPanelId,
        order: 0,
        active: true,
        connectionId,
        dbName: 'testdb',
        code: 'db.c.find({})',
        result: { chartConfig: { type: 'bar' } as never }
      };

      const error = await rejection(app.workspaceRepo.createTab(tab));
      expect(error.message).toContain('no result');
      expect(openRow(tab.id)).toBeNull();
    });

    it('leaves the tab open when the result delete of a close fails', async () => {
      const tab = await addQuery();
      app.sqlite.exec(
        "CREATE TRIGGER refuse_result_delete BEFORE DELETE ON tab_results BEGIN SELECT RAISE(ABORT, 'keep result'); END;"
      );
      app.sqlite
        .query("INSERT INTO tab_results (tab_id, result, updated_at) VALUES (?, '{}', 0)")
        .run(tab.id);

      const error = await rejection(app.workspaceRepo.softDeleteTab(tab.id));
      expect(error.message).toContain('keep result');
      expect(openRow(tab.id)).toEqual({ panel_id: app.defaultPanelId, closed_at: null });
    });
  });
});
