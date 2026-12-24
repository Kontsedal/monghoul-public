/**
 * `useIsStuck`: the shadow under a stuck connection or database header, and the only part of
 * `Tree` that reads layout on scroll. Its failure modes are invisible in a screenshot and silent
 * in the console.
 *
 * - The **scroll-parent walk** climbs until it finds `overflow: auto|scroll` *or* SimpleBar's
 *   `.simplebar-content-wrapper`, the container the app actually uses, which does NOT report a
 *   scrollable overflow. Without that special case the sidebar gets no scroll listener.
 * - The **threshold** is `containerTop + stickyTop + 1`, and `stickyTop` differs per level (0
 *   for a connection, one row height for a database, so the database parks *below* the
 *   connection).
 * - The **rAF guard** collapses a burst of scroll events into one measurement.
 *
 * The hook's entire output is one CSS custom property, `--sticky-shadow-opacity`, set on the row,
 * so the cases assert on it. The stylesheet's use of it is not asserted.
 *
 * happy-dom has no layout and no scrolling: every `getBoundingClientRect` is a 0×0 box, which
 * would make every threshold comparison pass vacuously. So `getBoundingClientRect` is driven from
 * a table keyed off `data-tree-id`, and scrolling is modelled as "move the row's top and
 * dispatch a scroll event". `requestAnimationFrame` is queued rather than timed so the
 * coalescing case can count frames.
 */
import { Tree, type TreeNode } from '@renderer/components/tree/index';
import { cleanup, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const SHADOW = '--sticky-shadow-opacity';
const ROW_HEIGHT = 24;

/** Where the scroll container's top edge is. A real scroll never moves it; a resize would. */
let containerTop = 0;
/** Where each row's top edge is. Scrolling moves these, which is the whole mechanism. */
let rowTops: Record<string, number> = {};

beforeAll(() => {
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    const treeId = this.getAttribute('data-tree-id');
    const top = treeId !== null ? (rowTops[treeId] ?? 0) : containerTop;
    return { top, bottom: top + ROW_HEIGHT, height: ROW_HEIGHT, y: top } as DOMRect;
  };
});

/** Queued frames, so the rAF guard can be observed by counting rather than by waiting. */
let frames: FrameRequestCallback[] = [];
const flushFrames = () => {
  const queued = frames;
  frames = [];
  act(() => {
    for (const frame of queued) frame(0);
  });
};

beforeEach(() => {
  containerTop = 0;
  rowTops = {};
  frames = [];
  // Ids are 1-based: the hook guards on `if (rafId) return`, so a handle of 0 would read as
  // "no frame pending" and defeat the very coalescing the guard exists for.
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames[id - 1] = () => {};
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * conn:c1
 * └── db:d1
 *     └── coll:x
 *
 * Two nesting levels because `stickyTop` is level-dependent, and a third row underneath so the
 * expanded database has something to be a header of.
 */
const nodes: TreeNode[] = [
  {
    id: 'conn:c1',
    label: 'Local',
    children: [{ id: 'db:d1', label: 'shop', children: [{ id: 'coll:x', label: 'orders' }] }]
  }
];

const shadowOf = (id: string) =>
  screen.getByTestId(`tree-node-${id}`).style.getPropertyValue(SHADOW);

/**
 * Renders the tree inside a scrollable ancestor, the way the sidebar does.
 * `scrollHost` is what a scroll event is dispatched at.
 */
function renderSticky(
  opts: {
    expandedIds?: string[];
    stickyHeaders?: boolean;
    /** `overflow` makes the host scrollable the generic way; `simplebar` the app's way. */
    host?: 'overflow' | 'simplebar' | 'none';
  } = {}
) {
  const { expandedIds = ['conn:c1', 'db:d1'], stickyHeaders = true, host = 'overflow' } = opts;
  const { container, unmount } = render(
    <div
      data-scroll-host
      className={host === 'simplebar' ? 'simplebar-content-wrapper' : undefined}
      style={host === 'overflow' ? { overflowY: 'auto' } : undefined}
    >
      <Tree
        nodes={nodes}
        expandedIds={expandedIds}
        styleOptions={{ stickyHeaders, minHeight: ROW_HEIGHT }}
      />
    </div>
  );
  return { host: container.querySelector('[data-scroll-host]') as HTMLElement, unmount };
}

const scroll = (host: HTMLElement) => {
  act(() => {
    host.dispatchEvent(new Event('scroll'));
  });
};

describe('which rows get a sticky shadow at all', () => {
  it('leaves every row alone when sticky headers are off', () => {
    renderSticky({ stickyHeaders: false });
    expect(shadowOf('conn:c1')).toBe('');
    expect(shadowOf('db:d1')).toBe('');
  });

  it('arms the two header levels and not the rows under them', () => {
    rowTops = { 'conn:c1': 500, 'db:d1': 524, 'coll:x': 548 };
    renderSticky();
    // '0' rather than '' is the tell that the hook ran: it initialises the property hidden
    // because the stylesheet's default for an un-hooked row is visible.
    expect(shadowOf('conn:c1')).toBe('0');
    expect(shadowOf('db:d1')).toBe('0');
    expect(shadowOf('coll:x')).toBe('');
  });

  it('does not arm a collapsed header', () => {
    // A collapsed connection has nothing scrolling underneath it to cast a shadow over.
    rowTops = { 'conn:c1': 0 };
    renderSticky({ expandedIds: [] });
    expect(shadowOf('conn:c1')).toBe('');
  });
});

describe('the threshold', () => {
  it('reveals the shadow for a header already parked at the top on mount', () => {
    // Mount does not wait for a scroll: reopening the sidebar scrolled down must not need a
    // nudge before the header looks stuck.
    rowTops = { 'conn:c1': 0, 'db:d1': 24 };
    renderSticky();
    expect(shadowOf('conn:c1')).toBe('1');
  });

  it('reveals it once a scroll brings the header up to the top', () => {
    rowTops = { 'conn:c1': 500, 'db:d1': 524 };
    const { host } = renderSticky();
    expect(shadowOf('conn:c1')).toBe('0');

    rowTops['conn:c1'] = 0;
    scroll(host);
    flushFrames();
    expect(shadowOf('conn:c1')).toBe('1');
  });

  it('hides it again when the header scrolls back down', () => {
    rowTops = { 'conn:c1': 0, 'db:d1': 24 };
    const { host } = renderSticky();
    expect(shadowOf('conn:c1')).toBe('1');

    rowTops['conn:c1'] = 300;
    scroll(host);
    flushFrames();
    expect(shadowOf('conn:c1')).toBe('0');
  });

  it('parks a database one row below the connection, not at the same line', () => {
    // `stickyTop` is 0 for level 0 and `minHeight` for level 1. At y=24 the database has reached
    // its resting place while the connection has not reached its own: one threshold, two answers,
    // which is what stacks the two headers instead of overlapping them.
    rowTops = { 'conn:c1': 24, 'db:d1': 24 };
    renderSticky();
    expect(shadowOf('db:d1')).toBe('1');
    expect(shadowOf('conn:c1')).toBe('0');
  });

  it('measures against the container top, not the viewport top', () => {
    // The sidebar's scroll host starts below the title bar. Measuring from 0 would light every
    // header up permanently.
    containerTop = 200;
    rowTops = { 'conn:c1': 100, 'db:d1': 124 };
    renderSticky();
    expect(shadowOf('conn:c1')).toBe('1');

    // Same row, same y, different container: cleanup() first, because a second render into a
    // live container fails on "found multiple elements" rather than on the comparison.
    cleanup();
    containerTop = 0;
    renderSticky();
    expect(shadowOf('conn:c1')).toBe('0');
  });
});

describe('finding something to listen to', () => {
  it('accepts SimpleBar’s content wrapper, which reports no scrollable overflow', () => {
    // The sidebar's real container, which reports no scrollable overflow. Without the class check
    // the walk would pass it by and find nothing.
    rowTops = { 'conn:c1': 500, 'db:d1': 524 };
    const { host } = renderSticky({ host: 'simplebar' });
    rowTops['conn:c1'] = 0;
    scroll(host);
    flushFrames();
    expect(shadowOf('conn:c1')).toBe('1');
  });

  it('gives up quietly when nothing above the tree scrolls', () => {
    // No listener, and the property keeps its initial value rather than the hook throwing on a null
    // parent.
    rowTops = { 'conn:c1': 500, 'db:d1': 524 };
    const { host } = renderSticky({ host: 'none' });
    expect(shadowOf('conn:c1')).toBe('0');

    rowTops['conn:c1'] = 0;
    scroll(host);
    flushFrames();
    expect(shadowOf('conn:c1')).toBe('0');
  });
});

describe('measuring at most once per frame', () => {
  it('collapses a burst of scroll events into a single frame', () => {
    rowTops = { 'conn:c1': 500, 'db:d1': 524 };
    const { host } = renderSticky();
    frames = [];

    for (let i = 0; i < 5; i++) scroll(host);
    // Two rows are armed, so two frames — one each, not five each.
    expect(frames).toHaveLength(2);
  });

  it('measures again on the next scroll after the frame has run', () => {
    rowTops = { 'conn:c1': 500, 'db:d1': 524 };
    const { host } = renderSticky();

    scroll(host);
    flushFrames();
    rowTops['conn:c1'] = 0;
    scroll(host);
    flushFrames();
    expect(shadowOf('conn:c1')).toBe('1');
  });

  it('stops measuring once the tree unmounts mid-scroll', () => {
    // The cleanup drops the listener and cancels the pending frame. A frame that survived
    // would call `getBoundingClientRect` on a detached row and write to a dead element.
    rowTops = { 'conn:c1': 500, 'db:d1': 524 };
    const { host, unmount } = renderSticky();
    const row = screen.getByTestId('tree-node-conn:c1');

    scroll(host);
    unmount();
    rowTops['conn:c1'] = 0;
    flushFrames();
    expect(row.style.getPropertyValue(SHADOW)).toBe('0');
  });
});
