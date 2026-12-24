import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * Keep the keyboard focus on the same row across a switch between the table and the stacked rows,
 * whose different components would drop the focus to `body`. It notes the row (`data-row-key`) and
 * the control (`aria-label`, shared by both shapes) while focus is in the list, and restores it
 * after a `layout` change; a focus inside an expanded row's detail (`data-detail-of`) returns to
 * its row. A callback ref, so the listeners follow the box, which is absent while the text summary
 * shows.
 */
export function useKeepRowFocus(layout: string): (box: HTMLElement | null) => void {
  const boxRef = useRef<HTMLElement | null>(null);
  const focused = useRef<{ rowKey: string; control: string | null } | null>(null);
  const detach = useRef<(() => void) | null>(null);

  const setBox = useCallback((box: HTMLElement | null) => {
    detach.current?.();
    detach.current = null;
    boxRef.current = box;
    if (!box) return;
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement;
      const row = target.closest<HTMLElement>('[data-row-key]');
      const rowKey = row?.dataset['rowKey'];
      if (row && rowKey !== undefined) {
        focused.current = {
          rowKey,
          control: target === row ? null : target.getAttribute('aria-label')
        };
        return;
      }
      const owner = target.closest<HTMLElement>('[data-detail-of]')?.dataset['detailOf'];
      focused.current = owner === undefined ? null : { rowKey: owner, control: null };
    };
    const onFocusOut = (e: FocusEvent) => {
      const next = e.relatedTarget as Node | null;
      if (next && !box.contains(next)) {
        focused.current = null;
        return;
      }
      // No next target: the user left to nothing, or the element is being removed. Only a
      // removal keeps the note, and the element is gone from the document after the commit.
      if (!next) {
        const target = e.target as HTMLElement;
        queueMicrotask(() => {
          if (target.isConnected) focused.current = null;
        });
      }
    };
    box.addEventListener('focusin', onFocusIn);
    box.addEventListener('focusout', onFocusOut);
    detach.current = () => {
      box.removeEventListener('focusin', onFocusIn);
      box.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  const previous = useRef(layout);
  useLayoutEffect(() => {
    if (previous.current === layout) return;
    previous.current = layout;
    const note = focused.current;
    const box = boxRef.current;
    if (!note || !box) return;
    // The focus is somewhere still: the user moved it, so leave it there.
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const row = Array.from(box.querySelectorAll<HTMLElement>('[data-row-key]')).find(
      (el) => el.dataset['rowKey'] === note.rowKey
    );
    if (!row) return;
    const control =
      note.control === null
        ? null
        : Array.from(row.querySelectorAll<HTMLElement>('[aria-label]')).find(
            (el) => el.getAttribute('aria-label') === note.control
          );
    (control ?? row).focus();
  }, [layout]);

  return setBox;
}
