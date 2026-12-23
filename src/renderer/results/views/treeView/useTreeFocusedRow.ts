/**
 * Keeps the tree's focused row on its document when the rows change, and tells the preview drawer
 * which document has the focus.
 */
import type { DocumentSelection } from '@renderer/results/hooks/useDocumentSelection';
import type { TreeViewController } from '@renderer/results/views/treeView/treeView.types';
import type React from 'react';
import { type RefObject, useEffect, useRef } from 'react';

export function useTreeFocusedRow({
  controller,
  selection,
  focusedIndex,
  setFocusedIndex,
  pendingSearchNavRef
}: {
  controller: Pick<
    TreeViewController,
    'flatRows' | 'currentPage' | 'data' | 'previewOpen' | 'onFocusedDocChange'
  >;
  selection: DocumentSelection;
  focusedIndex: number;
  setFocusedIndex: React.Dispatch<React.SetStateAction<number>>;
  /** Set while a search moves to another page: the match takes the focus then, not the first row. */
  pendingSearchNavRef: RefObject<'next' | 'prev' | null>;
}): void {
  const { flatRows, currentPage, data, previewOpen, onFocusedDocChange } = controller;

  /**
   * `flatRows` changed: decide whether the focused row survived. A page or data change replaces the
   * documents, so there is nothing to follow; an expand, collapse or search only moves rows. Both
   * arrive as the same `computed` change, so the page and data identities tell them apart;
   * resetting to -1 for both would drop the focus ring and blank the preview drawer on every
   * expand.
   */
  const prevFlatRowsRef = useRef(flatRows);
  const prevPageRef = useRef(currentPage);
  const prevDataRef = useRef(data);
  /** The id of the row `focusedIndex` pointed at, as of the last COMMITTED render. */
  const focusedRowIdRef = useRef<string | null>(null);
  if (prevFlatRowsRef.current !== flatRows) {
    const isSearchNav = pendingSearchNavRef.current !== null;
    const isPageChange = prevPageRef.current !== currentPage;
    const isDataChange = prevDataRef.current !== data;
    prevFlatRowsRef.current = flatRows;
    prevPageRef.current = currentPage;
    prevDataRef.current = data;
    if (!isSearchNav) {
      if (isPageChange || isDataChange) {
        // New documents. When the preview drawer is open, focus the first row of the new page so
        // the drawer keeps showing a document instead of going blank after paging.
        setFocusedIndex(isPageChange && previewOpen ? 0 : -1);
      } else {
        // Same documents, moved rows: follow the focused row to its new index. `findIndex` runs
        // once per expand on a page of rows, and only while something is focused.
        const focusedId = focusedRowIdRef.current;
        setFocusedIndex(focusedId === null ? -1 : flatRows.findIndex((r) => r.id === focusedId));
      }
    }
    // The selection is page-scoped. Cleared here rather than in an effect so the
    // bar never renders a stale count for the new page's first frame.
    if (isPageChange && selection.count > 0) selection.clear();
  }

  // Written after the commit, never during render: the block above has to read the id from the
  // render BEFORE the rows changed, and an effect is the only write that is guaranteed to be one
  // render behind it.
  useEffect(() => {
    focusedRowIdRef.current = focusedIndex >= 0 ? (flatRows[focusedIndex]?.id ?? null) : null;
  }, [focusedIndex, flatRows]);

  // Emit focused-doc change so the parent can drive the preview drawer
  useEffect(() => {
    if (!onFocusedDocChange) return;
    if (focusedIndex < 0) {
      onFocusedDocChange(null, null);
      return;
    }
    const row = flatRows[focusedIndex];
    if (!row) {
      onFocusedDocChange(null, null);
      return;
    }
    onFocusedDocChange(row.document, row.documentIndex);
  }, [focusedIndex, flatRows, onFocusedDocChange]);
}
