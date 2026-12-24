/**
 * Controller tests for `appController`, built on the `createTestController` plain-fake-deps
 * harness: no `vi.mock` of the tRPC clients. The fakes are a plain object, and flipping or
 * emitting into them after construction proves the controller tracks live state rather than
 * snapshotting.
 *
 * What this file gates:
 *  - the sidebar-visibility seed is one-shot and does NOT persist (the "skip the initial sync"
 *    rule), while a later user change DOES persist;
 *  - `toggle`/`show`/`hide` and the three bus events flip visibility and persist, with a no-op
 *    guard (a no-change `show`/`hide` neither churns nor persists);
 *  - the sidebar-width debounce (300ms, reset-on-call) and its flush-on-dispose via the DIRECT
 *    procedure;
 *  - `updateLayoutSizes` persists;
 *  - the controller OWNS the workspace structure via `createQuery(ctx, getShellQuery)`, and the
 *    detached-window restore reads that owned structure directly (one-shot, `getByLabel`-deduped,
 *    latches even with zero detached windows).
 */

import { createEmitter } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createPendingWrites } from '@renderer/platform/services/pendingWrites';
import { type CommandPort, createCommandPort } from '@renderer/workspace/providers/commandPort';
import type { WorkspaceShell } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The tauri webviewWindow module the restore one-shot dynamic-imports.
const { getByLabel, ctorSpy } = vi.hoisted(() => ({
  getByLabel: vi.fn(async (_label: string): Promise<unknown> => null),
  ctorSpy: vi.fn((_label: string, _options: Record<string, unknown>) => {})
}));

// Self-contained factory (the class lives INSIDE the factory) so the stub can
// never fall through to the real `@tauri-apps/api/webviewWindow` — its
// `getByLabel` reaches for a Tauri host and throws in this env.
vi.mock('@tauri-apps/api/webviewWindow', () => {
  class WebviewWindow {
    static getByLabel = getByLabel;
    constructor(label: string, options: Record<string, unknown>) {
      ctorSpy(label, options);
    }
  }
  return { WebviewWindow };
});

import { appController } from '@renderer/app.controller';

function setup() {
  const events = {
    sidebarToggle: createEmitter(),
    sidebarShow: createEmitter(),
    sidebarHide: createEmitter(),
    // The command owner follows every run's start and completion.
    queryExecuteStart: createEmitter(),
    queryExecuteComplete: createEmitter()
  };
  const setSidebarVisible = vi.fn(async (_vars: { visible: boolean }): Promise<void> => undefined);
  const updateSidebarWidth = vi.fn(async (_vars: { width: number }): Promise<void> => undefined);
  const updateLayoutSizes = vi.fn(
    async (_vars: { panelIds: string[]; sizes: number[] }): Promise<void> => undefined
  );

  // The `getShellQuery` fetcher (appController owns the structure via `createQuery(ctx,
  // getShellQuery)`). A DEFERRED promise: construction fires the fetch (setting `resolveShell`),
  // and a test lands the data by calling `loadShell(...)`. Sidebar tests that never call it leave
  // the structure `undefined` (no restore).
  let resolveShell: ((s: WorkspaceShell) => void) | null = null;
  const getShellQueryMock = vi.fn(() => new Promise<WorkspaceShell>((res) => (resolveShell = res)));

  // The `uiState.get` fetcher: the root subscribes it via `createQuery` for the
  // sidebar-visibility seed. DEFERRED like `getShellQuery` — a test lands data via `loadUiState`,
  // which fires the seed effect. Left pending, the visibility signal keeps its default `true`.
  let resolveUiState: ((s: unknown) => void) | null = null;
  const getUiStateQueryMock = vi.fn(() => new Promise((res) => (resolveUiState = res)));

  /**
   * The root owns `ServerHealthBanner` as a lazy `attachOnce` child, and that
   * controller's probe loop reads `deps.health.ping`. Present here so the laziness /
   * construct-once cases below can observe the loop through it.
   */
  const ping = vi.fn(async (_timeoutMs: number) => true);

  const pendingWrites = createPendingWrites();
  // The clone waits for the tab's code lane.
  const setCode = vi.fn(
    async (_vars: unknown): Promise<unknown> => ({ status: 'saved', revision: 1 })
  );
  const clone = vi.fn(async (_vars: { id: string }) => ({}));
  const remove = vi.fn(async (_vars: { id: string }) => ({}));
  // The command owner seeds its runs from this list.
  const listOperations = vi.fn(async (): Promise<unknown[]> => []);
  const detach = vi.fn(async (_vars: { tabId: string }) => null);
  const toast = { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() };
  /** The pending grid edits' question: what it answers next. */
  const confirm = { ask: vi.fn(async (_o: unknown) => true) };

  const deps = {
    commands: createCommandPort(),
    confirm,
    events,
    health: { ping, onServerStopped: () => () => {} },
    pendingWrites,
    toast,
    trpc: {
      tab: {
        setCode: { mutate: setCode },
        clone: { mutate: clone },
        remove: { mutate: remove }
      },
      window: { detachTab: { mutate: detach } },
      operations: { listOperations: { query: listOperations } },
      uiState: {
        get: { query: getUiStateQueryMock },
        setSidebarVisible: { mutate: setSidebarVisible },
        updateSidebarWidth: { mutate: updateSidebarWidth }
      },
      workspace: {
        updateLayoutSizes: { mutate: updateLayoutSizes },
        getShell: { query: getShellQueryMock }
      },
      // The root subscribes to `snippets.getAll` via `createQuery` at construction.
      snippets: { getAll: { query: async () => [] } }
    }
  } as unknown as Record<string, unknown>;

  const c = createTestController(appController, { deps: deps as never, props: undefined });
  return {
    c,
    events,
    ping,
    /** The registry the window's close path drains. */
    pendingWrites,
    /** The window's command port, which the root fills at construction. */
    commands: deps['commands'] as CommandPort,
    setCode,
    clone,
    remove,
    detach,
    listOperations,
    toast,
    confirm,
    setSidebarVisible,
    updateSidebarWidth,
    updateLayoutSizes,
    /** Land the owned `getShellQuery` data (resolves the pending construction fetch). */
    loadShell: (s: WorkspaceShell) => resolveShell?.(s),
    /** Land the `uiState.get` data (resolves the pending fetch → fires the visibility seed). */
    loadUiState: (data: { sidebarVisible: boolean; sidebarWidth?: number }) =>
      resolveUiState?.(data)
  };
}

const mainOnlyShell = (): WorkspaceShell => ({
  windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
  panels: {},
  activePanelId: 'p1',
  version: 1,
  tabMeta: {}
});

const shellWithDetached = (): WorkspaceShell => ({
  windows: [
    { id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } },
    { id: 'win-a', type: 'detached', tabId: 'tab-a' },
    { id: 'win-b', type: 'detached', tabId: 'tab-b' }
  ],
  panels: {},
  activePanelId: 'p1',
  version: 1,
  tabMeta: {}
});

// Flush the microtasks the restore's dynamic import + `getByLabel` awaits.
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  getByLabel.mockReset();
  getByLabel.mockResolvedValue(null);
  ctorSpy.mockReset();
});

describe('appController — sidebar visibility seed (skip the initial sync)', () => {
  it('defaults to true before the seed lands', () => {
    const { c } = setup();
    expect(c.api.sidebarVisible.value).toBe(true);
    c.dispose();
  });

  it('seeds from the persisted value WITHOUT persisting', () => {
    const { c, setSidebarVisible } = setup();

    c.api.seedSidebarVisible(false);

    expect(c.api.sidebarVisible.value).toBe(false);
    // The seed must not write back — that is the whole point of the guard.
    expect(setSidebarVisible).not.toHaveBeenCalled();
    c.dispose();
  });

  it('is a one-shot latch — a second seed is ignored', () => {
    const { c } = setup();

    c.api.seedSidebarVisible(false);
    c.api.seedSidebarVisible(true);

    expect(c.api.sidebarVisible.value).toBe(false);
    c.dispose();
  });

  it('the seed effect fires from the olas uiState.get read when it lands', async () => {
    // Production drives the seed from a `ctx.effect` over `uiState.get`, NOT a bridge push: landing
    // the persisted data must seed visibility.
    const { c, loadUiState, setSidebarVisible } = setup();
    expect(c.api.sidebarVisible.value).toBe(true); // default, before the read resolves

    loadUiState({ sidebarVisible: false });
    await flush();

    expect(c.api.sidebarVisible.value).toBe(false);
    // Still no persist — the seed skips the initial sync.
    expect(setSidebarVisible).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('appController — sidebar visibility user changes (persist)', () => {
  it('toggle flips and persists', () => {
    const { c, setSidebarVisible } = setup();

    c.api.toggle();

    expect(c.api.sidebarVisible.value).toBe(false);
    expect(setSidebarVisible).toHaveBeenCalledWith({ visible: false });
    c.dispose();
  });

  it('hide/show persist only on a real change (no-op guard)', () => {
    const { c, setSidebarVisible } = setup();

    // Already visible → show() is a no-op: no signal churn, no persist.
    c.api.show();
    expect(setSidebarVisible).not.toHaveBeenCalled();

    c.api.hide();
    expect(c.api.sidebarVisible.value).toBe(false);
    expect(setSidebarVisible).toHaveBeenCalledTimes(1);
    expect(setSidebarVisible).toHaveBeenLastCalledWith({ visible: false });

    // Already hidden → hide() is a no-op.
    c.api.hide();
    expect(setSidebarVisible).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('the bus drives visibility + persist (BACKLOG #16)', () => {
    const { c, events, setSidebarVisible } = setup();

    events.sidebarHide.emit();
    expect(c.api.sidebarVisible.value).toBe(false);

    events.sidebarShow.emit();
    expect(c.api.sidebarVisible.value).toBe(true);

    events.sidebarToggle.emit();
    expect(c.api.sidebarVisible.value).toBe(false);

    expect(setSidebarVisible.mock.calls.map((call) => call[0])).toEqual([
      { visible: false },
      { visible: true },
      { visible: false }
    ]);
    c.dispose();
  });

  it('stops listening to the bus once disposed', () => {
    const { c, events } = setup();
    c.dispose();

    // No throw, no state change on a disposed controller.
    events.sidebarToggle.emit();
    expect(c.api.sidebarVisible.value).toBe(true);
  });
});

describe('appController — sidebar-width persistence (debounced)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('debounces 300ms and rounds', async () => {
    const { c, updateSidebarWidth } = setup();

    c.api.updateSidebarWidth({ sidebar: 24.7 });
    expect(updateSidebarWidth).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(300);
    expect(updateSidebarWidth).toHaveBeenCalledWith({ width: 25 });
    c.dispose();
  });

  it('resets the timer on each call — only the last width persists', async () => {
    const { c, updateSidebarWidth } = setup();

    c.api.updateSidebarWidth({ sidebar: 25 });
    await vi.advanceTimersByTimeAsync(200);
    c.api.updateSidebarWidth({ sidebar: 30 });
    await vi.advanceTimersByTimeAsync(200);
    expect(updateSidebarWidth).not.toHaveBeenCalled(); // 200ms since the second call

    await vi.advanceTimersByTimeAsync(100);
    expect(updateSidebarWidth).toHaveBeenCalledTimes(1);
    expect(updateSidebarWidth).toHaveBeenCalledWith({ width: 30 });
    c.dispose();
  });

  it('ignores a layout without a sidebar key', async () => {
    const { c, updateSidebarWidth } = setup();

    c.api.updateSidebarWidth({ main: 50 });
    await vi.advanceTimersByTimeAsync(300);

    expect(updateSidebarWidth).not.toHaveBeenCalled();
    c.dispose();
  });

  it('flushes a pending width on dispose via the direct procedure', () => {
    const { c, updateSidebarWidth } = setup();

    c.api.updateSidebarWidth({ sidebar: 33 });
    expect(updateSidebarWidth).not.toHaveBeenCalled(); // still debouncing

    c.dispose();

    // Flushed (not lost) on dispose.
    expect(updateSidebarWidth).toHaveBeenCalledTimes(1);
    expect(updateSidebarWidth).toHaveBeenCalledWith({ width: 33 });

    // The timer was cleared — advancing does not fire a second write.
    vi.advanceTimersByTime(300);
    expect(updateSidebarWidth).toHaveBeenCalledTimes(1);
  });

  /*
   * Closing the window is NOT a dispose (the webview dies with React still mounted), so the flush
   * above never runs for a quit. The close path drains the registry instead
   * (`platform/services/pendingWrites.ts`, `hooks/useFlushOnClose.ts`), so a width dragged just
   * before quitting is still written.
   */
  it('writes a pending width when the close path drains, with no dispose involved', async () => {
    const { c, pendingWrites, updateSidebarWidth } = setup();

    c.api.updateSidebarWidth({ sidebar: 41.4 });
    expect(updateSidebarWidth).not.toHaveBeenCalled(); // still debouncing

    await pendingWrites.drain();

    expect(updateSidebarWidth).toHaveBeenCalledTimes(1);
    expect(updateSidebarWidth).toHaveBeenCalledWith({ width: 41 });

    // The timer was cleared with it, so the debounce cannot fire a second write.
    await vi.advanceTimersByTimeAsync(300);
    expect(updateSidebarWidth).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('the command owner registers its save lanes with the close path when first used', () => {
    const { c, pendingWrites, commands } = setup();
    const before = pendingWrites.count();
    const lanes = commands.saveLanes();
    expect(pendingWrites.count()).toBe(before + 1);
    // One owner per window: a second call reaches the same lanes and registers nothing more.
    expect(commands.saveLanes()).toBe(lanes);
    expect(pendingWrites.count()).toBe(before + 1);
    c.dispose();
  });

  it('a clone waits for the code, and stops with a toast when it did not save', async () => {
    const { c, commands, setCode, clone, toast } = setup();
    setCode.mockRejectedValue(new Error('disk full'));
    commands.saveLanes().submitCode('t1', 'db.typed.find()');
    await c.api.cloneTab('t1');
    expect(toast.error).toHaveBeenCalledWith('The tab was not cloned', {
      detail: 'The query could not be saved'
    });
    expect(clone).not.toHaveBeenCalled();

    // The next clone tries the kept text again, and clones once it saved.
    setCode.mockResolvedValue({ status: 'saved', revision: 1 });
    await c.api.cloneTab('t1');
    expect(setCode).toHaveBeenLastCalledWith({
      id: 't1',
      code: 'db.typed.find()',
      expectedRevision: 0
    });
    expect(clone).toHaveBeenCalledWith({ id: 't1' });
    c.dispose();
  });

  it('the Run action starts with the runs the sidecar has for a tab, so they show and stop', async () => {
    const { c, commands, listOperations } = setup();
    listOperations.mockResolvedValue([
      { id: 'op-1', status: 'running', kind: 'query', tabId: 't9' },
      { id: 'op-2', status: 'completed', kind: 'query', tabId: 't8' },
      { id: 'op-3', status: 'running', kind: 'export', tabId: 't7' },
      { id: 'op-4', status: 'running', kind: 'query' }
    ]);
    const runs = commands.runs();
    // Microtasks only: this file runs on fake timers.
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect([...runs.running.value]).toEqual([['t9', 'op-1']]);
    // Its completion may have gone before this window listened: the list, checked again, ends
    // it.
    listOperations.mockResolvedValue([]);
    await vi.advanceTimersByTimeAsync(2100);
    expect(runs.running.value.has('t9')).toBe(false);
    c.dispose();
  });

  it('a close waits for the code, and a failed save keeps the tab open', async () => {
    const { c, commands, setCode, remove, toast } = setup();
    setCode.mockRejectedValue(new Error('disk full'));
    commands.saveLanes().submitCode('t1', 'db.typed.find()');
    await c.api.closeTab('t1');
    expect(toast.error).toHaveBeenCalledWith('The tab was not closed', {
      detail: 'The query could not be saved'
    });
    expect(remove).not.toHaveBeenCalled();

    setCode.mockResolvedValue({ status: 'saved', revision: 1 });
    await c.api.closeTab('t1');
    expect(remove).toHaveBeenCalledWith({ id: 't1' });
    // The tab left the window, so its lane is gone: nothing is held for it any more.
    expect(commands.saveLanes().acceptsRecord('t1', 0)).toBe(true);
    c.dispose();
  });

  it('a close and a detach ask with pending grid edits; Cancel keeps the tab', async () => {
    const { c, commands, remove, detach, confirm } = setup();
    const discard = vi.fn();
    commands.pendingEdits().register('t1', { count: () => 1, busy: () => false, discard });
    confirm.ask.mockResolvedValueOnce(false);
    await c.api.closeTab('t1');
    expect(confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Pending Grid Changes', confirmLabel: 'Discard Changes' })
    );
    expect(remove).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();
    confirm.ask.mockResolvedValueOnce(false);
    await c.api.detachTab('t1');
    expect(detach).not.toHaveBeenCalled();
    // A clone keeps the source tab: it asks nothing.
    confirm.ask.mockClear();
    await c.api.cloneTab('t1');
    expect(confirm.ask).not.toHaveBeenCalled();
    // Discard Changes closes it.
    await c.api.closeTab('t1');
    expect(discard).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith({ id: 't1' });
    c.dispose();
  });

  it('closing several tabs asks each one with pending edits and keeps the ones cancelled', async () => {
    const { c, commands, remove, confirm } = setup();
    commands.pendingEdits().register('t2', { count: () => 3, busy: () => false, discard: vi.fn() });
    confirm.ask.mockResolvedValueOnce(false);
    await c.api.closeTabs(['t1', 't2']);
    expect(confirm.ask).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls.map((call) => (call[0] as { id: string }).id)).toEqual(['t1']);
    c.dispose();
  });

  it('a close or a detach the sidecar refuses keeps the tab and its lanes', async () => {
    const { c, commands, remove, detach } = setup();
    commands.saveLanes().submitCode('t1', 'db.typed.find()');
    await commands.saveLanes().flush('t1');
    remove.mockRejectedValueOnce(new Error('refused'));
    await c.api.closeTab('t1');
    // Still held: the lane keeps its base, so the next save does not meet a false conflict.
    expect(commands.saveLanes().acceptsRecord('t1', 0)).toBe(false);
    detach.mockResolvedValueOnce(null);
    await c.api.detachTab('t1');
    expect(commands.saveLanes().acceptsRecord('t1', 0)).toBe(false);
    detach.mockResolvedValueOnce({ id: 'win-1', tabId: 't1' } as never);
    await c.api.detachTab('t1');
    expect(commands.saveLanes().acceptsRecord('t1', 0)).toBe(true);
    c.dispose();
  });

  it('closing several tabs releases only the ones the sidecar closed', async () => {
    const { c, commands, remove } = setup();
    commands.saveLanes().submitCode('t1', 'a');
    commands.saveLanes().submitCode('t2', 'b');
    await commands.saveLanes().flush('t1');
    await commands.saveLanes().flush('t2');
    remove.mockImplementation(async (vars: { id: string }) => {
      if (vars.id === 't2') throw new Error('refused');
      return {};
    });
    await c.api.closeTabs(['t1', 't2']);
    expect([
      commands.saveLanes().acceptsRecord('t1', 0),
      commands.saveLanes().acceptsRecord('t2', 0)
    ]).toEqual([true, false]);
    c.dispose();
  });

  it('a second close while the first waits for the save is the same close', async () => {
    const { c, commands, setCode, remove } = setup();
    let land: () => void = () => {};
    setCode.mockImplementationOnce(
      () => new Promise((resolve) => (land = () => resolve({ status: 'saved', revision: 1 })))
    );
    commands.saveLanes().submitCode('t1', 'db.typed.find()');
    const first = c.api.closeTab('t1');
    const second = c.api.closeTab('t1');
    land();
    await Promise.all([first, second]);
    expect(remove).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('closing several tabs closes the saved ones in one write and keeps the others', async () => {
    const { c, commands, setCode, remove, toast } = setup();
    setCode.mockImplementation(async (vars: unknown) => {
      if ((vars as { id: string }).id === 't2') throw new Error('disk full');
      return { status: 'saved', revision: 1 };
    });
    commands.saveLanes().submitCode('t1', 'a');
    commands.saveLanes().submitCode('t2', 'b');
    await c.api.closeTabs(['t1', 't2', 't3']);
    expect(remove.mock.calls.map(([vars]) => vars.id).sort()).toEqual(['t1', 't3']);
    expect(toast.error).toHaveBeenCalledWith('A tab was not closed', {
      detail: 'The query could not be saved'
    });
    // The count, when more than one stayed.
    setCode.mockRejectedValue(new Error('disk full'));
    commands.saveLanes().submitCode('t4', 'c');
    commands.saveLanes().submitCode('t2', 'b, again');
    await c.api.closeTabs(['t2', 't4']);
    expect(toast.error).toHaveBeenLastCalledWith('2 tabs were not closed', {
      detail: 'The query could not be saved'
    });
    // The closed tab left the window's lanes; the one that stayed is still held.
    expect([
      commands.saveLanes().acceptsRecord('t1', 0),
      commands.saveLanes().acceptsRecord('t2', 0)
    ]).toEqual([true, false]);
    c.dispose();
  });

  it('a detach waits for the code, and a failed save keeps the tab here', async () => {
    const { c, commands, setCode, detach, toast } = setup();
    let land: () => void = () => {};
    setCode.mockImplementationOnce(
      () => new Promise((resolve) => (land = () => resolve({ status: 'saved', revision: 1 })))
    );
    commands.saveLanes().submitCode('t1', 'db.typed.find()');
    const moving = c.api.detachTab('t1');
    await Promise.resolve();
    expect(detach).not.toHaveBeenCalled();
    land();
    await moving;
    expect(detach).toHaveBeenCalledWith({ tabId: 't1' });

    setCode.mockResolvedValueOnce({ status: 'conflict', revision: 3, code: 'theirs' });
    commands.saveLanes().submitCode('t2', 'mine');
    await c.api.detachTab('t2');
    expect(toast.error).toHaveBeenCalledWith('The tab was not moved to a new window', {
      detail: 'The query was saved from elsewhere while you edited it'
    });
    expect(detach).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('writes nothing on a drain with no resize pending', async () => {
    const { c, pendingWrites, updateSidebarWidth } = setup();

    await pendingWrites.drain();

    expect(updateSidebarWidth).not.toHaveBeenCalled();
    c.dispose();
  });

  it('stops being drained once disposed', async () => {
    const { c, pendingWrites, updateSidebarWidth } = setup();

    c.api.updateSidebarWidth({ sidebar: 50 });
    c.dispose();
    expect(updateSidebarWidth).toHaveBeenCalledTimes(1); // the dispose flush

    await pendingWrites.drain();

    // Not a second write: the registration was removed with the controller.
    expect(updateSidebarWidth).toHaveBeenCalledTimes(1);
  });
});

describe('appController — layout-sizes persistence', () => {
  it('persists panelIds and sizes', () => {
    const { c, updateLayoutSizes } = setup();

    c.api.updateLayoutSizes(['p1', 'p2'], [60, 40]);

    expect(updateLayoutSizes).toHaveBeenCalledWith({ panelIds: ['p1', 'p2'], sizes: [60, 40] });
    c.dispose();
  });
});

// The `tab-updated` gate asks the cache directly via `tabGetQuery.peek(tabId)`. Its cases live in
// `serverPush.controller.client.test.ts`, so nothing on this controller is left to assert.

describe('appController — detached-window restore (one-shot, off the owned getShell)', () => {
  it('spawns each detached window once, idempotent under a double invoke', async () => {
    const { c, loadShell } = setup();
    loadShell(shellWithDetached());
    await flush(); // the owned getShell data lands

    // The latch flips synchronously (before any `await`), so a second invoke, StrictMode-concurrent
    // or later, is a no-op. Sequenced with a flush between the two so the assertion is
    // deterministic.
    c.api.restoreDetachedWindows();
    await flush();
    c.api.restoreDetachedWindows(); // the double invoke
    await flush();

    // Two detached windows, spawned exactly once across both invokes.
    expect(ctorSpy).toHaveBeenCalledTimes(2);
    const labels = ctorSpy.mock.calls.map((call) => call[0]).sort();
    expect(labels).toEqual(['win-a', 'win-b']);
    // Verbatim spawn shape (a representative field).
    expect(ctorSpy.mock.calls[0]?.[1]).toMatchObject({
      title: 'Monghoul',
      url: expect.stringContaining('#/detached/')
    });
    c.dispose();
  });

  it('does not spawn a window that already exists (getByLabel dedupe)', async () => {
    getByLabel.mockResolvedValue({ label: 'existing' });
    const { c, loadShell } = setup();
    loadShell(shellWithDetached());
    await flush();

    c.api.restoreDetachedWindows();
    await flush();

    expect(ctorSpy).not.toHaveBeenCalled();
    c.dispose();
  });

  it('latches with zero detached windows and never spawns afterward', async () => {
    const { c, loadShell } = setup();
    loadShell(mainOnlyShell());
    await flush();

    c.api.restoreDetachedWindows(); // latches even though there is nothing to restore
    await flush();
    // A later invoke must NOT spawn — the one-shot already fired (restore is marked once the
    // shell is successful, regardless of detached count).
    c.api.restoreDetachedWindows();
    await flush();

    expect(ctorSpy).not.toHaveBeenCalled();
    c.dispose();
  });

  it('does not latch before the owned structure has loaded', async () => {
    const { c, loadShell } = setup();

    c.api.restoreDetachedWindows(); // no structure yet → no-op, does not latch
    await flush();
    loadShell(shellWithDetached());
    await flush();
    c.api.restoreDetachedWindows(); // now fires

    await flush();

    expect(ctorSpy).toHaveBeenCalledTimes(2);
    c.dispose();
  });
});

/**
 * The app-level children the root owns: `AppMenuDrawer`, `ThemeEditorPanel` and
 * `ServerHealthBanner` are persistent `attachOnce` children. The generic contract is pinned in
 * `attachOnce.client.test.ts`; what belongs HERE is the property that makes the choice safe in this
 * root: building a root constructs none of them. It is driven through the one child whose
 * construction is observable without the other two's deps: the health banner arms a 10s probe at
 * construction.
 */
describe('appController — the app-level children (Phase 7a)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('builds none of them until a view attaches', async () => {
    const { c, ping } = setup();

    // Past the banner's 10s bootstrap delay: nothing armed it, so nothing probes.
    await vi.advanceTimersByTimeAsync(20_000);

    expect(ping).not.toHaveBeenCalled();
    expect(c.api.ensureServerHealthBanner.peek()).toBeNull();
    c.dispose();
  });

  it('arms the health probe once the banner attaches, and only once', async () => {
    const { c, ping } = setup();

    const first = c.api.ensureServerHealthBanner();
    // A second view mount (or StrictMode's double mount) must not start a second loop.
    const second = c.api.ensureServerHealthBanner();
    expect(second).toBe(first);

    await vi.advanceTimersByTimeAsync(10_000);

    expect(ping).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('exposes the drawer and theme-editor accessors without constructing them', () => {
    const { c } = setup();

    expect(typeof c.api.ensureAppMenuDrawer).toBe('function');
    expect(typeof c.api.ensureThemeEditorPanel).toBe('function');
    expect(c.api.ensureAppMenuDrawer.peek()).toBeNull();
    expect(c.api.ensureThemeEditorPanel.peek()).toBeNull();
    c.dispose();
  });

  it('stops the probe loop when the root goes away', async () => {
    const { c, ping } = setup();
    c.api.ensureServerHealthBanner();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ping).toHaveBeenCalledTimes(1);

    // The child is the root's, so disposing the root cancels the chain — the property
    // that stops a window's closed root from probing forever.
    c.dispose();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(ping).toHaveBeenCalledTimes(1);
  });
});
