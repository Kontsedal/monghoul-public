/**
 * The grid's scroll shadows, for every engine's result grid: the side
 * shadows that say there is more table off screen, the header's shadow once the rows scroll under
 * it, and the index gutter's shadow while nothing is pinned.
 *
 * The classes are written straight onto the DOM nodes rather than through state, so a scroll does
 * not re-render the grid.
 */
import type React from 'react';
import { useEffect } from 'react';

export interface GridScrollShadowArgs {
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  scrollShadowRef: React.RefObject<HTMLDivElement | null>;
  scrollShadowRafRef: React.RefObject<number>;
  headerRef: React.RefObject<HTMLDivElement | null>;
  /** The shown columns: a change rebinds the listener (see below). */
  columns: readonly string[];
  /** The pinned columns: the gutter's shadow shows only while there are none. */
  pinnedCount: number;
}

export function useGridScrollShadow({
  scrollContainerRef,
  scrollShadowRef,
  scrollShadowRafRef,
  headerRef,
  columns,
  pinnedCount
}: GridScrollShadowArgs): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: `columns` is a TRIGGER the body does not name. The shadow is decided from the container's `scrollWidth`, and adding or removing a column is what changes it — so the listener has to be rebound and re-run then, or the shadow stays on a table that no longer overflows.
  useEffect(() => {
    const el = scrollContainerRef.current;
    const shadowEl = scrollShadowRef.current;
    const headerEl = headerRef.current;
    if (!el || !shadowEl) return;

    let prevClass = '';
    let prevScrolled = false;
    let prevIdxShadow = false;
    const update = () => {
      scrollShadowRafRef.current = 0;
      const { scrollLeft, scrollTop, scrollWidth, clientWidth } = el;
      const atLeft = scrollLeft > 2;
      const atRight = scrollLeft < scrollWidth - clientWidth - 2;
      let cls = '';
      if (atLeft && atRight) cls = 'tv-scroll-shadow--both';
      else if (atLeft) cls = 'tv-scroll-shadow--left';
      else if (atRight) cls = 'tv-scroll-shadow--right';
      if (cls !== prevClass) {
        if (prevClass) shadowEl.classList.remove(prevClass);
        if (cls) shadowEl.classList.add(cls);
        prevClass = cls;
      }
      // Header shadow when scrolled down
      const scrolled = scrollTop > 2;
      if (headerEl && scrolled !== prevScrolled) {
        headerEl.classList.toggle('tv-header--scrolled', scrolled);
        prevScrolled = scrolled;
      }
      // Index column shadow when scrolled horizontally (only when no pinned columns)
      const showIdxShadow = atLeft && pinnedCount === 0;
      if (showIdxShadow !== prevIdxShadow) {
        el.classList.toggle('tv-idx-shadow', showIdxShadow);
        prevIdxShadow = showIdxShadow;
      }
    };

    const onScroll = () => {
      if (!scrollShadowRafRef.current) {
        scrollShadowRafRef.current = requestAnimationFrame(update);
      }
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    /*
     * A `ResizeObserver` as well as the scroll listener, because RESIZING is the other way the
     * answer changes. A drag of the result panel's divider can make the table fit or overflow,
     * and without the observer the shadow would stay wrong until the next scroll event, which for
     * a table that now fits never comes.
     *
     * The `columns` dep above re-runs this on a column change, which is a different trigger and
     * not a substitute: the container is the same element and its own box is what moved.
     */
    const ro = new ResizeObserver(onScroll);
    ro.observe(el);
    update();
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro.disconnect();
      if (scrollShadowRafRef.current) cancelAnimationFrame(scrollShadowRafRef.current);
    };
  }, [columns, pinnedCount]);
}
