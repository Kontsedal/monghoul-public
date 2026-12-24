// biome-ignore-all lint/a11y/useSemanticElements: role=row / role=gridcell on divs is the only
// arrangement this DOM allows. The rule wants <tr> and <td>, and the CSS would tolerate them
// (.tv-row and .tv-cell set display: flex, so table display modes never apply) -- but the
// virtualizer's absolutely-positioned wrapper div sits between <tbody> and the row, and the HTML
// parser hoists a div out of a table.
/**
 * One row of a result grid, for every engine: the sticky index cell with
 * its number and its selection checkbox, then one cell frame per column (width, pinning, the
 * frozen shadow, focus, a search match, right alignment, `data-column`, and the focused cell's
 * `data-menu-key-target`). The engine gives what a cell holds (`renderCell`) and its title and
 * classes (`cellMeta`).
 *
 * Not memoized itself: each engine's wrapper is, with a comparator that lists what it draws. The
 * MongoDB `VirtualRow` is one such wrapper.
 *
 * The row numbers' selection buttons are one Tab stop (`useRowHeaderStop`): the engine names the
 * row whose button takes Tab, and Up and Down move the focus to the
 * button of the row above or below.
 */
import {
  DEFAULT_COL_WIDTH,
  INDEX_COL_WIDTH,
  INDEX_COL_WIDTH_SMALL
} from '@renderer/results/views/tableView/tableView.types';
import type React from 'react';
import type { ReactNode } from 'react';
import { MdCheck } from 'react-icons/md';

/** What an engine adds to a cell frame. */
export interface GridCellMeta {
  title?: string;
  /** Extra classes, as MongoDB's `cursor-pointer` or `tv-cell--editable`. */
  className?: string;
  /** Extra attributes, as a test ID. */
  attrs?: Record<string, string>;
}

export interface GridRowProps {
  columns: readonly string[];
  /** The row's index in the result: what the callbacks and the selection name. */
  rowIndex: number;
  /** The row's place in the shown order: the alternate band and `aria-rowindex`. */
  displayIndex: number;
  /** The number the index cell shows. */
  rowLabel: number;
  columnWidths: Map<string, number>;
  /** Columns that right-align, with tabular figures. */
  numericColumns: ReadonlySet<string>;
  pinnedLeftOffsets: Map<string, number>;
  lastPinnedColumn: string | null;
  isSmall: boolean;
  isSelected?: boolean;
  focusedCol?: number | null;
  isDimmed?: boolean;
  matchingCols?: Set<number>;
  /** What the cell frame of `column` holds. */
  renderCell: (column: string) => ReactNode;
  cellMeta?: (column: string) => GridCellMeta;
  onCellClick?: (column: string) => void;
  onCellMouseDown?: (displayIndex: number, colIndex: number) => void;
  onCellDoubleClick?: (column: string) => void;
  onCellContextMenu?: (e: React.MouseEvent, column: string) => void;
  onCellMouseEnter?: (e: React.MouseEvent<HTMLDivElement>, column: string) => void;
  onCellMouseLeave?: (column: string) => void;
  onRowContextMenu?: (e: React.MouseEvent) => void;
  onRowMouseDown?: (e: React.MouseEvent, rowIndex: number, displayIndex: number) => void;
  onCheckboxClick?: (rowIndex: number) => void;
  /** This row's selection button is the row numbers' one Tab stop (`useRowHeaderStop`). */
  checkboxTabStop?: boolean;
  /** The selection button took the focus: it becomes the Tab stop. */
  onCheckboxFocus?: (displayIndex: number) => void;
}

/**
 * Up and Down on a row's selection button: the focus goes to the button of the drawn row above or
 * below, by `aria-rowindex`, because an open JSON panel sits between two rows in the DOM.
 */
function moveCheckboxFocus(button: HTMLElement, step: 1 | -1): void {
  const group = button.closest('[role="rowgroup"]');
  const placeOf = (element: Element) =>
    Number(element.closest('[role="row"]')?.getAttribute('aria-rowindex'));
  const here = placeOf(button);
  let target: HTMLElement | null = null;
  let best = step === 1 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  for (const other of group?.querySelectorAll<HTMLElement>('[data-row-checkbox]') ?? []) {
    const place = placeOf(other);
    if (step === 1 ? place > here && place < best : place < here && place > best) {
      best = place;
      target = other;
    }
  }
  target?.focus();
}

export function GridRow({
  columns,
  rowIndex,
  displayIndex,
  rowLabel,
  columnWidths,
  numericColumns,
  pinnedLeftOffsets,
  lastPinnedColumn,
  isSmall,
  isSelected,
  focusedCol,
  isDimmed,
  matchingCols,
  renderCell,
  cellMeta,
  onCellClick,
  onCellMouseDown,
  onCellDoubleClick,
  onCellContextMenu,
  onCellMouseEnter,
  onCellMouseLeave,
  onRowContextMenu,
  onRowMouseDown,
  onCheckboxClick,
  checkboxTabStop = false,
  onCheckboxFocus
}: GridRowProps): React.JSX.Element {
  const idxWidth = isSmall ? INDEX_COL_WIDTH_SMALL : INDEX_COL_WIDTH;
  const cellClass = isSmall ? 'tv-cell tv-cell--small' : 'tv-cell';
  const band =
    displayIndex % 2 === 0
      ? 'var(--color-section-resultViewer-rowAlternateBackground)'
      : 'var(--color-background)';

  const rowClasses = `tv-row ${displayIndex % 2 === 0 ? 'tv-row--alt' : ''} ${isSelected ? 'tv-row--selected' : ''} ${isDimmed ? 'tv-row--dimmed' : ''}`;

  return (
    <div
      role="row"
      tabIndex={-1}
      aria-rowindex={displayIndex + 2}
      aria-selected={!!isSelected}
      className={rowClasses}
    >
      <div
        role="gridcell"
        tabIndex={-1}
        aria-colindex={1}
        className={`${cellClass} tv-cell--sticky-idx tv-cell--idx-select`}
        style={{
          width: idxWidth,
          justifyContent: 'center',
          flexShrink: 0,
          backgroundColor: band
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onRowContextMenu?.(e);
        }}
        onMouseDown={(e) => onRowMouseDown?.(e, rowIndex, displayIndex)}
      >
        <span className="tv-idx-number text-foreground-tertiary">{rowLabel}</span>
        {/* A real <button>, so a row can be selected from the keyboard. Its own `onMouseDown`
            stop, rather than a wrapper's, keeps the cell's range-select from also firing. */}
        <span className="tv-idx-checkbox">
          <button
            type="button"
            aria-label={`Select row ${displayIndex + 1}`}
            // `!!` because `isSelected` is optional: a toggle button with no `aria-pressed` is
            // announced as an ordinary button, which is worse than announcing "not pressed".
            aria-pressed={!!isSelected}
            className={`tv-checkbox${isSelected ? ' tv-checkbox--checked' : ''}`}
            // One Tab stop for every row number; Up and Down move between them.
            tabIndex={checkboxTabStop ? 0 : -1}
            data-row-checkbox=""
            onFocus={() => onCheckboxFocus?.(displayIndex)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
              e.preventDefault();
              moveCheckboxFocus(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1);
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => onCheckboxClick?.(rowIndex)}
          >
            {isSelected && <MdCheck size={11} className="text-primary" />}
          </button>
        </span>
      </div>

      {columns.map((column, colIdx) => {
        const width = columnWidths.get(column) ?? DEFAULT_COL_WIDTH;
        const pinnedLeft = pinnedLeftOffsets.get(column);
        const isPinned = pinnedLeft !== undefined;
        const isLastPinned = column === lastPinnedColumn;
        const isFocused = focusedCol === colIdx;
        const cellMatches = matchingCols?.has(colIdx) ?? false;
        const isNumeric = numericColumns.has(column);
        const meta = cellMeta?.(column);

        return (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the grid's keyboard interface is the wrapper's onKeyDown -- Enter and Space on the focused cell expand, edit or inspect it, and arrows move the focus. A handler on a cell that is never focused could not fire.
          <div
            key={column}
            role="gridcell"
            tabIndex={-1}
            aria-colindex={colIdx + 2}
            // The focused cell owns the menu Shift+F10 and the Menu key open.
            data-menu-key-target={isFocused ? '' : undefined}
            // The column this cell holds. `.tv-cell[data-column="status"]` is stable where the
            // column ORDER is not.
            data-column={column}
            {...meta?.attrs}
            className={`${cellClass} ${isPinned ? 'tv-cell--sticky' : ''} ${isLastPinned ? 'tv-frozen-shadow' : ''} ${meta?.className ?? ''} ${isFocused ? 'tv-cell--focused' : ''} ${cellMatches ? 'tv-cell--match' : ''} ${isNumeric ? 'tv-cell--numeric' : ''}`}
            title={meta?.title}
            style={{
              width,
              ...(isPinned ? { left: pinnedLeft, backgroundColor: band } : {})
            }}
            onClick={() => onCellClick?.(column)}
            onMouseDown={() => onCellMouseDown?.(displayIndex, colIdx)}
            onDoubleClick={() => onCellDoubleClick?.(column)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onCellContextMenu?.(e, column);
            }}
            onMouseEnter={onCellMouseEnter ? (e) => onCellMouseEnter(e, column) : undefined}
            onMouseLeave={onCellMouseLeave ? () => onCellMouseLeave(column) : undefined}
          >
            {renderCell(column)}
          </div>
        );
      })}
      {/* Filler to stretch row to full width; an empty place of the grid. */}
      <div data-grid-empty style={{ flex: 1, minWidth: 0 }} />
    </div>
  );
}
