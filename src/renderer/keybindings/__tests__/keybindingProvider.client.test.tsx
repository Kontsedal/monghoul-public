import { act, render } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The provider's overrides read and write are olas-owned: the read is a root-owned `createQuery`
 * off the vanilla client (via `useUiReads()`), and `persist` writes through the vanilla client
 * too. So the provider is rendered under a real `testHarness` root, and the vanilla
 * `@renderer/platform/client` is mocked with the root's construction fetches. These dispatcher tests only
 * need `overrides` to resolve to `{}` (defaults apply); the write path is not exercised here.
 */
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    workspace: { getShell: { query: async () => null } },
    snippets: { getAll: { query: async () => [] } },
    themes: {
      getAll: { query: async () => [] },
      getActive: { query: async () => null },
      getActiveThemeId: { query: async () => null }
    },
    uiState: {
      getFeatureVisibility: { query: async () => ({}) },
      getKeybindingOverrides: { query: vi.fn(async () => ({})) },
      // The `uiReads` factory subscribes these two on every root at construction.
      getAutoUpdateEnabled: { query: async () => true },
      getDateDisplayFormat: { query: async () => 'iso' },
      // `TipProvider`'s pair, also subscribed via the `uiReads` factory.
      getTipsEnabled: { query: async () => true },
      getDismissedTips: { query: async () => [] },
      // The App root subscribes `uiState.get` via `createQuery`.
      get: {
        query: async () => ({
          sidebarWidth: 20,
          sidebarVisible: true,
          expandedTreeItems: [],
          collapsedSections: { favorites: false, pinned: false, connections: false }
        })
      },
      updateKeybindingOverrides: { mutate: vi.fn(async () => ({})) }
    }
  }
}));

vi.mock('@renderer/utils/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() }
}));

// Pin the platform so `mod` resolves to ctrl (matches the dispatched ctrlKey).
vi.mock('@renderer/utils/platform', () => ({ isMac: () => false, IS_MAC: false }));

import { bindFor } from '@renderer/data/queries/rootQueries';
import { getKeybindingOverridesQuery } from '@renderer/data/queries/uiState';
import { parseChord } from '@renderer/keybindings/chord';
import {
  type KeybindingContextValue,
  KeybindingProvider
} from '@renderer/keybindings/keybindingProvider';
import { useCommand, useKeybindings } from '@renderer/keybindings/useKeybindings';
import { trpcClient } from '@renderer/platform/client';
import { toastService } from '@renderer/platform/services';
import { testHarness } from '@tests/helpers/client/testing';

function Harness({ onClose, onSearch }: { onClose: () => void; onSearch: () => void }) {
  useCommand('tab.close', onClose);
  useCommand('result.search', onSearch);
  return null;
}

function CaptureHarness({ onClose }: { onClose: () => void }) {
  const { beginCapture } = useKeybindings();
  useCommand('tab.close', onClose);
  React.useEffect(() => {
    beginCapture();
  }, [beginCapture]);
  return null;
}

function dispatchKey(target: EventTarget, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

/**
 * Render the provider under a fresh olas root (isolated per test), then settle the root's
 * eager construction fetches so the overrides read resolves to `{}` inside `act`.
 */
async function renderKb(children: React.ReactElement) {
  const { root, wrapper } = testHarness();
  const utils = render(<KeybindingProvider>{children}</KeybindingProvider>, { wrapper });
  await act(async () => {
    await root.waitForIdle();
  });
  return utils;
}

describe('KeybindingProvider dispatcher', () => {
  beforeEach(() => vi.clearAllMocks());

  it('fires a global command on its chord', async () => {
    const onClose = vi.fn();
    await renderKb(<Harness onClose={onClose} onSearch={vi.fn()} />);
    act(() => dispatchKey(document.body, { code: 'KeyW', key: 'w', ctrlKey: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not fire a table-scoped command outside the table context', async () => {
    const onSearch = vi.fn();
    await renderKb(<Harness onClose={vi.fn()} onSearch={onSearch} />);
    act(() => dispatchKey(document.body, { code: 'KeyF', key: 'f', ctrlKey: true }));
    expect(onSearch).not.toHaveBeenCalled();
  });

  it('fires a table-scoped command when focus is inside a table context', async () => {
    const onSearch = vi.fn();
    await renderKb(<Harness onClose={vi.fn()} onSearch={onSearch} />);
    const tableEl = document.createElement('div');
    tableEl.setAttribute('data-kb-context', 'table');
    document.body.appendChild(tableEl);
    act(() => dispatchKey(tableEl, { code: 'KeyF', key: 'f', ctrlKey: true }));
    expect(onSearch).toHaveBeenCalledTimes(1);
    document.body.removeChild(tableEl);
  });

  /**
   * A global shortcut fires while a modal is up, and a modal cannot stop it.
   *
   * The dispatcher is a `window` listener in the CAPTURE phase, so it sees the event before
   * anything inside the modal subtree: a `stopPropagation` in the dialog runs afterwards and
   * changes nothing. There is no modal context flag and no `notWhen` on the global commands, so
   * nothing else excludes them either.
   *
   * That is the precondition for a destructive context-menu item whose confirm the user answers
   * after the sidebar is hidden: Cmd/Ctrl+B DOES reach `sidebar.toggle` while a ConfirmModal is
   * open.
   */
  it('fires a global command from inside a modal, which cannot stop it', async () => {
    const onClose = vi.fn();
    await renderKb(<Harness onClose={onClose} onSearch={vi.fn()} />);

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.addEventListener('keydown', (e) => e.stopPropagation());
    document.body.appendChild(dialog);

    act(() => dispatchKey(dialog, { code: 'KeyW', key: 'w', ctrlKey: true }));

    expect(onClose).toHaveBeenCalledTimes(1);
    document.body.removeChild(dialog);
  });

  it('suspends dispatch while the recorder is capturing', async () => {
    const onClose = vi.fn();
    await renderKb(<CaptureHarness onClose={onClose} />);
    act(() => dispatchKey(document.body, { code: 'KeyW', key: 'w', ctrlKey: true }));
    expect(onClose).not.toHaveBeenCalled();
  });

  /**
   * A handler may DECLINE its chord by returning `false`, and the event then travels on
   * untouched — not prevented, not stopped.
   *
   * This is what lets one globally-registered command be scoped to a tab type without
   * swallowing the key everywhere else: `editor.format` (Cmd+S) means nothing outside a
   * query tab, and the theme editor panel's own save listener is a bubble-phase `window`
   * listener that a `stopPropagation` here would silence. Both halves are asserted, because
   * `preventDefault` alone would have left the bug in place.
   */
  it('leaves the event alone when the handler declines the chord', async () => {
    const onClose = vi.fn(() => false);
    const bubbled = vi.fn();
    await renderKb(<Harness onClose={onClose} onSearch={vi.fn()} />);
    window.addEventListener('keydown', bubbled);
    try {
      let event!: KeyboardEvent;
      act(() => {
        event = dispatchKey(document.body, { code: 'KeyW', key: 'w', ctrlKey: true });
      });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(false);
      expect(bubbled).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', bubbled);
    }
  });

  it('suppresses the event when the handler accepts the chord', async () => {
    const bubbled = vi.fn();
    await renderKb(<Harness onClose={vi.fn()} onSearch={vi.fn()} />);
    window.addEventListener('keydown', bubbled);
    try {
      let event!: KeyboardEvent;
      act(() => {
        event = dispatchKey(document.body, { code: 'KeyW', key: 'w', ctrlKey: true });
      });
      expect(event.defaultPrevented).toBe(true);
      expect(bubbled).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', bubbled);
    }
  });

  it('reports a declined command as not run through executeCommand', async () => {
    const results: boolean[] = [];
    function ExecHarness() {
      const { executeCommand } = useKeybindings();
      useCommand('tab.close', () => false);
      useCommand('result.search', () => {});
      React.useEffect(() => {
        results.push(executeCommand('tab.close'), executeCommand('result.search'));
      }, [executeCommand]);
      return null;
    }
    await renderKb(<ExecHarness />);
    expect(results).toEqual([false, true]);
  });
});

/**
 * The WebView's find bar. Chromium opens it on Ctrl+F / F3 / Ctrl+G, and in a Tauri window it
 * is a browser affordance over an app that virtualizes its rows — it searches the mounted DOM
 * only, and the app cannot close it. Unclaimed find chords are swallowed so it never opens.
 */
describe('KeybindingProvider — the native find bar', () => {
  beforeEach(() => vi.clearAllMocks());

  it('swallows Ctrl+F when no command claims it', async () => {
    // Outside the table context `result.search` is not eligible, so without the swallow the
    // event reaches the WebView with its default intact and the native bar opens.
    await renderKb(<Harness onClose={vi.fn()} onSearch={vi.fn()} />);
    let event: KeyboardEvent | undefined;
    act(() => {
      event = dispatchKey(document.body, { code: 'KeyF', key: 'f', ctrlKey: true });
    });
    expect(event?.defaultPrevented).toBe(true);
  });

  it('swallows the find-next family too', async () => {
    await renderKb(<Harness onClose={vi.fn()} onSearch={vi.fn()} />);
    for (const init of [
      { code: 'F3', key: 'F3' },
      { code: 'F3', key: 'F3', shiftKey: true },
      { code: 'KeyG', key: 'g', ctrlKey: true }
    ]) {
      let event: KeyboardEvent | undefined;
      act(() => {
        event = dispatchKey(document.body, init);
      });
      expect(event?.defaultPrevented).toBe(true);
    }
  });

  it('leaves Ctrl+F alone inside the Monaco editor, which owns find there', async () => {
    await renderKb(<Harness onClose={vi.fn()} onSearch={vi.fn()} />);
    const editor = document.createElement('div');
    editor.className = 'monaco-editor';
    document.body.appendChild(editor);
    let event: KeyboardEvent | undefined;
    act(() => {
      event = dispatchKey(editor, { code: 'KeyF', key: 'f', ctrlKey: true });
    });
    expect(event?.defaultPrevented).toBe(false);
    editor.remove();
  });

  it('still fires the result search, and leaves other unbound chords untouched', async () => {
    const onSearch = vi.fn();
    await renderKb(<Harness onClose={vi.fn()} onSearch={onSearch} />);
    const tableEl = document.createElement('div');
    tableEl.setAttribute('data-kb-context', 'table');
    document.body.appendChild(tableEl);
    act(() => dispatchKey(tableEl, { code: 'KeyF', key: 'f', ctrlKey: true }));
    expect(onSearch).toHaveBeenCalledTimes(1);

    // The swallow is narrow: an unbound chord that is not a find shortcut keeps its default.
    let event: KeyboardEvent | undefined;
    act(() => {
      event = dispatchKey(document.body, { code: 'KeyJ', key: 'j', ctrlKey: true, altKey: true });
    });
    expect(event?.defaultPrevented).toBe(false);
    tableEl.remove();
  });
});

/**
 * The CUSTOMIZATION api: everything the hotkeys modal calls.
 *
 * The dispatcher tests above only need `overrides` to resolve to `{}`, so the write path is
 * covered here. It is the part a user can break their own app with: `assignChord` STEALS a chord
 * from whatever overlapping command holds it, which is the only thing stopping two commands from
 * answering one key, and it must not steal from a reserved command (`editable: false`) whose
 * binding the modal does not even offer to change.
 *
 * Every mutation also persists, and the local value is the source of truth, so a failed persist
 * must not roll the UI back, and a successful one must not need a refetch.
 */
describe('KeybindingProvider — customizing a binding', () => {
  let api: KeybindingContextValue | null = null;

  function Probe() {
    api = useKeybindings();
    return null;
  }

  /** The server's map before the test's writes; a case that seeds the read sets it too. */
  let stored: Record<string, string[] | null> = {};
  const changes = () =>
    (
      trpcClient.uiState.updateKeybindingOverrides.mutate as ReturnType<typeof vi.fn>
    ).mock.calls.map((c) => c[0] as { set: Record<string, string[] | null>; remove: string[] });
  /** The stored map after each write: each change applied as the sidecar applies it. */
  const persisted = () => {
    let map = { ...stored };
    return changes().map(({ set, remove }) => {
      for (const id of remove) delete map[id];
      map = { ...map, ...set };
      return map;
    });
  };

  const lastPersisted = () => persisted().at(-1);

  beforeEach(() => {
    api = null;
    stored = {};
    vi.clearAllMocks();
  });

  const mount = async () => {
    await renderKb(<Probe />);
    return api!;
  };

  it('reports the default chords, and no customization, out of the box', async () => {
    const kb = await mount();
    expect(kb.getKeys('tab.close')).toEqual(['mod+KeyW']);
    expect(kb.getKeys('query.execute')).toEqual(['mod+Enter', 'mod+KeyR']);
    expect(kb.isCustomized('tab.close')).toBe(false);
    expect(kb.isLoaded).toBe(true);
  });

  it('assigns a chord, reports it customized, and persists it', async () => {
    const kb = await mount();
    await act(async () => {
      kb.assignChord('tab.close', parseChord('mod+KeyJ'));
    });

    expect(api!.getKeys('tab.close')).toEqual(['mod+KeyJ']);
    expect(api!.isCustomized('tab.close')).toBe(true);
    expect(lastPersisted()).toMatchObject({ 'tab.close': ['mod+KeyJ'] });
  });

  it('replaces the whole chord list, rather than appending to it', async () => {
    // `query.execute` ships two chords; assigning one has to leave exactly one, or the modal
    // shows a binding the user did not choose.
    const kb = await mount();
    await act(async () => {
      kb.assignChord('query.execute', parseChord('mod+KeyG'));
    });
    expect(api!.getKeys('query.execute')).toEqual(['mod+KeyG']);
  });

  it('STEALS the chord from an overlapping command that already holds it', async () => {
    // Without this, two commands answer one key and which one wins is registration order.
    const kb = await mount();
    expect(kb.getKeys('tab.close')).toEqual(['mod+KeyW']);

    await act(async () => {
      kb.assignChord('tab.next', parseChord('mod+KeyW'));
    });

    expect(api!.getKeys('tab.next')).toEqual(['mod+KeyW']);
    // Its only chord is gone, so the command is explicitly unbound rather than back on default.
    expect(api!.getKeys('tab.close')).toEqual([]);
    expect(lastPersisted()).toMatchObject({ 'tab.close': null, 'tab.next': ['mod+KeyW'] });
  });

  it('takes only the stolen chord from a command that has others', async () => {
    const kb = await mount();
    await act(async () => {
      kb.assignChord('tab.close', parseChord('mod+KeyR'));
    });

    // `query.execute` had ['mod+Enter', 'mod+KeyR'] — it keeps the one that was not taken.
    expect(api!.getKeys('query.execute')).toEqual(['mod+Enter']);
    expect(api!.getKeys('tab.close')).toEqual(['mod+KeyR']);
  });

  it('never steals from a reserved command', async () => {
    // `app.closeDialog` is `editable: false`; the modal does not offer it, and taking Escape
    // away from it would leave no way to dismiss a dialog.
    const kb = await mount();
    await act(async () => {
      kb.assignChord('tab.close', parseChord('Escape'));
    });

    expect(api!.getKeys('app.closeDialog')).toEqual(['Escape']);
    expect(lastPersisted()).not.toHaveProperty('app.closeDialog');
  });

  it('reaches a scoped command when the one being bound is global', async () => {
    // `global` overlaps every context by definition (`whenOverlap`), so binding a global
    // command to a chord a table-scoped one holds still has to take it — otherwise the global
    // chord would be shadowed inside the table and nowhere else, which is unexplainable.
    const kb = await mount();
    await act(async () => {
      kb.assignChord('tab.next', parseChord('mod+KeyF'));
    });
    expect(api!.getKeys('result.search')).toEqual([]);
    expect(api!.getKeys('tab.next')).toEqual(['mod+KeyF']);
  });

  it('unbinds a command explicitly, which is not the same as resetting it', async () => {
    const kb = await mount();
    await act(async () => {
      kb.clearBinding('tab.close');
    });

    expect(api!.getKeys('tab.close')).toEqual([]);
    expect(api!.isCustomized('tab.close')).toBe(true);
    expect(lastPersisted()).toMatchObject({ 'tab.close': null });
  });

  it('resets one binding back to its defaults', async () => {
    const kb = await mount();
    await act(async () => {
      kb.assignChord('tab.close', parseChord('mod+KeyJ'));
    });
    await act(async () => {
      api!.resetBinding('tab.close');
    });

    expect(api!.getKeys('tab.close')).toEqual(['mod+KeyW']);
    expect(api!.isCustomized('tab.close')).toBe(false);
    expect(lastPersisted()).not.toHaveProperty('tab.close');
  });

  it('resets everything at once', async () => {
    const kb = await mount();
    await act(async () => {
      kb.assignChord('tab.close', parseChord('mod+KeyJ'));
      kb.assignChord('tab.next', parseChord('mod+KeyK'));
    });
    await act(async () => {
      api!.resetAll();
    });

    expect(api!.getKeys('tab.close')).toEqual(['mod+KeyW']);
    expect(api!.getKeys('tab.next')).toEqual(['ctrl+Tab']);
    expect(api!.isCustomized('tab.next')).toBe(false);
    expect(lastPersisted()).toEqual({});
  });

  it('keeps an override of a command this build does not know through a save', async () => {
    stored = { 'command.fromNewerBuild': ['mod+KeyQ'], 'tab.next': null };
    (
      trpcClient.uiState.getKeybindingOverrides.query as ReturnType<typeof vi.fn>
    ).mockResolvedValueOnce(stored);
    const kb = await mount();
    // It does nothing here: the known override applies, the unknown one is not a command.
    expect(api!.isCustomized('tab.next')).toBe(true);

    await act(async () => {
      kb.assignChord('tab.close', parseChord('mod+KeyJ'));
    });

    expect(lastPersisted()).toEqual({
      'command.fromNewerBuild': ['mod+KeyQ'],
      'tab.next': null,
      'tab.close': ['mod+KeyJ']
    });
  });

  it('keeps an unknown override through a reset of every binding', async () => {
    stored = { 'command.fromNewerBuild': ['mod+KeyQ'], 'tab.next': null };
    (
      trpcClient.uiState.getKeybindingOverrides.query as ReturnType<typeof vi.fn>
    ).mockResolvedValueOnce(stored);
    const kb = await mount();

    await act(async () => {
      kb.resetAll();
    });

    expect(lastPersisted()).toEqual({ 'command.fromNewerBuild': ['mod+KeyQ'] });
  });

  it('keeps the local value when the persist fails', async () => {
    // The optimistic value is the source of truth and nothing invalidates the read, so a
    // rejected write must not silently revert the binding the user just set.
    (
      trpcClient.uiState.updateKeybindingOverrides.mutate as ReturnType<typeof vi.fn>
    ).mockRejectedValue(new Error('disk full'));
    const toastError = vi.spyOn(toastService, 'error').mockImplementation(() => {});
    const kb = await mount();
    await act(async () => {
      kb.assignChord('tab.close', parseChord('mod+KeyJ'));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(api!.getKeys('tab.close')).toEqual(['mod+KeyJ']);
    // ...and the user hears of it, because a later push takes the binding back.
    expect(toastError).toHaveBeenCalledWith('Could not save the shortcut', { detail: 'disk full' });
    toastError.mockRestore();
  });

  it('does not take a pushed map while its own write is on the wire', async () => {
    const mutate = trpcClient.uiState.updateKeybindingOverrides.mutate as ReturnType<typeof vi.fn>;
    let land: () => void = () => {};
    mutate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          land = () => resolve({ 'tab.close': ['mod+KeyJ'], 'tab.next': ['alt+KeyY'] });
        })
    );
    const query = trpcClient.uiState.getKeybindingOverrides.query as ReturnType<typeof vi.fn>;
    const kb = await mount();
    await act(async () => {
      kb.assignChord('tab.close', parseChord('mod+KeyJ'));
    });
    // Another window's push lands while this window's write is still on the wire.
    query.mockResolvedValueOnce({ 'tab.next': ['alt+KeyY'] });
    await act(async () => {
      await bindFor(trpcClient, getKeybindingOverridesQuery).invalidate();
    });
    expect(api!.getKeys('tab.close')).toEqual(['mod+KeyJ']);

    // The write lands, and its own push brings the map with both changes.
    await act(async () => {
      land();
      await Promise.resolve();
    });
    query.mockResolvedValueOnce({ 'tab.close': ['mod+KeyJ'], 'tab.next': ['alt+KeyY'] });
    await act(async () => {
      await bindFor(trpcClient, getKeybindingOverridesQuery).invalidate();
    });
    expect(api!.getKeys('tab.close')).toEqual(['mod+KeyJ']);
    expect(api!.getKeys('tab.next')).toEqual(['alt+KeyY']);
  });

  /**
   * Two windows each held a copy of the map and each write replaced the whole map, so a reset in
   * one window and an assignment in the other wrote the reset binding back.
   */
  it('names only the commands a write changes, so a stale copy writes nothing back', async () => {
    stored = { 'tab.close': ['mod+KeyJ'] };
    (
      trpcClient.uiState.getKeybindingOverrides.query as ReturnType<typeof vi.fn>
    ).mockResolvedValueOnce(stored);
    const kb = await mount();
    await act(async () => {
      kb.assignChord('tab.next', parseChord('alt+KeyY'));
    });
    expect(changes()).toEqual([{ set: { 'tab.next': ['alt+KeyY'] }, remove: [] }]);

    await act(async () => {
      api!.resetBinding('result.search');
    });
    // A reset names the command even when this window holds no override of it.
    expect(changes().at(-1)).toEqual({ set: {}, remove: ['result.search'] });
  });

  it('takes the map another window wrote when the push makes the read run again', async () => {
    const kb = await mount();
    expect(kb.getKeys('tab.close')).toEqual(['mod+KeyW']);
    (
      trpcClient.uiState.getKeybindingOverrides.query as ReturnType<typeof vi.fn>
    ).mockResolvedValueOnce({ 'tab.close': ['mod+KeyJ'] });

    await act(async () => {
      await bindFor(trpcClient, getKeybindingOverridesQuery).invalidate();
    });

    expect(api!.getKeys('tab.close')).toEqual(['mod+KeyJ']);
  });

  it('ignores an assignment to a command that does not exist', async () => {
    const kb = await mount();
    await act(async () => {
      kb.assignChord('nope.nope' as never, parseChord('mod+KeyJ'));
    });
    expect(persisted()).toEqual([]);
  });
});

describe('KeybindingProvider — findConflicts', () => {
  let api: KeybindingContextValue | null = null;
  function Probe() {
    api = useKeybindings();
    return null;
  }

  beforeEach(() => {
    api = null;
    vi.clearAllMocks();
  });

  it('names the command already holding the chord', async () => {
    await renderKb(<Probe />);
    const conflicts = api!.findConflicts(parseChord('mod+KeyW'), 'tab.next');
    expect(conflicts.map((c) => c.id)).toEqual(['tab.close']);
  });

  it('never reports the command being edited against itself', async () => {
    await renderKb(<Probe />);
    expect(api!.findConflicts(parseChord('mod+KeyW'), 'tab.close')).toEqual([]);
  });

  it('reports nothing for a chord nobody holds', async () => {
    await renderKb(<Probe />);
    expect(api!.findConflicts(parseChord('mod+shift+KeyQ'), 'tab.close')).toEqual([]);
  });

  it('reads the CURRENT bindings, not the defaults', async () => {
    // The modal calls this while the user is mid-edit, so a conflict against a chord that was
    // already moved would be a phantom.
    await renderKb(<Probe />);
    await act(async () => {
      api!.assignChord('tab.close', parseChord('mod+KeyJ'));
    });

    expect(api!.findConflicts(parseChord('mod+KeyW'), 'tab.next')).toEqual([]);
    expect(api!.findConflicts(parseChord('mod+KeyJ'), 'tab.next').map((c) => c.id)).toEqual([
      'tab.close'
    ]);
  });
});

describe('KeybindingProvider — app-state contexts', () => {
  let api: KeybindingContextValue | null = null;
  const fired: string[] = [];

  function Probe() {
    api = useKeybindings();
    useCommand('result.search', () => {
      fired.push('search');
    });
    return null;
  }

  beforeEach(() => {
    api = null;
    fired.length = 0;
    vi.clearAllMocks();
  });

  it('activates a scoped command without any DOM focus, and deactivates again', async () => {
    // `setContextActive` is how a full-screen result view claims `table` scope: the focused
    // element is not inside a `data-kb-context` container, so DOM detection cannot see it.
    await renderKb(<Probe />);

    dispatchKey(document.body, { code: 'KeyF', ctrlKey: true });
    expect(fired).toEqual([]);

    await act(async () => {
      api!.setContextActive('table', true);
    });
    dispatchKey(document.body, { code: 'KeyF', ctrlKey: true });
    expect(fired).toEqual(['search']);

    await act(async () => {
      api!.setContextActive('table', false);
    });
    dispatchKey(document.body, { code: 'KeyF', ctrlKey: true });
    expect(fired).toEqual(['search']);
  });

  it('is idempotent — activating twice then deactivating once still deactivates', async () => {
    await renderKb(<Probe />);
    await act(async () => {
      api!.setContextActive('table', true);
      api!.setContextActive('table', true);
    });
    await act(async () => {
      api!.setContextActive('table', false);
    });

    dispatchKey(document.body, { code: 'KeyF', ctrlKey: true });
    expect(fired).toEqual([]);
  });
});

/**
 * Cmd+S in the theme editor. `editor.format` is global and bound to the same key, and it runs
 * first, so with a query tab active the theme editor's own save listener would never see the key
 * and the query behind the panel would be formatted. `editor.format` steps aside in the
 * `themeEditor` context: the focus inside `data-kb-context="themeEditor"`, or nowhere while a
 * container that also carries `data-kb-idle` is open.
 */
describe('KeybindingProvider — the themeEditor context', () => {
  function FormatHarness({ onFormat }: { onFormat: () => void }) {
    useCommand('editor.format', onFormat);
    return null;
  }

  /** The theme editor's `<section>`, with one button inside it. */
  function mountPanel({ idle }: { idle: boolean }) {
    const panel = document.createElement('section');
    panel.setAttribute('data-kb-context', 'themeEditor');
    if (idle) panel.setAttribute('data-kb-idle', '');
    const button = document.createElement('button');
    panel.appendChild(button);
    document.body.appendChild(panel);
    return { panel, button };
  }

  const pressSave = (target: EventTarget) =>
    dispatchKey(target, { code: 'KeyS', key: 's', ctrlKey: true });

  let saved: () => void;
  const saveListener = (e: KeyboardEvent) => {
    if (e.ctrlKey && e.key === 's') saved();
  };

  beforeEach(() => {
    saved = vi.fn();
    // The theme editor's own save: a bubble-phase `window` listener, as in its bridge.
    window.addEventListener('keydown', saveListener);
  });

  afterEach(() => {
    window.removeEventListener('keydown', saveListener);
    for (const el of document.querySelectorAll('[data-kb-context="themeEditor"]')) el.remove();
  });

  it('formats the query when the theme editor is not open', async () => {
    const onFormat = vi.fn();
    await renderKb(<FormatHarness onFormat={onFormat} />);

    act(() => pressSave(document.body));

    expect(onFormat).toHaveBeenCalledOnce();
    expect(saved).not.toHaveBeenCalled();
  });

  it('leaves the key to the theme editor while the focus is inside it', async () => {
    const onFormat = vi.fn();
    await renderKb(<FormatHarness onFormat={onFormat} />);
    const { button } = mountPanel({ idle: true });

    let event!: KeyboardEvent;
    act(() => {
      event = pressSave(button);
    });

    expect(onFormat).not.toHaveBeenCalled();
    expect(saved).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(false);
  });

  it('leaves the key to a theme editor popup that renders outside the panel', async () => {
    const onFormat = vi.fn();
    await renderKb(<FormatHarness onFormat={onFormat} />);
    mountPanel({ idle: true });
    // The colour picker: a portal into `document.body`, outside the panel, carrying the attribute.
    const popup = document.createElement('div');
    popup.setAttribute('data-kb-context', 'themeEditor');
    const swatch = document.createElement('div');
    swatch.tabIndex = 0;
    popup.appendChild(swatch);
    document.body.appendChild(popup);

    act(() => pressSave(swatch));

    expect(onFormat).not.toHaveBeenCalled();
    expect(saved).toHaveBeenCalledOnce();
  });

  it('leaves the key to the open theme editor while nothing has the focus', async () => {
    const onFormat = vi.fn();
    await renderKb(<FormatHarness onFormat={onFormat} />);
    mountPanel({ idle: true });

    act(() => pressSave(document.body));

    expect(onFormat).not.toHaveBeenCalled();
    expect(saved).toHaveBeenCalledOnce();
  });

  it('gives nothing-focused keys to a container only when it opts in with data-kb-idle', async () => {
    const onFormat = vi.fn();
    await renderKb(<FormatHarness onFormat={onFormat} />);
    mountPanel({ idle: false });

    act(() => pressSave(document.body));

    expect(onFormat).toHaveBeenCalledOnce();
  });

  it('still formats from the code editor while the theme editor is open', async () => {
    const onFormat = vi.fn();
    await renderKb(<FormatHarness onFormat={onFormat} />);
    mountPanel({ idle: true });
    const editor = document.createElement('div');
    editor.className = 'monaco-editor';
    const textarea = document.createElement('textarea');
    editor.appendChild(textarea);
    document.body.appendChild(editor);

    act(() => pressSave(textarea));

    expect(onFormat).toHaveBeenCalledOnce();
    expect(saved).not.toHaveBeenCalled();
    editor.remove();
  });
});
