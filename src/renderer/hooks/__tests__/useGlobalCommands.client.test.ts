/**
 * Gates the `sidebar.toggle` path: the hotkey command emits `events.sidebarToggle`, and the root
 * controller's `ctx.on` handles it. This test drives the whole chain end to end through the real
 * olas harness: command handler → `events.sidebarToggle` → `appController` `ctx.on` →
 * `toggle()` → `sidebarVisible` flip + the `setSidebarVisible` persist.
 *
 * `useCommand` is mocked to capture the registered handlers (there is no keybinding provider
 * here), so the test invokes `sidebar.toggle` directly. The bus and controller are the real ones
 * from `testHarness`. Neutering the emit in `useGlobalCommands.ts` turns both the flip and the
 * persist assertion red.
 */

import type { TabType, WorkspaceShell } from '@shared/types';
import { renderHook } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Capture every command handler `useGlobalCommands` registers.
const { commandHandlers } = vi.hoisted(() => ({
  commandHandlers: new Map<string, (e?: unknown) => unknown>()
}));
vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useCommand: (id: string, handler: (e?: unknown) => unknown) => {
    commandHandlers.set(id, handler);
  }
}));

// The vanilla client (`deps.trpc`) the root persists visibility through.
const { mockSetSidebarVisible } = vi.hoisted(() => ({
  mockSetSidebarVisible: vi.fn().mockResolvedValue(undefined)
}));
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    uiState: {
      setSidebarVisible: { mutate: mockSetSidebarVisible },
      updateSidebarWidth: { mutate: vi.fn().mockResolvedValue(undefined) }
    },
    workspace: { updateLayoutSizes: { mutate: vi.fn().mockResolvedValue(undefined) } }
  }
}));

import { useGlobalCommands } from '@renderer/hooks/useGlobalCommands';
import { __resetEscapeClaimsForTest, claimEscape } from '@renderer/keybindings/escapeClaims';
import { runEvent } from '@renderer/keybindings/runEvent';

// Minimal, valid `UseGlobalCommandsOptions`; only `sidebar.toggle` is exercised.
/**
 * One live root at a time. A case that mounts twice builds a second root on the same mocked
 * `trpcClient`, and the query registry (`data/queries/rootQueries.ts`) refuses a second live root
 * per client, so the earlier root is disposed first.
 */
let liveHarness: ReturnType<typeof testHarness> | null = null;
function freshHarness(): ReturnType<typeof testHarness> {
  liveHarness?.root.dispose();
  liveHarness = testHarness();
  return liveHarness;
}

const stubOpts = () => ({
  shell: null,
  // Plain callbacks, not react-query `{ mutate }` objects.
  onCloseTab: vi.fn(),
  onCloneTab: vi.fn(),
  onRestoreTab: vi.fn(),
  onExecuteQuery: vi.fn(),
  onActivateTab: vi.fn(),
  closeAllModals: vi.fn(),
  openAddConnectionModal: vi.fn()
});

beforeEach(() => {
  commandHandlers.clear();
  mockSetSidebarVisible.mockClear();
});

/**
 * Escape: the innermost open surface first (`keybindings/escapeClaims.ts`). The command must not
 * call `closeAllModals` on every Escape from the capture phase, or an open list inside a modal,
 * a selected log row and a locked modal would all lose the key to it.
 * `escapeClaims.client.test.tsx` drives the same command through the real dispatcher.
 */
describe('useGlobalCommands — app.closeDialog asks the Escape claims first', () => {
  const escapeKey = () => ({ key: 'Escape', stopPropagation: vi.fn() });

  afterEach(() => __resetEscapeClaimsForTest());

  function mount() {
    const harness = freshHarness();
    const opts = stubOpts();
    renderHook(() => useGlobalCommands(opts), { wrapper: harness.wrapper });
    return { opts, fire: (e: unknown) => commandHandlers.get('app.closeDialog')?.(e) };
  }

  it('hands the key to a claim and stops it there, without closing the modals', () => {
    const { opts, fire } = mount();
    const claim = vi.fn(() => true);
    claimEscape(claim);
    const e = escapeKey();

    expect(fire(e)).toBe(true);
    expect(claim).toHaveBeenCalledWith(e);
    expect(e.stopPropagation).toHaveBeenCalledOnce();
    expect(opts.closeAllModals).not.toHaveBeenCalled();
  });

  /*
   * The dispatcher neither prevents nor stops a declined chord, so the key gets to the listener
   * in the element it was pressed in: Monaco's, for an open widget (`editor/widgetEscapeClaim.ts`).
   */
  it("declines the chord and leaves the event alone when a claim answers 'target'", () => {
    const { opts, fire } = mount();
    claimEscape(() => 'target');
    const e = escapeKey();

    expect(fire(e)).toBe(false);
    expect(e.stopPropagation).not.toHaveBeenCalled();
    expect(opts.closeAllModals).not.toHaveBeenCalled();
  });

  it('closes the modals and lets the key go on when no claim takes it', () => {
    const { opts, fire } = mount();
    claimEscape(() => false);
    const e = escapeKey();

    expect(fire(e)).toBe(true);
    expect(opts.closeAllModals).toHaveBeenCalledOnce();
    // The local Escape handlers (exit full screen, clear a selection) still see the key.
    expect(e.stopPropagation).not.toHaveBeenCalled();
  });
});

describe('useGlobalCommands — sidebar.toggle drives the bus (the rewired path)', () => {
  it('registers a sidebar.toggle command', () => {
    const harness = freshHarness();
    renderHook(() => useGlobalCommands(stubOpts()), { wrapper: harness.wrapper });
    expect(commandHandlers.get('sidebar.toggle')).toBeInstanceOf(Function);
  });

  it('flips root visibility AND persists (command → bus → ctx.on → toggle)', async () => {
    const harness = freshHarness();
    renderHook(() => useGlobalCommands(stubOpts()), { wrapper: harness.wrapper });

    // Seed the root visible, as the app does from persisted uiState.
    act(() => harness.root.api.seedSidebarVisible(true));
    expect(harness.root.api.sidebarVisible.value).toBe(true);

    await act(async () => {
      commandHandlers.get('sidebar.toggle')?.();
    });

    // End-to-end: the hotkey emitted on the bus, the root controller flipped and persisted.
    expect(harness.root.api.sidebarVisible.value).toBe(false);
    expect(mockSetSidebarVisible).toHaveBeenCalledWith({ visible: false });
  });
});

describe('useGlobalCommands — query.refreshCollection dispatch (BACKLOG #16 relocation)', () => {
  it('registers query.refreshCollection HERE (always mounted) and calls the App-bridge handler', () => {
    const harness = freshHarness();
    const onRefreshCollection = vi.fn();
    renderHook(() => useGlobalCommands({ ...stubOpts(), onRefreshCollection }), {
      wrapper: harness.wrapper
    });

    // The dispatch lives in this always-mounted command set, not in the sidebar bridge, which
    // unmounts on hide. Firing it reaches the handler the App bridge supplies.
    const handler = commandHandlers.get('query.refreshCollection');
    expect(handler).toBeInstanceOf(Function);
    handler?.(new KeyboardEvent('keydown'));
    expect(onRefreshCollection).toHaveBeenCalledTimes(1);
    expect(onRefreshCollection).toHaveBeenLastCalledWith();

    // The palette names the current tab on its row, so its run targets that tab.
    handler?.(runEvent());
    expect(onRefreshCollection).toHaveBeenLastCalledWith({ tabOnly: true });
  });

  it('is a safe no-op when no handler is supplied (minimal opts)', () => {
    const harness = freshHarness();
    renderHook(() => useGlobalCommands(stubOpts()), { wrapper: harness.wrapper });
    // Registered regardless (a hook cannot register conditionally); no throw with no handler.
    expect(() =>
      commandHandlers.get('query.refreshCollection')?.(new KeyboardEvent('keydown'))
    ).not.toThrow();
  });
});

/**
 * The three tab-type-scoped commands, and the reason they decline rather than no-op.
 *
 * A command is registered once for the whole app and the dispatcher `preventDefault`s in the
 * capture phase, so a handler that quietly does nothing eats the key on every tab type it does
 * not apply to. A `Ctrl/Cmd+S` handler that did so kept the theme editor panel's own save
 * listener from firing unless focus sat in a plain input. Each case asserts the return value,
 * because that is what the dispatcher branches on (`keybindingProvider.client.test.tsx` covers the
 * branch itself).
 */
describe('useGlobalCommands — tab-type scoping declines instead of swallowing', () => {
  const shellWith = (type: TabType): WorkspaceShell => ({
    windows: [{ id: 'w1', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
    panels: { p1: { id: 'p1', tabIds: ['t1'], activeTabId: 't1' } },
    activePanelId: 'p1',
    version: 1,
    tabMeta: { t1: { type, title: 'Tab' } }
  });

  const fire = (id: string, type: TabType, opts?: Partial<ReturnType<typeof stubOpts>>) => {
    const harness = freshHarness();
    const full = { ...stubOpts(), ...opts, shell: shellWith(type) };
    renderHook(() => useGlobalCommands(full), { wrapper: harness.wrapper });
    return { result: commandHandlers.get(id)?.({ repeat: false }), opts: full, harness };
  };

  // A PostgreSQL draft runs, stops and explains through the same commands.
  it('query.execute runs a PostgreSQL draft', () => {
    const { result, opts } = fire('query.execute', 'provider-query');
    expect(result).toBe(true);
    expect(opts.onExecuteQuery).toHaveBeenCalledWith('t1');
  });

  it.each<[TabType, boolean]>([
    ['query', true],
    ['provider-query', true],
    ['markdown', false]
  ])('query.stop is handled on a %s tab: %s', (type, handled) => {
    const onStopQuery = vi.fn();
    const { result } = fire('query.stop', type, { onStopQuery } as never);
    expect(result).toBe(handled);
    expect(onStopQuery).toHaveBeenCalledTimes(handled ? 1 : 0);
  });

  it('query.runScript runs the script of a draft, once for a held key, and declines elsewhere', () => {
    const onRunScript = vi.fn();
    expect(fire('query.runScript', 'provider-query', { onRunScript } as never).result).toBe(true);
    expect(onRunScript).toHaveBeenCalledWith('t1');
    commandHandlers.get('query.runScript')?.({ repeat: true });
    expect(onRunScript).toHaveBeenCalledTimes(1);
    expect(fire('query.runScript', 'query').result).toBe(false);
  });

  it('query.explain runs Explain of a draft, asks a MongoDB tab its toolbar, and declines elsewhere', () => {
    const onExplainQuery = vi.fn();
    const draft = fire('query.explain', 'provider-query', { onExplainQuery } as never);
    expect(draft.result).toBe(true);
    expect(onExplainQuery).toHaveBeenCalledWith('t1');

    const harness = freshHarness();
    const asked: string[] = [];
    harness.events.explainHotkey.on(({ tabId }) => asked.push(tabId));
    const full = { ...stubOpts(), onExplainQuery: vi.fn(), shell: shellWith('query') };
    renderHook(() => useGlobalCommands(full), { wrapper: harness.wrapper });
    expect(commandHandlers.get('query.explain')?.({ repeat: false })).toBe(true);
    expect(asked).toEqual(['t1']);
    expect(full.onExplainQuery).not.toHaveBeenCalled();

    expect(fire('query.explain', 'markdown').result).toBe(false);
    // A held key explains once.
    const held = vi.fn();
    fire('query.explain', 'provider-query', { onExplainQuery: held } as never);
    commandHandlers.get('query.explain')?.({ repeat: true });
    expect(held).toHaveBeenCalledTimes(1);
  });

  it.each<[TabType, boolean]>([
    ['query', true],
    // A SQL draft formats too.
    ['provider-query', true],
    ['markdown', false],
    ['cluster-monitor', false]
  ])('editor.format is handled on a %s tab: %s', (type, handled) => {
    expect(fire('editor.format', type).result).toBe(handled);
  });

  it.each<[TabType, boolean]>([
    ['query', true],
    ['markdown', true],
    // A SQL draft's toolbar takes the same event.
    ['provider-query', true],
    ['user-management', false]
  ])('favorite.save is handled on a %s tab: %s', (type, handled) => {
    expect(fire('favorite.save', type).result).toBe(handled);
  });

  it('tab.clone clones a note as well as a query', () => {
    const { result, opts } = fire('tab.clone', 'markdown');
    expect(result).toBe(true);
    expect(opts.onCloneTab).toHaveBeenCalledWith('t1');
  });

  it('tab.clone clones a PostgreSQL draft', () => {
    const { result, opts } = fire('tab.clone', 'provider-query');
    expect(result).toBe(true);
    expect(opts.onCloneTab).toHaveBeenCalledWith('t1');
  });

  it('tab.clone declines a cluster monitor, which the context menu never offers', () => {
    const { result, opts } = fire('tab.clone', 'cluster-monitor');
    expect(result).toBe(false);
    expect(opts.onCloneTab).not.toHaveBeenCalled();
  });

  // A held key stays HANDLED: declining a repeat would hand every frame after the first
  // back to the platform, which is the swallow bug in reverse.
  it('treats a key repeat on an eligible tab as handled, without re-emitting', () => {
    const harness = freshHarness();
    renderHook(() => useGlobalCommands({ ...stubOpts(), shell: shellWith('query') }), {
      wrapper: harness.wrapper
    });
    expect(commandHandlers.get('editor.format')?.({ repeat: true })).toBe(true);
  });
});

/**
 * Tab and panel navigation, the arithmetic half of this hook: every command that computes a
 * target. That is the close fallback, `Cmd+1..9`, next/previous with their wrap-around, and
 * panel switching with its left-to-right walk of the layout tree. Each is a shortcut a user
 * presses dozens of times a session, and each failure mode is "the wrong tab came up", which no
 * error surfaces.
 */
describe('useGlobalCommands — navigation', () => {
  /** A shell with one main window, `panels` in layout order, and a tabMeta entry per tab. */
  function shell(
    panels: Array<{ id: string; tabIds: string[]; activeTabId?: string }>,
    activePanelId: string | null,
    options: { split?: boolean; loadedOnly?: string[] } = {}
  ): WorkspaceShell {
    const layout =
      panels.length === 1 || !options.split
        ? { type: 'panel' as const, panelId: panels[0]!.id }
        : {
            type: 'split' as const,
            direction: 'horizontal' as const,
            children: panels.map((p) => ({ type: 'panel' as const, panelId: p.id }))
          };
    const allTabs = panels.flatMap((p) => p.tabIds);
    const loaded = options.loadedOnly ?? allTabs;
    return {
      windows: [{ id: 'w1', type: 'main', layout }],
      panels: Object.fromEntries(
        panels.map((p) => [p.id, { id: p.id, tabIds: p.tabIds, activeTabId: p.activeTabId }])
      ),
      activePanelId,
      version: 1,
      tabMeta: Object.fromEntries(loaded.map((id) => [id, { type: 'query' as TabType, title: id }]))
    } as WorkspaceShell;
  }

  function mount(shellValue: WorkspaceShell | null) {
    const harness = freshHarness();
    const opts = { ...stubOpts(), shell: shellValue };
    renderHook(() => useGlobalCommands(opts), { wrapper: harness.wrapper });
    return {
      opts,
      fire: (id: string, event: unknown = { repeat: false }) => commandHandlers.get(id)?.(event)
    };
  }

  const ONE_PANEL = [{ id: 'p1', tabIds: ['t1', 't2', 't3'], activeTabId: 't2' }];

  describe('tab.close', () => {
    it('closes the active tab', () => {
      const { opts, fire } = mount(shell(ONE_PANEL, 'p1'));
      fire('tab.close');
      expect(opts.onCloseTab).toHaveBeenCalledWith('t2');
    });

    it('falls back to the first remaining tab when activeTabId is stale', () => {
      // Spamming Cmd+W outruns the server round trip, so `activeTabId` can name a tab the
      // panel no longer lists. Without the fallback, mass-close stops after the first press.
      const { opts, fire } = mount(
        shell([{ id: 'p1', tabIds: ['t2', 't3'], activeTabId: 'closed-already' }], 'p1')
      );
      fire('tab.close');
      expect(opts.onCloseTab).toHaveBeenCalledWith('t2');
    });

    it('does nothing with no active panel, or an empty one', () => {
      const noPanel = mount(shell(ONE_PANEL, null));
      noPanel.fire('tab.close');
      expect(noPanel.opts.onCloseTab).not.toHaveBeenCalled();

      const empty = mount(shell([{ id: 'p1', tabIds: [] }], 'p1'));
      empty.fire('tab.close');
      expect(empty.opts.onCloseTab).not.toHaveBeenCalled();
    });

    it('with no tab, takes a key press but declines a run from the palette', () => {
      const noPanel = mount(shell(ONE_PANEL, null));
      expect(noPanel.fire('tab.close')).toBe(true);
      expect(noPanel.fire('tab.close', runEvent())).toBe(false);

      const empty = mount(shell([{ id: 'p1', tabIds: [] }], 'p1'));
      expect(empty.fire('tab.close')).toBe(true);
      expect(empty.fire('tab.close', runEvent())).toBe(false);

      const one = mount(shell(ONE_PANEL, 'p1'));
      expect(one.fire('tab.close', runEvent())).toBe(true);
    });
  });

  describe('tab.restore', () => {
    it('restores into the active panel', () => {
      const { opts, fire } = mount(shell(ONE_PANEL, 'p1'));
      fire('tab.restore');
      expect(opts.onRestoreTab).toHaveBeenCalledWith('p1');
    });

    it('passes undefined with no shell, letting the caller pick', () => {
      const { opts, fire } = mount(null);
      fire('tab.restore');
      expect(opts.onRestoreTab).toHaveBeenCalledWith(undefined);
    });
  });

  describe('tab.goToNumber', () => {
    it('activates the nth tab of the active panel', () => {
      const { opts, fire } = mount(shell(ONE_PANEL, 'p1'));
      fire('tab.goToNumber', { code: 'Digit3' });
      expect(opts.onActivateTab).toHaveBeenCalledWith('t3');
    });

    it('counts in panel order, not in tabMeta order', () => {
      const { opts, fire } = mount(
        shell([{ id: 'p1', tabIds: ['z', 'a', 'm'], activeTabId: 'z' }], 'p1')
      );
      fire('tab.goToNumber', { code: 'Digit2' });
      expect(opts.onActivateTab).toHaveBeenCalledWith('a');
    });

    it('skips a tab whose metadata has not arrived yet', () => {
      // `tabMeta` presence is the "loaded" gate; a tab the strip cannot describe is not a
      // target Cmd+2 should count.
      const { opts, fire } = mount(
        shell([{ id: 'p1', tabIds: ['t1', 'pending', 't3'], activeTabId: 't1' }], 'p1', {
          loadedOnly: ['t1', 't3']
        })
      );
      fire('tab.goToNumber', { code: 'Digit2' });
      expect(opts.onActivateTab).toHaveBeenCalledWith('t3');
    });

    it('does nothing for a position the panel does not have', () => {
      const { opts, fire } = mount(shell(ONE_PANEL, 'p1'));
      fire('tab.goToNumber', { code: 'Digit9' });
      expect(opts.onActivateTab).not.toHaveBeenCalled();
    });

    it('ignores a key it cannot read a digit out of', () => {
      const { opts, fire } = mount(shell(ONE_PANEL, 'p1'));
      fire('tab.goToNumber', { code: 'KeyA' });
      fire('tab.goToNumber', { code: 'Digit0' });
      expect(opts.onActivateTab).not.toHaveBeenCalled();
    });
  });

  describe('tab.next / tab.previous', () => {
    it('steps forward and back', () => {
      const forward = mount(shell(ONE_PANEL, 'p1'));
      forward.fire('tab.next');
      expect(forward.opts.onActivateTab).toHaveBeenCalledWith('t3');

      const back = mount(shell(ONE_PANEL, 'p1'));
      back.fire('tab.previous');
      expect(back.opts.onActivateTab).toHaveBeenCalledWith('t1');
    });

    it('wraps at both ends', () => {
      const last = mount(shell([{ id: 'p1', tabIds: ['t1', 't2'], activeTabId: 't2' }], 'p1'));
      last.fire('tab.next');
      expect(last.opts.onActivateTab).toHaveBeenCalledWith('t1');

      const first = mount(shell([{ id: 'p1', tabIds: ['t1', 't2'], activeTabId: 't1' }], 'p1'));
      first.fire('tab.previous');
      expect(first.opts.onActivateTab).toHaveBeenCalledWith('t2');
    });

    it('picks an end when nothing is active yet', () => {
      const next = mount(shell([{ id: 'p1', tabIds: ['t1', 't2'] }], 'p1'));
      next.fire('tab.next');
      expect(next.opts.onActivateTab).toHaveBeenCalledWith('t1');

      const previous = mount(shell([{ id: 'p1', tabIds: ['t1', 't2'] }], 'p1'));
      previous.fire('tab.previous');
      expect(previous.opts.onActivateTab).toHaveBeenCalledWith('t2');
    });

    it('starts from an end when the active tab is not in the list', () => {
      const next = mount(shell([{ id: 'p1', tabIds: ['t1', 't2'], activeTabId: 'gone' }], 'p1'));
      next.fire('tab.next');
      expect(next.opts.onActivateTab).toHaveBeenCalledWith('t1');

      const prev = mount(shell([{ id: 'p1', tabIds: ['t1', 't2'], activeTabId: 'gone' }], 'p1'));
      prev.fire('tab.previous');
      expect(prev.opts.onActivateTab).toHaveBeenCalledWith('t2');
    });

    it('stays put in a single-tab panel, and does nothing in an empty one', () => {
      const single = mount(shell([{ id: 'p1', tabIds: ['t1'], activeTabId: 't1' }], 'p1'));
      single.fire('tab.next');
      expect(single.opts.onActivateTab).toHaveBeenCalledWith('t1');

      const empty = mount(shell([{ id: 'p1', tabIds: [] }], 'p1'));
      empty.fire('tab.next');
      empty.fire('tab.previous');
      expect(empty.opts.onActivateTab).not.toHaveBeenCalled();
    });
  });

  describe('panel.next / panel.previous', () => {
    const TWO = [
      { id: 'p1', tabIds: ['a1'], activeTabId: 'a1' },
      { id: 'p2', tabIds: ['b1', 'b2'], activeTabId: 'b2' }
    ];

    it('activates the adjacent panel’s active tab', () => {
      const { opts, fire } = mount(shell(TWO, 'p1', { split: true }));
      fire('panel.next');
      expect(opts.onActivateTab).toHaveBeenCalledWith('b2');
    });

    it('wraps around in both directions', () => {
      const forward = mount(shell(TWO, 'p2', { split: true }));
      forward.fire('panel.next');
      expect(forward.opts.onActivateTab).toHaveBeenCalledWith('a1');

      const back = mount(shell(TWO, 'p1', { split: true }));
      back.fire('panel.previous');
      expect(back.opts.onActivateTab).toHaveBeenCalledWith('b2');
    });

    it('falls back to the panel’s first tab when it has no active one', () => {
      const { opts, fire } = mount(
        shell(
          [
            { id: 'p1', tabIds: ['a1'], activeTabId: 'a1' },
            { id: 'p2', tabIds: ['b1', 'b2'] }
          ],
          'p1',
          { split: true }
        )
      );
      fire('panel.next');
      expect(opts.onActivateTab).toHaveBeenCalledWith('b1');
    });

    it('walks the layout tree left to right, not the panels object', () => {
      // The `panels` record has no order; the layout does, and that is the order the user sees.
      const nested = {
        windows: [
          {
            id: 'w1',
            type: 'main',
            layout: {
              type: 'split',
              direction: 'horizontal',
              children: [
                { type: 'panel', panelId: 'left' },
                {
                  type: 'split',
                  direction: 'vertical',
                  children: [
                    { type: 'panel', panelId: 'middle' },
                    { type: 'panel', panelId: 'right' }
                  ]
                }
              ]
            }
          }
        ],
        panels: {
          right: { id: 'right', tabIds: ['r'], activeTabId: 'r' },
          left: { id: 'left', tabIds: ['l'], activeTabId: 'l' },
          middle: { id: 'middle', tabIds: ['m'], activeTabId: 'm' }
        },
        activePanelId: 'left',
        version: 1,
        tabMeta: {
          l: { type: 'query', title: 'l' },
          m: { type: 'query', title: 'm' },
          r: { type: 'query', title: 'r' }
        }
      } as unknown as WorkspaceShell;

      const forward = mount(nested);
      forward.fire('panel.next');
      expect(forward.opts.onActivateTab).toHaveBeenCalledWith('m');

      const back = mount(nested);
      back.fire('panel.previous');
      expect(back.opts.onActivateTab).toHaveBeenCalledWith('r');
    });

    it('does nothing with one panel, no shell, or an unknown active panel', () => {
      const single = mount(shell(ONE_PANEL, 'p1'));
      single.fire('panel.next');
      expect(single.opts.onActivateTab).not.toHaveBeenCalled();

      const none = mount(null);
      none.fire('panel.next');
      none.fire('panel.previous');
      expect(none.opts.onActivateTab).not.toHaveBeenCalled();
    });

    it('starts from the first panel when the active one is not in the layout', () => {
      // `activePanelId` can name a panel a split removed; `indexOf` answers -1 and the modulo
      // has to land somewhere sensible rather than on NaN.
      const { opts, fire } = mount(shell(TWO, 'ghost', { split: true }));
      fire('panel.next');
      expect(opts.onActivateTab).toHaveBeenCalledWith('a1');
    });
  });

  describe('query.execute', () => {
    // The window's Run action keys each run by its own operation ID, so the
    // command passes the tab only.
    it('runs the active QUERY tab', () => {
      const { opts, fire } = mount(shell(ONE_PANEL, 'p1'));
      fire('query.execute');
      expect(opts.onExecuteQuery).toHaveBeenCalledTimes(1);
      expect((opts.onExecuteQuery as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual(['t2']);
    });

    it('does nothing on a tab that is not a query', () => {
      const { opts, fire } = mount({
        ...shell(ONE_PANEL, 'p1'),
        tabMeta: { t2: { type: 'cluster-monitor', title: 'Monitor' } }
      } as unknown as WorkspaceShell);
      fire('query.execute');
      expect(opts.onExecuteQuery).not.toHaveBeenCalled();
    });

    it('does nothing with no shell or no active tab', () => {
      const none = mount(null);
      none.fire('query.execute');
      expect(none.opts.onExecuteQuery).not.toHaveBeenCalled();

      const idle = mount(shell([{ id: 'p1', tabIds: ['t1'] }], 'p1'));
      idle.fire('query.execute');
      expect(idle.opts.onExecuteQuery).not.toHaveBeenCalled();
    });

    it('on another tab type, takes a key press, so Mod+R does not reload, and declines a run', () => {
      const { fire } = mount({
        ...shell(ONE_PANEL, 'p1'),
        tabMeta: { t2: { type: 'markdown', title: 'Notes' } }
      } as unknown as WorkspaceShell);
      expect(fire('query.execute')).toBe(true);
      expect(fire('query.execute', runEvent())).toBe(false);
      const query = mount(shell(ONE_PANEL, 'p1'));
      expect(query.fire('query.execute', runEvent())).toBe(true);
    });
  });

  describe('the two commands that need no state', () => {
    it('app.closeDialog closes every modal', () => {
      const { opts, fire } = mount(null);
      fire('app.closeDialog');
      expect(opts.closeAllModals).toHaveBeenCalledTimes(1);
    });

    it('connection.new opens the add-connection modal', () => {
      const { opts, fire } = mount(null);
      fire('connection.new');
      expect(opts.openAddConnectionModal).toHaveBeenCalledTimes(1);
    });
  });
});

describe('useGlobalCommands — the log commands', () => {
  const shellOn = (connectionId?: string): WorkspaceShell => ({
    windows: [{ id: 'w1', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
    panels: { p1: { id: 'p1', tabIds: ['t1'], activeTabId: 't1' } },
    activePanelId: 'p1',
    version: 1,
    tabMeta: {
      t1: { type: 'provider-query', title: 'Tab', ...(connectionId ? { connectionId } : {}) }
    }
  });

  const run = (id: string, shellValue: WorkspaceShell) => {
    const harness = freshHarness();
    const onOpenLogs = vi.fn();
    renderHook(() => useGlobalCommands({ ...stubOpts(), shell: shellValue, onOpenLogs }), {
      wrapper: harness.wrapper
    });
    return { result: commandHandlers.get(id)?.({ repeat: false }), onOpenLogs };
  };

  it('opens the Connections view on the active tab`s connection, and nothing else', () => {
    const { result, onOpenLogs } = run('logs.attemptsForConnection', shellOn('c1'));
    expect(result).toBe(true);
    expect(onOpenLogs.mock.calls).toEqual([[{ viewId: 'connections', connectionId: 'c1' }]]);
  });

  it('declines a scoped command over a tab with no connection, so the key goes on', () => {
    const { result, onOpenLogs } = run('logs.forConnection', shellOn());
    expect(result).toBe(false);
    expect(onOpenLogs).not.toHaveBeenCalled();
  });

  it('opens Failed connections from anywhere', () => {
    const { result, onOpenLogs } = run('logs.failedAttempts', shellOn());
    expect(result).toBe(true);
    expect(onOpenLogs).toHaveBeenCalledWith({ viewId: 'failed-connections' });
  });
});
