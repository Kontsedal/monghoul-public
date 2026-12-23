/**
 * The TableView's controller: one pipeline, documents to columns to sort to search to row entries.
 * `tableView.bridge.ts` pushes the props in and unwraps the signals. The 500ms config persist is a
 * pushed command (`onTableConfigChange`) owned by the hub. The pure helpers live in
 * `tableView.helpers.ts` and are re-exported here; search lives in `tableView.search.ts`.
 */

import {
  type CtrlApi,
  type Ctx,
  computed,
  debounced,
  defineController,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import type { Updater } from '@renderer/platform/viewTypes';
import {
  createDocumentSelection,
  type DocumentSelectionState
} from '@renderer/results/documentSelection';
import type { TableConfig } from '@shared/types';
import { createTableColumns } from './columns/tableColumns';
import { createTableRowEntries } from './rows/tableRowEntries';
import { getSortValue } from './tableView.helpers';
import { applyUpdater, createTableViewSearch } from './tableView.search';
import {
  INDEX_COL_WIDTH,
  INDEX_COL_WIDTH_SMALL,
  ROW_HEIGHT,
  ROW_HEIGHT_SMALL,
  type SortState,
  type TableViewProps
} from './tableView.types';

const TABLE_CONFIG_DEBOUNCE_MS = 500;

/**
 * The pure helpers live in `tableView.helpers.ts` and are re-exported here, so the
 * consumers' import path is unchanged.
 */
export {
  computePopoverPosition,
  estimateExpandedHeight,
  getCellDisplayText,
  getSortValue,
  isComplexValue,
  mergeColumnOrder
} from './tableView.helpers';

// Construction-seed props (read once by `useSession`); the rest are pushed live.

export interface TableViewControllerProps {
  data: unknown;
  currentPage: number;
  pageSize: number;
  isSmall: boolean;
  initialPinnedColumns?: string[];
  initialTableConfig?: TableConfig;
  /**
   * The result viewer's one selection, which the table and the tree share.
   * A view built on its own makes its own.
   */
  selection?: DocumentSelectionState;
}

/** Save the table's config 500ms after its last change, on a window close and on dispose. */
function persistTableConfig(
  ctx: Ctx,
  snapshot: ReadSignal<TableConfig>,
  onTableConfigChangeCmd: ReadSignal<((config: TableConfig) => unknown) | undefined>
): void {
  const persistConfig = debounced(snapshot, TABLE_CONFIG_DEBOUNCE_MS);
  let persistPrimed = false;
  /**
   * The last write the persist effect started, so a flush can be WAITED for rather than merely
   * begun. The hub's handler returns its mutation; `flush()` runs this effect synchronously
   * (olas: "flush() immediately emits the pending value"), so by the time `flush()` returns,
   * this holds the write it caused.
   */
  let lastConfigWrite: Promise<unknown> | undefined;
  ctx.effect(() => {
    const cfg = persistConfig.value; // track only the debounced settle
    if (!persistPrimed) {
      // The construction run reads the seed snapshot, which is never persisted.
      persistPrimed = true;
      return;
    }
    lastConfigWrite = Promise.resolve(onTableConfigChangeCmd.peek()?.(cfg)).catch(() => undefined);
  });

  /**
   * FLUSH the pending 500ms write. `flush()` is a no-op when nothing is pending, so a drain with
   * no in-window change writes nothing and the already-settled `lastConfigWrite` is free to
   * await.
   */
  const flushConfig = (): Promise<unknown> | undefined => {
    persistConfig.flush();
    return lastConfigWrite;
  };

  // The window's close path drains this: closing does not unmount React, so the dispose flush
  // below never runs for a quit. See `platform/services/pendingWrites.ts`.
  const unregisterFlush = ctx.deps.pendingWrites.register(flushConfig);

  ctx.onDispose(unregisterFlush);
  ctx.onDispose(() => {
    // Same flush on unmount. Registered LAST → runs FIRST on the LIFO teardown, while the
    // persist effect above is still subscribed to `persistConfig`.
    void flushConfig();
    persistConfig.dispose();
  });
}

export const tableViewController = defineController(
  (ctx: Ctx, props: TableViewControllerProps) => {
    // Pushed inputs, seeded at construction and kept live by the bridge. `data`, `currentPage`,
    // `pageSize` and `isSmall` are layout pushes; the callbacks and `totalPages` are passive.
    const data = signal<unknown>(props.data);
    const currentPage = signal<number>(props.currentPage);
    const pageSize = signal<number>(props.pageSize);
    const isSmall = signal<boolean>(props.isSmall);
    const totalPages = signal<number | undefined>(undefined);
    const onPageChangeCmd = signal<((page: number) => void) | undefined>(undefined);
    const onPinnedColumnsChangeCmd = signal<((columns: string[]) => void) | undefined>(undefined);
    const onTableConfigChangeCmd = signal<((config: TableConfig) => unknown) | undefined>(
      undefined
    );
    // The controller's view of the shared `pendingSearchNavRef`: the bridge pushes
    // `ref.current !== null` in the same layout effect, just before every `setCurrentPage`.
    const searchNavPending = signal<boolean>(false);

    const sortState = signal<SortState | null>(
      props.initialTableConfig?.sortColumn
        ? {
            column: props.initialTableConfig.sortColumn,
            direction: props.initialTableConfig.sortDirection ?? 'asc'
          }
        : null
    );

    const expandedRows = signal<Map<number, { column: string; value: unknown }>>(new Map());
    const expandedHeights = signal<Map<number, number>>(new Map());

    const rowHeight = computed(() => (isSmall.value ? ROW_HEIGHT_SMALL : ROW_HEIGHT));
    const idxWidth = computed(() => (isSmall.value ? INDEX_COL_WIDTH_SMALL : INDEX_COL_WIDTH));

    const documents = computed<Record<string, unknown>[]>(() => {
      const d = data.value;
      if (Array.isArray(d)) {
        return d.filter(
          (item): item is Record<string, unknown> => typeof item === 'object' && item !== null
        );
      }
      if (typeof d === 'object' && d !== null) return [d as Record<string, unknown>];
      return [];
    });

    const startIndex = computed(() => (currentPage.value - 1) * pageSize.value);
    const paginatedDocs = computed(() => {
      const si = startIndex.value;
      return documents.value.slice(si, si + pageSize.value);
    });

    const {
      columns,
      columnOrder,
      columnWidths,
      pinnedColumns,
      pinnedLeftOffsets,
      lastPinnedColumn,
      totalRowWidth,
      togglePinColumn,
      setColumnWidths,
      setColumnOrder
    } = createTableColumns({
      seed: props,
      data,
      paginatedDocs,
      idxWidth,
      onPinnedColumnsChangeCmd
    });

    const sortedIndexedDocs = computed(() => {
      const indexed = paginatedDocs.value.map((doc, i) => ({ doc, pageOffset: i }));
      const ss = sortState.value;
      if (!ss) return indexed;

      const { column, direction } = ss;
      return [...indexed].sort((a, b) => {
        const aVal = getSortValue(a.doc[column]);
        const bVal = getSortValue(b.doc[column]);

        if (aVal === null && bVal === null) return 0;
        if (aVal === null) return 1;
        if (bVal === null) return -1;

        let cmp = 0;
        if (typeof aVal === 'number' && typeof bVal === 'number') {
          cmp = aVal - bVal;
        } else if (typeof aVal === 'boolean' && typeof bVal === 'boolean') {
          cmp = aVal === bVal ? 0 : aVal ? -1 : 1;
        } else {
          cmp = String(aVal).localeCompare(String(bVal));
        }

        return direction === 'asc' ? cmp : -cmp;
      });
    });

    const sortedDocs = computed(() => sortedIndexedDocs.value.map((d) => d.doc));

    /**
     * The debounced term, the Web-Worker index, the dimming / cell-match projections and the
     * cross-page match navigation. It hangs off this pipeline rather than flowing through it —
     * nothing below reads a search value — so it is constructed here, once the rows it matches
     * against exist. `clearSearch` is the page/sort transition's half; the decision stays below,
     * because only the controller sees the pushed `searchNavPending` flag.
     */
    const {
      searchInput,
      searchTerm,
      searchMode,
      showSearch,
      dimmedOriginalIndices,
      matchingDisplayIndices,
      cellMatchKeys,
      cellMatchMap,
      searchMatchCount,
      matchesBefore,
      handleSearchInput,
      toggleSearch,
      setSearchInput,
      setSearchTerm,
      setShowSearch,
      findMatchCol,
      findPageWithMatchCb,
      clearSearch
    } = createTableViewSearch(ctx, {
      documents,
      sortedIndexedDocs,
      startIndex,
      columns,
      data,
      pageSize,
      totalPages,
      onPageChangeCmd
    });

    const { rowEntries, displayToVirtualIndex, displayToOriginalIndex } = createTableRowEntries({
      sortedIndexedDocs,
      startIndex,
      expandedRows
    });

    /** Document indices on the current page, in visual (post-sort) order. */
    const pageDocumentIndices = computed<number[]>(() =>
      sortedIndexedDocs.value.map((d) => startIndex.value + d.pageOffset)
    );

    const maxDisplayIndex = computed(() => startIndex.value + sortedIndexedDocs.value.length - 1);

    // The page and sort reset, one transition (`pageSize` is not tracked). Expanded rows clear on
    // every change; search clears unless the search-nav flag is set, and a sort never sets it.
    let prevPage = props.currentPage;
    let prevSort = sortState.peek();
    ctx.effect(() => {
      const p = currentPage.value;
      const s = sortState.value;
      if (p === prevPage && s === prevSort) return; // fires only on a real page/sort change
      prevPage = p;
      prevSort = s;
      const isSearchNav = searchNavPending.peek();
      searchNavPending.set(false); // consume the one-shot flag either way (peek → no re-trigger)
      // Unconditional: clear expanded rows + heights.
      expandedRows.set(new Map());
      expandedHeights.set(new Map());
      // Conditional: clear search only on a user page change / a sort.
      if (!isSearchNav) clearSearch();
    });

    const tableConfigSnapshot = computed<TableConfig>(() => ({
      pinnedColumns: Array.from(pinnedColumns.value),
      columnOrder: columnOrder.value ?? undefined,
      columnWidths:
        columnWidths.value.size > 0 ? Object.fromEntries(columnWidths.value) : undefined,
      sortColumn: sortState.value?.column ?? null,
      sortDirection: sortState.value?.direction ?? null
    }));
    persistTableConfig(ctx, tableConfigSnapshot, onTableConfigChangeCmd);

    const handleSort = (column: string): void => {
      // The `wasDraggingRef` drag-suppression guard is in the bridge (a view-interaction ref).
      const prev = sortState.peek();
      if (prev?.column === column) {
        if (prev.direction === 'asc') sortState.set({ column, direction: 'desc' });
        else sortState.set(null);
      } else {
        sortState.set({ column, direction: 'asc' });
      }
    };

    /** The header menu's sort rows: one direction, or `null` to end the sort. */
    const setSort = (column: string, direction: 'asc' | 'desc' | null): void => {
      sortState.set(direction === null ? null : { column, direction });
    };

    const toggleRowExpansion = (rowIndex: number, column: string, value: unknown): void => {
      const next = new Map(expandedRows.peek());
      if (next.has(rowIndex)) {
        next.delete(rowIndex);
        const h = expandedHeights.peek();
        if (h.has(rowIndex)) {
          const nh = new Map(h);
          nh.delete(rowIndex);
          expandedHeights.set(nh);
        }
      } else {
        next.set(rowIndex, { column, value });
      }
      expandedRows.set(next);
    };

    // React-`setState`-shaped members the view drives (adapted, see the header).
    const setExpandedRows = (
      updater: Updater<Map<number, { column: string; value: unknown }>>
    ): void => {
      expandedRows.set(applyUpdater(updater, expandedRows.peek()));
    };
    const setExpandedHeights = (updater: Updater<Map<number, number>>): void => {
      expandedHeights.set(applyUpdater(updater, expandedHeights.peek()));
    };

    const getSelectedDocs = (selectedRows: ReadonlySet<number>): Record<string, unknown>[] => {
      const si = startIndex.peek();
      return sortedIndexedDocs
        .peek()
        .filter((d) => selectedRows.has(si + d.pageOffset))
        .map((d) => d.doc);
    };

    /**
     * The multi-select's state: the result viewer's, shared with the other document view and
     * bound to the result's generation (`documentSelection.ts`). The gestures
     * that write it stay in React.
     */
    const selection = props.selection ?? createDocumentSelection();
    // The anchor is a position in the other view's order: a range starts afresh.
    selection.setAnchor(null);

    return {
      // Pushed-input setters (bridge writes these).
      setData: (v: unknown) => data.set(v),
      setCurrentPage: (v: number) => currentPage.set(v),
      setPageSize: (v: number) => pageSize.set(v),
      setIsSmall: (v: boolean) => isSmall.set(v),
      setTotalPages: (v: number | undefined) => totalPages.set(v),
      setOnPageChange: (fn: ((page: number) => void) | undefined) => onPageChangeCmd.set(fn),
      setOnPinnedColumnsChange: (fn: ((columns: string[]) => void) | undefined) =>
        onPinnedColumnsChangeCmd.set(fn),
      setOnTableConfigChange: (fn: ((config: TableConfig) => void) | undefined) =>
        onTableConfigChangeCmd.set(fn),
      // The bridge pushes `pendingSearchNavRef.current !== null` right before setCurrentPage.
      setSearchNavPending: (v: boolean) => searchNavPending.set(v),

      // State / computeds the view reads (via the bridge's `use()`).
      documents,
      paginatedDocs,
      sortedIndexedDocs,
      sortedDocs,
      startIndex,
      columns,
      columnWidths,
      pinnedColumns,
      pinnedLeftOffsets,
      lastPinnedColumn,
      columnOrder,
      sortState,
      searchInput,
      searchTerm,
      showSearch,
      searchMode,
      dimmedOriginalIndices,
      matchingDisplayIndices,
      cellMatchMap,
      cellMatchKeys,
      searchMatchCount,
      matchesBefore,
      rowEntries,
      displayToVirtualIndex,
      displayToOriginalIndex,
      expandedRows,
      expandedHeights,
      pageDocumentIndices,
      selection,
      rowHeight,
      idxWidth,
      totalRowWidth,
      maxDisplayIndex,

      // Commands.
      togglePinColumn,
      handleSort,
      setSort,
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
  },
  { name: 'tableView' }
);

export type TableViewApi = CtrlApi<typeof tableViewController>;
export type { TableViewProps };
