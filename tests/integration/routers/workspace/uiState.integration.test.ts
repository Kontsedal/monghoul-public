import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { subscribe } from '@sidecar/platform/eventBus';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

describe('uiState router', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('ui-state');
  });

  afterEach(() => app.cleanup());

  describe('get', () => {
    it('returns default UI state with expected defaults', async () => {
      const state = await app.caller.uiState.get();
      expect(state).toBeDefined();
      expect(state.sidebarWidth).toBe(20); // schema default
      expect(state.expandedTreeItems).toEqual([]);
      expect(state.collapsedSections).toEqual({
        favorites: false,
        pinned: false,
        connections: false
      });
    });
  });

  describe('updateSidebarWidth', () => {
    it('updates sidebar width', async () => {
      await app.caller.uiState.updateSidebarWidth({ width: 25 });

      const state = await app.caller.uiState.get();
      expect(state.sidebarWidth).toBe(25);
    });

    it('validates minimum width', async () => {
      await rejection(app.caller.uiState.updateSidebarWidth({ width: 3 }));
    });

    it('validates maximum width', async () => {
      await rejection(app.caller.uiState.updateSidebarWidth({ width: 85 }));
    });

    it('accepts boundary values', async () => {
      await app.caller.uiState.updateSidebarWidth({ width: 5 });
      let state = await app.caller.uiState.get();
      expect(state.sidebarWidth).toBe(5);

      await app.caller.uiState.updateSidebarWidth({ width: 80 });
      state = await app.caller.uiState.get();
      expect(state.sidebarWidth).toBe(80);
    });
  });

  describe('updateExpandedTreeItems', () => {
    it('updates expanded items', async () => {
      await app.caller.uiState.updateExpandedTreeItems({
        items: ['conn-1', 'conn-1/db1', 'conn-1/db1/users']
      });

      const state = await app.caller.uiState.get();
      expect(state.expandedTreeItems).toEqual(['conn-1', 'conn-1/db1', 'conn-1/db1/users']);
    });

    it('clears expanded items with empty array', async () => {
      await app.caller.uiState.updateExpandedTreeItems({
        items: ['x', 'y']
      });
      await app.caller.uiState.updateExpandedTreeItems({ items: [] });

      const state = await app.caller.uiState.get();
      expect(state.expandedTreeItems).toEqual([]);
    });
  });

  describe('updateCollapsedSections', () => {
    it('updates collapsed sections', async () => {
      await app.caller.uiState.updateCollapsedSections({
        sections: {
          favorites: true,
          pinned: false,
          connections: false
        }
      });

      const state = await app.caller.uiState.get();
      expect(state.collapsedSections).toEqual({
        favorites: true,
        pinned: false,
        connections: false
      });
    });

    it('sets all sections collapsed', async () => {
      await app.caller.uiState.updateCollapsedSections({
        sections: {
          favorites: true,
          pinned: true,
          connections: true
        }
      });

      const state = await app.caller.uiState.get();
      expect(state.collapsedSections!.favorites).toBe(true);
      expect(state.collapsedSections!.pinned).toBe(true);
      expect(state.collapsedSections!.connections).toBe(true);
    });

    it('sets all sections expanded', async () => {
      await app.caller.uiState.updateCollapsedSections({
        sections: {
          favorites: false,
          pinned: false,
          connections: false
        }
      });

      const state = await app.caller.uiState.get();
      expect(state.collapsedSections!.favorites).toBe(false);
      expect(state.collapsedSections!.pinned).toBe(false);
      expect(state.collapsedSections!.connections).toBe(false);
    });
  });

  // Persisted settings
  //
  // Everything below is a single-column preference on the same singleton row. They are worth
  // covering as a block because the failure mode is not "the logic is wrong" but "the column is
  // wrong": the schema/Zod/repository dance behind a new setting (`.wiki/guides/db-guide.md`)
  // fails silently, and a getter that answers with its default forever looks exactly like a
  // setting the user never changed.

  describe('sidebar visibility', () => {
    it('defaults to visible', async () => {
      expect((await app.caller.uiState.get()).sidebarVisible).toBe(true);
    });

    it('round-trips both ways', async () => {
      await app.caller.uiState.setSidebarVisible({ visible: false });
      expect((await app.caller.uiState.get()).sidebarVisible).toBe(false);
      expect((await app.caller.uiState.get()).sidebarVisible).toBe(false);

      await app.caller.uiState.setSidebarVisible({ visible: true });
      expect((await app.caller.uiState.get()).sidebarVisible).toBe(true);
    });
  });

  describe('main window bounds', () => {
    it('are absent until the window reports them', async () => {
      expect((await app.caller.uiState.get()).mainWindowBounds).toBeUndefined();
    });

    it('round-trip as a whole rectangle', async () => {
      await app.caller.uiState.updateMainWindowBounds({
        bounds: { x: 10, y: 20, width: 1280, height: 800 }
      });

      expect((await app.caller.uiState.get()).mainWindowBounds).toEqual({
        x: 10,
        y: 20,
        width: 1280,
        height: 800
      });
    });

    it('are replaced, not merged, by a later report', async () => {
      await app.caller.uiState.updateMainWindowBounds({
        bounds: { x: 10, y: 20, width: 1280, height: 800 }
      });
      await app.caller.uiState.updateMainWindowBounds({
        bounds: { x: 0, y: 0, width: 640, height: 480 }
      });

      expect((await app.caller.uiState.get()).mainWindowBounds).toEqual({
        x: 0,
        y: 0,
        width: 640,
        height: 480
      });
    });
  });

  describe('on-off preferences', () => {
    it('default to on, except telemetry, which is opt-in', async () => {
      expect(await app.caller.uiState.getTelemetryEnabled()).toBe(false);
      expect(await app.caller.uiState.getAutoUpdateEnabled()).toBe(true);
      expect(await app.caller.uiState.getTipsEnabled()).toBe(true);
      expect(await app.caller.uiState.getAutoSchemaAnalysis()).toBe(true);
    });

    it('each stores independently of the others', async () => {
      await app.caller.uiState.setTelemetryEnabled({ enabled: true });

      expect(await app.caller.uiState.getTelemetryEnabled()).toBe(true);
      expect(await app.caller.uiState.getAutoUpdateEnabled()).toBe(true);
      expect(await app.caller.uiState.getTipsEnabled()).toBe(true);
      expect(await app.caller.uiState.getAutoSchemaAnalysis()).toBe(true);
    });

    it('round-trip back to on', async () => {
      await app.caller.uiState.setAutoUpdateEnabled({ enabled: false });
      await app.caller.uiState.setTipsEnabled({ enabled: false });
      await app.caller.uiState.setAutoSchemaAnalysis({ enabled: false });

      expect(await app.caller.uiState.getAutoUpdateEnabled()).toBe(false);
      expect(await app.caller.uiState.getTipsEnabled()).toBe(false);
      expect(await app.caller.uiState.getAutoSchemaAnalysis()).toBe(false);

      await app.caller.uiState.setAutoUpdateEnabled({ enabled: true });
      expect(await app.caller.uiState.getAutoUpdateEnabled()).toBe(true);
    });
  });

  describe('dismissed tips', () => {
    it('start empty', async () => {
      expect(await app.caller.uiState.getDismissedTips()).toEqual([]);
    });

    it('accumulate in dismissal order', async () => {
      await app.caller.uiState.dismissTip({ tipId: 'tip-a' });
      await app.caller.uiState.dismissTip({ tipId: 'tip-b' });

      expect(await app.caller.uiState.getDismissedTips()).toEqual(['tip-a', 'tip-b']);
    });

    it('ignore a repeat dismissal instead of listing the tip twice', async () => {
      await app.caller.uiState.dismissTip({ tipId: 'tip-a' });
      await app.caller.uiState.dismissTip({ tipId: 'tip-a' });

      expect(await app.caller.uiState.getDismissedTips()).toEqual(['tip-a']);
    });
  });

  describe('default result view', () => {
    it('is unset until the user picks one', async () => {
      expect(await app.caller.uiState.getDefaultResultView()).toBeNull();
    });

    it('stores a choice and clears back to null', async () => {
      await app.caller.uiState.setDefaultResultView({ view: 'tree' });
      expect(await app.caller.uiState.getDefaultResultView()).toBe('tree');

      await app.caller.uiState.setDefaultResultView({ view: null });
      expect(await app.caller.uiState.getDefaultResultView()).toBeNull();
    });

    it('rejects a view name the result panel cannot render', async () => {
      await rejection(
        // @ts-expect-error - deliberately outside the enum
        app.caller.uiState.setDefaultResultView({ view: 'chart' })
      );
    });
  });

  describe('schema sample size', () => {
    it('defaults to 50', async () => {
      expect(await app.caller.uiState.getSchemaSampleSize()).toBe(50);
    });

    it('stores a new size', async () => {
      await app.caller.uiState.setSchemaSampleSize({ size: 500 });
      expect(await app.caller.uiState.getSchemaSampleSize()).toBe(500);
    });

    it('rejects a fractional size', async () => {
      await rejection(app.caller.uiState.setSchemaSampleSize({ size: 12.5 }));
    });

    /**
     * Unlike its bounded neighbour `updateSidebarWidth` (`5..80`), this took any integer, so a
     * negative or absurd preference persisted happily and was only caught at use time by
     * `connectionTree.analyzeSchema`'s own `min(1)` — a stored setting that could do nothing
     * but fail (fixed 2026-08-19).
     */
    it('rejects a negative size, and keeps what was there', async () => {
      await app.caller.uiState.setSchemaSampleSize({ size: 100 });

      await rejection(app.caller.uiState.setSchemaSampleSize({ size: -5 }));

      expect(await app.caller.uiState.getSchemaSampleSize()).toBe(100);
    });

    it('rejects a size past the ceiling', async () => {
      await rejection(app.caller.uiState.setSchemaSampleSize({ size: 10_001 }));
    });

    it('accepts the three the drawer offers, and the edges of the range', async () => {
      for (const size of [1, 50, 100, 500, 10_000]) {
        await app.caller.uiState.setSchemaSampleSize({ size });
        expect(await app.caller.uiState.getSchemaSampleSize()).toBe(size);
      }
    });
  });

  describe('date display format', () => {
    it('defaults to iso', async () => {
      expect(await app.caller.uiState.getDateDisplayFormat()).toBe('iso');
    });

    it('stores each supported format', async () => {
      for (const format of ['local', 'relative', 'unix', 'iso'] as const) {
        await app.caller.uiState.setDateDisplayFormat({ format });
        expect(await app.caller.uiState.getDateDisplayFormat()).toBe(format);
      }
    });

    it('rejects an unknown format', async () => {
      await rejection(
        // @ts-expect-error - deliberately outside the enum
        app.caller.uiState.setDateDisplayFormat({ format: 'rfc2822' })
      );
    });
  });

  describe('keybinding overrides', () => {
    it('start empty', async () => {
      expect(await app.caller.uiState.getKeybindingOverrides()).toEqual({});
    });

    it('store chords and an explicit unbind, and answer the new map', async () => {
      expect(
        await app.caller.uiState.updateKeybindingOverrides({
          set: { 'query.run': ['Ctrl+Enter', 'F5'], 'tab.close': null },
          remove: []
        })
      ).toEqual({ 'query.run': ['Ctrl+Enter', 'F5'], 'tab.close': null });

      expect(await app.caller.uiState.getKeybindingOverrides()).toEqual({
        'query.run': ['Ctrl+Enter', 'F5'],
        'tab.close': null
      });
    });

    /**
     * Two windows each held a copy of the map, and each write replaced the whole map: a reset in
     * one window and an assignment in the other wrote the reset binding back. A change names only
     * the commands it edits now.
     */
    it('change only the commands they name, so a stale window does not undo a reset', async () => {
      await app.caller.uiState.updateKeybindingOverrides({
        set: { 'query.run': ['F5'], 'command.fromNewerBuild': ['Ctrl+Q'] },
        remove: []
      });
      // Window A resets query.run.
      await app.caller.uiState.updateKeybindingOverrides({ set: {}, remove: ['query.run'] });
      // Window B, which still holds query.run, assigns tab.close.
      await app.caller.uiState.updateKeybindingOverrides({
        set: { 'tab.close': ['Ctrl+W'] },
        remove: []
      });

      expect(await app.caller.uiState.getKeybindingOverrides()).toEqual({
        'command.fromNewerBuild': ['Ctrl+Q'],
        'tab.close': ['Ctrl+W']
      });
    });

    it('tell every window that the overrides changed', async () => {
      const seen: string[] = [];
      const stop = subscribe((event) => {
        seen.push(event.type);
      });
      try {
        await app.caller.uiState.updateKeybindingOverrides({ set: {}, remove: ['tab.close'] });
      } finally {
        stop();
      }
      expect(seen).toContain('uiState:keybindingOverrides');
    });
  });

  describe('feature visibility', () => {
    it('starts empty, which means everything is visible', async () => {
      expect(await app.caller.uiState.getFeatureVisibility()).toEqual({});
    });

    it('stores only the features the user turned off', async () => {
      await app.caller.uiState.setFeatureVisibility({
        visibility: { monitoring: false, mcp: true }
      });

      expect(await app.caller.uiState.getFeatureVisibility()).toEqual({
        monitoring: false,
        mcp: true
      });
    });
  });

  describe('settings persistence', () => {
    it('keeps every setting on the same row, so one write never clears another', async () => {
      await app.caller.uiState.updateSidebarWidth({ width: 33 });
      await app.caller.uiState.setSidebarVisible({ visible: false });
      await app.caller.uiState.setTipsEnabled({ enabled: false });
      await app.caller.uiState.setDateDisplayFormat({ format: 'unix' });
      await app.caller.uiState.dismissTip({ tipId: 'tip-a' });
      await app.caller.uiState.updateExpandedTreeItems({ items: ['conn-1'] });

      const state = await app.caller.uiState.get();
      expect(state.sidebarWidth).toBe(33);
      expect(state.sidebarVisible).toBe(false);
      expect(state.expandedTreeItems).toEqual(['conn-1']);
      expect(await app.caller.uiState.getTipsEnabled()).toBe(false);
      expect(await app.caller.uiState.getDateDisplayFormat()).toBe('unix');
      expect(await app.caller.uiState.getDismissedTips()).toEqual(['tip-a']);
    });
  });
});
