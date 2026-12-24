import type { Chord, Command, CommandCategory, CommandId } from '@renderer/keybindings/types';

export interface HotkeyRow {
  command: Command;
  /** Effective chord strings (override, or defaults). Empty when unbound. */
  keys: string[];
  /** Whether the user has customized this binding. */
  customized: boolean;
  /** Whether the binding can be edited in the modal. */
  editable: boolean;
}

export interface HotkeyGroup {
  category: CommandCategory;
  rows: HotkeyRow[];
}

export interface HotkeysModalController {
  groups: HotkeyGroup[];
  search: string;
  onSearchChange: (value: string) => void;
  /** Command currently being re-bound, or null. */
  recordingId: CommandId | null;
  /** Chord captured during recording (not yet committed). */
  pendingChord: Chord | null;
  /** Commands that would clash with `pendingChord` in an overlapping context. */
  conflicts: Command[];
  /**
   * The conflict saving cannot resolve: a non-editable command already holds this chord.
   * `assignChord` never takes a chord off one, so the new binding would be stored and then
   * shadowed in dispatch — the recorder refuses instead.
   */
  reservedConflict: Command | undefined;
  /** How many commands the user has changed. Zero disables "Restore defaults". */
  customizedCount: number;
  isMac: boolean;
  startRecording: (id: CommandId) => void;
  capturePending: (chord: Chord) => void;
  /** Discard the captured chord and listen for another one. */
  rearm: () => void;
  commit: () => void;
  cancelRecording: () => void;
  resetBinding: (id: CommandId) => void;
  resetAll: () => Promise<void>;
}
