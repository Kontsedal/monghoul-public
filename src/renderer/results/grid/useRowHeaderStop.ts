/**
 * The one Tab stop of a result grid's row numbers, for every engine, so a page of 1000 rows does
 * not have 1000 Tab stops. The stop is the last button that had the focus while its row is drawn,
 * else the first row in view. Up and Down move the focus between the buttons (`GridRow`), and
 * Space or Enter selects the row.
 */
import type { VirtualItem } from '@tanstack/react-virtual';
import { useState } from 'react';

export function useRowHeaderStop(
  virtualizer: { getVirtualItems: () => VirtualItem[]; scrollOffset?: number | null },
  /** The place in the shown order of the row a virtual item draws; undefined for a panel. */
  displayOf: (itemIndex: number) => number | undefined
): { stop: number | null; onFocus: (displayIndex: number) => void } {
  const [focused, setFocused] = useState<number | null>(null);
  const drawn = virtualizer.getVirtualItems().flatMap((item) => {
    const displayIndex = displayOf(item.index);
    return displayIndex === undefined ? [] : [{ displayIndex, end: item.end }];
  });
  if (focused !== null && drawn.some((row) => row.displayIndex === focused)) {
    return { stop: focused, onFocus: setFocused };
  }
  const offset = virtualizer.scrollOffset ?? 0;
  const first = drawn.find((row) => row.end > offset) ?? drawn[0];
  return { stop: first?.displayIndex ?? null, onFocus: setFocused };
}
