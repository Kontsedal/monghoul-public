import {
  anchorPosition,
  type CalculatedPosition,
  clampToViewport,
  type MenuOrigin,
  submenuPosition
} from '@renderer/components/menu/menuPosition';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Where a menu goes, as the pure geometry it is: an anchor, the menu's size and the window give a
 * position. Whatever the anchor, the menu ends inside the window, 8px from an edge it would pass.
 * A placement that already fits is kept as it is.
 */

const VW = 1000;
const VH = 800;
const INSET = 8;

beforeEach(() => {
  vi.stubGlobal('innerWidth', VW);
  vi.stubGlobal('innerHeight', VH);
});
afterEach(() => vi.unstubAllGlobals());

const rect = (left: number, top: number, width: number, height: number) =>
  ({
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({})
  }) as DOMRect;

const UNDER: [MenuOrigin, MenuOrigin] = [
  { vertical: 'bottom', horizontal: 'right' },
  { vertical: 'top', horizontal: 'right' }
];

/** The menu's box on screen for a position. */
function boxOf(pos: CalculatedPosition, width: number, height: number) {
  const top = pos.top ?? VH - (pos.bottom ?? 0) - height;
  const left = pos.left ?? VW - (pos.right ?? 0) - width;
  return { top, bottom: top + height, left, right: left + width };
}

function expectInside(pos: CalculatedPosition, width: number, height: number) {
  const box = boxOf(pos, width, height);
  expect(box.top).toBeGreaterThanOrEqual(INSET);
  expect(box.bottom).toBeLessThanOrEqual(VH - INSET);
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(VW);
}

describe('anchorPosition', () => {
  it.each([
    ['below the window', rect(600, 870, 80, 30)],
    ['far below the window', rect(600, 2000, 80, 30)],
    ['above the window', rect(600, -60, 80, 30)],
    ['far above the window', rect(600, -2000, 80, 30)],
    ['at the bottom of a short window', rect(600, 790, 80, 30)]
  ])('keeps a menu inside the window for an anchor %s', (_where, anchor) => {
    expectInside(anchorPosition(anchor, rect(0, 0, 200, 300), ...UNDER), 200, 300);
  });

  it('fits a menu as tall as the window allows, and it scrolls from its top', () => {
    const tall = VH - 2 * INSET;
    const pos = anchorPosition(rect(600, 400, 80, 30), rect(0, 0, 200, tall), ...UNDER);
    expect(boxOf(pos, 200, tall).top).toBe(INSET);
  });

  it('keeps a menu off the left edge for an anchor left of the window', () => {
    const left: [MenuOrigin, MenuOrigin] = [
      { vertical: 'bottom', horizontal: 'left' },
      { vertical: 'top', horizontal: 'left' }
    ];
    expectInside(anchorPosition(rect(-300, 100, 80, 30), rect(0, 0, 200, 300), ...left), 200, 300);
  });

  // The places a menu takes today, where it fits: unchanged.
  it.each([
    ['under a button', rect(600, 100, 80, 30), 200, 300, { right: 320, top: 130 }],
    [
      'above a button near the bottom',
      rect(600, 700, 80, 30),
      200,
      300,
      { right: 320, bottom: 100 }
    ],
    ['flush at the bottom edge', rect(600, 795, 80, 5), 200, 300, { right: 320, bottom: 5 }],
    ['at the right edge', rect(990, 100, 10, 30), 200, 300, { right: 0, top: 130 }],
    ['with no room either side', rect(600, 380, 80, 30), 200, 500, { right: 320, top: 292 }]
  ])('keeps its place %s', (_where, anchor, width, height, expected) => {
    expect(anchorPosition(anchor, rect(0, 0, width, height), ...UNDER)).toEqual(expected);
  });
});

describe('clampToViewport', () => {
  it.each([
    [
      { x: 500, y: 900 },
      { left: 500, top: VH - 300 - INSET }
    ],
    [
      { x: 500, y: -100 },
      { left: 500, top: INSET }
    ],
    [
      { x: 1200, y: 100 },
      { left: VW - 200 - INSET, top: 100 }
    ]
  ])('puts a context menu at %j inside the window', (point, expected) => {
    expect(clampToViewport(point, { width: 200, height: 300 })).toEqual(expected);
  });
});

describe('submenuPosition', () => {
  const place = (parent: DOMRect, height = 200) => submenuPosition(parent, 180, height);

  it('opens right of its row, overlapping it a little', () => {
    expect(place(rect(100, 100, 200, 30))).toEqual({ left: 302, top: 96 });
  });

  it('opens left of its row near the right edge', () => {
    expect(place(rect(700, 100, 200, 30))).toEqual({ left: 518, top: 96 });
  });

  it.each([
    ['near the bottom', rect(100, 760, 200, 30)],
    ['below the window', rect(100, 900, 200, 30)],
    ['near the top', rect(100, 2, 200, 30)],
    ['above the window', rect(100, -80, 200, 30)],
    ['near the left edge with no room on either side', rect(-150, 300, 200, 30)]
  ])('stays inside the window for a row %s', (_where, parent) => {
    const pos = place(parent);
    expect(pos.top).toBeGreaterThanOrEqual(INSET);
    expect(pos.top + 200).toBeLessThanOrEqual(VH - INSET);
    expect(pos.left).toBeGreaterThanOrEqual(INSET);
    expect(pos.left + 180).toBeLessThanOrEqual(VW - INSET);
  });
});
