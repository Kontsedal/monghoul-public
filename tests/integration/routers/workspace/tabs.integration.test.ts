import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { panelTabs, splitPanel } from '@tests/helpers/app/panelOps';
import { rejection } from '@tests/helpers/rejection';
import { seedJsonViewerTab } from '@tests/helpers/store/storedTabs';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

describe('tabs router', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('tabs');
  });

  afterEach(() => app.cleanup());

  // Tab creation

  describe('addQuery', () => {
    it('creates a query tab with given code', async () => {
      const connId = seedConnection(app, {
        name: 'test',
        uri: 'mongodb://localhost'
      });

      const tab = await app.caller.tab.addQuery({
        connectionId: connId,
        dbName: 'testdb',
        code: "db.collection('users').find()",
        title: 'Users Query',
        panelId: app.defaultPanelId
      });

      expect(tab.id).toBeDefined();
      expect(tab.type).toBe('query');
      expect(tab.title).toBe('Users Query');
      expect(tab.code).toBe("db.collection('users').find()");
      expect(tab.connectionId).toBe(connId);
      expect(tab.dbName).toBe('testdb');
    });

    it('generates fallback code when code is empty', async () => {
      const connId = seedConnection(app, {
        name: 'test2',
        uri: 'mongodb://localhost'
      });

      const tab = await app.caller.tab.addQuery({
        connectionId: connId,
        dbName: 'testdb',
        code: '',
        title: 'Empty',
        panelId: app.defaultPanelId
      });

      expect(tab.code).toContain('db.collection');
    });

    it('uses default panel when panelId is not provided', async () => {
      const connId = seedConnection(app, {
        name: 'test3',
        uri: 'mongodb://localhost'
      });

      const tab = await app.caller.tab.addQuery({
        connectionId: connId,
        dbName: 'testdb',
        code: 'db.test.find()',
        title: 'No Panel'
      });

      expect(tab.panelId).toBe(app.defaultPanelId);
    });
  });

  describe('addMarkdown', () => {
    it('creates a markdown tab', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: '# Hello World',
        title: 'Readme',
        sourceLabel: 'export',
        panelId: app.defaultPanelId
      });

      expect(tab.type).toBe('markdown');
      expect(tab.content).toBe('# Hello World');
      expect(tab.sourceLabel).toBe('export');
    });
  });

  /** No procedure opens one, and a stored one still reads. */
  describe('a stored JSON viewer tab', () => {
    it('has no procedure that creates one', () => {
      expect('addJSONViewer' in app.caller.tab).toBe(false);
    });

    it('still reads with its content and language', async () => {
      const seeded = await seedJsonViewerTab(app, {
        content: '{"key":"value"}',
        title: 'JSON View'
      });
      const tab = await app.caller.tab.get({ id: seeded.id });

      expect(tab?.type).toBe('json-viewer');
      expect(tab?.type === 'json-viewer' ? [tab.content, tab.language] : []).toEqual([
        '{"key":"value"}',
        'json'
      ]);
    });
  });

  // Tab retrieval

  describe('get', () => {
    it('returns a tab by id', async () => {
      const created = await app.caller.tab.addMarkdown({
        content: 'test',
        title: 'Get Test',
        panelId: app.defaultPanelId
      });

      const tab = await app.caller.tab.get({ id: created.id });
      expect(tab).toBeDefined();
      expect(tab!.id).toBe(created.id);
      expect(tab!.title).toBe('Get Test');
    });

    it('returns undefined for non-existent tab', async () => {
      const tab = await app.caller.tab.get({ id: 'non-existent' });
      expect(tab).toBeUndefined();
    });
  });

  // Tab operations

  describe('remove', () => {
    it('removes a tab', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'remove me',
        title: 'Remove',
        panelId: app.defaultPanelId
      });

      await app.caller.tab.remove({ id: tab.id });

      // The tab is soft-deleted, so it does not appear in the panel's `tabIds`.
      const workspace = await app.caller.workspace.get();
      const panelTabIds = workspace.panels[app.defaultPanelId]?.tabIds ?? [];
      expect(panelTabIds).not.toContain(tab.id);
      expect(workspace.tabs[tab.id]).toBeUndefined();
    });

    it('activates next tab when removing active tab', async () => {
      const tab1 = await app.caller.tab.addMarkdown({
        content: '1',
        title: 'Tab1',
        panelId: app.defaultPanelId
      });
      const tab2 = await app.caller.tab.addMarkdown({
        content: '2',
        title: 'Tab2',
        panelId: app.defaultPanelId
      });

      // tab2 should be active after creation
      await app.caller.tab.remove({ id: tab2.id });

      const ws = await app.caller.workspace.get();
      const panel = ws.panels[app.defaultPanelId]!;
      expect(panel.activeTabId).toBe(tab1.id);
    });

    it('handles removing last tab in panel', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'last',
        title: 'Last',
        panelId: app.defaultPanelId
      });

      await app.caller.tab.remove({ id: tab.id });

      const tabs = await panelTabs(app, {
        panelId: app.defaultPanelId
      });
      expect(tabs.length).toBe(0);
    });

    it('does nothing for non-existent tab', async () => {
      const before = await app.caller.workspace.get();
      await app.caller.tab.remove({ id: 'non-existent' });
      expect(await app.caller.workspace.get()).toEqual(before);
    });
  });

  describe('clone', () => {
    it('clones a tab with (copy) suffix', async () => {
      const original = await app.caller.tab.addMarkdown({
        content: 'original',
        title: 'Original',
        panelId: app.defaultPanelId
      });

      const cloned = await app.caller.tab.clone({ id: original.id });
      expect(cloned.id).not.toBe(original.id);
      expect(cloned.title).toBe('Original (copy)');
      expect(cloned.type).toBe('markdown');
    });

    it('throws for non-existent tab', async () => {
      await rejection(app.caller.tab.clone({ id: 'non-existent' }));
    });
  });

  describe('activate', () => {
    it('sets a tab as active in its panel', async () => {
      const tab1 = await app.caller.tab.addMarkdown({
        content: '1',
        title: 'T1',
        panelId: app.defaultPanelId
      });
      await app.caller.tab.addMarkdown({
        content: '2',
        title: 'T2',
        panelId: app.defaultPanelId
      });

      await app.caller.tab.activate({ id: tab1.id });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[app.defaultPanelId]!.activeTabId).toBe(tab1.id);
    });

    it('does nothing for non-existent tab', async () => {
      const before = await app.caller.workspace.get();
      await app.caller.tab.activate({ id: 'non-existent' });
      expect(await app.caller.workspace.get()).toEqual(before);
    });

    /**
     * Activating a query tab warms its connection in the background, so the first query does
     * not pay connection setup (`warmTabConnection` in `tabs.ts`). These pin the two halves
     * that make it safe rather than the warming itself: it must not delay the switch, and it
     * must not fail one.
     *
     * The warm is fire-and-forget against a host that is not there in these cases, so what is
     * asserted is that the procedure resolves and the activation landed anyway.
     */
    it('activating a query tab does not wait on, or fail from, its connection', async () => {
      // A port nothing listens on: the warm attempt cannot succeed, and must not matter.
      const connId = seedConnection(app, { name: 'unreachable', uri: 'mongodb://127.0.0.1:1' });
      const tab = await app.caller.tab.addQuery({
        connectionId: connId,
        dbName: 'db',
        code: 'db.x.find()',
        title: 'Q',
        panelId: app.defaultPanelId
      });

      const startedAt = Date.now();
      await app.caller.tab.activate({ id: tab.id });
      const elapsed = Date.now() - startedAt;

      const ws = await app.caller.workspace.get();
      expect(ws.panels[app.defaultPanelId]!.activeTabId).toBe(tab.id);
      // Well under the driver's server-selection timeout — the point is that the switch does
      // not await the connect at all, not that it is fast.
      expect(elapsed).toBeLessThan(2000);
    });

    it('activating a tab with no connection warms nothing and still activates', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'no connection here',
        title: 'M',
        panelId: app.defaultPanelId
      });

      await app.caller.tab.activate({ id: tab.id });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[app.defaultPanelId]!.activeTabId).toBe(tab.id);
    });
  });

  describe('reorder', () => {
    it('reorders tabs in a panel', async () => {
      const t1 = await app.caller.tab.addMarkdown({
        content: '1',
        title: 'T1',
        panelId: app.defaultPanelId
      });
      const t2 = await app.caller.tab.addMarkdown({
        content: '2',
        title: 'T2',
        panelId: app.defaultPanelId
      });

      await app.caller.tab.reorder({
        panelId: app.defaultPanelId,
        tabIds: [t2.id, t1.id]
      });

      const tabs = await panelTabs(app, {
        panelId: app.defaultPanelId
      });
      expect(tabs[0]!.id).toBe(t2.id);
      expect(tabs[1]!.id).toBe(t1.id);
    });
  });

  describe('setCode', () => {
    it('updates code on a query tab', async () => {
      const connId = seedConnection(app, {
        name: 'code-test',
        uri: 'mongodb://localhost'
      });
      const tab = await app.caller.tab.addQuery({
        connectionId: connId,
        dbName: 'db',
        code: 'old code',
        title: 'Code',
        panelId: app.defaultPanelId
      });

      await app.caller.tab.setCode({ id: tab.id, code: 'new code' });

      const fetched = await app.caller.tab.get({ id: tab.id });
      expect(fetched).toBeDefined();
      expect(fetched!.type).toBe('query');
      expect((fetched as any).code).toBe('new code');
    });

    it('does nothing for non-query tab', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'md',
        title: 'MD',
        panelId: app.defaultPanelId
      });

      // Should not throw
      expect(await app.caller.tab.setCode({ id: tab.id, code: 'ignored' })).toEqual({
        status: 'missing'
      });
    });

    /** The code's revision. */
    describe('the revision check', () => {
      async function queryTab() {
        const connId = seedConnection(app, { name: 'rev', uri: 'mongodb://localhost' });
        return app.caller.tab.addQuery({
          connectionId: connId,
          dbName: 'db',
          code: 'v0',
          title: 'Rev',
          panelId: app.defaultPanelId
        });
      }
      const stored = async (id: string) => {
        const tab = (await app.caller.tab.get({ id })) as { code: string; codeRevision?: number };
        return [tab.code, tab.codeRevision];
      };

      it('writes over the revision it names, raises it, and the tab carries it', async () => {
        const tab = await queryTab();
        expect(await stored(tab.id)).toEqual(['v0', 0]);
        expect(
          await app.caller.tab.setCode({ id: tab.id, code: 'v1', expectedRevision: 0 })
        ).toEqual({ status: 'saved', revision: 1 });
        expect(await stored(tab.id)).toEqual(['v1', 1]);
      });

      it('writes nothing over a newer revision and answers the stored text', async () => {
        const tab = await queryTab();
        await app.caller.tab.setCode({ id: tab.id, code: 'theirs', expectedRevision: 0 });
        expect(
          await app.caller.tab.setCode({ id: tab.id, code: 'mine', expectedRevision: 0 })
        ).toEqual({ status: 'conflict', revision: 1, code: 'theirs' });
        expect(await stored(tab.id)).toEqual(['theirs', 1]);
      });

      it('lets one of two writes over the same revision through, at once', async () => {
        const tab = await queryTab();
        const answers = await Promise.all([
          app.caller.tab.setCode({ id: tab.id, code: 'a', expectedRevision: 0 }),
          app.caller.tab.setCode({ id: tab.id, code: 'b', expectedRevision: 0 })
        ]);
        expect(answers.map((answer) => answer.status).sort()).toEqual(['conflict', 'saved']);
        expect((await stored(tab.id))[1]).toBe(1);
      });

      it('a write with no revision (an assistant over MCP) always writes and raises it', async () => {
        const tab = await queryTab();
        await app.caller.tab.setCode({ id: tab.id, code: 'v1', expectedRevision: 0 });
        expect(await app.caller.tab.setCode({ id: tab.id, code: 'mcp' })).toEqual({
          status: 'saved',
          revision: 2
        });
        await app.mcpModels.workspaceModel.updateTabCode(tab.id, 'mcp tool');
        expect(await stored(tab.id)).toEqual(['mcp tool', 3]);
      });
    });
  });

  describe('updateTarget', () => {
    it('updates connection and db on a query tab', async () => {
      const connId1 = seedConnection(app, {
        name: 'conn1',
        uri: 'mongodb://localhost'
      });
      const connId2 = seedConnection(app, {
        name: 'conn2',
        uri: 'mongodb://remote'
      });

      const tab = await app.caller.tab.addQuery({
        connectionId: connId1,
        dbName: 'db1',
        code: 'db.test.find()',
        title: 'Target',
        panelId: app.defaultPanelId
      });

      await app.caller.tab.updateTarget({
        id: tab.id,
        connectionId: connId2,
        dbName: 'db2'
      });

      const fetched = await app.caller.tab.get({ id: tab.id });
      expect(fetched).toBeDefined();
      expect(fetched!.type).toBe('query');
      expect((fetched as any).connectionId).toBe(connId2);
      expect((fetched as any).dbName).toBe('db2');
    });
  });

  describe('setReadPreference', () => {
    it('updates read preference on a query tab', async () => {
      const connId = seedConnection(app, {
        name: 'rp-test',
        uri: 'mongodb://localhost'
      });
      const tab = await app.caller.tab.addQuery({
        connectionId: connId,
        dbName: 'db',
        code: 'db.test.find()',
        title: 'RP',
        panelId: app.defaultPanelId
      });

      await app.caller.tab.setReadPreference({
        id: tab.id,
        readPreference: 'secondary'
      });

      const fetched = await app.caller.tab.get({ id: tab.id });
      expect(fetched).toBeDefined();
      expect(fetched!.type).toBe('query');
      expect((fetched as any).readPreference).toBe('secondary');
    });
  });

  describe('updateTitle', () => {
    it('updates title on any tab', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'c',
        title: 'Old Title',
        panelId: app.defaultPanelId
      });

      await app.caller.tab.updateTitle({ id: tab.id, title: 'New Title' });

      const fetched = await app.caller.tab.get({ id: tab.id });
      expect(fetched!.title).toBe('New Title');
    });

    it("renames a linked markdown tab's favorite too", async () => {
      const favorite = await app.caller.favoriteQueries.add({
        name: 'Notes',
        code: '# notes',
        type: 'markdown'
      });
      const tab = await app.caller.tab.addMarkdown({
        content: '# notes',
        title: 'Notes',
        panelId: app.defaultPanelId,
        favoriteId: favorite.id
      });
      await app.caller.tab.updateTitle({ id: tab.id, title: 'Runbook' });
      const listed = (await app.caller.favoriteQueries.getAll()).find((f) => f.id === favorite.id);
      expect(listed?.name).toBe('Runbook');
    });
  });

  describe('moveToPanel', () => {
    it('moves a tab to another panel', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      const tab = await app.caller.tab.addMarkdown({
        content: 'move',
        title: 'Move',
        panelId: app.defaultPanelId
      });

      await app.caller.tab.moveToPanel({
        tabId: tab.id,
        targetPanelId: newPanelId
      });

      const targetTabs = await panelTabs(app, {
        panelId: newPanelId
      });
      expect(targetTabs.some((t) => t.id === tab.id)).toBe(true);
    });

    it('does nothing when moving to same panel', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'same',
        title: 'Same',
        panelId: app.defaultPanelId
      });

      await app.caller.tab.moveToPanel({
        tabId: tab.id,
        targetPanelId: app.defaultPanelId
      });

      const tabs = await panelTabs(app, {
        panelId: app.defaultPanelId
      });
      expect(tabs.some((t) => t.id === tab.id)).toBe(true);
    });
  });

  // Execute / stop (error paths — no MongoDB available)

  describe('execute', () => {
    it('throws NOT_FOUND when query tab does not exist', async () => {
      const error = await rejection(
        app.caller.tab.execute({ id: 'non-existent', operationId: 'op1' })
      );
      expect(error.message).toMatch(/not found/i);
    });

    it('throws NOT_FOUND when tab is not a query tab', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'md',
        title: 'MD',
        panelId: app.defaultPanelId
      });

      const error = await rejection(app.caller.tab.execute({ id: tab.id, operationId: 'op2' }));
      expect(error.message).toMatch(/not found/i);
    });
  });

  describe('stopOperation', () => {
    it('returns stopped: false for unknown operation', async () => {
      const result = await app.caller.tab.stopOperation({
        operationId: 'unknown'
      });
      expect(result.stopped).toBe(false);
    });

    it('returns stopped: true for registered operation', async () => {
      app.operationsModel.register('op-stop-test', () => {}, {
        kind: 'query',
        title: 'Query on shop'
      });

      const result = await app.caller.tab.stopOperation({
        operationId: 'op-stop-test'
      });
      expect(result.stopped).toBe(true);
    });
  });
});
