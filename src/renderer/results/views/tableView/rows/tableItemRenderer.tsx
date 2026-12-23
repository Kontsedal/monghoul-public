/**
 * Draws one virtual item of the table: a document's row, or the panel of its expanded cell.
 *
 * It is a plain function and not a component, so the row group's children keep their keys and
 * `VirtualRow` keeps its own memo.
 */
import { ExpandedGridRow } from '@renderer/results/grid/expandedGridRow';
import type { DocumentSelection } from '@renderer/results/hooks/useDocumentSelection';
import { editedCell } from '@renderer/results/resultViewer.inlineEdit';
import { type DraftMarks, markOfDocument } from '@renderer/results/values/mongoDraftMarks';
import type {
  ContextData,
  FocusedCell,
  TableViewController
} from '@renderer/results/views/tableView/tableView.types';
import type { VirtualItem } from '@tanstack/react-virtual';
import type React from 'react';
import type { RefObject } from 'react';
import { NestedDataViewer } from '../nestedDataViewer';
import { VirtualRow } from '../virtualRow';

export interface TableItemHandlers {
  onContextMenu: (e: React.MouseEvent, data: ContextData) => void;
  onToggleExpansion: (rowIndex: number, column: string, value: unknown) => void;
  onExpandResizeStart: (e: React.MouseEvent, originalIndex: number, height: number) => void;
  onCellMouseDown: (displayIndex: number, colIndex: number) => void;
  onRowMouseDown: (e: React.MouseEvent, originalIndex: number, displayIndex: number) => void;
  onCellHover: (column: string, value: unknown, rect: DOMRect, rowIndex: number) => void;
  onCellHoverEnd: () => void;
}

export function tableItemRenderer({
  controller,
  selection,
  focusedCell,
  numericColumns,
  draftMarks,
  rowHeaders,
  scrollContainerRef,
  handlers
}: {
  controller: TableViewController;
  selection: DocumentSelection;
  focusedCell: FocusedCell | null;
  numericColumns: Set<string>;
  draftMarks: DraftMarks;
  /** The row numbers' one Tab stop. */
  rowHeaders: { stop: number | null; onFocus: (displayIndex: number) => void };
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  handlers: TableItemHandlers;
}): (virtualItem: VirtualItem) => React.ReactNode {
  const {
    rowEntries,
    sortedIndexedDocs,
    startIndex,
    columns,
    columnWidths,
    pinnedLeftOffsets,
    lastPinnedColumn,
    searchMode,
    dimmedOriginalIndices,
    cellMatchMap,
    cellMatchKeys,
    isSmall,
    isEditable,
    editingPath,
    onValueEdit,
    resultActions,
    resultGeneration
  } = controller;

  return function renderItem(virtualItem) {
    const entry = rowEntries[virtualItem.index];
    if (!entry) return null;

    if (entry.type === 'expanded') {
      const viewportWidth = scrollContainerRef.current?.clientWidth ?? 400;
      const expandedDoc = sortedIndexedDocs.find(
        (d) => startIndex + d.pageOffset === entry.originalIndex
      )?.doc;
      return (
        <ExpandedGridRow
          key={`expanded-${entry.originalIndex}`}
          item={virtualItem}
          rowIndex={entry.originalIndex}
          viewportWidth={viewportWidth}
          onResizeStart={handlers.onExpandResizeStart}
        >
          <NestedDataViewer
            value={entry.value}
            field={entry.column}
            isSmall={isSmall}
            onClose={() =>
              handlers.onToggleExpansion(entry.originalIndex, entry.column, entry.value)
            }
            onEditValue={onValueEdit}
            rowIndex={entry.originalIndex}
            document={expandedDoc}
            draftMark={markOfDocument(draftMarks, expandedDoc)}
            searchTerm={searchMode.mode === 'text' ? searchMode.term : ''}
            noBottomRadius
            resultActions={resultActions}
            resultGeneration={resultGeneration}
          />
        </ExpandedGridRow>
      );
    }

    const isRowSelected = selection.selected.has(entry.originalIndex);
    // The cell the edit bar writes to: a list's document by its index.
    const edited = editedCell(editingPath);
    const editingColumn =
      edited && (edited.index ?? 0) === entry.originalIndex ? edited.column : null;
    const rowFocusedCol =
      focusedCell && focusedCell.row === entry.displayIndex ? focusedCell.col : null;

    return (
      // role="presentation" so the virtualizer's positioning wrapper does not sit
      // in the accessibility tree between the rowgroup and the row it positions.
      <div
        key={`row-${entry.originalIndex}`}
        role="presentation"
        className="absolute top-0 left-0 w-full"
        style={{
          height: virtualItem.size,
          transform: `translateY(${virtualItem.start}px)`
        }}
      >
        <VirtualRow
          document={entry.doc}
          columns={columns}
          index={entry.originalIndex}
          displayIndex={entry.displayIndex}
          columnWidths={columnWidths}
          numericColumns={numericColumns}
          pinnedLeftOffsets={pinnedLeftOffsets}
          lastPinnedColumn={lastPinnedColumn}
          onDoubleClick={onValueEdit}
          onCellContextMenu={handlers.onContextMenu}
          onRowContextMenu={handlers.onContextMenu}
          onCellClick={(column, value) =>
            handlers.onToggleExpansion(entry.originalIndex, column, value)
          }
          onCellMouseDown={handlers.onCellMouseDown}
          onRowMouseDown={handlers.onRowMouseDown}
          isEditable={isEditable}
          editingColumn={editingColumn}
          draftMark={markOfDocument(draftMarks, entry.doc)}
          isSmall={isSmall}
          isSelected={isRowSelected}
          onCheckboxClick={selection.toggle}
          checkboxTabStop={rowHeaders.stop === entry.displayIndex}
          onCheckboxFocus={rowHeaders.onFocus}
          focusedCol={rowFocusedCol}
          isDimmed={dimmedOriginalIndices?.has(entry.originalIndex) ?? false}
          searchTerm={searchMode.mode === 'text' ? searchMode.term : ''}
          matchingCols={cellMatchMap.get(entry.displayIndex - startIndex)}
          matchingColsKey={cellMatchKeys.get(entry.displayIndex - startIndex) ?? ''}
          onCellHover={handlers.onCellHover}
          onCellHoverEnd={handlers.onCellHoverEnd}
        />
      </div>
    );
  };
}
