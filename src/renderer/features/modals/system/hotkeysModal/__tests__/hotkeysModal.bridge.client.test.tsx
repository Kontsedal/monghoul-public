/**
 * A bridge test for `hotkeysModal`: the layer between the controller's signals and the
 * plain-value controller the view renders.
 *
 * The smallest bridge in the app: no react-query read, no local state of its own, one `useField`
 * and four `use(...)`. What is worth pinning is that the search field round-trips through
 * `api.search.set` (the setter comes off `api`, not off the `useField` result) and that the
 * recording state machine reaches the view. `groups` is a computed over formatted chords, so a
 * dropped subscription there shows up as a shortcut list that never filters.
 *
 * ## What these tests can and cannot catch
 *
 * Unlike the sibling bridge tests, this one cannot pin its subscription wiring. Unsubscribing any
 * single signal (`api.recordingId.value` for `use(api.recordingId)`, the same for
 * `pendingChord`, a plain read for the `search` field) leaves every test green. The reason is
 * structural: `groups` is a computed over `search`, and `conflicts` is a computed over
 * `recordingId` + `pendingChord`. Those two subscriptions transitively cover the other four, so
 * any signal moving re-renders the hook and the stale read is refreshed before the assertion
 * sees it. Dropping a name from the memo's dependency list is masked the same way, since the
 * covering computed changes identity in the same tick.
 *
 * So the wiring this file pins is which controller member each view-facing key is bound to, and
 * the behaviour behind it.
 */
import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { useHotkeysModalBridge } from '@renderer/features/modals/system/hotkeysModal/hotkeysModal.bridge';
import { hotkeysModalController } from '@renderer/features/modals/system/hotkeysModal/hotkeysModal.controller';
import type { Chord, Command, CommandId, KeybindingOverrides } from '@renderer/keybindings/types';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const chord = (over: Partial<Chord> = {}): Chord => ({
  meta: false,
  ctrl: true,
  shift: false,
  alt: true,
  key: 'Digit9',
  ...over
});

/** Returned verbatim by the fake `findConflicts`; the title matches the real catalog entry. */
const aConflict: Command = {
  id: 'tab.close' as CommandId,
  title: 'Close tab',
  description: 'Close the active tab',
  category: 'Tabs & Panels',
  defaultKeys: []
};

function makeDeps(opts?: { isMac?: boolean; conflicts?: Command[] }) {
  /** Through a signal, as the real service reads it, so rebinds stay reactive. */
  const overrides = signal<KeybindingOverrides>({});
  const keybindings = {
    overrides: () => overrides.value,
    assignChord: vi.fn((_id: CommandId, _chord: Chord) => {}),
    resetBinding: vi.fn((_id: CommandId) => {}),
    resetAll: vi.fn(() => {}),
    findConflicts: vi.fn((_chord: Chord, _excludeId: CommandId) => {
      void overrides.value;
      return opts?.conflicts ?? [];
    })
  };

  const deps = {
    trpc: {} as never,
    queryClient: {} as never,
    events: {} as never,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    keybindings,
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog: {} as never,
    formatter: {} as never,
    platform: { isMac: () => opts?.isMac ?? true },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, keybindings, overrides };
}

const mountBridge = (opts?: { isMac?: boolean; conflicts?: Command[] }) => {
  const { deps, keybindings, overrides } = makeDeps(opts);
  const ctrl = createTestController(hotkeysModalController, {
    deps: deps as never,
    props: undefined as never
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useHotkeysModalBridge(ctrl.api));
  return { ...view, ctrl, keybindings, overrides };
};

const allRows = (groups: ReturnType<typeof mountBridge>['result']['current']['groups']) =>
  groups.flatMap((group) => group.rows);

/**
 * Every controller this file builds, disposed after each case. `createTestController` starts the
 * controller's reads at construction, so an undisposed one keeps its subscriptions and refetches
 * on any invalidate a later case triggers, which leaks its fixture into that case's failures.
 */
const built: Array<{ dispose: () => void }> = [];

afterEach(() => {
  // Inside `act`: this runs while the hook is still mounted (a file-local `afterEach` runs before
  // the global RTL cleanup), and disposing tears down subscriptions, which re-renders it.
  act(() => {
    for (const controller of built.splice(0)) controller.dispose();
  });
});

describe('useHotkeysModalBridge', () => {
  it('hands the view the grouped command catalog', () => {
    const { result } = mountBridge();

    expect(result.current.groups.length).toBeGreaterThan(1);
    expect(allRows(result.current.groups).length).toBeGreaterThan(10);
    expect(result.current.search).toBe('');
  });

  it('reports the platform, which decides how chords are formatted', () => {
    expect(mountBridge({ isMac: true }).result.current.isMac).toBe(true);
    expect(mountBridge({ isMac: false }).result.current.isMac).toBe(false);
  });

  it('round-trips the search field', async () => {
    const { result } = mountBridge();

    await act(async () => result.current.onSearchChange('close'));

    // A stale memo here leaves the input showing the previous string.
    expect(result.current.search).toBe('close');
  });

  it('filters the list as the search field moves', async () => {
    const { result } = mountBridge();
    const before = allRows(result.current.groups).length;

    await act(async () => result.current.onSearchChange('close tab'));

    const after = allRows(result.current.groups);
    expect(after.length).toBeLessThan(before);
    expect(after.some((row) => row.command.title === 'Close tab')).toBe(true);
  });

  it('reports no match rather than an empty group for a query nothing satisfies', async () => {
    const { result } = mountBridge();

    await act(async () => result.current.onSearchChange('zzzznotacommand'));

    expect(result.current.groups).toEqual([]);
  });

  describe('the recording state machine', () => {
    it('starts recording a command', async () => {
      const { result } = mountBridge();

      await act(async () => result.current.startRecording('tab.close' as CommandId));

      expect(result.current.recordingId).toBe('tab.close');
      expect(result.current.pendingChord).toBeNull();
    });

    it('surfaces the captured chord', async () => {
      const { result } = mountBridge();
      await act(async () => result.current.startRecording('tab.close' as CommandId));

      await act(async () => result.current.capturePending(chord()));

      expect(result.current.pendingChord).toMatchObject({ key: 'Digit9', ctrl: true });
    });

    it('surfaces the conflicting command once a chord is captured', async () => {
      const { result } = mountBridge({ conflicts: [aConflict] });
      await act(async () => result.current.startRecording('sidebar.toggle' as CommandId));

      expect(result.current.conflicts).toEqual([]);
      await act(async () => result.current.capturePending(chord()));

      expect(result.current.conflicts).toHaveLength(1);
      expect(result.current.conflicts[0]?.title).toBe('Close tab');
    });

    it('commits the pending chord and leaves recording', async () => {
      const { result, keybindings } = mountBridge();
      await act(async () => result.current.startRecording('tab.close' as CommandId));
      await act(async () => result.current.capturePending(chord()));

      await act(async () => result.current.commit());

      expect(keybindings.assignChord).toHaveBeenCalledWith(
        'tab.close',
        expect.objectContaining({ key: 'Digit9' })
      );
      expect(result.current.recordingId).toBeNull();
      expect(result.current.pendingChord).toBeNull();
    });

    it('cancels without assigning anything', async () => {
      const { result, keybindings } = mountBridge();
      await act(async () => result.current.startRecording('tab.close' as CommandId));
      await act(async () => result.current.capturePending(chord()));

      await act(async () => result.current.cancelRecording());

      expect(keybindings.assignChord).not.toHaveBeenCalled();
      expect(result.current.recordingId).toBeNull();
    });

    it('resetting the command being recorded also leaves recording', async () => {
      const { result, keybindings } = mountBridge();
      await act(async () => result.current.startRecording('tab.close' as CommandId));

      await act(async () => result.current.resetBinding('tab.close' as CommandId));

      expect(keybindings.resetBinding).toHaveBeenCalledWith('tab.close');
      expect(result.current.recordingId).toBeNull();
    });

    it('resets every binding at once', async () => {
      const { result, keybindings, overrides } = mountBridge();
      // Restoring the defaults asks first, and asks nothing when nothing is customized.
      await act(async () => overrides.set({ 'sidebar.toggle': ['ctrl+alt+9'] }));

      await act(async () => result.current.resetAll());

      expect(keybindings.resetAll).toHaveBeenCalled();
    });
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = mountBridge();
    const first = result.current;

    await act(async () => result.current.onSearchChange('tab'));

    expect(result.current).not.toBe(first);
  });

  it('keeps the same object across a render that changed nothing', () => {
    const { result, rerender } = mountBridge();
    const first = result.current;

    rerender();
    // Every setter comes off `api`, which is stable for the controller's lifetime.
    expect(result.current).toBe(first);
  });
});
