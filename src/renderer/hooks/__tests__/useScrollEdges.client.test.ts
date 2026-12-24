import { useScrollEdges } from '@renderer/hooks/useScrollEdges';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * happy-dom reports every layout metric as 0, so a real element always looks like it fits. The
 * metrics are stubbed on a fake node instead, which is the honest shape of this test: the hook's
 * whole job is a comparison between three numbers, and the numbers are the subject.
 */
let resizeCallback: (entries: unknown[]) => void;
let observedNodes: Element[] = [];
let scrollListener: (() => void) | undefined;
let disconnected = false;

beforeEach(() => {
  observedNodes = [];
  scrollListener = undefined;
  disconnected = false;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: (entries: unknown[]) => void) {
        resizeCallback = cb;
      }
      observe(el: Element) {
        observedNodes.push(el);
      }
      disconnect() {
        disconnected = true;
      }
    }
  );
  // Synchronous rAF, so a measurement is readable on the line after the act() that caused it.
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
    cb();
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});

type Metrics = { scrollLeft?: number; scrollWidth?: number; clientWidth?: number };

function node(m: Metrics, child: Element | null = null) {
  const el = {
    scrollLeft: m.scrollLeft ?? 0,
    scrollTop: 0,
    scrollWidth: m.scrollWidth ?? 0,
    scrollHeight: 0,
    clientWidth: m.clientWidth ?? 0,
    clientHeight: 0,
    firstElementChild: child,
    addEventListener: (event: string, cb: () => void) => {
      if (event === 'scroll') scrollListener = cb;
    },
    removeEventListener: () => {
      scrollListener = undefined;
    }
  };
  return el as unknown as HTMLElement;
}

/**
 * A stable ref per element, memoized, not `{ current: el }` inline.
 *
 * `ref` is in the hook's dependency list, so an object rebuilt on each render makes the effect
 * tear down and re-subscribe on every state change, including the one the hook triggers itself.
 * Every real call site holds a `useRef`, and this is that.
 */
const refs = new WeakMap<object, { current: HTMLElement | null }>();
function ref(el: HTMLElement | null): { current: HTMLElement | null } {
  if (!el) return { current: null };
  let existing = refs.get(el);
  if (!existing) {
    existing = { current: el };
    refs.set(el, existing);
  }
  return existing;
}

describe('useScrollEdges', () => {
  it('reports none when the content fits', () => {
    const el = node({ scrollWidth: 400, clientWidth: 400 });
    const { result } = renderHook(() => useScrollEdges(ref(el)));
    expect(result.current).toBe('none');
  });

  it('reports end at the start of an overflowing scroller', () => {
    const el = node({ scrollLeft: 0, scrollWidth: 900, clientWidth: 400 });
    const { result } = renderHook(() => useScrollEdges(ref(el)));
    expect(result.current).toBe('end');
  });

  it('reports both in the middle', () => {
    const el = node({ scrollLeft: 250, scrollWidth: 900, clientWidth: 400 });
    const { result } = renderHook(() => useScrollEdges(ref(el)));
    expect(result.current).toBe('both');
  });

  it('reports start at the far end', () => {
    const el = node({ scrollLeft: 500, scrollWidth: 900, clientWidth: 400 });
    const { result } = renderHook(() => useScrollEdges(ref(el)));
    expect(result.current).toBe('start');
  });

  /**
   * The tolerance is the point, not a detail. A scroller one pixel short of its true end is at
   * its end for a user, and on a fractional-DPR display that is where it stops, so an exact
   * comparison leaves "there is more this way" showing after every scroll to the end.
   */
  it('treats a subpixel gap at either edge as being at that edge', () => {
    const atEnd = node({ scrollLeft: 499, scrollWidth: 900, clientWidth: 400 });
    expect(renderHook(() => useScrollEdges(ref(atEnd))).result.current).toBe('start');

    const atStart = node({ scrollLeft: 1, scrollWidth: 900, clientWidth: 400 });
    expect(renderHook(() => useScrollEdges(ref(atStart))).result.current).toBe('end');

    // …and 3px is past the tolerance, so it is a real scroll in both directions.
    const nudged = node({ scrollLeft: 3, scrollWidth: 900, clientWidth: 400 });
    expect(renderHook(() => useScrollEdges(ref(nudged))).result.current).toBe('both');
  });

  it('re-measures when the element scrolls', () => {
    const el = node({ scrollLeft: 0, scrollWidth: 900, clientWidth: 400 });
    const { result } = renderHook(() => useScrollEdges(ref(el)));
    expect(result.current).toBe('end');

    act(() => {
      (el as unknown as { scrollLeft: number }).scrollLeft = 500;
      scrollListener?.();
    });
    expect(result.current).toBe('start');
  });

  /**
   * Horizontal overflow appears when the content grows, and that does not change the scroller's
   * own box, so the content track has to be observed too. Otherwise "a tab was opened" never
   * refreshes the cue.
   */
  it('observes the content track as well as the scroller', () => {
    const track = { nodeName: 'DIV' } as unknown as Element;
    const el = node({ scrollWidth: 400, clientWidth: 400 }, track);
    const { result } = renderHook(() => useScrollEdges(ref(el)));
    expect(result.current).toBe('none');
    expect(observedNodes).toHaveLength(2);
    expect(observedNodes[1]).toBe(track);

    act(() => {
      (el as unknown as { scrollWidth: number }).scrollWidth = 900;
      resizeCallback([]);
    });
    expect(result.current).toBe('end');
  });

  it('still works when the scroller has no element child', () => {
    const el = node({ scrollWidth: 900, clientWidth: 400 }, null);
    const { result } = renderHook(() => useScrollEdges(ref(el)));
    expect(observedNodes).toHaveLength(1);
    expect(result.current).toBe('end');
  });

  it('measures the vertical axis when asked', () => {
    const el = node({ scrollWidth: 900, clientWidth: 400 });
    Object.assign(el, { scrollTop: 0, scrollHeight: 900, clientHeight: 400 });
    const { result } = renderHook(() => useScrollEdges(ref(el), 'y'));
    expect(result.current).toBe('end');
  });

  it('detaches its listener and observer on unmount', () => {
    const el = node({ scrollWidth: 900, clientWidth: 400 });
    const { unmount } = renderHook(() => useScrollEdges(ref(el)));
    expect(scrollListener).toBeDefined();
    unmount();
    expect(scrollListener).toBeUndefined();
    expect(disconnected).toBe(true);
  });

  it('does nothing at all when the ref is empty', () => {
    const { result } = renderHook(() => useScrollEdges(ref(null)));
    expect(result.current).toBe('none');
    expect(observedNodes).toHaveLength(0);
  });
});
