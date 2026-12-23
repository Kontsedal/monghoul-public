/**
 * Unwraps `treeViewController`'s signals into the plain-value `TreeViewController` and pushes the
 * props in. Pass-through props the controller does not use go to the view straight from `props`;
 * only the values the controller derives from are pushed.
 *
 * `TreeViewView` is memoised and gets one controller object, so every value and pass-through prop
 * must be in the `useMemo` array; `treeView.bridge.client.test.tsx` pins it. Four move alone:
 * `searchInput` (it leads the 250ms debounce), `showSearch`, `stickyHeaders` and `keyColWidth`.
 * `flatRows` carries the rest.
 *
 * `data`, `currentPage` and `pageSize` are layout pushes: the page reset must run before paint, or
 * one stale-expansion frame shows. `totalPages`, `onPageChange` and `onTreeConfigChange` are
 * passive, read only in handlers.
 */
import { useValue } from '@kontsedal/olas-react';
import type { DocumentSelectionHandle } from '@renderer/results/documentSelection';
import type {
  TreeViewApi,
  TreeViewProps
} from '@renderer/results/views/treeView/treeView.controller';
import type { TreeViewController } from '@renderer/results/views/treeView/treeView.types';
import type { TreeConfig } from '@shared/types';
import { useCallback, useEffect, useLayoutEffect, useMemo } from 'react';

export function useTreeViewBridge(api: TreeViewApi, props: TreeViewProps): TreeViewController {
  const {
    data,
    currentPage = 1,
    pageSize = 50,
    totalPages,
    onPageChange,
    onValueEdit,
    isEditable = false,
    editingPath = null,
    onEditDocument,
    onTreeConfigChange,
    onFocusedDocChange,
    onTogglePreview,
    previewOpen = false,
    resultActions,
    resultGeneration = ''
  } = props;

  // Layout: feed render-time `flatRows` and the pre-paint reset transition.
  useLayoutEffect(() => {
    api.setData(data);
  }, [api, data]);
  useLayoutEffect(() => {
    api.setCurrentPage(currentPage);
  }, [api, currentPage]);
  useLayoutEffect(() => {
    api.setPageSize(pageSize);
  }, [api, pageSize]);
  // Passive: handler-only reads.
  useEffect(() => {
    api.setTotalPages(totalPages);
  }, [api, totalPages]);
  useEffect(() => {
    api.setOnPageChange(onPageChange);
  }, [api, onPageChange]);
  useEffect(() => {
    api.setOnTreeConfigChange(onTreeConfigChange as ((config: TreeConfig) => void) | undefined);
  }, [api, onTreeConfigChange]);

  const onToggle = useCallback((path: string) => api.onToggle(path), [api]);
  const onExpandAll = useCallback(() => api.onExpandAll(), [api]);
  const onCollapseAll = useCallback(() => api.onCollapseAll(), [api]);
  const onSearchInput = useCallback((value: string) => api.onSearchInput(value), [api]);
  const onFlushSearch = useCallback(() => api.onFlushSearch(), [api]);
  const onToggleSearch = useCallback(() => api.onToggleSearch(), [api]);
  const onToggleStickyHeaders = useCallback(() => api.onToggleStickyHeaders(), [api]);
  const onKeyColWidthChange = useCallback((width: number) => api.onKeyColWidthChange(width), [api]);
  const findPageWithMatchCb = useCallback(
    (fromPage: number, direction: 'next' | 'prev') => api.findPageWithMatchCb(fromPage, direction),
    [api]
  );
  const getSelectedDocs = useCallback(
    (selected: ReadonlySet<number>) => api.getSelectedDocs(selected),
    [api]
  );

  const flatRows = useValue(api.flatRows);
  const startIndex = useValue(api.startIndex);
  const expandedPaths = useValue(api.expandedPaths);
  const pageDocumentIndices = useValue(api.pageDocumentIndices);
  /**
   * The selection's state lives in the controller so a cross-panel move keeps it — this unwraps
   * the two signals (so a click re-renders the rows) and hands the mutators straight through:
   * they are created once per member, so they cost the memo below nothing.
   */
  const selectedRows = useValue(api.selection.selected);
  const selectionCount = useValue(api.selection.count);
  const selectionAnchor = useValue(api.selection.anchor);
  const selection = useMemo<DocumentSelectionHandle>(
    () => ({
      selected: selectedRows,
      count: selectionCount,
      anchor: selectionAnchor,
      clear: api.selection.clear,
      add: api.selection.add,
      toggle: api.selection.toggle,
      addRange: api.selection.addRange,
      replace: api.selection.replace,
      setAnchor: api.selection.setAnchor
    }),
    [api, selectedRows, selectionCount, selectionAnchor]
  );
  const searchInput = useValue(api.searchInput);
  const searchMode = useValue(api.searchMode);
  const highlightTerm = useValue(api.highlightTerm);
  const matchingFieldIndices = useValue(api.matchingFieldIndices);
  const matchCount = useValue(api.matchCount);
  const otherPageMatches = useValue(api.otherPageMatches);
  const showSearch = useValue(api.showSearch);
  const stickyHeaders = useValue(api.stickyHeaders);
  const keyColWidth = useValue(api.keyColWidth);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `api` is this hook's PARAMETER, not an outer-scope value — keeping it in the list is what makes the controller object follow a member swap. Biome's rule cannot see the difference.
  return useMemo<TreeViewController>(
    () => ({
      // Data
      flatRows,
      startIndex,

      // Selection data (the state machine itself lives in useDocumentSelection)
      pageDocumentIndices,
      getSelectedDocs,
      selection,

      // Expand/collapse
      expandedPaths,
      onToggle,
      onExpandAll,
      onCollapseAll,

      // Search
      searchInput,
      onSearchInput,
      onFlushSearch,
      showSearch,
      onToggleSearch,
      searchMode,
      highlightTerm,
      matchingFieldIndices,
      matchCount,
      otherPageMatches,

      // Sticky headers
      stickyHeaders,
      onToggleStickyHeaders,

      // Key column width
      keyColWidth,
      onKeyColWidthChange,

      // Page navigation for search
      findPageWithMatchCb,

      // Props pass-through
      data,
      currentPage,
      pageSize,
      totalPages,
      onPageChange,
      onValueEdit,
      isEditable,
      editingPath,
      onEditDocument,
      onFocusedDocChange,
      onTogglePreview,
      previewOpen,
      resultActions,
      resultGeneration
    }),
    [
      api,
      flatRows,
      startIndex,
      pageDocumentIndices,
      getSelectedDocs,
      selection,
      expandedPaths,
      onToggle,
      onExpandAll,
      onCollapseAll,
      searchInput,
      onSearchInput,
      onFlushSearch,
      showSearch,
      onToggleSearch,
      searchMode,
      highlightTerm,
      matchingFieldIndices,
      matchCount,
      otherPageMatches,
      stickyHeaders,
      onToggleStickyHeaders,
      keyColWidth,
      onKeyColWidthChange,
      findPageWithMatchCb,
      data,
      currentPage,
      pageSize,
      totalPages,
      onPageChange,
      onValueEdit,
      isEditable,
      editingPath,
      onEditDocument,
      onFocusedDocChange,
      onTogglePreview,
      previewOpen,
      resultActions,
      resultGeneration
    ]
  );
}
