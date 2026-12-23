/**
 * The keyboard-shortcuts editor's controller. `KeybindingsService` (`platform/services/index.ts`) is a
 * mixed service: the overrides are a live value the bridge pushes, plus four writes. Reading
 * `deps.keybindings.overrides()` inside a `computed` re-derives the rows after a rebind;
 * `findConflicts` touches the overrides signal for the same reason (see the interface).
 *
 * `deps.platform.isMac()` matters: chords are formatted per platform and the search matches the
 * formatted string. The command catalog is a direct import, because it is static data.
 */
import { computed, createField, defineController, signal } from '@kontsedal/olas-core';
import { formatChord } from '@renderer/keybindings/chord';
import { COMMANDS_BY_CATEGORY, isCustomized, resolveKeys } from '@renderer/keybindings/commands';
import type { Chord, Command, CommandId } from '@renderer/keybindings/types';
import type { HotkeyGroup } from './hotkeysModal.types';

export const hotkeysModalController = defineController((ctx) => {
  const search = createField<string>(ctx, '');
  const recordingId = signal<CommandId | null>(null);
  const pendingChord = signal<Chord | null>(null);

  const isMac = ctx.deps.platform.isMac();

  const groups = computed<HotkeyGroup[]>(() => {
    const query = search.value.trim().toLowerCase();
    // Reactive: rebinding a key re-derives every row.
    const overrides = ctx.deps.keybindings.overrides();

    return COMMANDS_BY_CATEGORY.map(({ category, commands }) => ({
      category,
      rows: commands
        .filter((command) => {
          if (!query) return true;
          const keys = resolveKeys(overrides, command.id)
            .map((chord) => formatChord(chord, isMac))
            .join(' ')
            .toLowerCase();
          return (
            command.title.toLowerCase().includes(query) ||
            command.description.toLowerCase().includes(query) ||
            keys.includes(query)
          );
        })
        .map((command) => ({
          command,
          keys: resolveKeys(overrides, command.id),
          customized: isCustomized(overrides, command.id),
          editable: command.editable !== false
        }))
    })).filter((group) => group.rows.length > 0);
  });

  /**
   * How many commands the user has changed. Read off `overrides()` like `groups`, so it tracks the
   * same signal and updates the moment a binding is set or reset. The footer disables its button
   * at zero, because "restore defaults" with nothing to restore is an action that does nothing.
   */
  const customizedCount = computed<number>(() => {
    const overrides = ctx.deps.keybindings.overrides();
    return COMMANDS_BY_CATEGORY.reduce(
      (total, { commands }) =>
        total + commands.filter((command) => isCustomized(overrides, command.id)).length,
      0
    );
  });

  const conflicts = computed<Command[]>(() => {
    const id = recordingId.value;
    const chord = pendingChord.value;
    if (!id || !chord) return [];
    return ctx.deps.keybindings.findConflicts(chord, id);
  });

  /**
   * The conflict saving cannot resolve. `assignChord` never takes a chord from a non-editable
   * command, so saving one of `tab.goToNumber`'s reserved chords (Cmd/Ctrl+1–9) would store a
   * binding that never fires. The note says so and Save is disabled.
   */
  const reservedConflict = computed<Command | undefined>(() =>
    conflicts.value.find((command) => command.editable === false)
  );

  function cancelRecording(): void {
    recordingId.set(null);
    pendingChord.set(null);
  }

  return {
    groups,
    search,
    recordingId,
    pendingChord,
    conflicts,
    reservedConflict,
    customizedCount,
    isMac,

    startRecording(id: CommandId) {
      recordingId.set(id);
      pendingChord.set(null);
    },
    capturePending: (chord: Chord) => pendingChord.set(chord),
    // Drop the captured chord and listen again. Clearing it re-arms the recorder, which is what
    // re-attaches the capture listener and takes the keyboard back.
    rearm: () => pendingChord.set(null),
    commit() {
      const id = recordingId.value;
      const chord = pendingChord.value;
      if (!id || !chord) return cancelRecording();
      // A reserved chord would be stored and then shadowed — see `reservedConflict`. The
      // recorder stays open, so the next key press is a correction rather than a restart.
      if (reservedConflict.value) return;
      ctx.deps.keybindings.assignChord(id, chord);
      cancelRecording();
    },
    cancelRecording,
    resetBinding(id: CommandId) {
      ctx.deps.keybindings.resetBinding(id);
      if (recordingId.value === id) cancelRecording();
    },
    /**
     * Restore every default, after a confirm: it throws away deliberate work. `ask` resolves false
     * when its bridge is not mounted. The message states the count, and that search does not narrow
     * the reset.
     */
    async resetAll() {
      const count = customizedCount.value;
      if (count === 0) return;
      const confirmed = await ctx.deps.confirm.ask({
        title: 'Restore Default Shortcuts',
        message:
          count === 1
            ? 'This will restore the one shortcut you changed to its default.'
            : `This will restore all ${count} shortcuts you changed to their defaults.`,
        details: 'Every command is restored, including any hidden by the current search.',
        confirmLabel: 'Restore defaults',
        variant: 'danger'
      });
      if (!confirmed) return;
      ctx.deps.keybindings.resetAll();
      cancelRecording();
    }
  };
});
