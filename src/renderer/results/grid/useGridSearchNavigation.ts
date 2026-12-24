/**
 * Moving between the find bar's matches, for every engine's result grid:
 * Enter and Shift+Enter go to the next and the previous matching row, and past the last match of a
 * page to the first of the next page with one, whose first match takes the focus once the page
 * shows.
 */

import { scrollColumnIntoView } from '@renderer/results/values/searchUtils';
import { DEFAULT_COL_WIDTH, ID_COL_WIDTH } from '@renderer/results/views/tableView/tableView.types';
import type React from 'react';
import { useCallback, useEffect } from 'react';

export interface GridSearchNavigationArgs {
  /** A search term is set. */
  searchActive: boolean;
  focusedCell: { row: number; col: number } | null;
  setFocusedCell: (cell: { row: number; col: number } | null) => void;
  /** The first matching column of a row, by its place in the shown order. */
  findMatchCol: (displayIndex: number) => number;
  displayToVirtualIndex: Map<number, number>;
  virtualizer: {
    scrollToIndex: (index: number, opts?: { align?: 'auto' | 'center' }) => void;
    /**
     * `[offset, align]`, with `align` still `'auto'` when the row is ALREADY in view. That is the
     * only public way to ask the virtualizer whether a scroll is needed.
     */
    getOffsetForIndex: (
      index: number,
      align?: 'auto' | 'start' | 'center' | 'end'
    ) => readonly [number, string] | undefined;
  };
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  columns: string[];
  columnWidths: Map<string, number>;
  idxWidth: number;
  /** The matching rows of this page, by their place in the shown order. */
  matchingDisplayIndices: number[];
  pinnedLeftOffsets: Map<string, number>;
  onPageChange?: (page: number) => void;
  pendingSearchNavRef: React.RefObject<'next' | 'prev' | null>;
  findPageWithMatchCb: (page: number, direction: 'next' | 'prev') => number | null;
  currentPage: number;
}

export function useGridSearchNavigation(args: GridSearchNavigationArgs) {
  const {
    searchActive,
    focusedCell,
    setFocusedCell,
    findMatchCol,
    displayToVirtualIndex,
    virtualizer,
    scrollContainerRef,
    columns,
    columnWidths,
    idxWidth,
    matchingDisplayIndices,
    pinnedLeftOffsets,
    onPageChange,
    pendingSearchNavRef,
    findPageWithMatchCb,
    currentPage
  } = args;

  /**
   * Scroll the row into the MIDDLE of the grid when it is off screen, and do not move when it is
   * already on it.
   *
   * Plain `align: 'auto'` scrolls the minimum distance, which parks the row you were sent to hard
   * against the top or the bottom edge — the two places a row is hardest to find, and the bottom
   * edge sits under the pagination bar. Plain `align: 'center'` is the other extreme: it re-centres
   * the grid for a match one row down. `getOffsetForIndex(i, 'auto')` answers which case this is,
   * because it leaves `align` as `'auto'` only when no scroll is needed.
   */
  const centreIfOffScreen = useCallback(
    (virtualIdx: number) => {
      const resolved = virtualizer.getOffsetForIndex(virtualIdx, 'auto')?.[1];
      if (resolved === 'auto') return;
      virtualizer.scrollToIndex(virtualIdx, { align: 'center' });
    },
    [virtualizer]
  );

  const navigateSearchMatch = useCallback(
    (direction: 'next' | 'prev') => {
      if (!searchActive) return;
      const currentRow = focusedCell?.row ?? -1;

      const focusMatch = (displayIdx: number) => {
        const col = findMatchCol(displayIdx);
        setFocusedCell({ row: displayIdx, col });
        const virtualIdx = displayToVirtualIndex.get(displayIdx);
        if (virtualIdx !== undefined) {
          centreIfOffScreen(virtualIdx);
        }
        scrollColumnIntoView(
          scrollContainerRef.current,
          columns,
          columnWidths,
          idxWidth,
          col,
          DEFAULT_COL_WIDTH,
          ID_COL_WIDTH,
          pinnedLeftOffsets
        );
      };

      if (direction === 'next') {
        const next = matchingDisplayIndices.find((i) => i > currentRow);
        if (next !== undefined) {
          focusMatch(next);
        } else {
          const nextPage = findPageWithMatchCb(currentPage, 'next');
          if (nextPage !== null && nextPage !== currentPage) {
            pendingSearchNavRef.current = 'next';
            onPageChange?.(nextPage);
          } else if (matchingDisplayIndices.length > 0) {
            focusMatch(matchingDisplayIndices[0]!);
          }
        }
      } else {
        const reversed = [...matchingDisplayIndices].reverse();
        const prev = reversed.find((i) => i < currentRow);
        if (prev !== undefined) {
          focusMatch(prev);
        } else {
          const prevPage = findPageWithMatchCb(currentPage, 'prev');
          if (prevPage !== null && prevPage !== currentPage) {
            pendingSearchNavRef.current = 'prev';
            onPageChange?.(prevPage);
          } else if (matchingDisplayIndices.length > 0) {
            focusMatch(matchingDisplayIndices[matchingDisplayIndices.length - 1]!);
          }
        }
      }
    },
    [
      searchActive,
      focusedCell,
      matchingDisplayIndices,
      findMatchCol,
      findPageWithMatchCb,
      currentPage,
      onPageChange,
      displayToVirtualIndex,
      centreIfOffScreen,
      columns,
      columnWidths,
      idxWidth,
      pinnedLeftOffsets,
      pendingSearchNavRef,
      // The ref OBJECT, not `.current`. Listing the object is what tells biome the `.current`
      // read below is a ref read rather than a missing dependency — the same shape
      // `pendingSearchNavRef` above already relies on. Biome recognises a local `useRef` on sight,
      // but a ref that arrives as an argument needs to be named. Its identity never changes, so it
      // cannot invalidate this callback.
      scrollContainerRef,
      setFocusedCell
    ]
  );

  // Auto-focus match after search-driven page change
  useEffect(() => {
    const nav = pendingSearchNavRef.current;
    if (!nav) return;
    if (matchingDisplayIndices.length === 0) return;
    pendingSearchNavRef.current = null;

    const target =
      nav === 'next'
        ? matchingDisplayIndices[0]!
        : matchingDisplayIndices[matchingDisplayIndices.length - 1]!;
    const col = findMatchCol(target);
    setFocusedCell({ row: target, col });

    // Defer scroll to allow virtualizer to settle
    requestAnimationFrame(() => {
      const virtualIdx = displayToVirtualIndex.get(target);
      if (virtualIdx !== undefined) {
        virtualizer.scrollToIndex(virtualIdx, { align: 'center' });
      }
      scrollColumnIntoView(
        scrollContainerRef.current,
        columns,
        columnWidths,
        idxWidth,
        col,
        DEFAULT_COL_WIDTH,
        ID_COL_WIDTH,
        pinnedLeftOffsets
      );
    });
  }, [
    matchingDisplayIndices,
    findMatchCol,
    displayToVirtualIndex,
    virtualizer,
    columns,
    columnWidths,
    idxWidth,
    pinnedLeftOffsets,
    pendingSearchNavRef,
    scrollContainerRef,
    setFocusedCell
  ]);

  return { navigateSearchMatch };
}
