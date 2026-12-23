import { useEffect, useRef } from 'react';

/**
 * The focus goes back to the grid when an edit closes: Enter or Escape removes the field and leaves
 * the focus on the body, where no grid key works, so `giveBack` makes the view's keyboard host and
 * the edited cell or row focused. A close caused by a click elsewhere keeps that focus: the check
 * waits one task, because a focus call during the blur makes Chromium drop the clicked control's
 * focus. `editing` must keep its identity while one edit is open.
 */
export function useEditFocusReturn<T>(
  editing: T | null | undefined,
  giveBack: (closed: T) => void
): void {
  const before = useRef(editing ?? null);
  const giveBackNow = useRef(giveBack);
  giveBackNow.current = giveBack;
  useEffect(() => {
    const closed = before.current;
    before.current = editing ?? null;
    if (closed === null || (editing !== null && editing !== undefined)) return;
    const timer = setTimeout(() => {
      const active = document.activeElement;
      if (active !== null && active !== document.body) return;
      giveBackNow.current(closed);
    }, 0);
    return () => clearTimeout(timer);
  }, [editing]);
}

/** The grid's keyboard host around `scroller` (`resultGridShell.tsx`), focused with no scroll. */
export function focusGridHost(scroller: HTMLElement | null): boolean {
  const host = scroller?.closest<HTMLElement>('[data-kb-context="table"]');
  host?.focus({ preventScroll: true });
  return host !== null && host !== undefined;
}
