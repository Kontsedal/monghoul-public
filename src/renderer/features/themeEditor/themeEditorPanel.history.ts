/**
 * The theme editor's undo and redo stacks.
 *
 * The stacks know nothing about themes. The draft (`themeEditorPanel.draft.ts`) decides
 * what an entry is and how one is put back: it hands `undo` and `redo` the state as it is NOW,
 * and paints whatever comes back.
 *
 * Plain arrays, not signals. Nothing renders the stacks, only whether each one is empty, and
 * `onChange` reports exactly that after every write.
 */

export interface UndoHistory<T> {
  /** A new step. The oldest one past `limit` goes, and a new step empties the redo stack. */
  push(entry: T): void;
  /** The newest step, with `current` kept for redo. `undefined` when there is nothing to undo. */
  undo(current: T | null): T | undefined;
  /** The step undo last took back, with `current` kept for undo. */
  redo(current: T | null): T | undefined;
  /** Both stacks emptied: a new session starts with no history. */
  clear(): void;
}

export function createUndoHistory<T>(
  limit: number,
  onChange: (canUndo: boolean, canRedo: boolean) => void
): UndoHistory<T> {
  let undoStack: T[] = [];
  let redoStack: T[] = [];

  const report = (): void => onChange(undoStack.length > 0, redoStack.length > 0);

  return {
    push(entry) {
      undoStack.push(entry);
      if (undoStack.length > limit) undoStack.shift();
      redoStack = [];
      report();
    },
    undo(current) {
      const entry = undoStack.pop();
      if (entry === undefined) return undefined;
      if (current) redoStack.push(current);
      report();
      return entry;
    },
    redo(current) {
      const entry = redoStack.pop();
      if (entry === undefined) return undefined;
      if (current) undoStack.push(current);
      report();
      return entry;
    },
    clear() {
      undoStack = [];
      redoStack = [];
      report();
    }
  };
}
