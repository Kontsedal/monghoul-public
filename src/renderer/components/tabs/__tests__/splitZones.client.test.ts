/**
 * The arithmetic behind drop-to-split, pinned as arithmetic.
 *
 * Every rule here is a number somebody chose, and each one is the difference between a feature and
 * a hazard: a split is expensive to undo — the layout has no undo — so the band has to be
 * deliberate to enter, the dwell long enough that crossing a panel is not aiming at it, and the
 * minimum sizes real enough to refuse a split that would produce two panels you cannot read.
 *
 * Pulled out of `tabDragContext` precisely so it can be tested without a drag: the alternative is
 * asserting geometry through mocked dnd-kit events, where a wrong answer looks like a wrong mock.
 */
import {
  EDGE_BAND_PX,
  edgeZoneFor,
  MIN_SPLIT_HEIGHT_PX,
  MIN_SPLIT_WIDTH_PX,
  SPLIT_DWELL_MS,
  splitDirectionFor,
  splitFits,
  splitPlacementFor
} from '@renderer/components/tabs/splitZones';
import { describe, expect, it } from 'vitest';

/** dnd-kit hands over a measured box; only these four fields are read. */
const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as never;

/** A comfortable panel: 1000 x 600 at the origin, big enough that no min-size rule bites. */
const PANEL = rect(0, 0, 1000, 600);

describe('edgeZoneFor', () => {
  it('finds nothing in the middle of a panel', () => {
    expect(edgeZoneFor(PANEL, { x: 500, y: 300 })).toBeNull();
  });

  it('names each of the four bands', () => {
    expect(edgeZoneFor(PANEL, { x: 10, y: 300 })).toBe('left');
    expect(edgeZoneFor(PANEL, { x: 990, y: 300 })).toBe('right');
    expect(edgeZoneFor(PANEL, { x: 500, y: 10 })).toBe('top');
    expect(edgeZoneFor(PANEL, { x: 500, y: 590 })).toBe('bottom');
  });

  it('ends exactly at the band width', () => {
    // The boundary is worth pinning because it is the whole reachability of the feature: one pixel
    // in either direction is the difference between a band you can aim at and one you cannot.
    expect(edgeZoneFor(PANEL, { x: EDGE_BAND_PX - 1, y: 300 })).toBe('left');
    expect(edgeZoneFor(PANEL, { x: EDGE_BAND_PX, y: 300 })).toBeNull();
  });

  it('gives a corner to the nearer edge', () => {
    // 10 from the left and 30 from the top: both inside their bands, and only one can win. Nearest
    // is the only answer that stays put as the pointer moves, which is what stops a corner
    // flickering between two previews.
    expect(edgeZoneFor(PANEL, { x: 10, y: 30 })).toBe('left');
    expect(edgeZoneFor(PANEL, { x: 30, y: 10 })).toBe('top');
  });

  it('resolves an exact corner tie without flickering', () => {
    // Equidistant from left and top. The order the edges are tested in decides it, and it decides
    // it the same way every frame — which is the property that matters, not which one wins.
    expect(edgeZoneFor(PANEL, { x: 20, y: 20 })).toBe('left');
  });

  it('finds nothing outside the panel', () => {
    // A pointer past the right edge is 5px OUTSIDE it, not 5px close to it. Without the guard a
    // negative distance is the smallest of the four and every drop beyond a panel would arm a
    // split on it.
    expect(edgeZoneFor(PANEL, { x: 1005, y: 300 })).toBeNull();
    expect(edgeZoneFor(PANEL, { x: 500, y: -5 })).toBeNull();
  });

  it('measures from the panel, not from the viewport', () => {
    const offset = rect(400, 200, 1000, 600);
    expect(edgeZoneFor(offset, { x: 410, y: 500 })).toBe('left');
    expect(edgeZoneFor(offset, { x: 900, y: 500 })).toBeNull();
  });

  it('keeps a middle in a panel too small for the full band', () => {
    // Two 96px bands meet inside anything under ~200px on that axis, and a panel with no middle
    // has no way left to receive a tab WITHOUT splitting. The cap gives back 40% of the axis: on
    // 200px of height the bands are 60 each, so 80px in the centre is still a plain drop.
    const short = rect(0, 0, 1000, 200);

    expect(edgeZoneFor(short, { x: 500, y: 59 })).toBe('top');
    expect(edgeZoneFor(short, { x: 500, y: 100 })).toBeNull();
    expect(edgeZoneFor(short, { x: 500, y: 141 })).toBe('bottom');
  });

  it('sizes each axis from its own extent', () => {
    // A wide short panel has room for deep left and right bands and none for deep top and bottom
    // ones. 80px in from the left is inside the band; 80px down from the top is past it.
    const wideAndShort = rect(0, 0, 1600, 200);

    expect(edgeZoneFor(wideAndShort, { x: 80, y: 100 })).toBe('left');
    expect(edgeZoneFor(wideAndShort, { x: 800, y: 80 })).toBeNull();
  });
});

describe('what an edge builds', () => {
  it('splits side by side for the vertical edges and stacked for the horizontal ones', () => {
    expect(splitDirectionFor('left')).toBe('horizontal');
    expect(splitDirectionFor('right')).toBe('horizontal');
    expect(splitDirectionFor('top')).toBe('vertical');
    expect(splitDirectionFor('bottom')).toBe('vertical');
  });

  it('gives the new panel the half the tab was dropped on', () => {
    // The rule the whole server-side `placement` change exists to satisfy: an indicator that says
    // "here" and lands the panel on the other side is worse than no indicator.
    expect(splitPlacementFor('left')).toBe('before');
    expect(splitPlacementFor('top')).toBe('before');
    expect(splitPlacementFor('right')).toBe('after');
    expect(splitPlacementFor('bottom')).toBe('after');
  });
});

describe('splitFits', () => {
  it('refuses a horizontal split that would halve the panel below the readable width', () => {
    const tooNarrow = rect(0, 0, MIN_SPLIT_WIDTH_PX * 2 - 2, 600);
    expect(splitFits(tooNarrow, 'left')).toBe(false);
    expect(splitFits(tooNarrow, 'right')).toBe(false);
    // The other axis is untouched: a narrow panel can still be split top-to-bottom.
    expect(splitFits(tooNarrow, 'top')).toBe(true);
  });

  it('refuses a vertical split that would leave less than a panel of chrome plus content', () => {
    const tooShort = rect(0, 0, 1000, MIN_SPLIT_HEIGHT_PX * 2 - 2);
    expect(splitFits(tooShort, 'top')).toBe(false);
    expect(splitFits(tooShort, 'bottom')).toBe(false);
    expect(splitFits(tooShort, 'left')).toBe(true);
  });

  it('allows a split at exactly the minimum', () => {
    expect(splitFits(rect(0, 0, MIN_SPLIT_WIDTH_PX * 2, 600), 'left')).toBe(true);
    expect(splitFits(rect(0, 0, 1000, MIN_SPLIT_HEIGHT_PX * 2), 'top')).toBe(true);
  });

  it('measures the panel rather than the viewport', () => {
    // The rule is about the halves this panel produces, so a panel's position must not change it.
    const offset = rect(900, 400, MIN_SPLIT_WIDTH_PX * 2, 600);
    expect(splitFits(offset, 'right')).toBe(true);
  });
});

describe('the numbers themselves', () => {
  it('keeps the dwell long enough to be deliberate and short enough to be a gesture', () => {
    // Pinned rather than described: this constant is the only thing standing between "a split is
    // a thing you aim at" and "a split is a thing that happens while you cross a panel". It is
    // also the number that decides whether the gesture feels immediate or hesitant, and 250 read
    // as hesitant on a drop that had already been aimed.
    expect(SPLIT_DWELL_MS).toBe(150);
    expect(EDGE_BAND_PX).toBe(96);
  });
});
