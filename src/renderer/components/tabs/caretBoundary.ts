/**
 * Where to draw the drop caret for a reorder inside one strip. A tab from another panel is not in
 * the strip, so its target slot is already a boundary. A tab reordered in its own strip is still on
 * screen as a ghost, and `newIndex` is in `arrayMove` terms (after lifting it out), so a
 * destination past the origin lands one boundary further right. Returns `null` when the move
 * changes nothing.
 *
 * ```
 *   [a][b][c]   dragging a (oldIndex 0) onto c (newIndex 2)
 *              → boundary 3, after c   → [b][c][a]
 *   [a][b][c]   dragging c (oldIndex 2) onto a (newIndex 0)
 *              → boundary 0, before a  → [c][a][b]
 * ```
 */
export function caretBoundary(oldIndex: number, newIndex: number): number | null {
  if (oldIndex < 0 || newIndex < 0 || newIndex === oldIndex) return null;
  return newIndex <= oldIndex ? newIndex : newIndex + 1;
}
