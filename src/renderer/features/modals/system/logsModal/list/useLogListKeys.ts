/**
 * The keyboard for the Operation Logs and AI Activity lists.
 *
 * - ArrowDown in the search box moves focus into the list, and ArrowUp on the first row moves it
 *   back, so the "↑↓ to navigate" hint is true from the start.
 * - PageDown and PageUp turn the page; the controllers select the new page's first row.
 *
 * The list is one tab stop that owns the keyboard (`aria-activedescendant`), like
 * `components/tree`: Operation Logs is a `tree`, AI Activity a `listbox`. Rows are not focusable,
 * because a focused row in a virtualized list unmounts when it scrolls out. The selection
 * arithmetic stays in the controllers, and each method reports whether it consumed the key.
 *
 * Escape clears the selection, and only the next Escape closes the window. It is an Escape claim
 * (`keybindings/escapeClaims.ts`), because `app.closeDialog` sees Escape first in the capture
 * phase.
 */
import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Keep the selected row on screen, for the two virtual lists. The arrow keys and a page turn move
 * the selection, and a list that does not follow it loses the row after about a dozen presses.
 * `align: 'auto'` scrolls only when the row is out of view.
 */
export function useKeepSelectedInView(
  virtualizer: { scrollToIndex: (index: number, options: { align: 'auto' }) => void },
  selectedIndex: number
): void {
  useEffect(() => {
    if (selectedIndex >= 0) virtualizer.scrollToIndex(selectedIndex, { align: 'auto' });
  }, [virtualizer, selectedIndex]);
}

/** What the listener calls. Both controllers expose these four. */
export interface LogListKeyApi {
  navigateSelection: (delta: 1 | -1) => boolean;
  clearSelection: () => boolean;
  handlePrevPage: () => void;
  handleNextPage: () => void;
}

/** What the listener reads, fresh on every key. */
export interface LogListKeyState {
  /** The selected row's index on the page, or -1 when it is not on the page. */
  selectedIndex: number;
  page: number;
  totalPages: number;
  /**
   * Space or Enter on the list. Operation Logs uses it to check a row in select mode and to pick a
   * side in compare mode. Absent where a row has no second action.
   */
  activate?: (() => void) | undefined;
  /**
   * Right and Left on the list: open or close a root's children, or go from a child to its root
   * Answers whether it did something. Absent where the list has no nesting, as in AI
   * Activity.
   */
  expand?: ((dir: 'open' | 'close') => boolean) | undefined;
}

/**
 * The search box carries this attribute, so the listener can tell it from the other fields: the
 * search box hands ArrowDown to the list, and every other field keeps its keys.
 */
export const LOG_SEARCH_ATTR = 'data-log-search';

function isTextEntry(target: HTMLElement): boolean {
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.closest('.monaco-editor') !== null
  );
}

export function useLogListKeys(
  api: LogListKeyApi,
  listRef: RefObject<HTMLDivElement | null>,
  state: LogListKeyState
): void {
  /*
   * The listener subscribes once for the modal's lifetime and reads the latest state through this
   * ref. A layout effect keeps it current before any key can land, without re-subscribing on
   * every selection change.
   */
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  });

  /*
   * Made once for the modal's lifetime. This hook runs in the component that renders the
   * `Modal`, so this passive effect runs after the modal's own claim, and the selection answers
   * first. With nothing selected `clearSelection` returns false, and the modal below closes.
   */
  useEscapeClaim(true, () => api.clearSelection());

  useEffect(() => {
    const focusSearch = () => {
      const scope = listRef.current?.closest('[role="dialog"]') ?? document;
      scope.querySelector<HTMLElement>(`[${LOG_SEARCH_ATTR}]`)?.focus();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const list = listRef.current;
      const current = stateRef.current;

      if (target.hasAttribute?.(LOG_SEARCH_ATTR)) {
        if (e.key === 'ArrowDown' && list) {
          e.preventDefault();
          // Select the first row only when nothing is selected. The modal auto-selects the first
          // row on open, so this usually only moves focus, and the next ArrowDown moves the row.
          if (current.selectedIndex < 0) api.navigateSelection(1);
          list.focus({ preventScroll: true });
        }
        return;
      }
      if (isTextEntry(target)) return;

      const listFocused = list !== null && document.activeElement === list;
      switch (e.key) {
        case 'ArrowDown':
          if (api.navigateSelection(1)) e.preventDefault();
          break;
        case 'ArrowUp':
          if (listFocused && current.selectedIndex === 0) {
            e.preventDefault();
            focusSearch();
          } else if (api.navigateSelection(-1)) {
            e.preventDefault();
          }
          break;
        case 'PageDown':
          if (listFocused && current.page < current.totalPages - 1) {
            e.preventDefault();
            api.handleNextPage();
          }
          break;
        case 'PageUp':
          if (listFocused && current.page > 0) {
            e.preventDefault();
            api.handlePrevPage();
          }
          break;
        case 'ArrowRight':
        case 'ArrowLeft':
          if (listFocused && current.expand?.(e.key === 'ArrowRight' ? 'open' : 'close')) {
            e.preventDefault();
          }
          break;
        case 'Enter':
        case ' ':
          if (listFocused && current.activate) {
            e.preventDefault();
            current.activate();
          }
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
    // One subscription for the modal's lifetime: the handler reads live signals and `stateRef`.
  }, [api, listRef]);
}
