import type { ClientRect } from '@dnd-kit/core';
import type { SplitPlacement } from '@shared/types';

/** Which panel edge a held tab is over and what a drop there builds, as testable arithmetic. */
export type SplitEdge = 'left' | 'right' | 'top' | 'bottom';

/** Band depth from the content area, so the tab strip's own drop target is not covered. */
export const EDGE_BAND_PX = 96;

/**
 * The two bands on an axis take at most this share, so a middle always remains for a plain drop.
 */
const EDGE_BAND_MAX_SHARE = 0.3;

/** The band depth for one axis of a panel this size. */
function bandDepth(extent: number): number {
  return Math.min(EDGE_BAND_PX, extent * EDGE_BAND_MAX_SHARE);
}

/** The rest needed in a band before a drop splits, since a split cannot be undone. */
export const SPLIT_DWELL_MS = 150;

/**
 * The smallest half a split may leave: width for the strip's buttons, inset and a labelled tab;
 * height for the tab bar, toolbar and as much content.
 */
export const MIN_SPLIT_WIDTH_PX = 240;
export const MIN_SPLIT_HEIGHT_PX = 160;

/** The nearest edge's band, or null; ties resolve left, right, top, bottom. */
export function edgeZoneFor(rect: ClientRect, pointer: { x: number; y: number }): SplitEdge | null {
  // Per AXIS, because a wide short panel has room for deep left and right bands and none for deep
  // top and bottom ones. One depth for both would be wrong at whichever end it was not chosen for.
  const horizontal = bandDepth(rect.width);
  const vertical = bandDepth(rect.height);
  const distances: Array<[SplitEdge, number, number]> = [
    ['left', pointer.x - rect.left, horizontal],
    ['right', rect.left + rect.width - pointer.x, horizontal],
    ['top', pointer.y - rect.top, vertical],
    ['bottom', rect.top + rect.height - pointer.y, vertical]
  ];

  // Outside the rect entirely: a negative distance is not "very close to that edge".
  if (distances.some(([, d]) => d < 0)) return null;

  let best: SplitEdge | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const [edge, distance, depth] of distances) {
    if (distance < depth && distance < bestDistance) {
      best = edge;
      bestDistance = distance;
    }
  }
  return best;
}

/** Side-by-side for the vertical edges, stacked for the horizontal ones. */
export function splitDirectionFor(edge: SplitEdge): 'horizontal' | 'vertical' {
  return edge === 'left' || edge === 'right' ? 'horizontal' : 'vertical';
}

/** The new panel takes the half the tab was dropped on. */
export function splitPlacementFor(edge: SplitEdge): SplitPlacement {
  return edge === 'left' || edge === 'top' ? 'before' : 'after';
}

/** Both halves stay usable; a zone that fails is not offered, as layouts have no undo. */
export function splitFits(rect: ClientRect, edge: SplitEdge): boolean {
  return splitDirectionFor(edge) === 'horizontal'
    ? rect.width / 2 >= MIN_SPLIT_WIDTH_PX
    : rect.height / 2 >= MIN_SPLIT_HEIGHT_PX;
}

/** The words the preview uses, matching the tab context menu's Split Right / Split Down. */
export const SPLIT_EDGE_LABEL: Record<SplitEdge, string> = {
  left: 'Split Left',
  right: 'Split Right',
  top: 'Split Up',
  bottom: 'Split Down'
};
