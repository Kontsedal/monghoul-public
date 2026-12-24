/**
 * The map's measurements, shared by the layout (`mapLayout.ts`, loaded on demand) and the view
 * that draws it. A box's height is a sum of these, so the layout and the drawing cannot disagree
 * about where a row is.
 */

import type { MapBox } from '../mapModel';

export const MAP_GEOMETRY = {
  boxWidth: 188,
  headerHeight: 28,
  rowHeight: 18,
  moreRowHeight: 22,
  bottomPad: 4,
  columnGap: 88,
  rowGap: 20,
  margin: 16,
  /** Indent per nesting level, for a field under its array or object. */
  indent: 12
} as const;

export function boxHeight(box: Pick<MapBox, 'rows' | 'hidden' | 'collapsible'>): number {
  const g = MAP_GEOMETRY;
  return (
    g.headerHeight +
    g.rowHeight * box.rows.length +
    (box.hidden > 0 || box.collapsible ? g.moreRowHeight : 0) +
    g.bottomPad
  );
}

/** The y of a row's middle, from the top of its box. */
export function rowCenter(index: number): number {
  const g = MAP_GEOMETRY;
  return g.headerHeight + g.rowHeight * index + g.rowHeight / 2;
}

export type BoxPosition = { x: number; y: number; width: number; height: number };

/**
 * The SVG path of one relationship, from the right edge of its source row to the left edge of its
 * target row, and the arrow head at the target. A self-reference loops out to the right and back.
 */
export function edgePath(
  source: BoxPosition,
  sourceRow: number,
  target: BoxPosition,
  targetRow: number,
  self: boolean
): { d: string; arrow: string } {
  const sy = source.y + rowCenter(Math.max(0, sourceRow));
  const ty = target.y + rowCenter(Math.max(0, targetRow));
  if (self) {
    const x = source.x + source.width;
    return {
      d: `M${x} ${sy} C${x + 40} ${sy} ${x + 40} ${ty} ${x + 7} ${ty}`,
      arrow: `M${x} ${ty} L${x + 7} ${ty - 4} L${x + 7} ${ty + 4} Z`
    };
  }
  // Left to right when the target is to the right; otherwise out of the left edge.
  const forward = target.x > source.x;
  const sx = forward ? source.x + source.width : source.x;
  const tx = forward ? target.x : target.x + target.width;
  const dir = forward ? 1 : -1;
  const span = Math.max(40, Math.abs(tx - sx) * 0.5);
  return {
    d: `M${sx} ${sy} C${sx + dir * span} ${sy} ${tx - dir * span} ${ty} ${tx - dir * 7} ${ty}`,
    arrow: `M${tx} ${ty} L${tx - dir * 7} ${ty - 4} L${tx - dir * 7} ${ty + 4} Z`
  };
}
