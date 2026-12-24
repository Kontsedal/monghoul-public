/**
 * What each key does in an open menu, as a pure function of the menu's focus state. `Menu` reads
 * the step and applies it: `stop` stops the key from reaching the page, and `action` names the one
 * change. A table test (`menuKeyStep.client.test.ts`) pins each key in each state.
 *
 * Two states take keys: the menu's own rows, and a submenu the keyboard is in (a submenu opened
 * by a hover has no focused row, so the menu's rows keep the keys).
 */
import type { MenuItem } from './menu.types';
import { firstFocusable, lastFocusable, nextFocusable } from './menuNavigation';

export interface MenuKeyState {
  open: boolean;
  /** The menu's rows that take the focus, in order: no separator. */
  rows: readonly MenuItem[];
  /** The focused row's place in `rows`, or -1. */
  focused: number;
  /** The open submenu's parent row, by ID. */
  submenuId: string | null;
  submenuRows: readonly MenuItem[];
  /** The focused submenu row's place, or -1 while the keyboard is not in the submenu. */
  submenuFocus: number;
}

type MenuKeyAction =
  | { kind: 'none' }
  /** Tab: the menu closes, and the focus moves on as Tab moves it. */
  | { kind: 'leave' }
  | { kind: 'close-menu' }
  /** Out of a submenu the keyboard is in: it closes, and its parent row takes the focus. */
  | { kind: 'close-submenu' }
  /** A submenu the keyboard is not in closes. */
  | { kind: 'hide-submenu' }
  | { kind: 'focus-row'; index: number }
  | { kind: 'focus-child'; index: number }
  /** Opens the row's submenu on its first row that takes the focus. */
  | { kind: 'open-submenu'; item: MenuItem }
  /** Runs the row, and closes the menu unless the row keeps it open. */
  | { kind: 'activate'; item: MenuItem };

export interface MenuKeyStep {
  stop: boolean;
  action: MenuKeyAction;
}

const NONE: MenuKeyStep = { stop: false, action: { kind: 'none' } };
const stop = (action: MenuKeyAction): MenuKeyStep => ({ stop: true, action });

function submenuStep(key: string, state: MenuKeyState): MenuKeyStep {
  const { submenuRows, submenuFocus } = state;
  switch (key) {
    case 'Escape':
    case 'ArrowLeft':
      return stop({ kind: 'close-submenu' });
    case 'ArrowDown':
      return stop({ kind: 'focus-child', index: nextFocusable(submenuRows, submenuFocus, 1) });
    case 'ArrowUp':
      return stop({ kind: 'focus-child', index: nextFocusable(submenuRows, submenuFocus, -1) });
    case 'Home':
      return stop({ kind: 'focus-child', index: firstFocusable(submenuRows) });
    case 'End':
      return stop({ kind: 'focus-child', index: lastFocusable(submenuRows) });
    case 'Enter':
    case ' ': {
      const child = submenuRows[submenuFocus];
      return child && !child.disabled && child.onClick
        ? stop({ kind: 'activate', item: child })
        : stop({ kind: 'none' });
    }
    default:
      return NONE;
  }
}

function rowStep(key: string, state: MenuKeyState): MenuKeyStep {
  const { rows, focused, submenuId } = state;
  const item = rows[focused];
  switch (key) {
    case 'Escape':
      return stop(submenuId ? { kind: 'hide-submenu' } : { kind: 'close-menu' });
    case 'ArrowDown':
      return stop({ kind: 'focus-row', index: nextFocusable(rows, focused, 1) });
    case 'ArrowUp':
      return stop({ kind: 'focus-row', index: nextFocusable(rows, focused, -1) });
    case 'ArrowRight':
      return item?.children?.length && !item.disabled ? stop({ kind: 'open-submenu', item }) : NONE;
    case 'ArrowLeft':
      return submenuId ? stop({ kind: 'hide-submenu' }) : NONE;
    case 'Enter':
    case ' ':
      if (!item) return NONE;
      if (item.children?.length) {
        if (submenuId === item.id) return stop({ kind: 'hide-submenu' });
        return stop(item.disabled ? { kind: 'none' } : { kind: 'open-submenu', item });
      }
      return !item.disabled && item.onClick ? stop({ kind: 'activate', item }) : NONE;
    case 'Home':
      return stop({ kind: 'focus-row', index: firstFocusable(rows) });
    case 'End':
      return stop({ kind: 'focus-row', index: lastFocusable(rows) });
    default:
      return NONE;
  }
}

/** The step for `key`; a closed menu takes no key. */
export function menuKeyStep(key: string, state: MenuKeyState): MenuKeyStep {
  if (!state.open) return NONE;
  if (key === 'Tab') return { stop: false, action: { kind: 'leave' } };
  if (state.submenuId && state.submenuFocus >= 0) return submenuStep(key, state);
  return rowStep(key, state);
}
