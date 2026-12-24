import { Menu } from '@renderer/components/menu';
import { useToast } from '@renderer/components/toast';
import type { MongoEditApi } from '@renderer/results/components/edit/mongoEditLayer';
import { SelectionBar } from '@renderer/results/components/selectionBar';
import { keepEditedRows } from '@renderer/results/grid/anchoredEditor/keepEditedRows';
import { useDocumentSelection } from '@renderer/results/hooks/useDocumentSelection';
import {
  type DraftMarks,
  markOfDocument,
  NO_DRAFT_MARKS
} from '@renderer/results/values/mongoDraftMarks';
import type { TreeViewController } from '@renderer/results/views/treeView/treeView.types';
import { useDateDisplayFormat } from '@renderer/utils/dateDisplayFormat';
import { useVirtualizer } from '@tanstack/react-virtual';
import type React from 'react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { MIN_KEY_AREA_WIDTH, ROW_HEIGHT } from './constants';
import { TreeHeader } from './treeHeader';
import { TreeRow } from './treeRow';
import { TreeSearchBar } from './treeSearchBar';
import { StickyOverlay } from './treeStickyOverlay';
import { injectStyles } from './treeView.styles';
import { useTreeEditLayer } from './useTreeEditLayer';
import { useTreeFocusedRow } from './useTreeFocusedRow';
import { useTreeKeyboard } from './useTreeKeyboard';
import { useTreeKeyColumn } from './useTreeKeyColumn';
import { useTreeMatchNavigation } from './useTreeMatchNavigation';
import { useTreeRowMenu } from './useTreeRowMenu';

export interface TreeViewViewProps {
  controller: TreeViewController;
  /** MongoDB's value edit, drawn in the anchored editor's layer over the row's value. */
  editLayer?: MongoEditApi | undefined;
  /** The density of the layer's field. */
  isSmall?: boolean;
  /** The staged edits' marks, by `_id` key: a row compares its own by identity. */
  draftMarks?: DraftMarks | undefined;
}

export const TreeViewView = memo((props: TreeViewViewProps) => {
  const { controller, editLayer, isSmall } = props;
  const draftMarks = props.draftMarks ?? NO_DRAFT_MARKS;
  // Subscribe to date display format so rendered values refresh when changed
  useDateDisplayFormat();
  const {
    flatRows,
    selection: selectionState,
    pageDocumentIndices,
    getSelectedDocs,
    onToggle,
    onExpandAll,
    onCollapseAll,
    searchInput,
    onSearchInput,
    onFlushSearch,
    showSearch,
    onToggleSearch,
    highlightTerm,
    matchCount,
    otherPageMatches,
    stickyHeaders,
    onToggleStickyHeaders,
    onValueEdit,
    isEditable,
    editingPath,
    onEditDocument,
    keyColWidth,
    onKeyColWidthChange,
    onTogglePreview,
    resultActions
  } = controller;

  // Inject CSS once
  useEffect(() => {
    injectStyles();
  }, []);

  const [focusedIndex, setFocusedIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);

  const parentRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pendingSearchNavRef = useRef<'next' | 'prev' | null>(null);

  const toast = useToast();

  // Multi-select. Documents on a page are always in ascending index order (the
  // tree can't be sorted), so visual order and document index are the same
  // number and a Shift range is just the integers in between.
  const selection = useDocumentSelection({
    state: selectionState,
    resolveRange: useCallback((fromOrder: number, toOrder: number) => {
      const [low, high] = fromOrder <= toOrder ? [fromOrder, toOrder] : [toOrder, fromOrder];
      const out: number[] = [];
      for (let i = low; i <= high; i++) out.push(i);
      return out;
    }, []),
    pageDocumentIndices,
    getSelectedDocs,
    actions: resultActions,
    // A plain click expands/collapses the row, so only Ctrl/Cmd and Shift select.
    plainClickSelects: false
  });
  const selectionMode = selection.count > 0;

  const { isNarrow, maxKeyColWidth, handleResizeStart, handleResizeKey } = useTreeKeyColumn({
    containerRef,
    keyColWidth,
    onKeyColWidthChange
  });

  // Focus search input when shown
  useEffect(() => {
    if (showSearch) {
      searchInputRef.current?.focus();
    }
  }, [showSearch]);

  useTreeFocusedRow({
    controller,
    selection,
    focusedIndex,
    setFocusedIndex,
    pendingSearchNavRef
  });

  const virtualizer = useVirtualizer({
    count: flatRows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
    // The edited row stays drawn when it scrolls out.
    rangeExtractor: keepEditedRows([
      editingPath === null ? -1 : flatRows.findIndex((r) => r.path === editingPath)
    ])
  });
  const editSide = useTreeEditLayer({
    editLayer,
    isSmall: isSmall === true,
    controller,
    virtualizer,
    containerRef,
    parentRef,
    setFocusedIndex
  });

  const { currentMatchIndex, currentMatchRowIndex, navigateToMatch } = useTreeMatchNavigation({
    controller,
    focusedIndex,
    setFocusedIndex,
    virtualizer,
    pendingSearchNavRef
  });

  const handleDoubleClick = useCallback(
    (path: string, value: unknown) => {
      onValueEdit?.(path, value);
    },
    [onValueEdit]
  );

  const { contextMenu, contextMenuSections, handleContextMenu } = useTreeRowMenu(
    controller,
    selection
  );

  const handleRowClick = useCallback((index: number) => {
    setFocusedIndex(index);
  }, []);

  /**
   * A pinned header does what its row does (focus and collapse), then scrolls that row to the top
   * so the collapse is visible. A click in the band must not reach the rows underneath. The
   * container takes focus afterwards, because collapsing removes this button from the sticky chain,
   * and focus on `<body>` would leave the arrow keys dead.
   */
  const handleStickyHeaderClick = useCallback(
    (rowIdx: number) => {
      const row = flatRows[rowIdx];
      if (!row) return;
      setFocusedIndex(rowIdx);
      onToggle(row.path);
      virtualizer.scrollToIndex(rowIdx, { align: 'start' });
      containerRef.current?.focus();
    },
    [flatRows, onToggle, virtualizer]
  );

  // Every row carries its owning document, so a modifier click on a nested field
  // selects that field's document — no need to hunt for the header.
  const handleSelectGesture = useCallback(
    (e: React.MouseEvent, documentIndex: number) =>
      selection.onRowGesture(e, documentIndex, documentIndex),
    [selection]
  );

  // Keyboard navigation: `useTreeKeyboard.ts`.
  const { handleKeyDown } = useTreeKeyboard({
    focusedIndex,
    setFocusedIndex,
    flatRows,
    virtualizer,
    selection,
    selectionMode,
    toast,
    showSearch,
    onToggleSearch,
    onEditDocument,
    onTogglePreview,
    onToggle,
    resultActions
  });

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <div
      ref={containerRef}
      role="treegrid"
      data-testid="tree-view-container"
      className="h-full flex flex-col overflow-hidden"
      onKeyDown={handleKeyDown}
      tabIndex={0}
      style={{ outline: 'none' }}
    >
      {selectionMode && (
        <SelectionBar
          count={selection.count}
          noun="document"
          allSelected={selection.allOnPageSelected}
          onSelectAll={selection.selectAllOnPage}
          onCopy={selection.copySelected}
          onDiff={selection.showDiff}
          onDelete={selection.canDelete ? selection.deleteSelected : undefined}
          deleteDisabledReason={selection.deleteDisabledReason}
          onCancel={selection.clear}
        />
      )}

      {/* Search bar */}
      {showSearch && (
        <TreeSearchBar
          searchInputRef={searchInputRef}
          searchInput={searchInput}
          onSearchInput={onSearchInput}
          onFlushSearch={onFlushSearch}
          onToggleSearch={onToggleSearch}
          highlightTerm={highlightTerm}
          matchCount={matchCount}
          otherPageMatches={otherPageMatches}
          currentMatchIndex={currentMatchIndex}
          navigateToMatch={navigateToMatch}
        />
      )}

      {/* Column header + toolbar */}
      <TreeHeader
        keyColWidth={keyColWidth}
        isNarrow={isNarrow}
        showSearch={showSearch}
        stickyHeaders={stickyHeaders}
        selectionMode={selectionMode}
        onExpandAll={onExpandAll}
        onCollapseAll={onCollapseAll}
        onToggleSearch={onToggleSearch}
        onToggleStickyHeaders={onToggleStickyHeaders}
        onResizeStart={handleResizeStart}
        onResizeKey={handleResizeKey}
        keyColMin={MIN_KEY_AREA_WIDTH}
        keyColMax={maxKeyColWidth}
      />

      {/* Virtualized content with sticky headers */}
      <div className="flex-1 overflow-hidden relative">
        {/* Multi-level sticky header overlays */}
        {stickyHeaders && (
          <StickyOverlay
            scrollRef={parentRef}
            flatRows={flatRows}
            keyColWidth={keyColWidth}
            hideType={isNarrow}
            indent={isNarrow ? 10 : 16}
            selectionMode={selectionMode}
            selectedDocs={selection.selected}
            onHeaderClick={handleStickyHeaderClick}
          />
        )}

        {/* Scroll container */}
        <div ref={parentRef} className="h-full overflow-auto">
          <div
            style={{
              height: virtualizer.getTotalSize(),
              width: '100%',
              position: 'relative'
            }}
          >
            {virtualItems.map((virtualItem) => {
              const row = flatRows[virtualItem.index];
              if (!row) return null;
              return (
                <div
                  key={row.id}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: virtualItem.size,
                    transform: `translateY(${virtualItem.start}px)`
                  }}
                >
                  <TreeRow
                    row={row}
                    isFocused={focusedIndex === virtualItem.index}
                    isCurrentMatch={currentMatchRowIndex === virtualItem.index}
                    keyColWidth={keyColWidth}
                    hideType={isNarrow}
                    indent={isNarrow ? 10 : 16}
                    onToggle={onToggle}
                    onClick={handleRowClick}
                    onDoubleClick={isEditable ? handleDoubleClick : undefined}
                    onContextMenu={handleContextMenu}
                    isEditable={isEditable}
                    rowIndex={virtualItem.index}
                    searchTerm={highlightTerm}
                    selectionMode={selectionMode}
                    isSelected={selection.selected.has(row.documentIndex)}
                    onSelectGesture={handleSelectGesture}
                    onCheckboxClick={selection.toggle}
                    draftMark={markOfDocument(draftMarks, row.document)}
                  />
                </div>
              );
            })}
          </div>
        </div>
        {editSide}
      </div>

      {/* Context Menu */}
      <Menu
        sections={contextMenuSections}
        position={contextMenu.position}
        open={contextMenu.isOpen}
        onClose={contextMenu.close}
      />
    </div>
  );
});

TreeViewView.displayName = 'TreeViewView';
