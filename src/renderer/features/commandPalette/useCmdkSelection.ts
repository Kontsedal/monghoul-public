/**
 * The palette's selection, held by its controller, against cmdk 1.1's own.
 *
 * cmdk selects a row by itself: its first row after a search change, its first row when its value
 * is empty and a row mounts, and its first row when the selected row unmounts. Each pick reaches
 * `onValueChange`, and cmdk's Enter runs the row cmdk holds. So the view passes on only the
 * changes a user makes, an arrow key or the pointer, and re-applies the controller's value after
 * any other change. Enter runs the controller's row; a modified Enter that no command took runs
 * nothing, so an unbound Second action never runs the first.
 */

import type React from 'react';
import { useCallback, useRef, useState } from 'react';

/** cmdk's value while the user's row has left the list. No row has it. */
const NO_ROW = 'command-palette:no-row';

/** The keys cmdk moves its selection on: the arrows and its default vim bindings. */
const MOVE_KEYS = new Set(['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
const VIM_KEYS = new Set(['n', 'p', 'j', 'k']);

export function useCmdkSelection(args: {
  selectedId: string | null;
  selectionLost: boolean;
  setSelected: (resultId: string) => void;
  handleSelect: (resultId: string) => void;
}) {
  const { selectedId, selectionLost, setSelected, handleSelect } = args;
  const userMove = useRef(false);
  const [resync, setResync] = useState(false);
  const base = selectedId ?? (selectionLost ? NO_ROW : '');
  // cmdk applies a controlled value only when the prop changes, and trims it. A trailing space
  // changes the prop and not the value, so cmdk takes the controller's value again.
  const value = resync ? `${base} ` : base;

  const markUserMove = useCallback(() => {
    userMove.current = true;
    // cmdk acts on the same event, synchronously; nothing after it is the user's move.
    queueMicrotask(() => {
      userMove.current = false;
    });
  }, []);

  const onValueChange = (next: string) => {
    if (userMove.current && next) {
      setSelected(next);
      return;
    }
    if (next.trim() !== base) setResync((flag) => !flag);
  };

  /** The input's keys for the selection. `true` when it took the key. */
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): boolean => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const modified = e.ctrlKey || e.metaKey || e.altKey || e.shiftKey;
      if (!modified && selectedId) handleSelect(selectedId);
      return true;
    }
    if (MOVE_KEYS.has(e.key) || (e.ctrlKey && VIM_KEYS.has(e.key.toLowerCase()))) markUserMove();
    return false;
  };

  return { value, onValueChange, onKeyDown, markUserMove };
}
