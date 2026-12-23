import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const DEAD_BAND = 10;

/**
 * A container's width against a breakpoint, for responsive styling. A callback ref re-attaches the
 * observer whenever the element mounts (after a loader, say); one `requestAnimationFrame` retry
 * covers a first measurement taken before a parent (react-resizable-panels) applied its sizes; a
 * ResizeObserver handles the rest. A ±10 px dead band stops toggling at the breakpoint.
 */
export const useContainerWidth = (
  breakpoint: number = 600
): {
  isSmall: boolean;
  width: number;
  containerRef: React.RefCallback<HTMLDivElement>;
} => {
  const [isSmall, setIsSmall] = useState(false);
  const [width, setWidth] = useState(0);
  const isSmallRef = useRef(false);
  const widthRef = useRef(0);
  const initializedRef = useRef(false);
  const observerRef = useRef<ResizeObserver | null>(null);
  const rafRef = useRef(0);

  const containerRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }

      if (!node) {
        initializedRef.current = false;
        return;
      }

      const update = () => {
        const w = node.getBoundingClientRect().width;
        if (w <= 0) return;

        // Track raw width
        if (Math.abs(w - widthRef.current) >= 1) {
          widthRef.current = w;
          setWidth(w);
        }

        let next: boolean;
        if (!initializedRef.current) {
          initializedRef.current = true;
          next = w < breakpoint;
        } else if (isSmallRef.current) {
          next = w < breakpoint + DEAD_BAND;
        } else {
          next = w < breakpoint - DEAD_BAND;
        }

        if (next !== isSmallRef.current) {
          isSmallRef.current = next;
          setIsSmall(next);
        }
      };

      // Measure now + retry after the browser has computed layout
      update();
      rafRef.current = requestAnimationFrame(update);

      const ro = new ResizeObserver(update);
      ro.observe(node);
      observerRef.current = ro;
    },
    [breakpoint]
  );

  useEffect(() => {
    return () => {
      observerRef.current?.disconnect();
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  return { isSmall, width, containerRef };
};

/**
 * Whether the WINDOW is narrower than `breakpoint`, with the same dead band as
 * `useContainerWidth`. For a result in window fullscreen, which covers the window, so the panel's
 * width says nothing about its room. Tracked only while `enabled`; `false` otherwise.
 *
 * The first measure is a layout effect, so a result that goes to window fullscreen in a narrow
 * window never paints its wide header first.
 */
export const useWindowIsSmall = (enabled: boolean, breakpoint: number = 600): boolean => {
  const [isSmall, setIsSmall] = useState(false);
  const isSmallRef = useRef(false);

  useLayoutEffect(() => {
    if (!enabled) {
      isSmallRef.current = false;
      setIsSmall(false);
      return;
    }
    const update = (first: boolean) => {
      const w = window.innerWidth;
      const band = first ? 0 : isSmallRef.current ? DEAD_BAND : -DEAD_BAND;
      const next = w < breakpoint + band;
      if (next !== isSmallRef.current) {
        isSmallRef.current = next;
        setIsSmall(next);
      }
    };
    update(true);
    const onResize = () => update(false);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [enabled, breakpoint]);

  return isSmall;
};
