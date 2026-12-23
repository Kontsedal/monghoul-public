import type { ProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import type { DocumentSelectionHandle } from '@renderer/results/documentSelection';
import { useRowSelectionGestures } from '@renderer/results/grid/useRowSelectionGestures';
import { useCallback, useMemo } from 'react';
import type { GridSignals } from './useGridSignals';

/**
 * The SQL grid's row selection, by MongoDB's gestures (`useRowSelectionGestures`). The selection
 * is the grid controller's, so a cross-panel move keeps it (as `tableView.bridge.ts`).
 */
export function useGridRowSelection(args: {
  grid: ProviderGrid;
  signals: Pick<GridSignals, 'selectedRows' | 'selectionCount' | 'selectionAnchor' | 'indexes'>;
  displayToOriginalIndex: ReadonlyMap<number, number>;
}) {
  const { grid, signals, displayToOriginalIndex } = args;
  const { selectedRows, selectionCount, selectionAnchor, indexes } = signals;
  const selectionState = useMemo<DocumentSelectionHandle>(
    () => ({
      selected: selectedRows,
      count: selectionCount,
      anchor: selectionAnchor,
      clear: grid.rowSelection.clear,
      add: grid.rowSelection.add,
      toggle: grid.rowSelection.toggle,
      addRange: grid.rowSelection.addRange,
      replace: grid.rowSelection.replace,
      setAnchor: grid.rowSelection.setAnchor
    }),
    [grid, selectedRows, selectionCount, selectionAnchor]
  );
  return useRowSelectionGestures({
    state: selectionState,
    resolveRange: useCallback(
      (fromOrder: number, toOrder: number) => {
        const [low, high] = fromOrder <= toOrder ? [fromOrder, toOrder] : [toOrder, fromOrder];
        const out: number[] = [];
        for (let i = low; i <= high; i++) {
          const rowIndex = displayToOriginalIndex.get(i);
          if (rowIndex !== undefined) out.push(rowIndex);
        }
        return out;
      },
      [displayToOriginalIndex]
    ),
    pageRowIndices: indexes as number[],
    plainClickSelects: true
  });
}
