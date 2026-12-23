// biome-ignore-all lint/a11y/useSemanticElements: the grid, its rows, its rowgroup and its
// column headers are divs wearing ARIA roles because the rule's alternative -- real table
// elements -- is not available in this DOM. The CSS would tolerate them (.tv-row and .tv-cell
// set display: flex, so the table display modes never apply), but the virtualizer's
// absolutely-positioned wrapper div sits between the rowgroup and the row and the HTML parser
// hoists a div out of a table. Converting means merging that wrapper into the row and giving
// the inline expanded panel a colspan cell.

import { Menu } from '@renderer/components/menu';
import { useToast } from '@renderer/components/toast';
import { useTransitionEffect } from '@renderer/hooks/useTransitionEffect';
import type { MongoEditApi } from '@renderer/results/components/edit/mongoEditLayer';
import { useComplexCellHover } from '@renderer/results/grid/complexCellHover';
import { ResultGridShell } from '@renderer/results/grid/resultGridShell';
import { useRowHeaderStop } from '@renderer/results/grid/useRowHeaderStop';
import { type DraftMarks, NO_DRAFT_MARKS } from '@renderer/results/values/mongoDraftMarks';
import type {
  FocusedCell,
  TableViewController
} from '@renderer/results/views/tableView/tableView.types';
import { useDateDisplayFormat } from '@renderer/utils/dateDisplayFormat';
import type React from 'react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isNumericColumn } from './columnAutoFit';
import { useTableMenus } from './menus/useTableMenus';
import { tableItemRenderer } from './rows/tableItemRenderer';
import { useTableRowSelection } from './rows/useTableRowSelection';
import { useTableVirtualizer } from './rows/useTableVirtualizer';
import { TableBars } from './tableBars';
import { TableHeaderRow } from './tableHeaderRow';
import { useTableColumnGeometry } from './useTableColumnSizing';
import { useTableEditLayer } from './useTableEditLayer';
import { useTableKeyboard } from './useTableKeyboard';
import { useTableSearchNavigation } from './useTableSearchNavigation';
import './tableView.css';

export const TableViewView = memo(function TableViewView({
  controller,
  editLayer,
  draftMarks = NO_DRAFT_MARKS
}: {
  controller: TableViewController;
  /** MongoDB's value edit, drawn in the anchored editor's layer over the cell. */
  editLayer?: MongoEditApi | undefined;
  /** The staged edits' marks, by `_id` key: a row compares its own by identity. */
  draftMarks?: DraftMarks | undefined;
}) {
  // Subscribe to date display format so cells re-render when the user changes it
  useDateDisplayFormat();
  const {
    // Data
    documents,
    startIndex,

    columns,
    columnWidths,
    pinnedColumns,
    pinnedLeftOffsets,
    lastPinnedColumn,

    // Sort
    sortState,
    handleSort,

    // Search
    showSearch,
    searchMode,
    toggleSearch,
    setShowSearch,

    // Search matches
    matchingDisplayIndices,
    searchMatchCount,
    matchesBefore,
    findMatchCol,
    findPageWithMatchCb,
    pendingSearchNavRef,

    // Row entries
    rowEntries,
    displayToVirtualIndex,
    displayToOriginalIndex,

    // Expanded rows
    expandedRows,
    expandedHeights,
    toggleRowExpansion,

    // Layout
    idxWidth,
    totalRowWidth,
    maxDisplayIndex,

    // Popover
    computePopoverPosition,

    // Props pass-through
    isEditable,
    editingPath,
    isSmall,
    currentPage,
    onValueEdit,
    onEditDocument,
    onPageChange,
    onFocusedDocChange,
    onTogglePreview,
    previewOpen,
    resultActions
  } = controller;

  const toast = useToast();

  const [focusedCell, setFocusedCell] = useState<FocusedCell | null>(null);

  const selection = useTableRowSelection(controller);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const layerHostRef = useRef<HTMLDivElement>(null);
  const scrollShadowRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const scrollShadowRafRef = useRef(0);

  // The hover preview of an object or array cell, every engine's (`complexCellHover.tsx`).
  const {
    onHover: handleCellHover,
    dismiss: handleCellHoverEnd,
    popover: hoverPopover
  } = useComplexCellHover({
    scrollContainerRef,
    isExpanded: (rowIndex) => expandedRows.has(rowIndex),
    computePosition: computePopoverPosition
  });

  // Clear selection on page or sort change. When the preview drawer is open,
  // focus the first row of the new page so the drawer keeps showing a document
  // instead of going blank after paging. Read previewOpen via a ref so toggling
  // the drawer doesn't itself clear selection/focus.
  const previewOpenRef = useRef(previewOpen);
  previewOpenRef.current = previewOpen;
  const clearSelection = selection.clear;
  /**
   * **A MOUNT is not a page change**, which is why the clear is a `useTransitionEffect`: the
   * selection lives in the controller so it survives a cross-panel move, and a move REMOUNTS this
   * view (`.wiki/pitfalls/react-state-dies-on-a-panel-move.md`), so a plain `useEffect` would
   * clear it again on arrival.
   */
  useTransitionEffect(() => {
    clearSelection();
  }, [currentPage, startIndex, controller.sortState, clearSelection]);
  /**
   * The focus seed DOES want its mount run: it is what stops the preview drawer going blank when
   * this view arrives with the drawer already open.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: `currentPage` and `controller.sortState` are TRIGGERS the body does not name — re-sorting keeps `startIndex` where it is while putting a different document in that row, so without them the drawer would keep showing the previous one.
  useEffect(() => {
    // Display indices are global (the first row of the page is `startIndex`, not 0),
    // so focus the page's first row by its global display index.
    setFocusedCell(previewOpenRef.current ? { row: startIndex, col: 0 } : null);
  }, [currentPage, startIndex, controller.sortState]);

  const { virtualizer, viewportHeight } = useTableVirtualizer(controller, scrollContainerRef);
  // The row numbers' one Tab stop.
  const rowHeaders = useRowHeaderStop(virtualizer, (index) => {
    const entry = rowEntries[index];
    return entry?.type === 'data' ? entry.displayIndex : undefined;
  });
  const editSide = useTableEditLayer({
    editLayer,
    editingPath,
    rowEntries,
    virtualizer,
    scrollContainerRef,
    layerHostRef,
    columns,
    setFocusedCell,
    isSmall,
    currentPage,
    pageSize: controller.pageSize,
    onPageChange
  });

  // Force the virtualizer to remeasure when an input to `estimateSize` changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: all three are TRIGGERS — `expandedHeights`, `isSmall` and `viewportHeight` are read by the virtualizer's own `estimateSize`, not by this body, so they are exactly the inputs biome cannot see. The virtualizer does not treat `estimateSize` as a dependency of its measurement cache (`getMeasurements` keys off `itemSizeCacheVersion`, which only `measure()` bumps), so without this a row expanded to a new height — or every row after a density change — would keep the height it was last estimated at.
  useEffect(() => {
    virtualizer.measure();
  }, [expandedHeights, isSmall, viewportHeight, virtualizer]);

  // The focused match's place among every page's matches, as the total counts them: the matches
  // of the pages before, then this page's (as the SQL grid's find bar).
  const currentSearchMatchIndex = useMemo(() => {
    if (searchMatchCount === 0 || !focusedCell) return -1;
    for (let i = matchingDisplayIndices.length - 1; i >= 0; i--) {
      if (matchingDisplayIndices[i]! <= focusedCell.row) return matchesBefore + i;
    }
    return -1;
  }, [matchingDisplayIndices, focusedCell, searchMatchCount, matchesBefore]);

  // Search navigation and the scroll shadow: `useTableSearchNavigation.ts`.
  const { navigateSearchMatch } = useTableSearchNavigation({
    searchMode,
    focusedCell,
    setFocusedCell,
    findMatchCol,
    displayToVirtualIndex,
    displayToOriginalIndex,
    virtualizer,
    scrollContainerRef,
    scrollShadowRef,
    scrollShadowRafRef,
    headerRef,
    columns,
    columnWidths,
    idxWidth,
    matchingDisplayIndices,
    expandedRows,
    pinnedColumns,
    pinnedLeftOffsets,
    onPageChange,
    onFocusedDocChange,
    pendingSearchNavRef,
    findPageWithMatchCb,
    currentPage,
    documents
  });

  /**
   * Which columns right-align, decided once per column rather than per cell.
   *
   * Derived in the VIEW because `isNumericColumn` lives in `columnAutoFit.tsx`, which is a
   * view module, and a controller may not import one. It is a pure function of two props, so a `useMemo` is the whole of what it needs.
   *
   * Keyed on `documents`, so loading another page re-derives it: a column that was all numbers
   * in the first fifty rows and turns out to hold a string in the next fifty stops being
   * right-aligned, which is the correct answer for what is now on screen.
   */
  const numericColumns = useMemo(() => {
    const numeric = new Set<string>();
    for (const column of columns) {
      if (isNumericColumn(documents.map((doc) => doc[column]))) numeric.add(column);
    }
    return numeric;
  }, [columns, documents]);

  // Clear the hover popover on expand/collapse.
  const handleToggleRowExpansion = useCallback(
    (rowIndex: number, column: string, value: unknown) => {
      toggleRowExpansion(rowIndex, column, value);
      handleCellHoverEnd();
    },
    [toggleRowExpansion, handleCellHoverEnd]
  );

  // Column geometry: `useTableColumnSizing.ts`.
  const sizing = useTableColumnGeometry(controller, scrollContainerRef);

  // Bound on the sticky row-index cell only, so clicking a data cell never selects.
  const handleRowMouseDown = useCallback(
    (e: React.MouseEvent, originalIndex: number, displayIndex: number) => {
      selection.onRowGesture(e, originalIndex, displayIndex);
    },
    [selection]
  );

  // Keyboard navigation: `useTableKeyboard.ts`.
  const { handleKeyDown } = useTableKeyboard({
    focusedCell,
    setFocusedCell,
    columns,
    rowEntries,
    startIndex,
    maxDisplayIndex,
    selection,
    displayToOriginalIndex,
    displayToVirtualIndex,
    virtualizer,
    isEditable,
    onValueEdit,
    handleToggleRowExpansion,
    toast,
    setShowSearch,
    onEditDocument,
    onTogglePreview,
    documents,
    resultActions
  });

  const handleCellMouseDown = useCallback((displayIndex: number, colIndex: number) => {
    setFocusedCell({ row: displayIndex, col: colIndex });
  }, []);

  const { contextMenu, contextMenuSections, handleContextMenu, headerMenu, headerMenuSections } =
    useTableMenus({ controller, selection, autoFitColumn: sizing.autoFitColumn });

  if (documents.length === 0) {
    return (
      <div className="flex items-center justify-center h-full text-foreground-tertiary">
        <p>No tabular data to display</p>
      </div>
    );
  }

  const renderItem = tableItemRenderer({
    controller,
    selection,
    focusedCell,
    numericColumns,
    draftMarks,
    rowHeaders,
    scrollContainerRef,
    handlers: {
      onContextMenu: handleContextMenu,
      onToggleExpansion: handleToggleRowExpansion,
      onExpandResizeStart: sizing.handleExpandResizeStart,
      onCellMouseDown: handleCellMouseDown,
      onRowMouseDown: handleRowMouseDown,
      onCellHover: handleCellHover,
      onCellHoverEnd: handleCellHoverEnd
    }
  });

  // The shell is every engine's: `resultGridShell.tsx`.
  return (
    <ResultGridShell
      onKeyDown={handleKeyDown}
      selectionMode={selection.count > 0}
      bars={
        <TableBars
          controller={controller}
          selection={selection}
          currentSearchMatchIndex={currentSearchMatchIndex}
          navigateSearchMatch={navigateSearchMatch}
        />
      }
      // The result's own menu on the empty places, as a SQL grid's.
      onBackgroundContextMenu={(e) => {
        if (!resultActions) return;
        e.preventDefault();
        contextMenu.open(e, { type: 'background', target: resultActions.target('background') });
      }}
      scrollShadowRef={scrollShadowRef}
      scrollContainerRef={scrollContainerRef}
      colCount={columns.length + 1}
      // Every loaded document and the header: a row's `aria-rowindex` is its place in all of them,
      // as in the SQL grid, so page 2 does not number its rows past the total.
      rowCount={documents.length + 1}
      totalRowWidth={totalRowWidth}
      header={
        <TableHeaderRow
          columns={columns}
          columnWidths={columnWidths}
          numericColumns={numericColumns}
          pinnedColumns={pinnedColumns}
          pinnedLeftOffsets={pinnedLeftOffsets}
          lastPinnedColumn={lastPinnedColumn}
          sortState={sortState}
          handleSort={handleSort}
          idxWidth={idxWidth}
          isSmall={isSmall}
          totalRowWidth={totalRowWidth}
          headerRef={headerRef}
          headerCellRefs={sizing.headerCellRefs}
          dragColumn={sizing.dragColumn}
          dropTarget={sizing.dropTarget}
          handleColDragStart={sizing.handleColDragStart}
          handleResizeStart={sizing.handleResizeStart}
          handleResizeDoubleClick={sizing.handleResizeDoubleClick}
          headerMenu={headerMenu}
          toggleSearch={toggleSearch}
          showSearch={showSearch}
        />
      }
      totalSize={virtualizer.getTotalSize()}
      items={virtualizer.getVirtualItems()}
      renderItem={renderItem}
      {...editSide}
      overlays={
        <>
          {/* Context Menu */}
          <Menu
            sections={contextMenuSections}
            position={contextMenu.position}
            open={contextMenu.isOpen}
            onClose={contextMenu.close}
          />

          {/* Header Context Menu (copy, pin, fit, sort) */}
          <Menu
            sections={headerMenuSections}
            position={headerMenu.position}
            open={headerMenu.isOpen}
            onClose={headerMenu.close}
          />

          {/* Hover popover for object/array preview */}
          {hoverPopover}
        </>
      }
    />
  );
});
