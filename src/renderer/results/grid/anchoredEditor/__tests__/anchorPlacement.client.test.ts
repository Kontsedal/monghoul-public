import type { LayerRect } from '@renderer/results/grid/anchoredEditor/anchoredEditor';
import {
  anchorOutOfClip,
  CLIP_INSET,
  MIN_LAYER_HEIGHT,
  placeLayer
} from '@renderer/results/grid/anchoredEditor/anchorPlacement';
import { clipOf } from '@renderer/results/grid/anchoredEditor/useAnchorRect';
import { describe, expect, it } from 'vitest';

/**
 * The anchored editor's placement: each rule as a row of a table. The boxes are in the layer
 * host's coordinates. The clip is a grid of 900 by 400 under a 31 px header, with a 40 px index
 * gutter on the left.
 */

const CLIP: LayerRect = { left: 40, top: 31, width: 860, height: 400 };
const cellAt = (left: number, top: number, width = 120): LayerRect => ({
  left,
  top,
  width,
  height: 26
});

describe('placeLayer', () => {
  const cases: Array<{
    rule: string;
    anchor: LayerRect;
    clip?: LayerRect;
    size: { width: number; height: number };
    expected: Partial<ReturnType<typeof placeLayer>>;
  }> = [
    {
      rule: 'below the cell, left edges aligned, when it fits',
      anchor: cellAt(100, 57),
      size: { width: 200, height: 70 },
      expected: { side: 'below', align: 'left', shift: 0, maxHeight: undefined, hidden: false }
    },
    {
      rule: 'below while the room below the cell top is exactly its height',
      anchor: cellAt(100, 361),
      size: { width: 200, height: 70 },
      expected: { side: 'below' }
    },
    {
      rule: 'above the last row, when the room above is larger',
      anchor: cellAt(100, 405),
      size: { width: 200, height: 70 },
      expected: { side: 'above', maxHeight: undefined }
    },
    {
      rule: 'below still, when the room above is not larger',
      anchor: cellAt(100, 31, 120),
      clip: { left: 40, top: 31, width: 860, height: 50 },
      size: { width: 200, height: 70 },
      expected: { side: 'below', maxHeight: MIN_LAYER_HEIGHT }
    },
    {
      rule: 'neither side fits: the larger side, cut to its room',
      anchor: cellAt(100, 100),
      clip: { left: 40, top: 31, width: 860, height: 250 },
      size: { width: 200, height: 300 },
      expected: { side: 'below', maxHeight: 181 }
    },
    {
      rule: 'neither side fits: the cut never goes under three rows',
      anchor: cellAt(100, 31),
      clip: { left: 40, top: 31, width: 860, height: 40 },
      size: { width: 200, height: 300 },
      expected: { maxHeight: MIN_LAYER_HEIGHT }
    },
    {
      rule: 'the right edge: right-aligned to the cell',
      anchor: cellAt(700, 57, 160),
      size: { width: 320, height: 120 },
      expected: { align: 'right', shift: 0 }
    },
    {
      rule: 'the right edge with the cell cut by it: right-aligned, then 8 px inside',
      anchor: cellAt(820, 57, 160),
      size: { width: 320, height: 120 },
      expected: { align: 'right', shift: 900 - CLIP_INSET - 980 }
    },
    {
      rule: 'a narrow column: the field stays, the 150 px toolbar keeps its width',
      anchor: cellAt(400, 57, 60),
      size: { width: 150, height: 60 },
      expected: { align: 'left', shift: 0, maxWidth: 844 }
    },
    {
      rule: 'a cell under the pinned columns, partly: the layer moves 8 px inside the clip',
      anchor: cellAt(10, 57, 60),
      size: { width: 150, height: 60 },
      expected: { align: 'left', shift: CLIP.left + CLIP_INSET - 10, hidden: false }
    },
    {
      rule: 'a cell fully under the pinned columns hides the layer',
      anchor: cellAt(-40, 57, 60),
      size: { width: 150, height: 60 },
      expected: { hidden: true }
    },
    {
      rule: 'a row under the sticky header hides the layer',
      anchor: cellAt(100, 2),
      size: { width: 150, height: 60 },
      expected: { hidden: true }
    },
    {
      rule: 'a row past the bottom hides the layer',
      anchor: cellAt(100, 431),
      size: { width: 150, height: 60 },
      expected: { hidden: true }
    },
    {
      rule: 'a 280 px panel: the layer is at most the clip less 16 px, 8 px inside',
      anchor: cellAt(100, 57, 220),
      clip: { left: 40, top: 31, width: 240, height: 300 },
      size: { width: 320, height: 120 },
      expected: { maxWidth: 224, align: 'right', shift: 40 + CLIP_INSET - 96 }
    },
    {
      rule: 'content wider than the clip less 16 px (a calendar at 280 px) scrolls in its box',
      anchor: cellAt(60, 57, 100),
      clip: { left: 40, top: 31, width: 200, height: 400 },
      size: { width: 218, height: 380 },
      expected: { maxWidth: 184, scrolls: true }
    },
    {
      rule: 'a pixel over a fractional clip is no overflow, so the box does not turn scrolling on and off',
      anchor: cellAt(60, 57, 100),
      clip: { left: 40, top: 31, width: 238.5, height: 400 },
      size: { width: 223.5, height: 120 },
      expected: { scrolls: false }
    },
    {
      rule: 'content that fits does not scroll',
      anchor: cellAt(60, 57, 100),
      size: { width: 218, height: 380 },
      expected: { scrolls: false }
    },
    {
      rule: 'a clip with no area (no layout yet) places below and hides nothing',
      anchor: { left: 0, top: 0, width: 0, height: 0 },
      clip: { left: 0, top: 0, width: 0, height: 0 },
      size: { width: 0, height: 0 },
      expected: { side: 'below', align: 'left', shift: 0, hidden: false, maxHeight: undefined }
    }
  ];

  it.each(cases)('$rule', ({ anchor, clip, size, expected }) => {
    expect(placeLayer({ anchor, clip: clip ?? CLIP, size })).toMatchObject(expected);
  });

  it('a clip with no area has no width limit', () => {
    const place = placeLayer({
      anchor: cellAt(0, 0),
      clip: { left: 0, top: 0, width: 0, height: 0 },
      size: { width: 500, height: 100 }
    });
    expect(place.maxWidth).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('placeLayer: a field on its cell', () => {
  it('stays on a cell cut by the pinned columns; the panel moves alone, the field is cut', () => {
    const place = placeLayer({
      anchor: cellAt(10, 57, 120),
      clip: CLIP,
      size: { width: 150, height: 60 },
      fixedField: true
    });
    expect(place).toMatchObject({
      shift: 0,
      panelShift: CLIP.left + CLIP_INSET - 10,
      cut: { left: 30, right: 0, top: 0 }
    });
  });

  it('is cut under the sticky header and past the right edge', () => {
    const place = placeLayer({
      anchor: cellAt(820, 20, 160),
      clip: CLIP,
      size: { width: 200, height: 60 },
      fixedField: true
    });
    expect(place).toMatchObject({ align: 'right', shift: 0, cut: { left: 0, right: 80, top: 11 } });
    expect(place.panelShift).toBeLessThan(0);
  });

  it('a text box moves as a whole and is not cut', () => {
    const place = placeLayer({
      anchor: cellAt(10, 57, 120),
      clip: CLIP,
      size: { width: 320, height: 120 }
    });
    expect(place).toMatchObject({ shift: 38, panelShift: 0, cut: { left: 0, right: 0, top: 0 } });
  });
});

describe('anchorOutOfClip', () => {
  it('is false for a cell that touches the clip, and true for one past each edge', () => {
    expect(anchorOutOfClip(cellAt(30, 57, 20), CLIP)).toBe(false);
    expect(anchorOutOfClip(cellAt(20, 57, 20), CLIP)).toBe(true);
    expect(anchorOutOfClip(cellAt(900, 57), CLIP)).toBe(true);
    expect(anchorOutOfClip(cellAt(100, 5), CLIP)).toBe(true);
    expect(anchorOutOfClip(cellAt(100, 431), CLIP)).toBe(true);
  });
});

describe('clipOf', () => {
  /** Gives an element a box, as a laid-out page would. */
  const boxed = <T extends Element>(element: T, box: LayerRect): T => {
    element.getBoundingClientRect = () =>
      ({
        ...box,
        x: box.left,
        y: box.top,
        right: box.left + box.width,
        bottom: box.top + box.height,
        toJSON: () => box
      }) as DOMRect;
    return element;
  };

  function grid() {
    const scroller = boxed(document.createElement('div'), {
      left: 10,
      top: 20,
      width: 600,
      height: 300
    });
    Object.defineProperty(scroller, 'clientWidth', { value: 590 });
    Object.defineProperty(scroller, 'clientHeight', { value: 290 });
    const header = boxed(document.createElement('div'), {
      left: 10,
      top: 20,
      width: 80,
      height: 31
    });
    header.setAttribute('role', 'columnheader');
    const row = document.createElement('div');
    row.setAttribute('role', 'row');
    const gutter = boxed(document.createElement('div'), {
      left: 10,
      top: 60,
      width: 40,
      height: 26
    });
    gutter.className = 'tv-cell tv-cell--sticky-idx';
    const pinned = boxed(document.createElement('div'), {
      left: 50,
      top: 60,
      width: 100,
      height: 26
    });
    pinned.className = 'tv-cell tv-cell--sticky';
    const cell = boxed(document.createElement('div'), {
      left: 150,
      top: 60,
      width: 120,
      height: 26
    });
    cell.className = 'tv-cell';
    row.append(gutter, pinned, cell);
    scroller.append(header, row);
    return { scroller, pinned, cell };
  }
  const host = { left: 10, top: 20 } as DOMRect;

  it('cuts the header, and the gutter and the pinned columns for an unpinned cell', () => {
    const { scroller, cell } = grid();
    expect(clipOf(scroller, cell, host)).toEqual({ left: 140, top: 31, width: 450, height: 259 });
  });

  it('a pinned cell has no left cut', () => {
    const { scroller, pinned } = grid();
    expect(clipOf(scroller, pinned, host)).toEqual({ left: 0, top: 31, width: 590, height: 259 });
  });

  it('a missing anchor has no left cut', () => {
    const { scroller } = grid();
    expect(clipOf(scroller, null, host)).toEqual({ left: 0, top: 31, width: 590, height: 259 });
  });

  /** An expanded object's panel in the row, with its own scroll box, and a node in it. */
  function panelIn(scroller: HTMLElement, box: LayerRect) {
    const panel = boxed(document.createElement('div'), box);
    panel.className = 'tv-nested-viewer-content';
    Object.defineProperty(panel, 'clientWidth', { value: box.width });
    Object.defineProperty(panel, 'clientHeight', { value: box.height });
    const node = boxed(document.createElement('span'), { ...box, width: 50, height: 22 });
    panel.append(node);
    scroller.append(panel);
    return node;
  }

  it('a node in a panel clips to the panel too', () => {
    // The clip includes the panel, so a node the panel scrolled away does not draw its layer over
    // the rows around the panel.
    const { scroller } = grid();
    const node = panelIn(scroller, { left: 60, top: 100, width: 300, height: 120 });
    expect(clipOf(scroller, node, host)).toEqual({ left: 50, top: 80, width: 300, height: 120 });
  });

  it('a panel out of the grid clip hides the layer', () => {
    const { scroller } = grid();
    const node = panelIn(scroller, { left: 60, top: 400, width: 300, height: 120 });
    const clip = clipOf(scroller, node, host);
    expect(clip.width * clip.height).toBe(1);
    expect(clip.left).toBeLessThan(-1000);
  });
});
