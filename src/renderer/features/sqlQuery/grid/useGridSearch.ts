import type { ProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { useGridSearchNavigation } from '@renderer/results/grid/useGridSearchNavigation';
import type { FocusedCell } from '@renderer/results/views/tableView/tableView.types';
import type { Virtualizer } from '@tanstack/react-virtual';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { useGridColumns } from './useGridColumns';
import type { GridSignals } from './useGridSignals';

type Columns = ReturnType<typeof useGridColumns>;

/**
 * The SQL grid's find bar: the move to the next or the previous match, across pages too, and the
 * place of the focused match among every loaded row's matches. The matching itself is the grid
 * controller's (`grid.pageMatches`).
 */
export function useGridSearch(args: {
  grid: ProviderGrid;
  signals: Pick<
    GridSignals,
    'search' | 'showSearch' | 'pageMatches' | 'startIndex' | 'page' | 'matchesBefore'
  >;
  layout: Pick<
    Columns,
    | 'columns'
    | 'columnWidths'
    | 'idxWidth'
    | 'matchingDisplayIndices'
    | 'pinnedLeftOffsets'
    | 'displayToVirtualIndex'
  >;
  focusedCell: FocusedCell | null;
  setFocusedCell: React.Dispatch<React.SetStateAction<FocusedCell | null>>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { grid, signals, layout, focusedCell, setFocusedCell, virtualizer, scrollContainerRef } =
    args;
  const { search, showSearch, pageMatches, startIndex, page, matchesBefore } = signals;
  const searchInputRef = useRef<HTMLInputElement>(null);
  // The 250 ms wait is the grid's (`SEARCH_DEBOUNCE_MS`); the find bar's own timer stays unused.
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingSearchNavRef = useRef<'next' | 'prev' | null>(null);
  useEffect(() => {
    if (showSearch) searchInputRef.current?.focus();
  }, [showSearch]);

  const findMatchCol = useCallback(
    (displayIndex: number) => {
      const hits = pageMatches.get(displayIndex - startIndex);
      if (hits) for (const col of hits) return col;
      return 0;
    },
    [pageMatches, startIndex]
  );
  const onSearchPageChange = useCallback(
    (next: number) => grid.setPage(next, { searchNav: true }),
    [grid]
  );
  const { navigateSearchMatch } = useGridSearchNavigation({
    searchActive: search.trim() !== '',
    focusedCell,
    setFocusedCell,
    findMatchCol,
    displayToVirtualIndex: layout.displayToVirtualIndex,
    virtualizer,
    scrollContainerRef,
    columns: layout.columns,
    columnWidths: layout.columnWidths,
    idxWidth: layout.idxWidth,
    matchingDisplayIndices: layout.matchingDisplayIndices,
    pinnedLeftOffsets: layout.pinnedLeftOffsets,
    onPageChange: onSearchPageChange,
    pendingSearchNavRef,
    findPageWithMatchCb: grid.findPageWithMatch,
    currentPage: page
  });
  // The place of the focused match among every loaded row's matches, as the total counts them:
  // the matches of the pages before, then this page's.
  const { matchingDisplayIndices } = layout;
  const currentSearchMatchIndex = useMemo(() => {
    if (!focusedCell) return -1;
    for (let i = matchingDisplayIndices.length - 1; i >= 0; i--) {
      if (matchingDisplayIndices[i]! <= focusedCell.row) return matchesBefore + i;
    }
    return -1;
  }, [matchingDisplayIndices, focusedCell, matchesBefore]);

  return { searchInputRef, searchDebounceRef, navigateSearchMatch, currentSearchMatchIndex };
}
