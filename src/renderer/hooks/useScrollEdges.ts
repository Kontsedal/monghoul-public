import { useEffect, useRef, useState } from 'react';

/**
 * Which edges of a scroller still have content beyond them.
 *
 * `'none'` means it all fits. The four values are what a caller puts on `data-overflow`, so the
 * cue is CSS keyed on an attribute rather than a style object rebuilt on every scroll frame.
 */
export type ScrollEdges = 'none' | 'start' | 'end' | 'both';

/**
 * A subpixel tolerance, and it is not optional. A scroller at its true end reports `scrollLeft`
 * as a fraction short of `scrollWidth - clientWidth` on a fractional-DPR display, so an exact
 * comparison leaves the "more this way" cue showing at the end of every scroll. 2px is what
 * `useTableSearchNavigation` uses.
 */
const EPSILON = 2;

/**
 * Reports which edges of a scrolling element still have content past them. Only `scrollWidth`
 * against `clientWidth` knows that, and the tab strip needs it because `main.css` hides its
 * scrollbar.
 *
 * A `ResizeObserver` on the scroller alone misses content growth (one more tab), which does not
 * change the scroller's box, so the content track (`firstElementChild`) is observed too.
 *
 * `ref` must be a stable `useRef`: it is in the effect's dependency list, so a fresh object each
 * render would rebuild the observer on every state change, including the ones this hook causes.
 */
export function useScrollEdges(
  ref: React.RefObject<HTMLElement | null>,
  axis: 'x' | 'y' = 'x'
): ScrollEdges {
  const [edges, setEdges] = useState<ScrollEdges>('none');
  // Read in the measure loop to skip identical setState calls — scroll fires far more often than
  // the answer changes, and every no-op set is a render of the whole strip.
  const edgesRef = useRef<ScrollEdges>('none');
  const rafRef = useRef(0);
  /*
   * The throttle gate is a boolean, not the frame id. With the id, a synchronous rAF (as the tests
   * stub it) clears the id before the assignment writes it back, and the hook then returns early
   * forever.
   */
  const pendingRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const measure = () => {
      pendingRef.current = false;
      const pos = axis === 'x' ? el.scrollLeft : el.scrollTop;
      const total = axis === 'x' ? el.scrollWidth : el.scrollHeight;
      const visible = axis === 'x' ? el.clientWidth : el.clientHeight;

      const before = pos > EPSILON;
      const after = pos < total - visible - EPSILON;
      const next: ScrollEdges =
        before && after ? 'both' : before ? 'start' : after ? 'end' : 'none';

      if (next !== edgesRef.current) {
        edgesRef.current = next;
        setEdges(next);
      }
    };

    const schedule = () => {
      if (pendingRef.current) return;
      pendingRef.current = true;
      rafRef.current = requestAnimationFrame(measure);
    };

    measure();
    // A second pass after layout, for the same reason `useContainerWidth` does it: the first
    // measurement can land before a parent panel library has applied its flex sizes, and a
    // scroller measured at zero width reports no overflow.
    schedule();

    el.addEventListener('scroll', schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    const track = el.firstElementChild;
    if (track) ro.observe(track);

    return () => {
      el.removeEventListener('scroll', schedule);
      ro.disconnect();
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
      pendingRef.current = false;
    };
  }, [ref, axis]);

  return edges;
}
