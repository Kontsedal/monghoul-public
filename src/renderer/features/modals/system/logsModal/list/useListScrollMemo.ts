/**
 * A log list's scroll position, kept across a modal hop: the controller's state survives through
 * `workspace/modals/coveredModalMemory.ts`, but scroll is the DOM's, so this records it on the
 * controller's `viewMemo` and restores it once the first rows show. The list can appear late (AI
 * Activity waits for its gate count), so both effects have no dependency list and read
 * `listRef.current` after every render. Layout effects, so the restore lands before the view
 * scrolls the selected row in with `align: 'auto'`.
 */
import { type RefObject, useLayoutEffect, useRef } from 'react';

export function useListScrollMemo(
  listRef: RefObject<HTMLDivElement | null>,
  memo: { scrollTop?: number },
  rowCount: number,
  /**
   * Told whether the list is scrolled past its first row: Operation Logs holds its first
   * page while the user reads down it. Read through a ref, so a new function does not re-bind.
   */
  onScrolled?: (scrolled: boolean) => void,
  rowPx = 56
): void {
  const onScrolledRef = useRef(onScrolled);
  onScrolledRef.current = onScrolled;
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const record = () => {
      memo.scrollTop = el.scrollTop;
      onScrolledRef.current?.(el.scrollTop > rowPx);
    };
    el.addEventListener('scroll', record, { passive: true });
    return () => el.removeEventListener('scroll', record);
  });

  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || rowCount === 0) return;
    const el = listRef.current;
    if (!el) return;
    restored.current = true;
    if (memo.scrollTop !== undefined) el.scrollTop = memo.scrollTop;
  });
}
