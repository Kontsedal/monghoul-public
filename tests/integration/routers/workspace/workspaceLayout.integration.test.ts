import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { detachedWindows, panelTabs, removePanel, splitPanel } from '@tests/helpers/app/panelOps';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Deep tests for workspace layout tree manipulation — split, remove, rebalance.
 * These exercise the recursive insertSplitInLayout / removePanelNode / updateSizesInLayout
 * methods in WorkspaceModel that are the most complex code in the codebase.
 */
describe('workspace layout tree operations', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('workspace-layout');
  });

  afterEach(() => app.cleanup());

  // Deep splitting

  describe('nested splits', () => {
    it('creates a 3-panel layout via two successive splits', async () => {
      // Split default panel → 2 panels
      const { newPanelId: p2 } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      // Split p2 → 3 panels
      const { newPanelId: p3 } = await splitPanel(app, {
        panelId: p2,
        direction: 'vertical'
      });

      const ws = await app.caller.workspace.get();
      expect(Object.keys(ws.panels)).toHaveLength(3);
      expect(ws.panels[app.defaultPanelId]).toBeDefined();
      expect(ws.panels[p2]).toBeDefined();
      expect(ws.panels[p3]).toBeDefined();

      // Layout should be a split containing default-panel and a nested split
      const main = ws.windows.find((w) => w.type === 'main')!;
      expect(main.layout.type).toBe('split');
      if (main.layout.type === 'split') {
        expect(main.layout.direction).toBe('horizontal');
        expect(main.layout.children).toHaveLength(2);
        // Second child should be a nested split
        const nested = main.layout.children[1]!;
        expect(nested.type).toBe('split');
        if (nested.type === 'split') {
          expect(nested.direction).toBe('vertical');
          expect(nested.children).toHaveLength(2);
        }
      }
    });

    it('creates a 4-panel layout', async () => {
      const { newPanelId: p2 } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      await splitPanel(app, {
        panelId: p2,
        direction: 'vertical'
      });
      await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'vertical'
      });

      const ws = await app.caller.workspace.get();
      expect(Object.keys(ws.panels)).toHaveLength(4);
    });

    it('split sizes default to 50/50', async () => {
      await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      const ws = await app.caller.workspace.get();
      const main = ws.windows.find((w) => w.type === 'main')!;
      if (main.layout.type === 'split') {
        expect(main.layout.sizes).toEqual([50, 50]);
      }
    });
  });

  // Panel removal — layout rebalancing

  describe('panel removal and layout collapse', () => {
    it('collapses split back to single panel when removing one of two', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      await removePanel(app, { panelId: newPanelId });

      const ws = await app.caller.workspace.get();
      expect(Object.keys(ws.panels)).toHaveLength(1);
      const main = ws.windows.find((w) => w.type === 'main')!;
      expect(main.layout.type).toBe('panel');
    });

    it('preserves remaining panels in a 3-panel layout after removing one', async () => {
      const { newPanelId: p2 } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      const { newPanelId: p3 } = await splitPanel(app, {
        panelId: p2,
        direction: 'vertical'
      });

      // Remove the middle panel
      await removePanel(app, { panelId: p2 });

      const ws = await app.caller.workspace.get();
      // p2 removed, but default and p3 remain
      expect(ws.panels[app.defaultPanelId]).toBeDefined();
      expect(ws.panels[p3]).toBeDefined();
      expect(ws.panels[p2]).toBeUndefined();
    });

    it('moves tabs to default panel when removing a panel with tabs', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      const tab = await app.caller.tab.addMarkdown({
        content: 'orphan',
        title: 'Orphan Tab',
        panelId: newPanelId
      });

      await removePanel(app, { panelId: newPanelId });

      // Tab should have been moved to default panel
      const tabs = await panelTabs(app, {
        panelId: app.defaultPanelId
      });
      expect(tabs.some((t) => t.id === tab.id)).toBe(true);
    });

    it('cannot remove the default panel', async () => {
      // Attempting to remove default panel should be a no-op
      await removePanel(app, { panelId: app.defaultPanelId });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[app.defaultPanelId]).toBeDefined();
    });
  });

  // Layout size updates

  describe('updateLayoutSizes', () => {
    it('updates sizes of a horizontal split', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      await app.caller.workspace.updateLayoutSizes({
        panelIds: [app.defaultPanelId, newPanelId],
        sizes: [30, 70]
      });

      const ws = await app.caller.workspace.get();
      const main = ws.windows.find((w) => w.type === 'main')!;
      if (main.layout.type === 'split') {
        expect(main.layout.sizes).toEqual([30, 70]);
      }
    });

    it('updates sizes in nested split', async () => {
      const { newPanelId: p2 } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });
      const { newPanelId: p3 } = await splitPanel(app, {
        panelId: p2,
        direction: 'vertical'
      });

      // Update the nested split sizes (p2 and p3)
      await app.caller.workspace.updateLayoutSizes({
        panelIds: [p2, p3],
        sizes: [25, 75]
      });

      const ws = await app.caller.workspace.get();
      const main = ws.windows.find((w) => w.type === 'main')!;
      if (main.layout.type === 'split') {
        const nested = main.layout.children[1]!;
        if (nested.type === 'split') {
          expect(nested.sizes).toEqual([25, 75]);
        }
      }
    });
  });

  // Tab ordering

  describe('tab ordering across panels', () => {
    it('assigns incrementing order to tabs in same panel', async () => {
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
      const t3 = await app.caller.tab.addMarkdown({
        content: '3',
        title: 'T3',
        panelId: app.defaultPanelId
      });

      const tabs = await panelTabs(app, { panelId: app.defaultPanelId });
      expect(tabs.map((t) => t.id)).toEqual([t1.id, t2.id, t3.id]);
    });

    it('last created tab becomes active', async () => {
      await app.caller.tab.addMarkdown({
        content: '1',
        title: 'T1',
        panelId: app.defaultPanelId
      });
      const t2 = await app.caller.tab.addMarkdown({
        content: '2',
        title: 'T2',
        panelId: app.defaultPanelId
      });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[app.defaultPanelId]!.activeTabId).toBe(t2.id);
    });
  });

  // Tab removal — active tab switching

  describe('active tab switching on removal', () => {
    it('activates previous tab when removing last tab in order', async () => {
      await app.caller.tab.addMarkdown({
        content: '1',
        title: 'T1',
        panelId: app.defaultPanelId
      });
      const t2 = await app.caller.tab.addMarkdown({
        content: '2',
        title: 'T2',
        panelId: app.defaultPanelId
      });
      const t3 = await app.caller.tab.addMarkdown({
        content: '3',
        title: 'T3',
        panelId: app.defaultPanelId
      });

      // t3 is active. Remove t3 → t2 should become active
      await app.caller.tab.remove({ id: t3.id });
      const ws = await app.caller.workspace.get();
      expect(ws.panels[app.defaultPanelId]!.activeTabId).toBe(t2.id);
    });

    it('activates next tab when removing first tab', async () => {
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

      // Activate t1, then remove it
      await app.caller.tab.activate({ id: t1.id });
      await app.caller.tab.remove({ id: t1.id });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[app.defaultPanelId]!.activeTabId).toBe(t2.id);
    });

    it('clears activeTabId when removing the only tab', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'solo',
        title: 'Solo',
        panelId: app.defaultPanelId
      });

      await app.caller.tab.remove({ id: tab.id });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[app.defaultPanelId]!.activeTabId).toBeUndefined();
    });
  });

  // Auto-cleanup of empty non-default panels

  describe('auto-cleanup of empty panels', () => {
    it('removes non-default panel when its last tab is removed', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      const tab = await app.caller.tab.addMarkdown({
        content: 'only',
        title: 'Only',
        panelId: newPanelId
      });

      await app.caller.tab.remove({ id: tab.id });

      const ws = await app.caller.workspace.get();
      // Non-default panel should be auto-removed
      expect(ws.panels[newPanelId]).toBeUndefined();
      // Layout should collapse back to single panel
      const main = ws.windows.find((w) => w.type === 'main')!;
      expect(main.layout.type).toBe('panel');
    });

    it('does NOT remove default panel when its last tab is removed', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'last',
        title: 'Last',
        panelId: app.defaultPanelId
      });

      await app.caller.tab.remove({ id: tab.id });

      const ws = await app.caller.workspace.get();
      expect(ws.panels[app.defaultPanelId]).toBeDefined();
    });
  });

  // Detach / reattach

  describe('detach and reattach tabs', () => {
    it('detaches tab into a new window with default bounds', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'detach',
        title: 'Detach',
        panelId: app.defaultPanelId
      });

      const detached = await app.caller.window.detachTab({ tabId: tab.id });
      expect(detached).not.toBeNull();
      expect(detached!.type).toBe('detached');
      expect(detached!.tabId).toBe(tab.id);
      expect(detached!.bounds).toEqual({ x: 100, y: 100, width: 800, height: 600 });
    });

    it('reattaches to specific panel', async () => {
      const { newPanelId } = await splitPanel(app, {
        panelId: app.defaultPanelId,
        direction: 'horizontal'
      });

      const tab = await app.caller.tab.addMarkdown({
        content: 'move',
        title: 'Move',
        panelId: app.defaultPanelId
      });

      await app.caller.window.detachTab({ tabId: tab.id });
      await app.caller.window.reattachTab({
        tabId: tab.id,
        targetPanelId: newPanelId
      });

      const tabs = await panelTabs(app, { panelId: newPanelId });
      expect(tabs.some((t) => t.id === tab.id)).toBe(true);

      const detached = await detachedWindows(app);
      expect(detached).toHaveLength(0);
    });

    it('maintains multiple detached windows', async () => {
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

      await app.caller.window.detachTab({ tabId: t1.id });
      await app.caller.window.detachTab({ tabId: t2.id });

      const detached = await detachedWindows(app);
      expect(detached).toHaveLength(2);
    });
  });
});
