/** The table's virtual rows: the data rows, and the panel of an expanded cell under its row. */
import { keepEditedRows } from '@renderer/results/grid/anchoredEditor/keepEditedRows';
import { estimateExpandedHeight } from '@renderer/results/views/tableView/tableView.controller';
import type { TableViewController } from '@renderer/results/views/tableView/tableView.types';
import { useVirtualizer } from '@tanstack/react-virtual';
import { type RefObject, useEffect, useState } from 'react';
import { editedRowEntries } from '../useTableEditLayer';

export function useTableVirtualizer(
  {
    rowEntries,
    expandedHeights,
    isSmall,
    rowHeight,
    editingPath
  }: Pick<
    TableViewController,
    'rowEntries' | 'expandedHeights' | 'isSmall' | 'rowHeight' | 'editingPath'
  >,
  scrollContainerRef: RefObject<HTMLDivElement | null>
) {
  /**
   * The grid's own viewport height, which caps how tall an expanded panel may be estimated at
   * (`estimateExpandedHeight`). Observed rather than read during render: a split-panel drag
   * resizes this container without re-rendering the view, and a stale cap is how a 500px panel
   * ended up covering a 260px grid.
   */
  const [viewportHeight, setViewportHeight] = useState(0);
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      setViewportHeight(Math.round(entries[0]!.contentRect.height));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [scrollContainerRef]);

  const virtualizer = useVirtualizer({
    count: rowEntries.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: (index) => {
      const entry = rowEntries[index];
      if (entry?.type === 'expanded') {
        return (
          expandedHeights.get(entry.originalIndex) ??
          estimateExpandedHeight(entry.value, { isSmall, viewportHeight })
        );
      }
      return rowHeight;
    },
    overscan: 15,
    scrollPaddingStart: rowHeight + 2,
    // The edited row, and its open panel, stay drawn when they scroll out.
    rangeExtractor: keepEditedRows(editedRowEntries(rowEntries, editingPath))
  });

  return { virtualizer, viewportHeight };
}
