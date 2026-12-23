import { sortOrderOf } from '@renderer/features/sqlQuery/grid/providerGrid';
import {
  DEFAULT_COL_WIDTH,
  INDEX_COL_WIDTH,
  INDEX_COL_WIDTH_SMALL,
  ROW_HEIGHT,
  ROW_HEIGHT_SMALL
} from '@renderer/results/views/tableView/tableView.types';
import type { ColumnLookOf } from '@renderer/workspace/providers/sql/sqlColumnLook';
import type { TabularPayload } from '@shared/providers/sql/sqlResult';
import { useMemo } from 'react';
import type { GridSignals } from './useGridSignals';

/**
 * The SQL grid's geometry and lookups, memoized one by one, because the memoized rows
 * (`SqlGridRow`) take most of them as props: the columns in their shown order, their widths and
 * pins, their looks, and the place of each row of the page in the shown order and in the virtual
 * list.
 */
export function useGridColumns(
  signals: Pick<
    GridSignals,
    'headers' | 'shown' | 'pinned' | 'widths' | 'entries' | 'startIndex' | 'indexes' | 'pageMatches'
  >,
  options: { payload: TabularPayload | undefined; look: ColumnLookOf; isSmall: boolean }
) {
  const { headers, shown, pinned, widths, entries, startIndex, indexes, pageMatches } = signals;
  const { payload, look, isSmall } = options;
  // Every column of the result by ID, so a key column the grid hides still gives its value.
  const ordinalById = useMemo(
    () => new Map((payload?.columns ?? []).map((c) => [c.id, c.ordinal])),
    [payload]
  );

  const idxWidth = isSmall ? INDEX_COL_WIDTH_SMALL : INDEX_COL_WIDTH;
  const rowHeight = isSmall ? ROW_HEIGHT_SMALL : ROW_HEIGHT;
  const columns = useMemo(() => shown.map((column) => column.id), [shown]);
  const labelById = useMemo(() => new Map(headers.map((h) => [h.id, h])), [headers]);
  const columnById = useMemo(() => new Map(shown.map((c) => [c.id, c])), [shown]);
  // Each column's look by the result's engine: its type's color and its instant format.
  const looks = useMemo(() => new Map(shown.map((c) => [c.id, look(c)])), [shown, look]);
  const columnWidths = useMemo(
    () => new Map(columns.map((id) => [id, widths[id] ?? DEFAULT_COL_WIDTH])),
    [columns, widths]
  );
  const pinnedColumns = useMemo(() => new Set(pinned), [pinned]);
  // A pinned column stays at the left: its offset is the row number and the pins before it.
  const { pinnedLeftOffsets, lastPinnedColumn } = useMemo(() => {
    const offsets = new Map<string, number>();
    let left = idxWidth;
    let last: string | null = null;
    for (const id of columns) {
      if (!pinnedColumns.has(id)) break;
      offsets.set(id, left);
      left += columnWidths.get(id) ?? DEFAULT_COL_WIDTH;
      last = id;
    }
    return { pinnedLeftOffsets: offsets, lastPinnedColumn: last };
  }, [columns, pinnedColumns, columnWidths, idxWidth]);
  const totalRowWidth =
    idxWidth + columns.reduce((sum, id) => sum + (columnWidths.get(id) ?? DEFAULT_COL_WIDTH), 0);
  /** Exact and float numbers right-align, as MongoDB's number columns do. */
  const numericColumns = useMemo(
    () => new Set(shown.filter((c) => sortOrderOf(c.category) !== 'text').map((c) => c.id)),
    [shown]
  );
  // The place of each row of the page in the shown order, and back (MongoDB's display index). The
  // virtual index counts the open JSON panels between the rows, as MongoDB's `rowEntries` do.
  const { displayToOriginalIndex, displayToVirtualIndex } = useMemo(() => {
    const toOriginal = new Map<number, number>();
    const toVirtual = new Map<number, number>();
    entries.forEach((entry, entryIndex) => {
      if (entry.type !== 'row') return;
      toOriginal.set(startIndex + entry.offset, entry.rowIndex);
      toVirtual.set(startIndex + entry.offset, entryIndex);
    });
    return { displayToOriginalIndex: toOriginal, displayToVirtualIndex: toVirtual };
  }, [entries, startIndex]);
  const maxDisplayIndex = startIndex + indexes.length - 1;
  const matchingDisplayIndices = useMemo(
    () => [...pageMatches.keys()].sort((a, b) => a - b).map((offset) => startIndex + offset),
    [pageMatches, startIndex]
  );

  return {
    ordinalById,
    idxWidth,
    rowHeight,
    columns,
    labelById,
    columnById,
    looks,
    columnWidths,
    pinnedColumns,
    pinnedLeftOffsets,
    lastPinnedColumn,
    totalRowWidth,
    numericColumns,
    displayToOriginalIndex,
    displayToVirtualIndex,
    maxDisplayIndex,
    matchingDisplayIndices
  };
}
