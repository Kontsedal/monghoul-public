/**
 * The hotkeys modal controller: the search over *formatted* chords, the recording state machine,
 * and the reactivity that the mixed `KeybindingsService` exists to provide.
 *
 * The command catalog is the real one (static data, nothing to fake), so the assertions look for
 * known commands rather than inventing a fixture.
 */
import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { hotkeysModalController } from '@renderer/features/modals/system/hotkeysModal/hotkeysModal.controller';
import type { HotkeyGroup } from '@renderer/features/modals/system/hotkeysModal/hotkeysModal.types';
import type { Chord, Command, CommandId, KeybindingOverrides } from '@renderer/keybindings/types';
import { describe, expect, it, vi } from 'vitest';

function makeDeps(opts?: { isMac?: boolean; conflicts?: Command[]; confirmAnswer?: boolean }) {
  /** Through a signal, as the real service reads it, so rebinds are reactive. */
  const overrides = signal<KeybindingOverrides>({});
  /** Restoring the defaults asks first, so the answer is part of the harness. */
  const confirm = { ask: vi.fn(async () => opts?.confirmAnswer ?? true) };
  const keybindings = {
    overrides: () => overrides.value,
    assignChord: vi.fn((_id: CommandId, _chord: Chord) => {}),
    resetBinding: vi.fn((_id: CommandId) => {}),
    resetAll: vi.fn(() => {}),
    findConflicts: vi.fn((_chord: Chord, _excludeId: CommandId) => {
      // Reads the signal first, exactly as the service does.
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
    confirm,
    keybindings,
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog: {} as never,
    formatter: {} as never,
    platform: { isMac: () => opts?.isMac ?? true },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, keybindings, overrides, confirm };
}

const make = (deps: Record<string, unknown>) =>
  createTestController(hotkeysModalController, { deps: deps as never, props: undefined as never });

/** `Chord` is the parsed shape, not the canonical string the overrides store. */
const chord = (over: Partial<Chord> = {}): Chord => ({
  meta: false,
  ctrl: true,
  shift: false,
  alt: true,
  key: 'Digit9',
  ...over
});

const allRows = (groups: HotkeyGroup[]) => groups.flatMap((group) => group.rows);
const rowFor = (groups: HotkeyGroup[], id: string) =>
  allRows(groups).find((row) => row.command.id === id);

describe('hotkeysModalController — the command list', () => {
  it('groups every command by category with nothing filtered out', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.groups.value.length).toBeGreaterThan(1);
    expect(allRows(c.api.groups.value).length).toBeGreaterThan(10);
    c.dispose();
  });

  it('marks a command as customized once an override exists, reactively', () => {
    const { deps, overrides } = makeDeps();
    const c = make(deps);
    const id = allRows(c.api.groups.value).find((row) => row.editable)!.command.id;
    expect(rowFor(c.api.groups.value, id)?.customized).toBe(false);

    overrides.set({ [id]: ['ctrl+alt+9'] });

    // No re-render and no refetch: just a signal read inside the `computed`.
    expect(rowFor(c.api.groups.value, id)?.customized).toBe(true);
    expect(rowFor(c.api.groups.value, id)?.keys).toEqual(['ctrl+alt+9']);
    c.dispose();
  });

  it('searches titles, descriptions and the formatted keys', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    const sample = allRows(c.api.groups.value)[0]!.command;

    c.api.search.set(sample.title);
    expect(rowFor(c.api.groups.value, sample.id)).toBeDefined();

    c.api.search.set('zzzz-no-such-command');
    expect(c.api.groups.value).toEqual([]);

    c.api.search.set('   ');
    expect(allRows(c.api.groups.value).length).toBeGreaterThan(10);
    c.dispose();
  });

  it('drops categories whose every row is filtered out', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    const before = c.api.groups.value.length;

    c.api.search.set(allRows(c.api.groups.value)[0]!.command.title);

    expect(c.api.groups.value.length).toBeLessThan(before);
    for (const group of c.api.groups.value) expect(group.rows.length).toBeGreaterThan(0);
    c.dispose();
  });

  it('matches a chord by how the platform renders it, not by how it is stored', () => {
    // `mod+shift+k` shows as ⇧⌘K on a Mac and Ctrl+Shift+K elsewhere, and the search matches the
    // *rendered* string. That is why `isMac` is a dep and not a `navigator` read. Neither query
    // would find the other's rendering.
    const onMac = makeDeps({ isMac: true });
    const mac = make(onMac.deps);
    onMac.overrides.set({ 'sidebar.toggle': ['mod+shift+k'] });

    mac.api.search.set('⇧⌘K');
    expect(rowFor(mac.api.groups.value, 'sidebar.toggle')).toBeDefined();
    mac.api.search.set('ctrl+shift+k');
    expect(rowFor(mac.api.groups.value, 'sidebar.toggle')).toBeUndefined();

    const onWindows = makeDeps({ isMac: false });
    const win = make(onWindows.deps);
    onWindows.overrides.set({ 'sidebar.toggle': ['ctrl+shift+k'] });

    win.api.search.set('ctrl+shift+k');
    expect(rowFor(win.api.groups.value, 'sidebar.toggle')).toBeDefined();

    mac.dispose();
    win.dispose();
  });
});

describe('hotkeysModalController — recording a new binding', () => {
  it('records, captures, and commits the chord for that command', () => {
    const { deps, keybindings } = makeDeps();
    const c = make(deps);

    c.api.startRecording('app.toggleCommandPalette');
    expect(c.api.recordingId.value).toBe('app.toggleCommandPalette');
    expect(c.api.pendingChord.value).toBe(null);

    c.api.capturePending(chord());
    expect(c.api.pendingChord.value).toEqual(chord());

    c.api.commit();

    expect(keybindings.assignChord).toHaveBeenCalledWith('app.toggleCommandPalette', chord());
    expect(c.api.recordingId.value).toBe(null);
    expect(c.api.pendingChord.value).toBe(null);
    c.dispose();
  });

  it('commits nothing when no chord was captured', () => {
    const { deps, keybindings } = makeDeps();
    const c = make(deps);
    c.api.startRecording('app.toggleCommandPalette');

    c.api.commit();

    expect(keybindings.assignChord).not.toHaveBeenCalled();
    expect(c.api.recordingId.value).toBe(null);
    c.dispose();
  });

  it('starting on another command drops the chord captured for the first', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.startRecording('app.toggleCommandPalette');
    c.api.capturePending(chord());

    c.api.startRecording('sidebar.toggle');

    expect(c.api.recordingId.value).toBe('sidebar.toggle');
    expect(c.api.pendingChord.value).toBe(null);
    c.dispose();
  });

  it('cancelling clears both halves of the recording state', () => {
    const { deps, keybindings } = makeDeps();
    const c = make(deps);
    c.api.startRecording('app.toggleCommandPalette');
    c.api.capturePending(chord());

    c.api.cancelRecording();

    expect(c.api.recordingId.value).toBe(null);
    expect(c.api.pendingChord.value).toBe(null);
    expect(keybindings.assignChord).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('hotkeysModalController — conflicts', () => {
  it('asks only once a command and a chord are both in hand', () => {
    const clash = [{ id: 'query.run', title: 'Run query' }] as unknown as Command[];
    const { deps, keybindings } = makeDeps({ conflicts: clash });
    const c = make(deps);
    expect(c.api.conflicts.value).toEqual([]);
    expect(keybindings.findConflicts).not.toHaveBeenCalled();

    c.api.startRecording('app.toggleCommandPalette');
    expect(c.api.conflicts.value).toEqual([]);

    c.api.capturePending(chord({ ctrl: false, meta: true, alt: false, key: 'Enter' }));

    expect(c.api.conflicts.value).toEqual(clash);
    expect(keybindings.findConflicts).toHaveBeenCalledWith(
      chord({ ctrl: false, meta: true, alt: false, key: 'Enter' }),
      'app.toggleCommandPalette'
    );
    c.dispose();
  });

  it('clears when the recording is cancelled', () => {
    const clash = [{ id: 'query.run', title: 'Run query' }] as unknown as Command[];
    const { deps } = makeDeps({ conflicts: clash });
    const c = make(deps);
    c.api.startRecording('app.toggleCommandPalette');
    c.api.capturePending(chord({ ctrl: false, meta: true, alt: false, key: 'Enter' }));
    expect(c.api.conflicts.value).toEqual(clash);

    c.api.cancelRecording();

    expect(c.api.conflicts.value).toEqual([]);
    c.dispose();
  });

  /**
   * `assignChord` never takes a chord away from a non-editable command, so recording onto one of
   * `tab.goToNumber`'s nine reserved chords (Cmd/Ctrl+1-9) must be refused: the reserved command
   * wins in dispatch, so a stored override could never fire.
   */
  describe('a chord that is reserved', () => {
    const reserved = [
      { id: 'tab.goToNumber', title: 'Go to tab 1-9', editable: false }
    ] as unknown as Command[];

    it('is named as the conflict saving cannot resolve', () => {
      const { deps } = makeDeps({ conflicts: reserved });
      const c = make(deps);
      c.api.startRecording('app.toggleCommandPalette');
      c.api.capturePending(chord({ ctrl: false, meta: true, alt: false, key: 'Digit1' }));

      expect(c.api.reservedConflict.value).toBe(reserved[0]!);
      c.dispose();
    });

    it('is refused by commit, which leaves the recorder open for another try', () => {
      const { deps, keybindings } = makeDeps({ conflicts: reserved });
      const c = make(deps);
      c.api.startRecording('app.toggleCommandPalette');
      c.api.capturePending(chord({ ctrl: false, meta: true, alt: false, key: 'Digit1' }));

      c.api.commit();

      expect(keybindings.assignChord).not.toHaveBeenCalled();
      expect(c.api.recordingId.value).toBe('app.toggleCommandPalette');
      c.dispose();
    });

    it('does not block a chord an EDITABLE command holds', () => {
      const clash = [{ id: 'query.run', title: 'Run query' }] as unknown as Command[];
      const { deps, keybindings } = makeDeps({ conflicts: clash });
      const c = make(deps);
      c.api.startRecording('app.toggleCommandPalette');
      c.api.capturePending(chord({ ctrl: false, meta: true, alt: false, key: 'Enter' }));

      expect(c.api.reservedConflict.value).toBeUndefined();
      c.api.commit();

      expect(keybindings.assignChord).toHaveBeenCalledTimes(1);
      expect(c.api.recordingId.value).toBeNull();
      c.dispose();
    });
  });
});

describe('hotkeysModalController — resetting', () => {
  it('resets one binding, and stops recording it if that is what was open', () => {
    const { deps, keybindings } = makeDeps();
    const c = make(deps);
    c.api.startRecording('app.toggleCommandPalette');
    c.api.capturePending(chord());

    c.api.resetBinding('app.toggleCommandPalette');

    expect(keybindings.resetBinding).toHaveBeenCalledWith('app.toggleCommandPalette');
    expect(c.api.recordingId.value).toBe(null);
    expect(c.api.pendingChord.value).toBe(null);
    c.dispose();
  });

  it('resetting a different binding leaves the recording alone', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.startRecording('app.toggleCommandPalette');
    c.api.capturePending(chord());

    c.api.resetBinding('sidebar.toggle');

    expect(c.api.recordingId.value).toBe('app.toggleCommandPalette');
    expect(c.api.pendingChord.value).toEqual(chord());
    c.dispose();
  });

  // Awaited: restoring the defaults asks for confirmation first, so the reset happens a microtask
  // later than the call. `fakeDeps` answers yes by default.
  it('reset-all also closes any open recording', async () => {
    const { deps, keybindings, overrides } = makeDeps();
    const c = make(deps);
    // Something has to BE customized, or the guard returns before it asks.
    overrides.set({ 'sidebar.toggle': ['ctrl+alt+9'] });
    c.api.startRecording('app.toggleCommandPalette');

    await c.api.resetAll();

    expect(keybindings.resetAll).toHaveBeenCalled();
    expect(c.api.recordingId.value).toBe(null);
    c.dispose();
  });

  it('asks before it throws away every custom binding, and stops when the answer is no', async () => {
    const { deps, keybindings, overrides, confirm } = makeDeps({ confirmAnswer: false });
    const c = make(deps);
    overrides.set({ 'sidebar.toggle': ['ctrl+alt+9'] });

    await c.api.resetAll();

    expect(confirm.ask).toHaveBeenCalledTimes(1);
    expect(keybindings.resetAll).not.toHaveBeenCalled();
    c.dispose();
  });

  // Nothing customized means nothing to restore, so the question itself would be noise.
  it('does not even ask when there is nothing to restore', async () => {
    const { deps, keybindings, confirm } = makeDeps();
    const c = make(deps);

    expect(c.api.customizedCount.value).toBe(0);
    await c.api.resetAll();

    expect(confirm.ask).not.toHaveBeenCalled();
    expect(keybindings.resetAll).not.toHaveBeenCalled();
    c.dispose();
  });

  it('counts the customized commands, reactively, for the footer to disable on', () => {
    const { deps, overrides } = makeDeps();
    const c = make(deps);

    overrides.set({ 'sidebar.toggle': ['ctrl+alt+9'] });
    expect(c.api.customizedCount.value).toBe(1);

    overrides.set({ 'sidebar.toggle': ['ctrl+alt+9'], 'app.toggleCommandPalette': ['ctrl+alt+8'] });
    expect(c.api.customizedCount.value).toBe(2);
    c.dispose();
  });
});
