/**
 * The selection arithmetic of the two log lists, Operation Logs and AI Activity. Both
 * controllers share it, so it is not copied line for line. The keyboard listener that calls it is
 * `useLogListKeys.ts` in the app folder.
 *
 * Each function answers whether it consumed the key, which is what tells the listener to call
 * `preventDefault`. With no rows on screen neither consumes anything, so Escape goes on to close
 * the window.
 */
import type { Signal } from '@kontsedal/olas-core';

/**
 * ArrowDown and ArrowUp: the next or the previous row. With nothing selected, ArrowDown selects
 * the first row and ArrowUp the last. At either end the selection stays, and the key is consumed.
 */
export function stepSelection<T>(
  rows: readonly T[],
  idOf: (row: T) => string,
  selected: Signal<string | null>,
  delta: 1 | -1
): boolean {
  if (rows.length === 0) return false;
  const prev = selected.value;
  if (!prev) {
    selected.set(idOf(delta === 1 ? rows[0]! : rows[rows.length - 1]!));
    return true;
  }
  const idx = rows.findIndex((row) => idOf(row) === prev);
  const next = rows[idx + delta];
  if (delta === 1 ? idx < rows.length - 1 : idx > 0) selected.set(idOf(next!));
  return true;
}

/** Escape: clear the selection. Consumed only when there are rows and one is selected. */
export function clearListSelection(
  rows: readonly unknown[],
  selected: Signal<string | null>
): boolean {
  if (rows.length === 0 || !selected.value) return false;
  selected.set(null);
  return true;
}
