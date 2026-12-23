import { keepEditedRows } from '@renderer/results/grid/anchoredEditor/keepEditedRows';
import { useRowHeaderStop } from '@renderer/results/grid/useRowHeaderStop';
import { estimateExpandedHeight } from '@renderer/results/views/tableView/tableView.helpers';
import { useVirtualizer } from '@tanstack/react-virtual';
import type React from 'react';
import { useEffect } from 'react';
import { editedEntryIndex } from '../edit/useGridEditLayer';
import type { GridSignals } from './useGridSignals';

/**
 * The SQL grid's virtual list: a row or an open JSON panel per entry, the row under edit kept
 * drawn when it scrolls out, and the row numbers' one Tab stop.
 */
export function useGridVirtualRows(args: {
  signals: Pick<GridSignals, 'entries' | 'expandedHeights' | 'editing' | 'startIndex'>;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  rowHeight: number;
  isSmall: boolean;
}) {
  const { signals, scrollContainerRef, rowHeight, isSmall } = args;
  const { entries, expandedHeights, editing, startIndex } = signals;
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: (index) => {
      const entry = entries[index];
      if (entry?.type === 'expanded') {
        return (
          expandedHeights.get(entry.rowIndex) ??
          estimateExpandedHeight(entry.value, {
            isSmall,
            viewportHeight: scrollContainerRef.current?.clientHeight ?? 0
          })
        );
      }
      return rowHeight;
    },
    overscan: 15,
    scrollPaddingStart: rowHeight + 2,
    // The row under edit stays drawn when it scrolls out.
    rangeExtractor: keepEditedRows([editedEntryIndex(entries, editing)])
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `rowHeight`, `entries` and `expandedHeights` are TRIGGERS, read by the virtualizer's own `estimateSize`, which does not measure again by itself.
  useEffect(() => {
    virtualizer.measure();
  }, [rowHeight, entries, expandedHeights, virtualizer]);

  // The row numbers' one Tab stop.
  const rowHeaders = useRowHeaderStop(virtualizer, (index) => {
    const entry = entries[index];
    return entry?.type === 'row' ? startIndex + entry.offset : undefined;
  });
  return { virtualizer, rowHeaders };
}
