import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { subscribe } from '@sidecar/platform/eventBus';
import {
  detachedWindows,
  panelTabs,
  removePanel,
  splitPanel,
  updateLayout
} from '@tests/helpers/app/panelOps';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

describe('workspace / panel / window routers', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('workspace');
  });

  afterEach(() => app.cleanup());

  // workspace router

  describe('workspace.get', () => {
    it('returns default workspace with one panel', async () => {
      const ws = await app.caller.workspace.get();
      expect(ws.version).toBe(1);
      expect(Object.keys(ws.panels)).toHaveLength(1);
      expect(ws.panels[app.defaultPanelId]).toBeDefined();
      expect(ws.panels[app.defaultPanelId]!.tabIds).toEqual([]);
      expect(ws.windows).toHaveLength(1);
      const main = ws.windows.find((w) => w.type === 'main');
      expect(main).toBeDefined();
      expect(main!.layout).toEqual({
        type: 'panel',
        panelId: app.defaultPanelId
      });
    });
  });

  describe('the main window layout write', () => {
    it('updates layout to a split', async () => {
      await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      const ws = await app.caller.workspace.get();
      const main = ws.windows.find((w) => w.type === 'main')!;
      expect(main.layout.type).toBe('split');

      // Now update layout to just a panel
      await updateLayout(app, {
        layout: { type: 'panel', panelId: app.defaultPanelId }
      });

      const ws2 = await app.caller.workspace.get();
      const main2 = ws2.windows.find((w) => w.type === 'main')!;
      expect(main2.layout).toEqual({
        type: 'panel',
        panelId: app.defaultPanelId
      });
    });
  });

  describe('workspace.updateLayoutSizes', () => {
    it('updates sizes of split panels', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'vertical'
      });

      await app.caller.workspace.updateLayoutSizes({
        panelIds: [app.defaultPanelId, newPanelId],
        sizes: [70, 30]
      });

      const ws = await app.caller.workspace.get();
      const main = ws.windows.find((w) => w.type === 'main')!;
      if (main.layout.type === 'split') {
        expect(main.layout.sizes).toEqual([70, 30]);
      }
    });
  });

  // panel router

  describe('splitPanel, the panel_split tool', () => {
    it('splits a panel horizontally', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      expect(newPanelId).toBeDefined();

      const ws = await app.caller.workspace.get();
      expect(ws.panels[newPanelId]).toBeDefined();
    });

    it('splits a panel vertically', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'vertical'
      });
      expect(newPanelId).toBeDefined();

      const ws = await app.caller.workspace.get();
      const main = ws.windows.find((w) => w.type === 'main')!;
      expect(main.layout.type).toBe('split');
      if (main.layout.type === 'split') {
        expect(main.layout.direction).toBe('vertical');
      }
    });
  });

  describe('removePanel, the panel_remove tool', () => {
    it('removes a split panel', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      await removePanel(app, { panelId: newPanelId });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[newPanelId]).toBeUndefined();
    });

    it('moves tabs to the original panel when removing', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      // Add a tab to the new panel
      const tab = await app.caller.tab.addMarkdown({
        content: 'test',
        title: 'Test',
        panelId: newPanelId
      });

      await removePanel(app, { panelId: newPanelId });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[newPanelId]).toBeUndefined();
      // Tab should still exist somewhere in the workspace
      expect(ws.tabs[tab.id]).toBeDefined();
    });
  });

  describe('removePanel, the original panel', () => {
    it('closes the original panel when another one is in the layout, and hands its tabs over', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      const tab = await app.caller.tab.addMarkdown({
        content: 'test',
        title: 'Test',
        panelId: app.defaultPanelId
      });

      await removePanel(app, { panelId: app.defaultPanelId });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[app.defaultPanelId]).toBeUndefined();
      expect(ws.panels[newPanelId]?.tabIds).toContain(tab.id);
      const main = ws.windows.find((w) => w.type === 'main')!;
      expect(main.layout).toEqual({ type: 'panel', panelId: newPanelId });
    });

    it('keeps the last panel of the layout', async () => {
      await removePanel(app, { panelId: app.defaultPanelId });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[app.defaultPanelId]).toBeDefined();
    });
  });

  describe('panel.rename', () => {
    it('sets a name and clears it again', async () => {
      await app.caller.panel.rename({ panelId: app.defaultPanelId, name: 'Reports' });
      expect((await app.caller.workspace.get()).panels[app.defaultPanelId]!.name).toBe('Reports');

      // The empty string is how the UI clears a name, and `rowToPanel` maps a falsy column to
      // `undefined` — so the round trip is not symmetric and that is the interesting half.
      await app.caller.panel.rename({ panelId: app.defaultPanelId, name: '' });
      expect((await app.caller.workspace.get()).panels[app.defaultPanelId]!.name).toBeUndefined();
    });

    it('refuses a name over 100 characters', async () => {
      // A Zod bound rather than a runtime check, so this asserts the schema is actually attached.
      const error = await rejection(
        app.caller.panel.rename({ panelId: app.defaultPanelId, name: 'x'.repeat(101) })
      );
      expect((error as { code?: string }).code).toBe('BAD_REQUEST');

      // The name a fresh install gives the first panel stays.
      expect((await app.caller.workspace.get()).panels[app.defaultPanelId]!.name).toBe('Panel 1');
    });
  });

  describe('panel.splitAndMoveTab', () => {
    /**
     * What this procedure does is four things at once, and each of them is a way for a tab to go
     * missing: create a panel, splice it into the layout beside the source, MOVE the tab across,
     * and delete the source panel if that emptied it.
     */
    it('moves the tab into a new sibling panel and leaves the source with the rest', async () => {
      const stay = await app.caller.tab.addMarkdown({
        content: 'stays',
        title: 'Stay',
        panelId: app.defaultPanelId
      });
      const move = await app.caller.tab.addMarkdown({
        content: 'moves',
        title: 'Move',
        panelId: app.defaultPanelId
      });

      const { newPanelId } = await app.caller.panel.splitAndMoveTab({
        panelId: app.defaultPanelId,
        direction: 'vertical',
        tabId: move.id
      });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[newPanelId]!.tabIds).toEqual([move.id]);
      expect(ws.panels[app.defaultPanelId]!.tabIds).toEqual([stay.id]);

      // And the new panel is a sibling in the layout, not an orphan the UI cannot draw.
      const main = ws.windows.find((w) => w.type === 'main')!;
      expect(main.layout).toMatchObject({
        type: 'split',
        direction: 'vertical',
        children: [
          { type: 'panel', panelId: app.defaultPanelId },
          { type: 'panel', panelId: newPanelId }
        ]
      });
    });

    it("removes a fresh install's first panel when the moved tab was its last", async () => {
      // `cleanupEmptyPanel` removes an emptied panel when another panel is in the layout, whatever
      // its ID. A fresh install's first panel has a UUID (`ensureDefaultWorkspace`), and the new
      // panel is the app's one place for a new tab. The test app seeded `default-panel` until B23,
      // so this case once pinned a guard no new store reaches.
      const only = await app.caller.tab.addMarkdown({
        content: 'only',
        title: 'Only',
        panelId: app.defaultPanelId
      });

      const { newPanelId } = await app.caller.panel.splitAndMoveTab({
        panelId: app.defaultPanelId,
        direction: 'horizontal',
        tabId: only.id
      });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[newPanelId]!.tabIds).toEqual([only.id]);
      expect(ws.panels[app.defaultPanelId]).toBeUndefined();
      expect(ws.windows.find((w) => w.type === 'main')!.layout).toEqual({
        type: 'panel',
        panelId: newPanelId
      });
    });

    it('removes a NON-default source panel when the moved tab was its last', async () => {
      // The cleanup branch, reached by making the source a panel the guard does not protect: an
      // emptied one is deleted and the layout has to come back out of its split rather than
      // keeping a panel the UI would draw with nothing in it.
      const keep = await app.caller.tab.addMarkdown({
        content: 'keep',
        title: 'Keep',
        panelId: app.defaultPanelId
      });
      const { newPanelId: middle } = await app.caller.panel.splitAndMoveTab({
        panelId: app.defaultPanelId,
        direction: 'vertical',
        tabId: keep.id
      });
      // `middle` now holds `keep` and is NOT the default panel. Split away from it.
      const { newPanelId: last } = await app.caller.panel.splitAndMoveTab({
        panelId: middle,
        direction: 'horizontal',
        tabId: keep.id
      });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[last]!.tabIds).toEqual([keep.id]);
      expect(ws.panels[middle]).toBeUndefined();
      // The first panel went with the first move (see the case above), so each split came back
      // out and the layout is the one panel left.
      expect(ws.panels[app.defaultPanelId]).toBeUndefined();
      expect(ws.windows.find((w) => w.type === 'main')!.layout).toEqual({
        type: 'panel',
        panelId: last
      });
    });

    it('accepts a client-generated panel id', async () => {
      // The optional `newPanelId` exists so an optimistic renderer can name the panel before the
      // round trip; if the server ignored it the two would disagree about what it just created.
      const tab = await app.caller.tab.addMarkdown({
        content: 'x',
        title: 'X',
        panelId: app.defaultPanelId
      });
      const chosen = '11111111-2222-4333-8444-555555555555';

      const { newPanelId } = await app.caller.panel.splitAndMoveTab({
        panelId: app.defaultPanelId,
        direction: 'vertical',
        tabId: tab.id,
        newPanelId: chosen
      });

      expect(newPanelId).toBe(chosen);
      expect((await app.caller.workspace.get()).panels[chosen]).toBeDefined();
    });
  });

  describe('tab.reorder', () => {
    /**
     * A reorder that names no panel fell back to the literal `default-panel`, which names nothing
     * in a store whose first panel has a UUID. It now reorders the default panel.
     */
    it('reorders the default panel, with a UUID id, when no panel is named', async () => {
      expect(app.defaultPanelId).not.toBe('default-panel');
      const first = await app.caller.tab.addMarkdown({
        content: 'a',
        title: 'A',
        panelId: app.defaultPanelId
      });
      const second = await app.caller.tab.addMarkdown({
        content: 'b',
        title: 'B',
        panelId: app.defaultPanelId
      });
      expect((await app.caller.workspace.get()).panels[app.defaultPanelId]!.tabIds).toEqual([
        first.id,
        second.id
      ]);

      await app.caller.tab.reorder({ tabIds: [second.id, first.id] });

      expect((await app.caller.workspace.get()).panels[app.defaultPanelId]!.tabIds).toEqual([
        second.id,
        first.id
      ]);

      await app.caller.tab.reorder({ panelId: app.defaultPanelId, tabIds: [first.id, second.id] });
      expect((await app.caller.workspace.get()).panels[app.defaultPanelId]!.tabIds).toEqual([
        first.id,
        second.id
      ]);
    });
  });

  describe('the panel tabs read', () => {
    it('returns empty array for panel with no tabs', async () => {
      const tabs = await panelTabs(app, {
        panelId: app.defaultPanelId
      });
      expect(tabs).toEqual([]);
    });

    it('returns tabs after adding them', async () => {
      await app.caller.tab.addMarkdown({
        content: 'hello',
        title: 'MD1',
        panelId: app.defaultPanelId
      });
      await app.caller.tab.addMarkdown({
        content: 'world',
        title: 'MD2',
        panelId: app.defaultPanelId
      });

      const tabs = await panelTabs(app, {
        panelId: app.defaultPanelId
      });
      expect(tabs.length).toBe(2);
    });
  });

  // window router

  describe('window.detachTab', () => {
    it('detaches a tab into a new window', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'detach me',
        title: 'Detach',
        panelId: app.defaultPanelId
      });

      const detached = await app.caller.window.detachTab({ tabId: tab.id });
      expect(detached).not.toBeNull();
      expect(detached!.type).toBe('detached');
      expect(detached!.tabId).toBe(tab.id);
    });

    it('throws NOT_FOUND for non-existent tab', async () => {
      const error = await rejection(app.caller.window.detachTab({ tabId: 'non-existent' }));
      expect(error.message).toMatch(/not found/i);
    });
  });

  describe('window.reattachTab', () => {
    it('reattaches a detached tab to a panel', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'reattach me',
        title: 'Reattach',
        panelId: app.defaultPanelId
      });

      await app.caller.window.detachTab({ tabId: tab.id });
      const events: Array<{ type: string; payload?: unknown }> = [];
      const off = subscribe((event) => events.push(event));
      await app.caller.window.reattachTab({ tabId: tab.id });
      off();

      const ws = await app.caller.workspace.get();
      const detachedWindows = ws.windows.filter((w) => w.type === 'detached');
      expect(detachedWindows.length).toBe(0);
      // The main window reads the tab's record again.
      expect(events.filter((e) => e.type === 'workspace:invalidate').map((e) => e.payload)).toEqual(
        [{ reattachedTabId: tab.id }]
      );
    });

    it('reattaches to a specific panel', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      const tab = await app.caller.tab.addMarkdown({
        content: 'test',
        title: 'Test',
        panelId: app.defaultPanelId
      });

      await app.caller.window.detachTab({ tabId: tab.id });
      await app.caller.window.reattachTab({
        tabId: tab.id,
        targetPanelId: newPanelId
      });

      const tabs = await panelTabs(app, { panelId: newPanelId });
      expect(tabs.some((t) => t.id === tab.id)).toBe(true);
    });
  });

  describe('getDetachedWindows, the window list', () => {
    it('returns empty array when no detached windows', async () => {
      const detached = await detachedWindows(app);
      expect(detached).toEqual([]);
    });

    it('returns detached windows', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'x',
        title: 'X',
        panelId: app.defaultPanelId
      });
      await app.caller.window.detachTab({ tabId: tab.id });

      const detached = await detachedWindows(app);
      expect(detached.length).toBe(1);
      expect(detached[0]!.tabId).toBe(tab.id);
    });
  });

  describe('window.close', () => {
    it('closes a detached window', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'close me',
        title: 'Close',
        panelId: app.defaultPanelId
      });
      const detached = await app.caller.window.detachTab({ tabId: tab.id });

      await app.caller.window.close({ windowId: detached!.id });

      const windows = await detachedWindows(app);
      expect(windows.length).toBe(0);
    });
  });

  describe('window.updateBounds', () => {
    it('updates window bounds and persists them', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'bounds',
        title: 'Bounds',
        panelId: app.defaultPanelId
      });
      const detached = await app.caller.window.detachTab({ tabId: tab.id });

      const bounds = { x: 50, y: 50, width: 600, height: 400 };
      await app.caller.window.updateBounds({
        windowId: detached!.id,
        bounds
      });

      const ws = await app.caller.workspace.get();
      const win = ws.windows.find((w) => w.type === 'detached' && w.id === detached!.id);
      expect(win).toBeDefined();
      expect(win!.type).toBe('detached');
      if (win!.type === 'detached') {
        expect(win!.bounds).toEqual(bounds);
      }
    });
  });
});
