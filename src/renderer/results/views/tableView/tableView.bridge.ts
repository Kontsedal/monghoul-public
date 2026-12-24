/**
 * Unwraps `tableViewController`'s signals into the plain-value `TableViewController` the view
 * expects, and pushes the props in as inputs. It also mints the four contract refs, because a React
 * ref cannot live in an olas controller. Every command is a `useCallback` over the stable `api`:
 * `VirtualRow` and `TreeRow` are `memo()`-wrapped with comparators that skip callback props, so a
 * row keeps its old callbacks, which is safe only while those callbacks never change.
 */
import { useValue } from '@kontsedal/olas-react';
import type { DocumentSelectionHandle } from '@renderer/results/documentSelection';
import {
  computePopoverPosition,
  type TableViewApi
} from '@renderer/results/views/tableView/tableView.controller';
import type {
  TableViewController,
  TableViewProps
} from '@renderer/results/views/tableView/tableView.types';
import type { TableConfig } from '@shared/types';
import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';

/** The controller's commands as stable callbacks, for the reason in the header. */
function useTableCommands(api: TableViewApi) {
  const setSort = useCallback(
    (column: string, direction: 'asc' | 'desc' | null) => api.setSort(column, direction),
    [api]
  );
  const togglePinColumn = useCallback((column: string) => api.togglePinColumn(column), [api]);
  const toggleRowExpansion = useCallback(
    (rowIndex: number, column: string, value: unknown) =>
      api.toggleRowExpansion(rowIndex, column, value),
    [api]
  );
  const handleSearchInput = useCallback((value: string) => api.handleSearchInput(value), [api]);
  const toggleSearch = useCallback(() => api.toggleSearch(), [api]);
  const setSearchInput = useCallback(
    (v: React.SetStateAction<string>) => api.setSearchInput(v),
    [api]
  );
  const setSearchTerm = useCallback(
    (v: React.SetStateAction<string>) => api.setSearchTerm(v),
    [api]
  );
  const setShowSearch = useCallback(
    (v: React.SetStateAction<boolean>) => api.setShowSearch(v),
    [api]
  );
  const setColumnWidths = useCallback(
    (v: React.SetStateAction<Map<string, number>>) => api.setColumnWidths(v),
    [api]
  );
  const setColumnOrder = useCallback(
    (v: React.SetStateAction<string[] | null>) => api.setColumnOrder(v),
    [api]
  );
  const setExpandedRows = useCallback(
    (v: React.SetStateAction<Map<number, { column: string; value: unknown }>>) =>
      api.setExpandedRows(v),
    [api]
  );
  const setExpandedHeights = useCallback(
    (v: React.SetStateAction<Map<number, number>>) => api.setExpandedHeights(v),
    [api]
  );
  const findMatchCol = useCallback((displayIdx: number) => api.findMatchCol(displayIdx), [api]);
  const findPageWithMatchCb = useCallback(
    (fromPage: number, direction: 'next' | 'prev') => api.findPageWithMatchCb(fromPage, direction),
    [api]
  );
  const getSelectedDocs = useCallback(
    (selectedRows: ReadonlySet<number>) => api.getSelectedDocs(selectedRows),
    [api]
  );

  return {
    setSort,
    togglePinColumn,
    toggleRowExpansion,
    handleSearchInput,
    toggleSearch,
    setSearchInput,
    setSearchTerm,
    setShowSearch,
    setColumnWidths,
    setColumnOrder,
    setExpandedRows,
    setExpandedHeights,
    findMatchCol,
    findPageWithMatchCb,
    getSelectedDocs
  };
}

/**
 * The selection's state lives in the controller so a cross-panel move keeps it — this unwraps
 * the two signals (so a click re-renders the rows) and hands the mutators straight through:
 * they are created once per member, so they cost the memo below nothing.
 */
function useSelectionHandle(api: TableViewApi): DocumentSelectionHandle {
  const selectedRows = useValue(api.selection.selected);
  const selectionCount = useValue(api.selection.count);
  const selectionAnchor = useValue(api.selection.anchor);
  return useMemo<DocumentSelectionHandle>(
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
}

export function useTableViewBridge(api: TableViewApi, props: TableViewProps): TableViewController {
  const {
    data,
    currentPage = 1,
    pageSize = 50,
    isSmall = false,
    totalPages,
    onPageChange,
    onValueEdit,
    isEditable = false,
    editingPath = null,
    onEditDocument,
    onPinnedColumnsChange,
    onTableConfigChange,
    onFocusedDocChange,
    onTogglePreview,
    previewOpen = false,
    resultActions,
    resultGeneration = ''
  } = props;

  // The view writes it after a column drag; `handleSort` reads it to swallow the mouseup click.
  const wasDraggingRef = useRef(false);
  // With the show-then-focus effect the view does not have.
  const searchInputRef = useRef<HTMLInputElement>(null);
  // A no-op: the real timer is the controller's `debounced()`, so the view's `clearTimeout` on it
  // is harmless.
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The view sets it before driving `onPageChange`, so the controller's reset keeps the term.
  const pendingSearchNavRef = useRef<'next' | 'prev' | null>(null);

  // Layout pushes: these feed render-time `rowEntries`, `columns` and layout values, and the page
  // reset must run before paint.
  useLayoutEffect(() => {
    api.setData(data);
  }, [api, data]);
  useLayoutEffect(() => {
    api.setPageSize(pageSize);
  }, [api, pageSize]);
  useLayoutEffect(() => {
    api.setIsSmall(isSmall);
  }, [api, isSmall]);
  // Layout: push the shared-ref nav flag FIRST, then `currentPage` — so the flag is in place when
  // `currentPage.set(...)` re-runs the controller's reset transition synchronously.
  useLayoutEffect(() => {
    api.setSearchNavPending(pendingSearchNavRef.current !== null);
    api.setCurrentPage(currentPage);
  }, [api, currentPage]);
  // Passive: handler-only reads.
  useEffect(() => {
    api.setTotalPages(totalPages);
  }, [api, totalPages]);
  useEffect(() => {
    api.setOnPageChange(onPageChange);
  }, [api, onPageChange]);
  useEffect(() => {
    api.setOnPinnedColumnsChange(onPinnedColumnsChange);
  }, [api, onPinnedColumnsChange]);
  useEffect(() => {
    api.setOnTableConfigChange(onTableConfigChange as ((config: TableConfig) => void) | undefined);
  }, [api, onTableConfigChange]);

  // The drag-suppression guard rides here (it reads the bridge-owned `wasDraggingRef`).
  const handleSort = useCallback(
    (column: string) => {
      if (wasDraggingRef.current) return;
      api.handleSort(column);
    },
    [api]
  );
  const {
    setSort,
    togglePinColumn,
    toggleRowExpansion,
    handleSearchInput,
    toggleSearch,
    setSearchInput,
    setSearchTerm,
    setShowSearch,
    setColumnWidths,
    setColumnOrder,
    setExpandedRows,
    setExpandedHeights,
    findMatchCol,
    findPageWithMatchCb,
    getSelectedDocs
  } = useTableCommands(api);

  // The view computes its own `currentSearchMatchIndex` and `navigateSearchMatch` (they are
  // virtualizer-bound); these stubs keep the contract shape. `currentSearchMatchIndex` is inlined
  // as the literal `-1` below.
  const navigateSearchMatch = useCallback((_direction: 'next' | 'prev') => {}, []);

  // Showing the search bar focuses its input: a DOM side effect, so it lives here.
  const showSearch = useValue(api.showSearch);
  useEffect(() => {
    if (showSearch) searchInputRef.current?.focus();
  }, [showSearch]);

  const documents = useValue(api.documents);
  const paginatedDocs = useValue(api.paginatedDocs);
  const sortedIndexedDocs = useValue(api.sortedIndexedDocs);
  const sortedDocs = useValue(api.sortedDocs);
  const startIndex = useValue(api.startIndex);
  const columns = useValue(api.columns);
  const columnWidths = useValue(api.columnWidths);
  const pinnedColumns = useValue(api.pinnedColumns);
  const pinnedLeftOffsets = useValue(api.pinnedLeftOffsets);
  const lastPinnedColumn = useValue(api.lastPinnedColumn);
  const columnOrder = useValue(api.columnOrder);
  const sortState = useValue(api.sortState);
  const searchInput = useValue(api.searchInput);
  const searchTerm = useValue(api.searchTerm);
  const searchMode = useValue(api.searchMode);
  const dimmedOriginalIndices = useValue(api.dimmedOriginalIndices);
  const matchingDisplayIndices = useValue(api.matchingDisplayIndices);
  const cellMatchMap = useValue(api.cellMatchMap);
  const cellMatchKeys = useValue(api.cellMatchKeys);
  const searchMatchCount = useValue(api.searchMatchCount);
  const matchesBefore = useValue(api.matchesBefore);
  const rowEntries = useValue(api.rowEntries);
  const displayToVirtualIndex = useValue(api.displayToVirtualIndex);
  const displayToOriginalIndex = useValue(api.displayToOriginalIndex);
  const expandedRows = useValue(api.expandedRows);
  const expandedHeights = useValue(api.expandedHeights);
  const pageDocumentIndices = useValue(api.pageDocumentIndices);
  const selection = useSelectionHandle(api);
  const rowHeight = useValue(api.rowHeight);
  const idxWidth = useValue(api.idxWidth);
  const totalRowWidth = useValue(api.totalRowWidth);
  const maxDisplayIndex = useValue(api.maxDisplayIndex);

  // `TableViewView` is memoised on this one object, so every value, command, ref and
  // pass-through prop must be in the dependency array. `searchInput`, `showSearch` and
  // `expandedHeights` can move alone, and a worker index reply moves the match members without
  // moving the term.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `api` is this hook's PARAMETER, not an outer-scope value — keeping it in the list is what makes the controller object follow a member swap. Biome's rule cannot see the difference.
  return useMemo<TableViewController>(
    () => ({
      // Data
      documents,
      paginatedDocs,
      sortedIndexedDocs,
      sortedDocs,
      startIndex,

      columns,
      columnWidths,
      setColumnWidths,
      pinnedColumns,
      pinnedLeftOffsets,
      lastPinnedColumn,
      togglePinColumn,

      // Column order
      columnOrder,
      setColumnOrder,

      // Sort
      sortState,
      handleSort,
      setSort,
      wasDraggingRef,

      // Search
      searchInput,
      searchTerm,
      showSearch,
      searchMode,
      handleSearchInput,
      toggleSearch,
      setSearchInput,
      setSearchTerm,
      setShowSearch,
      searchInputRef,
      searchDebounceRef,

      // Search matches
      dimmedOriginalIndices,
      matchingDisplayIndices,
      cellMatchMap,
      cellMatchKeys,
      searchMatchCount,
      matchesBefore,
      currentSearchMatchIndex: -1,
      findMatchCol,
      findPageWithMatchCb,
      navigateSearchMatch,
      pendingSearchNavRef,

      // Row entries (for virtualizer)
      rowEntries,
      displayToVirtualIndex,
      displayToOriginalIndex,

      // Expanded rows
      expandedRows,
      setExpandedRows,
      expandedHeights,
      setExpandedHeights,
      toggleRowExpansion,

      // Selection data
      pageDocumentIndices,
      getSelectedDocs,
      selection,

      // Layout
      rowHeight,
      idxWidth,
      totalRowWidth,
      maxDisplayIndex,

      // Popover
      computePopoverPosition,

      // Props pass-through
      data,
      isEditable,
      editingPath,
      isSmall,
      currentPage,
      pageSize,
      onValueEdit,
      onEditDocument,
      onPinnedColumnsChange,
      totalPages,
      onPageChange,
      onFocusedDocChange,
      onTogglePreview,
      previewOpen,
      resultActions,
      resultGeneration
    }),
    [
      api,
      documents,
      paginatedDocs,
      sortedIndexedDocs,
      sortedDocs,
      startIndex,
      columns,
      columnWidths,
      setColumnWidths,
      pinnedColumns,
      pinnedLeftOffsets,
      lastPinnedColumn,
      togglePinColumn,
      columnOrder,
      setColumnOrder,
      sortState,
      handleSort,
      setSort,
      searchInput,
      searchTerm,
      showSearch,
      searchMode,
      handleSearchInput,
      toggleSearch,
      setSearchInput,
      setSearchTerm,
      setShowSearch,
      dimmedOriginalIndices,
      matchingDisplayIndices,
      cellMatchMap,
      cellMatchKeys,
      searchMatchCount,
      matchesBefore,
      findMatchCol,
      findPageWithMatchCb,
      navigateSearchMatch,
      rowEntries,
      displayToVirtualIndex,
      displayToOriginalIndex,
      expandedRows,
      setExpandedRows,
      expandedHeights,
      setExpandedHeights,
      toggleRowExpansion,
      pageDocumentIndices,
      getSelectedDocs,
      selection,
      rowHeight,
      idxWidth,
      totalRowWidth,
      maxDisplayIndex,
      data,
      isEditable,
      editingPath,
      isSmall,
      currentPage,
      pageSize,
      onValueEdit,
      onEditDocument,
      onPinnedColumnsChange,
      totalPages,
      onPageChange,
      onFocusedDocChange,
      onTogglePreview,
      previewOpen,
      resultActions,
      resultGeneration
    ]
  );
}
