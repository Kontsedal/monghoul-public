/**
 * Row selection gestures, for every engine's result grid. The MongoDB result views'
 * `useDocumentSelection` composes it, and a SQL grid selects rows by the same clicks: Shift extends
 * a range from the anchor, Ctrl or Cmd toggles one row, and
 * a plain click toggles one where `plainClickSelects`.
 *
 * The state is the controller's (`documentSelection.ts`, `createDocumentSelection`): the selected
 * row indices and the Shift anchor, cleared by a new result. What stays here is what needs React.
 */
import type { DocumentSelectionHandle } from '@renderer/results/documentSelection';
import type React from 'react';
import { useCallback, useMemo, useRef } from 'react';

export interface RowSelectionGesturesOptions {
  /** The controller's selection state. */
  state: DocumentSelectionHandle;
  /** Row indices covered by an inclusive range in the view's visual order. */
  resolveRange: (fromOrder: number, toOrder: number) => number[];
  /** Every selectable row index on the current page (drives select-all). */
  pageRowIndices: number[];
  /** true → an unmodified click toggles selection; false → only Ctrl/Cmd + Shift do. */
  plainClickSelects: boolean;
}

export interface RowSelectionGestures {
  selected: ReadonlySet<number>;
  count: number;
  /** True only when every row on the page is selected (drives the tri-state box). */
  allOnPageSelected: boolean;
  clear: () => void;
  add: (rowIndex: number) => void;
  toggle: (rowIndex: number) => void;
  selectAllOnPage: (checked: boolean) => void;
  setAnchor: (orderIndex: number) => void;
  /**
   * Shift → range from the anchor, Ctrl/Cmd → toggle, plain → toggle when
   * `plainClickSelects`. Returns true when the gesture was a selection gesture,
   * so the caller can skip its own click behaviour (expand/collapse, focus).
   */
  onRowGesture: (e: React.MouseEvent, rowIndex: number, orderIndex: number) => boolean;
}

export function useRowSelectionGestures({
  state,
  resolveRange,
  pageRowIndices,
  plainClickSelects
}: RowSelectionGesturesOptions): RowSelectionGestures {
  const { selected, anchor } = state;

  const clear = state.clear;
  const add = state.add;
  const toggle = state.toggle;
  const setAnchor = state.setAnchor;

  const selectAllOnPage = useCallback(
    (checked: boolean) => {
      if (!checked) {
        clear();
        return;
      }
      state.replace(pageRowIndices);
    },
    [clear, pageRowIndices, state]
  );

  // The rows' memo compares no callback, so a row that did not draw again calls the
  // `onRowGesture` of an older draw. It reads the anchor, the range and the click rule of now, so
  // a Shift range never grows from an old anchor.
  const gestureNow = useRef({ anchor, resolveRange, plainClickSelects });
  gestureNow.current = { anchor, resolveRange, plainClickSelects };

  const onRowGesture = useCallback(
    (e: React.MouseEvent, rowIndex: number, orderIndex: number) => {
      // Only the primary button selects. A right click's mousedown is the start of a menu, and
      // toggling the row there would take it out of the selection the menu is for.
      if (e.button !== 0) return false;
      const { anchor, resolveRange, plainClickSelects } = gestureNow.current;
      // Shift+click: extend from the anchor. Additive, and the anchor stays put
      // so repeated Shift+clicks grow or shrink from the same origin.
      if (e.shiftKey && anchor !== null) {
        e.preventDefault();
        state.addRange(resolveRange(anchor, orderIndex));
        return true;
      }

      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        toggle(rowIndex);
        setAnchor(orderIndex);
        return true;
      }

      if (plainClickSelects) {
        toggle(rowIndex);
        setAnchor(orderIndex);
        return true;
      }

      return false;
    },
    [setAnchor, state, toggle]
  );

  const allOnPageSelected = useMemo(() => {
    if (selected.size === 0 || pageRowIndices.length === 0) return false;
    return pageRowIndices.every((idx) => selected.has(idx));
  }, [pageRowIndices, selected]);

  return {
    selected,
    count: state.count,
    allOnPageSelected,
    clear,
    add,
    toggle,
    selectAllOnPage,
    setAnchor,
    onRowGesture
  };
}
