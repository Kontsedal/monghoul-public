import type { ProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { cellKey } from '@renderer/features/sqlQuery/json/providerQuery.expansion';
import { DEFAULT_COL_WIDTH } from '@renderer/results/views/tableView/tableView.types';
import { useTableColumnSizing } from '@renderer/results/views/tableView/useTableColumnSizing';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sqlCellRuns } from './providerCell';
import { canMeasure, NUMBER_CATEGORIES } from './providerResultGrid.helpers';
import type { useGridColumns } from './useGridColumns';
import type { GridSignals } from './useGridSignals';

type Columns = ReturnType<typeof useGridColumns>;

/**
 * The SQL grid's column widths and order: the resize handle, Fit Column Width, the drag of a
 * header, and the one fit of a number or instant column per result. The geometry is MongoDB's
 * (`useTableColumnSizing`); the widths and the order save through the grid.
 */
export function useGridColumnSizing(args: {
  grid: ProviderGrid;
  signals: Pick<GridSignals, 'shown' | 'rows' | 'indexes' | 'jsonCells' | 'widths' | 'expansion'>;
  layout: Pick<Columns, 'columns' | 'columnWidths' | 'pinnedColumns' | 'labelById' | 'looks'>;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  operationId: string;
  isSmall: boolean;
  fitColumns: 'numbers' | 'all';
}) {
  const { grid, signals, layout, scrollContainerRef, operationId, isSmall, fitColumns } = args;
  const { shown, rows, indexes, jsonCells, widths, expansion } = signals;
  const { columns, columnWidths, pinnedColumns, labelById, looks } = layout;
  const headerCellRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const resizeRef = useRef<{ column: string; startX: number; startWidth: number } | null>(null);
  const colDragRef = useRef<{
    source: string;
    startX: number;
    didMove: boolean;
    dropTarget: { column: string; side: 'left' | 'right' } | null;
  } | null>(null);
  const wasDraggingRef = useRef(false);
  const [dragColumn, setDragColumn] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    column: string;
    side: 'left' | 'right';
  } | null>(null);

  // A drag keeps the setter of its start, so the widths it compares with are the grid's of now: a
  // drag back to the start width is a change too.
  const setColumnWidths = useCallback<React.Dispatch<React.SetStateAction<Map<string, number>>>>(
    (update) => {
      const live = grid.widths.peek();
      const now = new Map(
        grid.displayColumns.peek().map((c) => [c.id, live[c.id] ?? DEFAULT_COL_WIDTH])
      );
      const next = typeof update === 'function' ? update(now) : update;
      for (const [id, width] of next) {
        if (width !== now.get(id)) grid.resizeColumn(id, width);
      }
    },
    [grid]
  );
  const setColumnOrder = useCallback<React.Dispatch<React.SetStateAction<string[] | null>>>(
    (update) => {
      const next = typeof update === 'function' ? update(columns) : update;
      if (next) grid.setColumnOrder(next);
    },
    [columns, grid]
  );
  // The page as cells with their category by column ID, for Fit Column Width's measure of the
  // drawn text in the face the category draws in (`sqlCellRuns`).
  const pageDocs = useMemo(
    () =>
      indexes.map((rowIndex) => {
        const row = rows[rowIndex]!;
        return Object.fromEntries(
          shown.map((c) => [
            c.id,
            {
              cell: row[c.ordinal] ?? null,
              category: c.category,
              look: looks.get(c.id),
              json: jsonCells.get(cellKey(rowIndex, c.id)),
              rowIndex
            }
          ])
        );
      }),
    [indexes, rows, shown, jsonCells, looks]
  );
  const headerTextOf = useCallback(
    (id: string) => {
      const header = labelById.get(id);
      if (!header) return id;
      // The name only: the type gives way in a narrow column, so a fit does not count it.
      return `${header.name}${header.ordinal !== null ? ` #${header.ordinal}` : ''}`;
    },
    [labelById]
  );
  const sizing = useTableColumnSizing({
    columnWidths,
    setColumnWidths,
    resizeRef,
    headerCellRefs,
    scrollContainerRef,
    sortedDocs: pageDocs,
    isSmall,
    setExpandedHeights: expansion.setHeights,
    colDragRef,
    wasDraggingRef,
    pinnedColumns,
    setColumnOrder,
    setDropTarget,
    setDragColumn,
    autoFitRunsOf: sqlCellRuns,
    headerTextOf
  });
  const { autoFitColumn } = sizing;
  // Fit Column Width in the header's menu measures as the resize handle's double-click does.
  useEffect(() => {
    grid.setViewFit((id) => {
      if (!canMeasure()) return false;
      autoFitColumn(id);
      return true;
    });
    return () => grid.setViewFit(null);
  }, [grid, autoFitColumn]);

  // A timestamptz column with no width of its own fits its drawn text once a result: the
  // date display format with its suffix is wider than the default, so every cell would be cut. A
  // number column widens to its longest number, and never narrows: a cut number hides its size,
  // as `184467440737095516...` would. With `fitColumns="all"`
  // (a Redis value) every column fits its text once a table, also narrower. A width the user set,
  // or this fit saved, is kept.
  const fitted = useRef(new Set<string>());
  useEffect(() => {
    if (!canMeasure()) return;
    for (const column of shown) {
      const key = `${operationId}:${column.id}`;
      const instant = looks.get(column.id)?.instant;
      const number = NUMBER_CATEGORIES.has(column.category);
      const every = fitColumns === 'all';
      if ((!instant && !number && !every) || widths[column.id] !== undefined) continue;
      if (fitted.current.has(key)) continue;
      fitted.current.add(key);
      autoFitColumn(column.id, { growOnly: !instant && !every });
    }
  }, [operationId, shown, widths, autoFitColumn, looks, fitColumns]);

  // A click that ends a header drag does not sort.
  const handleSort = useCallback(
    (id: string) => {
      if (wasDraggingRef.current) return;
      grid.toggleSort(id);
    },
    [grid]
  );

  return { ...sizing, headerCellRefs, dragColumn, dropTarget, handleSort };
}
