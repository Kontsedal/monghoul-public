import type { Virtualizer } from '@tanstack/react-virtual';
import { type RefObject, useCallback, useEffect, useRef } from 'react';

/**
 * The way back to a MongoDB edit (as SQL's `useEditScroll` does): a key
 * in the layer while its anchor is out of view brings the anchor back. The table and the tree keep
 * the edited row drawn, so a wheel scroll only hides the layer; `reveal` scrolls the row into view,
 * then the anchor into the scroller's view. A document on another page turns the page first, and
 * the scroll runs once that page is drawn.
 */
export function useMongoEditReveal({
  editingPath,
  indexOf,
  rows,
  virtualizer,
  scrollerRef,
  findAnchor,
  currentPage,
  pageSize,
  onPageChange
}: {
  editingPath: string | null;
  /** The virtualizer's index of the edit's row, or -1 when the page does not draw it. */
  indexOf: (path: string) => number;
  /** The view's rows: a new list after a page change finishes a reveal that turned the page. */
  rows: unknown;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  scrollerRef: RefObject<HTMLElement | null>;
  findAnchor: (scroller: HTMLElement | null, path: string) => Element | null;
  currentPage: number | undefined;
  pageSize: number | undefined;
  onPageChange: ((page: number) => void) | undefined;
}): () => void {
  // Read when a key asks, not triggers: a sort or a page change scrolls nothing by itself.
  const now = useRef({ editingPath, indexOf, currentPage, pageSize, onPageChange });
  now.current = { editingPath, indexOf, currentPage, pageSize, onPageChange };
  const frame = useRef(0);
  const turned = useRef(false);

  const reveal = useCallback(() => {
    const { editingPath: path, indexOf: rowOf, currentPage: page, pageSize: size } = now.current;
    if (path === null) return;
    const index = rowOf(path);
    if (index < 0) {
      const target = pageOf(path, size);
      if (target !== null && target !== page && now.current.onPageChange) {
        turned.current = true;
        now.current.onPageChange(target);
      }
      return;
    }
    virtualizer.scrollToIndex(index, { align: 'auto' });
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      findAnchor(scrollerRef.current, path)?.scrollIntoView?.({
        block: 'nearest',
        inline: 'nearest'
      });
    });
  }, [virtualizer, scrollerRef, findAnchor]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `rows` is the TRIGGER: the page a reveal turned to is drawn, so the scroll runs.
  useEffect(() => {
    if (!turned.current) return;
    turned.current = false;
    reveal();
  }, [rows, reveal]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  return reveal;
}

/** The page of the document an edit path names (`doc[i]…`), or null for the one document. */
function pageOf(path: string, pageSize: number | undefined): number | null {
  const index = /^doc\[(\d+)\]/.exec(path)?.[1];
  if (index === undefined || !pageSize || pageSize <= 0) return null;
  return Math.floor(Number(index) / pageSize) + 1;
}
