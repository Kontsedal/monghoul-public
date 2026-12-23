/**
 * The find bar's place among the tree's matches, and its moves to the next and the previous match,
 * across pages.
 */
import type { TreeViewController } from '@renderer/results/views/treeView/treeView.types';
import type { Virtualizer } from '@tanstack/react-virtual';
import type React from 'react';
import { type RefObject, useCallback, useEffect, useMemo } from 'react';

export function useTreeMatchNavigation({
  controller,
  focusedIndex,
  setFocusedIndex,
  virtualizer,
  pendingSearchNavRef
}: {
  controller: Pick<
    TreeViewController,
    | 'searchMode'
    | 'matchingFieldIndices'
    | 'matchCount'
    | 'findPageWithMatchCb'
    | 'currentPage'
    | 'onPageChange'
  >;
  focusedIndex: number;
  setFocusedIndex: React.Dispatch<React.SetStateAction<number>>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  /** The direction of a search that moved to another page, until its match takes the focus. */
  pendingSearchNavRef: RefObject<'next' | 'prev' | null>;
}) {
  const {
    searchMode,
    matchingFieldIndices,
    matchCount,
    findPageWithMatchCb,
    currentPage,
    onPageChange
  } = controller;

  const currentMatchIndex = useMemo(() => {
    if (matchCount === 0) return -1;
    for (let i = matchingFieldIndices.length - 1; i >= 0; i--) {
      if (matchingFieldIndices[i]! <= focusedIndex) return i;
    }
    return -1;
  }, [matchingFieldIndices, focusedIndex, matchCount]);

  const currentMatchRowIndex =
    currentMatchIndex >= 0 ? matchingFieldIndices[currentMatchIndex] : -1;

  // Auto-focus the match after a search-driven page change.
  useEffect(() => {
    const nav = pendingSearchNavRef.current;
    if (!nav) return;
    if (matchingFieldIndices.length === 0) return;
    pendingSearchNavRef.current = null;

    const target =
      nav === 'next'
        ? matchingFieldIndices[0]!
        : matchingFieldIndices[matchingFieldIndices.length - 1]!;
    setFocusedIndex(target);
    virtualizer.scrollToIndex(target, { align: 'center' });
  }, [matchingFieldIndices, virtualizer, pendingSearchNavRef, setFocusedIndex]);

  const navigateToMatch = useCallback(
    (direction: 'next' | 'prev') => {
      const term = searchMode.mode === 'text' ? searchMode.term : '';
      if (!term) return;

      if (direction === 'next') {
        const nextMatch = matchingFieldIndices.find((i) => i > focusedIndex);
        if (nextMatch !== undefined) {
          setFocusedIndex(nextMatch);
          virtualizer.scrollToIndex(nextMatch, { align: 'center' });
        } else {
          // No more matches on this page — try next page
          const nextPage = findPageWithMatchCb(currentPage, 'next');
          if (nextPage !== null && nextPage !== currentPage) {
            pendingSearchNavRef.current = 'next';
            onPageChange?.(nextPage);
          } else if (matchingFieldIndices.length > 0) {
            const first = matchingFieldIndices[0]!;
            setFocusedIndex(first);
            virtualizer.scrollToIndex(first, { align: 'center' });
          }
        }
      } else {
        const reversed = [...matchingFieldIndices].reverse();
        const prevMatch = reversed.find((i) => i < focusedIndex);
        if (prevMatch !== undefined) {
          setFocusedIndex(prevMatch);
          virtualizer.scrollToIndex(prevMatch, { align: 'center' });
        } else {
          const prevPage = findPageWithMatchCb(currentPage, 'prev');
          if (prevPage !== null && prevPage !== currentPage) {
            pendingSearchNavRef.current = 'prev';
            onPageChange?.(prevPage);
          } else if (matchingFieldIndices.length > 0) {
            const last = matchingFieldIndices[matchingFieldIndices.length - 1]!;
            setFocusedIndex(last);
            virtualizer.scrollToIndex(last, { align: 'center' });
          }
        }
      }
    },
    [
      searchMode,
      matchingFieldIndices,
      focusedIndex,
      virtualizer,
      findPageWithMatchCb,
      currentPage,
      onPageChange,
      pendingSearchNavRef,
      setFocusedIndex
    ]
  );

  return { currentMatchIndex, currentMatchRowIndex, navigateToMatch };
}
