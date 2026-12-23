/**
 * The menu's pure rules: which rows a debloated menu keeps, and which rows the
 * keyboard can reach. They live apart from `index.tsx` so the main menu and its submenu share
 * them, and so a test can read them without rendering.
 */
import type { MenuItem } from './menu.types';

/**
 * Whether the arrows stop on the row: every row but a separator. A disabled row takes the focus
 * and runs nothing, as the WAI-ARIA menu pattern asks, so a keyboard user can find it and hear
 * why it is off when it says.
 */
export function canFocus(item: MenuItem): boolean {
  return !item.separator;
}

/**
 * The rows the debloater keeps, at every depth: a row whose feature is hidden goes, the
 * children of a submenu are filtered the same way, and a submenu with no child left goes too.
 */
export function visibleRows(
  items: readonly MenuItem[],
  isVisible: (featureId: string) => boolean
): MenuItem[] {
  const out: MenuItem[] = [];
  for (const item of items) {
    if (item.featureId && !isVisible(item.featureId)) continue;
    if (!item.children?.length) {
      out.push(item);
      continue;
    }
    const children = visibleRows(item.children, isVisible);
    if (!children.some((child) => !child.separator)) continue;
    out.push(children.length === item.children.length ? item : { ...item, children });
  }
  return out;
}

/** The first row the keyboard can reach, or -1. */
export function firstFocusable(items: readonly MenuItem[]): number {
  return items.findIndex(canFocus);
}

/** The last row the keyboard can reach, or -1. */
export function lastFocusable(items: readonly MenuItem[]): number {
  for (let i = items.length - 1; i >= 0; i--) if (canFocus(items[i]!)) return i;
  return -1;
}

/**
 * The next row the keyboard can reach from `from`, going `step` (1 down, -1 up), wrapping at
 * either end; -1 when no row can take the focus.
 */
export function nextFocusable(items: readonly MenuItem[], from: number, step: 1 | -1): number {
  for (let i = from + step; i >= 0 && i < items.length; i += step) {
    if (canFocus(items[i]!)) return i;
  }
  return step === 1 ? firstFocusable(items) : lastFocusable(items);
}
