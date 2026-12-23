/**
 * The flip and the clamp that a menu (`components/menu/menuPosition.ts` `anchorPosition`, against
 * the window) and the anchored editor (`results/grid/anchoredEditor/anchorPlacement.tsx`
 * `placeLayer`, against a clip rect) share. Both are pure arithmetic over lengths on one axis.
 */

/** A side a box can open on, with the room it has there. */
export interface SideRoom<S extends string> {
  side: S;
  room: number;
}

/**
 * The side a box of `size` opens on: the preferred side when the box fits there, else the side
 * with more room. A tie keeps the preferred side.
 */
export function pickSide<S extends string>(
  size: number,
  preferred: SideRoom<S>,
  other: SideRoom<S>
): S {
  if (size <= preferred.room) return preferred.side;
  return other.room > preferred.room ? other.side : preferred.side;
}

/**
 * The move that keeps a box from `start` of `length` at least `inset` inside the span from `low`
 * to `high`. 0 when it fits. A box longer than the span less both insets keeps its `low` edge
 * inside, so its start is always reachable.
 */
export function shiftInside(
  start: number,
  length: number,
  low: number,
  high: number,
  inset: number
): number {
  let shift = 0;
  const most = high - inset - length;
  if (start > most) shift = most - start;
  if (start + shift < low + inset) shift = low + inset - start;
  return shift;
}
