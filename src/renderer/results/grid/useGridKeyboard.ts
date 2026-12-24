/**
 * A result grid's keyboard, for every engine: arrows, Tab, Home and End
 * (with Ctrl or Cmd, the first and last row) move the focused cell, and Tab leaves the grid past its
 * first or last cell or with no focused cell; a control in the grid keeps its own keys. Shift with
 * Up or Down adds the row to the selection, Escape clears the focus and the selection, and the
 * rebindable result commands run through the engine's `runResultCommand`. Enter, Space and F2 go to
 * the engine's
 * `onActivate` (MongoDB expands or edits; SQL edits), and a typed character to its optional
 * `onTypeChar` (the SQL grid edits the cell). The MongoDB table's `useTableKeyboard` gives its own
 * commands and activation.
 *
 * The shortcuts are matched against the keymap but handled HERE, because the dispatcher allows
 * one handler per command id and split view puts two tables on screen at once: the focused one
 * has to be the one that acts. The current tab's table also registers them for the palette
 * (`resultCommands.tsx`); that handler declines a key press.
 */
import { chordsEqual, eventToChord, parseChord } from '@renderer/keybindings/chord';
import type { CommandId } from '@renderer/keybindings/types';
import { useKeybindings } from '@renderer/keybindings/useKeybindings';
import type { FocusedCell } from '@renderer/results/views/tableView/tableView.types';
import type React from 'react';
import { useCallback } from 'react';
import {
  RESULT_COMMAND_IDS,
  type ResultCommandId,
  useResultCommands
} from '../views/resultCommands';

export interface GridKeyboardArgs {
  focusedCell: FocusedCell | null;
  setFocusedCell: React.Dispatch<React.SetStateAction<FocusedCell | null>>;
  colCount: number;
  startIndex: number;
  maxDisplayIndex: number;
  selection: { add: (rowIndex: number) => void; clear: () => void };
  displayToOriginalIndex: Map<number, number>;
  displayToVirtualIndex: Map<number, number>;
  virtualizer: { scrollToIndex: (index: number, opts?: { align?: 'auto' }) => void };
  /** A result command; `false` when there was nothing to act on. */
  runResultCommand: (id: ResultCommandId) => boolean;
  /** Enter, Space or F2 on the focused cell; the focus stays where it is. */
  onActivate: (cell: FocusedCell, e: React.KeyboardEvent) => void;
  /**
   * A typed character on the focused cell: the engine opens the cell's editor with it
   * and answers true, or does nothing and answers false. A true answer takes the key from the
   * browser, so the character is not typed twice.
   */
  onTypeChar?: (cell: FocusedCell, e: React.KeyboardEvent) => boolean;
}

/**
 * Whether a key press types one character with no command key: no Ctrl, Cmd or Alt, and no key of
 * a composition (IME). AltGr types a character on many layouts: Windows reports it as Ctrl and Alt
 * with the `AltGraph` state, so that one counts.
 */
export function typesCharacter(e: React.KeyboardEvent): boolean {
  if (e.key.length !== 1 || e.nativeEvent.isComposing || e.keyCode === 229 || e.metaKey) {
    return false;
  }
  if (e.ctrlKey && e.altKey && e.getModifierState('AltGraph')) return true;
  return !e.ctrlKey && !e.altKey;
}

export function useGridKeyboard(args: GridKeyboardArgs) {
  const {
    focusedCell,
    setFocusedCell,
    colCount,
    startIndex,
    maxDisplayIndex,
    selection,
    displayToOriginalIndex,
    displayToVirtualIndex,
    virtualizer,
    runResultCommand,
    onActivate,
    onTypeChar
  } = args;

  // Result-viewer shortcuts are matched against the (rebindable) keymap but
  // handled locally, so the focused table acts on its own data — registering
  // them in the global dispatcher would break split view (one handler per id).
  const { getKeys } = useKeybindings();
  const chordMatches = useCallback(
    (id: CommandId, e: React.KeyboardEvent) =>
      getKeys(id).some((k) => chordsEqual(parseChord(k), eventToChord(e.nativeEvent))),
    [getKeys]
  );

  useResultCommands(runResultCommand);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // A key in a menu or a popover the grid draws in a portal reaches here through React's
      // tree, not the DOM. It is not the grid's: Escape in a cell's menu would clear the focused
      // cell and the selection.
      if (e.target instanceof Node && !e.currentTarget.contains(e.target)) return;
      // Only handle if no input is focused
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }

      if (colCount === 0) return;

      if (e.key === 'Escape') {
        setFocusedCell(null);
        selection.clear();
        return;
      }

      // Result-viewer shortcuts (rebindable in the Hotkeys modal).
      for (const id of RESULT_COMMAND_IDS) {
        if (!chordMatches(id, e)) continue;
        if (runResultCommand(id) || id !== 'result.copy') e.preventDefault();
        return;
      }

      // The moves and Enter, Space and F2 are the grid's only on the grid itself. A header's sort
      // button or a row's checkbox keeps its own keys: Enter sorts, and Tab goes on to the next
      // control.
      if (e.target !== e.currentTarget) return;

      // Arrow keys — initialize focus if not set. Tab with no focused cell is not handled: it
      // leaves the grid for its first control, as the browser moves it.
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        if (!focusedCell) {
          setFocusedCell({ row: startIndex, col: 0 });
          e.preventDefault();
          return;
        }
      }

      if (!focusedCell) return;

      let { row, col } = focusedCell;

      switch (e.key) {
        case 'ArrowUp':
          e.preventDefault();
          if (row > startIndex) {
            row -= 1;
          }
          break;
        case 'ArrowDown':
          e.preventDefault();
          if (row < maxDisplayIndex) {
            row += 1;
          }
          break;
        case 'ArrowLeft':
          e.preventDefault();
          if (col > 0) col -= 1;
          break;
        case 'ArrowRight':
          e.preventDefault();
          if (col < colCount - 1) col += 1;
          break;
        case 'Tab':
          // Past the first or the last cell, Tab leaves the grid: no keyboard trap (WCAG 2.1.2).
          if (
            e.shiftKey
              ? row <= startIndex && col <= 0
              : row >= maxDisplayIndex && col >= colCount - 1
          ) {
            return;
          }
          e.preventDefault();
          if (e.shiftKey) {
            col -= 1;
            if (col < 0) {
              col = colCount - 1;
              if (row > startIndex) row -= 1;
            }
          } else {
            col += 1;
            if (col >= colCount) {
              col = 0;
              if (row < maxDisplayIndex) row += 1;
            }
          }
          break;
        case 'Home':
          e.preventDefault();
          col = 0;
          if (e.ctrlKey || e.metaKey) row = startIndex;
          break;
        case 'End':
          e.preventDefault();
          col = colCount - 1;
          if (e.ctrlKey || e.metaKey) row = maxDisplayIndex;
          break;
        case 'Enter':
        case ' ':
        case 'F2':
          e.preventDefault();
          onActivate({ row, col }, e);
          return; // Don't update focus
        default:
          // A typed character edits the focused cell. A rebound result command on a
          // plain key matched above and never gets here.
          if (onTypeChar && typesCharacter(e) && onTypeChar({ row, col }, e)) e.preventDefault();
          return;
      }

      setFocusedCell({ row, col });

      if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const origIdx = displayToOriginalIndex.get(row);
        if (origIdx !== undefined) selection.add(origIdx);
      }

      // Scroll focused row into view
      const virtualIdx = displayToVirtualIndex.get(row);
      if (virtualIdx !== undefined) {
        virtualizer.scrollToIndex(virtualIdx, { align: 'auto' });
      }
    },
    [
      focusedCell,
      colCount,
      startIndex,
      maxDisplayIndex,
      selection,
      displayToOriginalIndex,
      displayToVirtualIndex,
      virtualizer,
      chordMatches,
      runResultCommand,
      onActivate,
      onTypeChar,
      setFocusedCell
    ]
  );

  return { handleKeyDown };
}
