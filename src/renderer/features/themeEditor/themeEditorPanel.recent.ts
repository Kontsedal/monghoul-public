/**
 * The colour picker's recently used row: the last colours the user set on a field, newest first.
 *
 * A repeated colour across several tokens meant typing the hex again for each one. The list is
 * kept for the app session in the controller, which lives as long as the root, so it survives
 * closing and opening the drawer. It is not saved.
 */
import { signal } from '@kontsedal/olas-core';

/** How many colours the row holds. Eight swatches fit the picker's 180px width. */
export const RECENT_COLORS_LIMIT = 8;

const HEX = /^#[0-9a-f]{6}$/i;

/** The list with `color` in front: lower-case, once, and at most `RECENT_COLORS_LIMIT` long. */
export function withRecentColor(list: readonly string[], color: string): string[] {
  const hex = color.trim().toLowerCase();
  if (!HEX.test(hex)) return [...list];
  return [hex, ...list.filter((c) => c !== hex)].slice(0, RECENT_COLORS_LIMIT);
}

export function createRecentColors() {
  const recentColors = signal<string[]>([]);
  /** A colour the user set on a field: a picker drag's end, a typed hex, the eyedropper. */
  function handleColorUsed(color: string): void {
    const next = withRecentColor(recentColors.peek(), color);
    if (next.join() !== recentColors.peek().join()) recentColors.set(next);
  }
  return { recentColors, handleColorUsed };
}
