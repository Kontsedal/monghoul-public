import { useGridScrollShadow } from '@renderer/results/grid/useGridScrollShadow';
import { useGridSearchNavigation } from '@renderer/results/grid/useGridSearchNavigation';
import type React from 'react';
import { useEffect } from 'react';

/** Everything the two behaviours read off the view. */
export interface TableSearchNavigationArgs {
  searchMode: { mode: string };
  focusedCell: { row: number; col: number } | null;
  setFocusedCell: (cell: { row: number; col: number } | null) => void;
  findMatchCol: (displayIndex: number) => number;
  displayToVirtualIndex: Map<number, number>;
  displayToOriginalIndex: Map<number, number>;
  virtualizer: {
    scrollToIndex: (index: number, opts?: { align?: 'auto' | 'center' }) => void;
    /**
     * `[offset, align]`, with `align` still `'auto'` when the row is ALREADY in view. That is the
     * only public way to ask the virtualizer whether a scroll is needed, and it is what
     * `centreIfOffScreen` below reads.
     */
    getOffsetForIndex: (
      index: number,
      align?: 'auto' | 'start' | 'center' | 'end'
    ) => readonly [number, string] | undefined;
  };
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  scrollShadowRef: React.RefObject<HTMLDivElement | null>;
  scrollShadowRafRef: React.RefObject<number>;
  headerRef: React.RefObject<HTMLDivElement | null>;
  columns: string[];
  columnWidths: Map<string, number>;
  idxWidth: number;
  matchingDisplayIndices: number[];
  expandedRows: Map<number, { column: string; value: unknown }>;
  pinnedColumns: Set<string>;
  pinnedLeftOffsets: Map<string, number>;
  onPageChange?: (page: number) => void;
  onFocusedDocChange?: (doc: Record<string, unknown> | null, index: number | null) => void;
  pendingSearchNavRef: React.RefObject<'next' | 'prev' | null>;
  findPageWithMatchCb: (page: number, direction: 'next' | 'prev') => number | null;
  currentPage: number;
  documents: Record<string, unknown>[];
}

/**
 * Moving between search hits, and the scroll shadows (`useGridScrollShadow`, shared with every
 * engine's grid).
 *
 * Both need the virtualizer and the scroll container, which only exist in the view — a match two
 * screens down has to be scrolled to before it can be focused, and the shadow is written straight
 * onto the DOM node rather than through state so a scroll does not re-render the grid.
 */
export function useTableSearchNavigation(args: TableSearchNavigationArgs) {
  const {
    searchMode,
    focusedCell,
    setFocusedCell,
    findMatchCol,
    displayToVirtualIndex,
    displayToOriginalIndex,
    virtualizer,
    scrollContainerRef,
    scrollShadowRef,
    scrollShadowRafRef,
    headerRef,
    columns,
    columnWidths,
    idxWidth,
    matchingDisplayIndices,
    expandedRows,
    pinnedColumns,
    pinnedLeftOffsets,
    onPageChange,
    onFocusedDocChange,
    pendingSearchNavRef,
    findPageWithMatchCb,
    currentPage,
    documents
  } = args;

  // Moving between matches, across pages too, is every engine's.
  const { navigateSearchMatch } = useGridSearchNavigation({
    searchActive: searchMode.mode !== 'none',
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
  });

  // Emit focused-doc change so the parent can drive the preview drawer
  useEffect(() => {
    if (!onFocusedDocChange) return;
    if (!focusedCell) {
      onFocusedDocChange(null, null);
      return;
    }
    const origIdx = displayToOriginalIndex.get(focusedCell.row);
    if (origIdx === undefined) {
      onFocusedDocChange(null, null);
      return;
    }
    // origIdx is a global index into the full documents array — NOT into
    // sortedDocs, which only holds the current page (indices 0..pageSize-1).
    // Indexing sortedDocs with a global index returns undefined past page 1.
    const doc = documents[origIdx];
    onFocusedDocChange(doc ?? null, doc ? origIdx : null);
  }, [focusedCell, displayToOriginalIndex, documents, onFocusedDocChange]);

  // Scroll within expanded panel when search navigation focuses a row with an expanded view
  // biome-ignore lint/correctness/useExhaustiveDependencies: the rule wants `scrollContainerRef.current` tracked, and it cannot be. The ref arrives as a PARAMETER, so the rule cannot see it is a `useRef` and treats `.current` as ordinary state — but mutating a ref does not re-render, so listing it would be a dependency React can never honour. The ref object itself is in the list, which is the stable identity that matters.
  useEffect(() => {
    if (!focusedCell || searchMode.mode === 'none') return;
    const origIdx = displayToOriginalIndex.get(focusedCell.row);
    if (origIdx === undefined || !expandedRows.has(origIdx)) return;

    let cancelled = false;
    requestAnimationFrame(() => {
      if (cancelled) return;
      requestAnimationFrame(() => {
        if (cancelled) return;
        const el = scrollContainerRef.current;
        if (!el) return;
        const panel = el.querySelector(`[data-expanded-for="${origIdx}"]`);
        if (!panel) return;
        const content = panel.querySelector('.tv-nested-viewer-content');
        if (!content) return;
        const mark = content.querySelector('.tv-match-mark');
        if (!mark) return;

        const contentRect = content.getBoundingClientRect();
        const markRect = (mark as HTMLElement).getBoundingClientRect();

        if (markRect.top < contentRect.top || markRect.bottom > contentRect.bottom) {
          const offset = markRect.top - contentRect.top - contentRect.height / 3;
          content.scrollTo({ top: content.scrollTop + offset, behavior: 'smooth' });
        }
      });
    });

    return () => {
      cancelled = true;
    };
  }, [focusedCell, searchMode, displayToOriginalIndex, expandedRows]);

  // The scroll shadows, shared with every engine's grid.
  useGridScrollShadow({
    scrollContainerRef,
    scrollShadowRef,
    scrollShadowRafRef,
    headerRef,
    columns,
    pinnedCount: pinnedColumns.size
  });

  return { navigateSearchMatch };
}
