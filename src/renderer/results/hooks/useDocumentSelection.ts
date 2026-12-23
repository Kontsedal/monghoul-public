import { signal } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { DocumentSelectionHandle } from '@renderer/results/documentSelection';
import { useRowSelectionGestures } from '@renderer/results/grid/useRowSelectionGestures';
import type { ResultActions } from '@renderer/results/resultViewer.actions';
import type React from 'react';
import { useCallback, useMemo } from 'react';

// Multi-document selection shared by the Table and Tree result views. Both views key the selection
// by *document index* — the position in the full result array, not the position on the page — so
// `startIndex + pageOffset` and `documentIndex` are the same number space.
//
// The two views differ in exactly two ways, both parameterised below:
//   - what an unmodified click means (Table: toggle; Tree: expand/collapse, so only Ctrl/Cmd and
//     Shift select)
//   - how a Shift range in *visual* order maps back to document indices (the Table can be sorted,
//     the Tree can't) — hence `resolveRange`.
//
// **The state is not here.** The selected set and the Shift anchor live in the result viewer's
// CONTROLLER (`documentSelection.ts`), shared by both views and cleared by a
// new result, and arrive as `state`. What stays here is what needs React: the mouse-event
// gestures. The three commands run the result actions
// (`resultViewer.actions.ts`), the same ones the bulk menu runs, so the bar and the menu copy,
// diff and delete alike.

export interface UseDocumentSelectionOptions {
  /** The controller's selection state — see the note above on why it is not owned here. */
  state: DocumentSelectionHandle;
  /** Document indices covered by an inclusive range in the view's visual order. */
  resolveRange: (fromOrder: number, toOrder: number) => number[];
  /** Every selectable document index on the current page (drives select-all). */
  pageDocumentIndices: number[];
  getSelectedDocs: (selected: ReadonlySet<number>) => Record<string, unknown>[];
  /** The result actions; absent only where a view is drawn on its own. */
  actions: ResultActions | undefined;
  /** true → an unmodified click toggles selection; false → only Ctrl/Cmd + Shift do. */
  plainClickSelects: boolean;
}

export interface DocumentSelection {
  selected: ReadonlySet<number>;
  count: number;
  /** True only when every document on the page is selected (drives the tri-state box). */
  allOnPageSelected: boolean;
  clear: () => void;
  add: (docIndex: number) => void;
  toggle: (docIndex: number) => void;
  selectAllOnPage: (checked: boolean) => void;
  setAnchor: (orderIndex: number) => void;
  /**
   * Shift → range from the anchor, Ctrl/Cmd → toggle, plain → toggle when
   * `plainClickSelects`. Returns true when the gesture was a selection gesture,
   * so the caller can skip its own click behaviour (expand/collapse, focus).
   */
  onRowGesture: (e: React.MouseEvent, docIndex: number, orderIndex: number) => boolean;
  copySelected: () => void;
  deleteSelected: () => Promise<void>;
  /** Opens the diff modal. */
  showDiff: () => void;
  /** False when the result offers no document writes — hide delete affordances. */
  canDelete: boolean;
  /**
   * Why Delete cannot run on the selection now (no write target, a protected scope, a document
   * with no `_id`), as the bulk menu's Delete row says it; `null` when it can.
   */
  deleteDisabledReason: string | null;
}

export function useDocumentSelection({
  state,
  resolveRange,
  pageDocumentIndices,
  getSelectedDocs,
  actions,
  plainClickSelects
}: UseDocumentSelectionOptions): DocumentSelection {
  // The gestures are every engine's (`useRowSelectionGestures`); the three
  // commands below are the MongoDB result actions.
  const gestures = useRowSelectionGestures({
    state,
    resolveRange,
    pageRowIndices: pageDocumentIndices,
    plainClickSelects
  });
  const { selected } = gestures;

  // Read so a change of the write target (a scope protected, the result replaced) redraws Delete.
  const noAuthority = useMemo(() => signal(null), []);
  useValue(actions?.writeAuthority ?? noAuthority);
  const canDelete = actions?.offersWrites() ?? false;
  const selectedDocs = useMemo(
    () => (canDelete && selected.size > 0 ? getSelectedDocs(selected) : []),
    [canDelete, getSelectedDocs, selected]
  );
  const deleteState =
    selectedDocs.length > 0 ? actions?.deleteAvailability(selectedDocs) : undefined;
  const deleteDisabledReason = deleteState && !deleteState.ok ? deleteState.reason : null;

  const copySelected = useCallback(() => {
    actions?.copySelection(getSelectedDocs(selected));
  }, [actions, getSelectedDocs, selected]);

  const deleteSelected = useCallback(async () => {
    await actions?.deleteSelection(getSelectedDocs(selected));
  }, [actions, getSelectedDocs, selected]);

  const showDiff = useCallback(() => {
    actions?.showDiff(getSelectedDocs(selected));
  }, [actions, getSelectedDocs, selected]);

  return {
    ...gestures,
    copySelected,
    deleteSelected,
    showDiff,
    canDelete,
    deleteDisabledReason
  };
}
