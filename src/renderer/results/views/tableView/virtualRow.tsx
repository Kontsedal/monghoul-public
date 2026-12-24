import {
  CONFLICT_CELL,
  DELETED_CELL,
  editTitle,
  STAGED_CELL
} from '@renderer/results/grid/draftMarks';
import { GridRow } from '@renderer/results/grid/gridRow';
import { getTypeName } from '@renderer/results/values/extendedJSONDisplay';
import type { DocumentDraftMark } from '@renderer/results/values/mongoDraftMarks';
import { isComplexValue } from '@renderer/results/views/tableView/tableView.controller';
import type {
  CellContextData,
  RowContextData
} from '@renderer/results/views/tableView/tableView.types';
import { useDateDisplayFormat } from '@renderer/utils/dateDisplayFormat';
import type React from 'react';
import { memo, useCallback } from 'react';
import { ReferenceCellLink } from '../../components/references/referenceLinks';
import { HighlightCellValue } from './tableHighlight';

// The virtualized table row for the TableView: the MongoDB wrapper over every engine's
// `GridRow`. It gives the document's cells, their type titles and the
// expand, edit and hover gestures; every value + callback arrives via props. The only hooks are a
// useDateDisplayFormat re-render subscription and a memoized context-menu handler. Wrapped in
// memo() with a hand-written prop comparator, which is what re-renders the row.

interface VirtualRowProps {
  document: Record<string, unknown>;
  columns: string[];
  index: number;
  displayIndex: number;
  columnWidths: Map<string, number>;
  /**
   * Columns whose every loaded value is numeric — right-aligned, with tabular figures.
   *
   * A SET rather than a per-cell test, deliberately: aligning per cell makes a column where
   * three rows of fifty happen to hold strings look broken rather than informative. See
   * `isNumericColumn` in `columnAutoFit.tsx` for why the rule is all-or-none and not a majority.
   */
  numericColumns: ReadonlySet<string>;
  pinnedLeftOffsets: Map<string, number>;
  lastPinnedColumn: string | null;
  onDoubleClick?: (path: string, value: unknown) => void;
  onCellContextMenu?: (e: React.MouseEvent, data: CellContextData) => void;
  onRowContextMenu?: (e: React.MouseEvent, data: RowContextData) => void;
  onCellClick?: (column: string, value: unknown) => void;
  onCellMouseDown?: (displayIndex: number, colIndex: number) => void;
  onRowMouseDown?: (e: React.MouseEvent, originalIndex: number, displayIndex: number) => void;
  isEditable?: boolean;
  /** The column of the cell under edit in this row, or null. */
  editingColumn?: string | null;
  /** The staged edits' mark of this row's document: staged cells, a deletion, a conflict. */
  draftMark?: DocumentDraftMark | undefined;
  isSmall: boolean;
  /**
   * One fact, two renderings: the row's highlight class and the checkbox tick.
   */
  isSelected?: boolean;
  onCheckboxClick?: (originalIndex: number) => void;
  /** This row's selection button is the row numbers' one Tab stop (`useRowHeaderStop`). */
  checkboxTabStop?: boolean;
  onCheckboxFocus?: (displayIndex: number) => void;
  focusedCol?: number | null;
  isDimmed?: boolean;
  searchTerm?: string;
  matchingCols?: Set<number>;
  matchingColsKey?: string;
  onCellHover?: (column: string, value: unknown, rect: DOMRect, originalIndex: number) => void;
  onCellHoverEnd?: () => void;
}

export const VirtualRow = memo(
  ({
    document,
    columns,
    index,
    displayIndex,
    columnWidths,
    numericColumns,
    pinnedLeftOffsets,
    lastPinnedColumn,
    onDoubleClick,
    onCellContextMenu,
    onRowContextMenu,
    onCellClick,
    onCellMouseDown,
    onRowMouseDown,
    isEditable,
    editingColumn = null,
    draftMark,
    isSmall,
    isSelected,
    onCheckboxClick,
    checkboxTabStop,
    onCheckboxFocus,
    focusedCol,
    isDimmed,
    searchTerm,
    matchingCols,
    onCellHover,
    onCellHoverEnd
  }: VirtualRowProps): React.JSX.Element => {
    // Subscribe to date display format so cells re-render past memo when changed
    useDateDisplayFormat();

    const handleRowIndexContextMenu = useCallback(
      (e: React.MouseEvent) => {
        onRowContextMenu?.(e, { type: 'row', rowIndex: index, document });
      },
      [document, index, onRowContextMenu]
    );

    // The row markup is every engine's (`gridRow.tsx`); a MongoDB cell draws
    // its value with its type title, expands an object, and edits a simple value.
    return (
      <GridRow
        columns={columns}
        rowIndex={index}
        displayIndex={displayIndex}
        rowLabel={displayIndex + 1}
        columnWidths={columnWidths}
        numericColumns={numericColumns}
        pinnedLeftOffsets={pinnedLeftOffsets}
        lastPinnedColumn={lastPinnedColumn}
        isSmall={isSmall}
        isSelected={isSelected}
        focusedCol={focusedCol}
        isDimmed={isDimmed}
        matchingCols={matchingCols}
        renderCell={(column) => {
          const value = document[column];
          return (
            <>
              <div className="tv-cell__content">
                <HighlightCellValue value={value} search={searchTerm ?? ''} />
              </div>
              <ReferenceCellLink column={column} value={value} />
            </>
          );
        }}
        cellMeta={(column) => {
          const value = document[column];
          const isComplex = isComplexValue(value);
          const editable = isComplex
            ? 'cursor-pointer'
            : isEditable && !isComplex
              ? 'tv-cell--editable cursor-pointer'
              : '';
          // The staged edits' marks: every engine's classes and words (`draftMarks.ts`).
          const mark = draftMark && {
            staged: draftMark.columns.has(column),
            deleted: draftMark.deleted,
            conflict: draftMark.conflict
          };
          return {
            className: [
              editable,
              column === editingColumn ? 'tv-cell--editing' : '',
              mark?.staged ? STAGED_CELL : '',
              mark?.deleted ? DELETED_CELL : '',
              mark?.conflict ? CONFLICT_CELL : ''
            ]
              .filter(Boolean)
              .join(' '),
            title: editTitle(
              [
                getTypeName(value),
                isEditable && !isComplex
                  ? 'Double-click to edit'
                  : isComplex
                    ? 'Click to expand'
                    : ''
              ]
                .filter(Boolean)
                .join(' · '),
              mark,
              'document'
            )
          };
        }}
        onCellClick={(column) => {
          const value = document[column];
          if (isComplexValue(value)) onCellClick?.(column, value);
        }}
        onCellMouseDown={onCellMouseDown}
        onCellDoubleClick={(column) => {
          const value = document[column];
          if (onDoubleClick && isEditable && !isComplexValue(value)) {
            onDoubleClick(`doc[${index}].${column}`, value);
          }
        }}
        onCellContextMenu={(e, column) =>
          onCellContextMenu?.(e, {
            type: 'cell',
            column,
            value: document[column],
            rowIndex: index,
            document
          })
        }
        onCellMouseEnter={(e, column) => {
          const value = document[column];
          if (isComplexValue(value)) {
            onCellHover?.(column, value, e.currentTarget.getBoundingClientRect(), index);
          }
        }}
        onCellMouseLeave={(column) => {
          if (isComplexValue(document[column])) onCellHoverEnd?.();
        }}
        onRowContextMenu={handleRowIndexContextMenu}
        onRowMouseDown={onRowMouseDown}
        onCheckboxClick={onCheckboxClick}
        checkboxTabStop={checkboxTabStop}
        onCheckboxFocus={onCheckboxFocus}
      />
    );
  },
  (prev, next) => {
    return (
      prev.index === next.index &&
      prev.displayIndex === next.displayIndex &&
      prev.document === next.document &&
      prev.columns === next.columns &&
      prev.columnWidths === next.columnWidths &&
      /*
       * `numericColumns` is listed because this comparator is the whole of what re-renders a row,
       * and a prop it omits is a prop that cannot change on screen —
       * `.wiki/pitfalls/memo-comparator-must-list-invisible-props.md`. Identity comparison is
       * right: the view rebuilds the Set in a `useMemo` keyed on `columns` and `documents`, so a
       * new Set means the verdict may have changed and an unchanged one means it cannot have.
       */
      prev.numericColumns === next.numericColumns &&
      prev.pinnedLeftOffsets === next.pinnedLeftOffsets &&
      prev.lastPinnedColumn === next.lastPinnedColumn &&
      prev.isEditable === next.isEditable &&
      prev.editingColumn === next.editingColumn &&
      // A mark keeps its identity while its document's draft does not change (`mongoDraftMarks`).
      prev.draftMark === next.draftMark &&
      prev.isSmall === next.isSmall &&
      prev.isSelected === next.isSelected &&
      prev.checkboxTabStop === next.checkboxTabStop &&
      prev.focusedCol === next.focusedCol &&
      prev.isDimmed === next.isDimmed &&
      prev.searchTerm === next.searchTerm &&
      prev.matchingColsKey === next.matchingColsKey
    );
  }
);

VirtualRow.displayName = 'VirtualTableRow';
