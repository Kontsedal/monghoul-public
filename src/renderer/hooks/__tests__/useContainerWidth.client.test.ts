import { useContainerWidth, useWindowIsSmall } from '@renderer/hooks/useContainerWidth';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let resizeCallback: (entries: any[]) => void;
let observedNodes: Element[] = [];

beforeEach(() => {
  observedNodes = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: any) {
        resizeCallback = cb;
      }
      observe(el: Element) {
        observedNodes.push(el);
      }
      disconnect() {}
    }
  );
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
    cb();
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});

function createMockNode(width: number): HTMLDivElement {
  return {
    getBoundingClientRect: () => ({ width }) as DOMRect
  } as unknown as HTMLDivElement;
}

function simulateResize(node: HTMLDivElement) {
  resizeCallback([{ target: node }]);
}

describe('useContainerWidth', () => {
  it('returns initial state before ref is attached', () => {
    const { result } = renderHook(() => useContainerWidth());
    expect(result.current.isSmall).toBe(false);
    expect(result.current.width).toBe(0);
  });

  it('containerRef is a callback function', () => {
    const { result } = renderHook(() => useContainerWidth());
    expect(typeof result.current.containerRef).toBe('function');
  });

  it('measures width when ref callback is called with a node', () => {
    const { result } = renderHook(() => useContainerWidth(600));
    const node = createMockNode(800);

    act(() => {
      result.current.containerRef(node);
    });

    expect(result.current.width).toBe(800);
    expect(result.current.isSmall).toBe(false);
  });

  it('sets isSmall true when width is below breakpoint on first measure', () => {
    const { result } = renderHook(() => useContainerWidth(600));
    const node = createMockNode(500);

    act(() => {
      result.current.containerRef(node);
    });

    expect(result.current.width).toBe(500);
    expect(result.current.isSmall).toBe(true);
  });

  it('uses default breakpoint of 600', () => {
    const { result } = renderHook(() => useContainerWidth());
    const node = createMockNode(599);

    act(() => {
      result.current.containerRef(node);
    });

    expect(result.current.isSmall).toBe(true);
  });

  it('sets isSmall false when width equals breakpoint on first measure', () => {
    const { result } = renderHook(() => useContainerWidth(600));
    const node = createMockNode(600);

    act(() => {
      result.current.containerRef(node);
    });

    // w < breakpoint => 600 < 600 is false
    expect(result.current.isSmall).toBe(false);
  });

  it('updates width on resize via ResizeObserver', () => {
    const { result } = renderHook(() => useContainerWidth(600));
    const node = createMockNode(800);

    act(() => {
      result.current.containerRef(node);
    });

    expect(result.current.width).toBe(800);

    (node.getBoundingClientRect as any) = () => ({ width: 400 }) as DOMRect;
    act(() => {
      simulateResize(node);
    });

    expect(result.current.width).toBe(400);
    expect(result.current.isSmall).toBe(true);
  });

  describe('dead band (±10px)', () => {
    it('stays isSmall=true when growing into the dead band (below breakpoint + 10)', () => {
      const { result } = renderHook(() => useContainerWidth(600));
      const node = createMockNode(500);

      act(() => {
        result.current.containerRef(node);
      });
      expect(result.current.isSmall).toBe(true);

      // Grow to 605 — inside dead band (< 610), should stay small
      (node.getBoundingClientRect as any) = () => ({ width: 605 }) as DOMRect;
      act(() => {
        simulateResize(node);
      });
      expect(result.current.width).toBe(605);
      expect(result.current.isSmall).toBe(true);
    });

    it('flips isSmall=false when growing past breakpoint + dead band', () => {
      const { result } = renderHook(() => useContainerWidth(600));
      const node = createMockNode(500);

      act(() => {
        result.current.containerRef(node);
      });
      expect(result.current.isSmall).toBe(true);

      // Grow to 610 — at the boundary: w < 610 is false, so isSmall flips
      (node.getBoundingClientRect as any) = () => ({ width: 610 }) as DOMRect;
      act(() => {
        simulateResize(node);
      });
      expect(result.current.width).toBe(610);
      expect(result.current.isSmall).toBe(false);
    });

    it('stays isSmall=false when shrinking into the dead band (above breakpoint - 10)', () => {
      const { result } = renderHook(() => useContainerWidth(600));
      const node = createMockNode(800);

      act(() => {
        result.current.containerRef(node);
      });
      expect(result.current.isSmall).toBe(false);

      // Shrink to 595 — inside dead band (>= 590), should stay not-small
      (node.getBoundingClientRect as any) = () => ({ width: 595 }) as DOMRect;
      act(() => {
        simulateResize(node);
      });
      expect(result.current.width).toBe(595);
      expect(result.current.isSmall).toBe(false);
    });

    it('flips isSmall=true when shrinking past breakpoint - dead band', () => {
      const { result } = renderHook(() => useContainerWidth(600));
      const node = createMockNode(800);

      act(() => {
        result.current.containerRef(node);
      });
      expect(result.current.isSmall).toBe(false);

      // Shrink to 589 — below dead band (< 590), so isSmall flips
      (node.getBoundingClientRect as any) = () => ({ width: 589 }) as DOMRect;
      act(() => {
        simulateResize(node);
      });
      expect(result.current.width).toBe(589);
      expect(result.current.isSmall).toBe(true);
    });

    it('prevents rapid toggling near breakpoint', () => {
      const { result } = renderHook(() => useContainerWidth(600));
      const node = createMockNode(800);

      act(() => {
        result.current.containerRef(node);
      });
      expect(result.current.isSmall).toBe(false);

      // Shrink to just below breakpoint - dead band => becomes small
      (node.getBoundingClientRect as any) = () => ({ width: 589 }) as DOMRect;
      act(() => {
        simulateResize(node);
      });
      expect(result.current.isSmall).toBe(true);

      // Grow to 600 — still in dead band (< 610), stays small
      (node.getBoundingClientRect as any) = () => ({ width: 600 }) as DOMRect;
      act(() => {
        simulateResize(node);
      });
      expect(result.current.isSmall).toBe(true);

      // Grow to 609 — still in dead band (< 610), stays small
      (node.getBoundingClientRect as any) = () => ({ width: 609 }) as DOMRect;
      act(() => {
        simulateResize(node);
      });
      expect(result.current.isSmall).toBe(true);

      // Grow to 611 — past dead band, flips to not small
      (node.getBoundingClientRect as any) = () => ({ width: 611 }) as DOMRect;
      act(() => {
        simulateResize(node);
      });
      expect(result.current.isSmall).toBe(false);

      // Shrink to 591 — inside dead band (>= 590), stays not-small
      (node.getBoundingClientRect as any) = () => ({ width: 591 }) as DOMRect;
      act(() => {
        simulateResize(node);
      });
      expect(result.current.isSmall).toBe(false);
    });
  });

  it('ignores zero-width measurements', () => {
    const { result } = renderHook(() => useContainerWidth(600));
    const node = createMockNode(0);

    act(() => {
      result.current.containerRef(node);
    });

    expect(result.current.width).toBe(0);
    expect(result.current.isSmall).toBe(false);
  });

  it('ignores width changes smaller than 1px', () => {
    const { result } = renderHook(() => useContainerWidth(600));
    const node = createMockNode(800);

    act(() => {
      result.current.containerRef(node);
    });
    expect(result.current.width).toBe(800);

    // Change by 0.5px — should be ignored
    (node.getBoundingClientRect as any) = () => ({ width: 800.4 }) as DOMRect;
    act(() => {
      simulateResize(node);
    });
    expect(result.current.width).toBe(800);
  });

  it('resets when ref callback is called with null', () => {
    const { result } = renderHook(() => useContainerWidth(600));
    const node = createMockNode(400);

    act(() => {
      result.current.containerRef(node);
    });
    expect(result.current.isSmall).toBe(true);
    expect(result.current.width).toBe(400);

    // Detach — state stays, but re-initialization will behave as first measure
    act(() => {
      result.current.containerRef(null);
    });

    // Re-attach with a wide node — should use first-measure logic (no dead band)
    const wideNode = createMockNode(600);
    act(() => {
      result.current.containerRef(wideNode);
    });
    // First measure: 600 < 600 is false
    expect(result.current.isSmall).toBe(false);
    expect(result.current.width).toBe(600);
  });

  it('accepts a custom breakpoint', () => {
    const { result } = renderHook(() => useContainerWidth(400));
    const node = createMockNode(395);

    act(() => {
      result.current.containerRef(node);
    });

    expect(result.current.isSmall).toBe(true);

    // Dead band for 400 breakpoint: stays small until >= 410
    (node.getBoundingClientRect as any) = () => ({ width: 405 }) as DOMRect;
    act(() => {
      simulateResize(node);
    });
    expect(result.current.isSmall).toBe(true);

    (node.getBoundingClientRect as any) = () => ({ width: 410 }) as DOMRect;
    act(() => {
      simulateResize(node);
    });
    expect(result.current.isSmall).toBe(false);
  });
});

// A result in window fullscreen takes the window's width, not its panel's.
describe('useWindowIsSmall', () => {
  const setWindowWidth = (width: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    window.dispatchEvent(new Event('resize'));
  };

  it('is false while it is not enabled, in a narrow window', () => {
    setWindowWidth(280);
    const { result } = renderHook(() => useWindowIsSmall(false));
    expect(result.current).toBe(false);
  });

  it('follows the window width once enabled, with the dead band', () => {
    setWindowWidth(280);
    const { result, rerender } = renderHook(({ on }) => useWindowIsSmall(on), {
      initialProps: { on: false }
    });
    rerender({ on: true });
    expect(result.current).toBe(true);

    act(() => setWindowWidth(605));
    expect(result.current).toBe(true);
    act(() => setWindowWidth(610));
    expect(result.current).toBe(false);
    act(() => setWindowWidth(595));
    expect(result.current).toBe(false);
    act(() => setWindowWidth(589));
    expect(result.current).toBe(true);

    rerender({ on: false });
    expect(result.current).toBe(false);
  });
});
