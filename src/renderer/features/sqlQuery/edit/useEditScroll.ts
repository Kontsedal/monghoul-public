import type { GridEntry } from '@renderer/features/sqlQuery/json/providerQuery.expansion';
import type { Virtualizer } from '@tanstack/react-virtual';
import { type RefObject, useCallback, useEffect, useRef } from 'react';

/**
 * The cell under edit comes into view: Tab stages and opens the next cell, which can be
 * past the edge, and nothing over the header names it. The virtualizer mounts its row first, then
 * the cell scrolls in this grid's own scroller, so another open grid keeps its place. A row that is
 * not on this page or in this order scrolls nothing.
 *
 * It answers `reveal`, the same scroll on demand: a key in the anchored editor's layer while its
 * cell is scrolled out brings the cell back.
 */
export function useEditScroll(
  editing: { rowIndex: number } | null | undefined,
  entries: readonly GridEntry[],
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  scrollContainerRef: RefObject<HTMLDivElement | null>
): () => void {
  // The entries and the edit are read, not triggers: a sort or an expanded panel scrolls nothing
  // by itself.
  const entriesNow = useRef(entries);
  entriesNow.current = entries;
  const editingNow = useRef(editing);
  editingNow.current = editing;
  const frame = useRef(0);

  const reveal = useCallback(() => {
    const open = editingNow.current;
    if (!open) return;
    const index = entriesNow.current.findIndex(
      (entry) => entry.type === 'row' && entry.rowIndex === open.rowIndex
    );
    if (index < 0) return;
    virtualizer.scrollToIndex(index, { align: 'auto' });
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      scrollContainerRef.current
        ?.querySelector('[role="rowgroup"] .tv-cell--editing')
        ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
  }, [virtualizer, scrollContainerRef]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `editing` is the TRIGGER (a new edit scrolls once); `reveal` reads it through a ref.
  useEffect(() => {
    reveal();
    return () => cancelAnimationFrame(frame.current);
  }, [editing, reveal]);

  return reveal;
}
