// biome-ignore-all lint/a11y/useSemanticElements: the header row and its column headers are divs
// wearing ARIA roles for the same reason the grid in `tableView.view.tsx` is -- the HTML parser
// hoists the virtualizer's absolutely-positioned wrapper div out of a table, so real table
// elements are not available in this DOM.

import { DEFAULT_COL_WIDTH } from '@renderer/results/views/tableView/tableView.types';
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { memo, type ReactNode } from 'react';
import { MdArrowDownward, MdArrowUpward, MdPushPin, MdSearch } from 'react-icons/md';
import { ReferenceHeaderMark } from '../../components/references/referenceLinks';
import { HEADER_DETAIL_ATTR } from './columnAutoFit';

/**
 * The grid's sticky header row: the index-gutter cell that doubles as the search toggle, then one
 * cell per column carrying the sort control, the pin marker, the reorder grip and the resize
 * handle.
 *
 * A component rather than JSX inline in the view because it is the half of the grid that does not
 * change when the data does — it re-renders on a sort, a pin or a resize, and nothing else.
 */
export interface TableHeaderRowProps {
  columns: string[];
  columnWidths: Map<string, number>;
  /** Columns that right-align — the header follows its column. See `isNumericColumn`. */
  numericColumns: ReadonlySet<string>;
  pinnedColumns: Set<string>;
  pinnedLeftOffsets: Map<string, number>;
  lastPinnedColumn: string | null;
  sortState: { column: string; direction: 'asc' | 'desc' } | null;
  handleSort: (column: string) => void;
  idxWidth: number;
  isSmall: boolean;
  totalRowWidth: number;
  headerRef: React.RefObject<HTMLDivElement | null>;
  headerCellRefs: React.RefObject<Map<string, HTMLDivElement>>;
  dragColumn: string | null;
  dropTarget: { column: string; side: 'left' | 'right' } | null;
  handleColDragStart: (e: React.MouseEvent, column: string) => void;
  handleResizeStart: (e: React.MouseEvent, column: string) => void;
  handleResizeDoubleClick: (e: React.MouseEvent, column: string) => void;
  headerMenu: { open: (e: React.MouseEvent, data: { column: string }) => void };
  toggleSearch: () => void;
  showSearch: boolean;
  /**
   * What a header says; the column key when absent. A SQL grid keys its columns `c0`, `c1` and
   * names them here. The label stays the first `<span>` in the sort button,
   * which `columnAutoFit.tsx` measures. The suffix (a type) is in the detail, which it does not.
   */
  labelOf?: (column: string) => { label: string; suffix?: string; title?: string };
  /** After the label; MongoDB's reference mark when absent. */
  renderExtras?: (column: string) => ReactNode;
}

export const TableHeaderRow = memo(function TableHeaderRow({
  columns,
  columnWidths,
  numericColumns,
  pinnedColumns,
  pinnedLeftOffsets,
  lastPinnedColumn,
  sortState,
  handleSort,
  idxWidth,
  isSmall,
  totalRowWidth,
  headerRef,
  headerCellRefs,
  dragColumn,
  dropTarget,
  handleColDragStart,
  handleResizeStart,
  handleResizeDoubleClick,
  headerMenu,
  toggleSearch,
  showSearch,
  labelOf,
  renderExtras
}: TableHeaderRowProps) {
  return (
    <div
      ref={headerRef}
      role="row"
      aria-rowindex={1}
      tabIndex={-1}
      className="tv-header sticky top-0 z-10"
      style={{ minWidth: totalRowWidth }}
    >
      {/* Index column header — sticky, doubles as search toggle. The toggle is a real
          <button> inside the header cell rather than an onClick on the cell itself: a click
          handler is keyboard-unreachable, and a columnheader is not a control. */}
      <div
        role="columnheader"
        aria-colindex={1}
        tabIndex={-1}
        className={`tv-header-cell tv-header-cell--sticky-idx justify-center shrink-0 ${isSmall ? 'tv-header-cell--small' : ''}`}
        style={{ width: idxWidth }}
      >
        <button
          type="button"
          data-testid="result-search-btn"
          className="w-full h-full flex items-center justify-center cursor-pointer"
          onClick={toggleSearch}
          title="Search (Ctrl+F)"
          aria-label="Search results"
          aria-pressed={showSearch}
        >
          <MdSearch
            size={isSmall ? 12 : 14}
            className={showSearch ? 'text-primary' : 'text-foreground-tertiary'}
          />
        </button>
      </div>

      {/* Column headers */}
      {columns.map((column, colIndex) => {
        const width = columnWidths.get(column) ?? DEFAULT_COL_WIDTH;
        const pinnedLeft = pinnedLeftOffsets.get(column);
        const isHeaderPinned = pinnedLeft !== undefined;
        const isLastPinned = column === lastPinnedColumn;
        const isSorted = sortState?.column === column;
        const isDragging = dragColumn === column;
        const isDragTarget = dropTarget?.column === column;
        const named = labelOf?.(column);
        const dragSideClass = isDragTarget
          ? dropTarget.side === 'left'
            ? 'tv-header-cell--drag-left'
            : 'tv-header-cell--drag-right'
          : '';

        return (
          <div
            key={column}
            role="columnheader"
            data-testid={`table-header-${column}`}
            aria-colindex={colIndex + 2}
            tabIndex={-1}
            aria-sort={
              isSorted ? (sortState.direction === 'asc' ? 'ascending' : 'descending') : 'none'
            }
            className={`tv-header-cell ${isSmall ? 'tv-header-cell--small' : ''} tv-header-cell--sortable ${isHeaderPinned ? 'tv-header-cell--sticky' : ''} ${isLastPinned ? 'tv-frozen-shadow' : ''} ${isDragging ? 'tv-header-cell--dragging' : ''} ${dragSideClass}`}
            style={{
              width,
              ...(isHeaderPinned ? { left: pinnedLeft } : {})
            }}
            ref={(el) => {
              if (el) headerCellRefs.current.set(column, el);
              else headerCellRefs.current.delete(column);
            }}
            onMouseDown={(e) => handleColDragStart(e, column)}
            onContextMenu={(e) => headerMenu.open(e, { column })}
          >
            {/* Sorting is a <button> inside the columnheader, not an onClick on the cell:
                the cell also owns drag-to-reorder (mousedown) and holds the resize handle,
                neither of which is the sort. It also makes sorting reachable without a
                mouse. */}
            {/* `justify-end` on a numeric column, so the label sits over the digits it names.
                A right-aligned column under a left-aligned header reads as a mistake in one of
                the two — and the header is the thing that tells you which column you are in. */}
            <button
              type="button"
              data-testid={`table-sort-${column}`}
              className={cn(
                'flex items-center gap-1 min-w-0 flex-1 cursor-pointer',
                numericColumns.has(column) ? 'justify-end text-right' : 'text-left'
              )}
              onClick={() => handleSort(column)}
              title={named?.title ?? `Sort by ${column}`}
            >
              {pinnedColumns.has(column) && (
                <MdPushPin size={10} className="text-foreground-tertiary shrink-0 rotate-45" />
              )}
              <span
                className={cn(
                  'truncate text-10 font-semibold',
                  isSorted ? 'text-primary' : 'text-[var(--color-section-resultViewer-headerText)]'
                )}
              >
                {named?.label ?? column}
              </span>
              {/* The detail after the name: a SQL column's type and a reference mark. It gives way
                  before the name does: its basis is 0, so the name shrinks only once the detail
                  has no room, and it grows to its own text and no further. Column auto-fit does
                  not measure it (`HEADER_DETAIL_ATTR`). Hidden when it holds nothing. */}
              <span
                {...{ [HEADER_DETAIL_ATTR]: '' }}
                className="flex-1 min-w-0 max-w-fit truncate empty:hidden text-10 font-normal text-foreground-tertiary"
              >
                {named?.suffix}
                {named?.suffix ? ' ' : null}
                {renderExtras ? renderExtras(column) : <ReferenceHeaderMark column={column} />}
              </span>
              {isSorted &&
                (sortState.direction === 'asc' ? (
                  <MdArrowUpward size={12} className="text-primary shrink-0" />
                ) : (
                  <MdArrowDownward size={12} className="text-primary shrink-0" />
                ))}
            </button>

            {/* Resize handle — double-click to auto-fit. */}
            {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: a 4px drag target with no keyboard equivalent by design. One tab stop per column would turn the grid's single tab stop into one-per-column; the keyboard path to the same result is Fit Column Width in the header context menu, which the context-menu key reaches. */}
            {/* biome-ignore lint/a11y/noStaticElementInteractions: as above. */}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: the onClick here only stops the header's own handler; it performs nothing to give a key. */}
            <div
              className="tv-resize-handle"
              onMouseDown={(e) => handleResizeStart(e, column)}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => handleResizeDoubleClick(e, column)}
            />
          </div>
        );
      })}
      {/* Filler to stretch header to full width; an empty place of the grid. */}
      <div data-grid-empty className="flex-1 min-w-0" />
    </div>
  );
});
