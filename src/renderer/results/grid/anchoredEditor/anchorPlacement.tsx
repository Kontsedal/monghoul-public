/**
 * Where the anchored editor's layer goes: a pure rule over three boxes in the layer host's
 * coordinates, measured by `useAnchorRect`.
 *
 * - Side: below the cell by default; above when the room below is less than the layer's height and
 *   the room above is larger. The layer starts at the cell's top below and ends at its bottom
 *   above, because its first box covers the cell.
 * - Neither side fits: the larger side, with the height cut to it but never under three rows; the
 *   layer's box scrolls.
 * - Edge: left edges align. Past the clip's right edge the right edges align, then the layer moves
 *   to stay 8 px inside. It is never wider than the clip less 16 px, so wider content (the
 *   calendar) scrolls.
 * - A one-line field covers its cell and stays there: when the cell is cut by the clip, only the
 *   toolbar panel moves inside (`panelShift`) and the field is cut where the cell is (`cut`). A
 *   text box is not on its cell and moves.
 * - A cell fully out of the clip hides the layer. A clip with no area (a test's DOM) hides nothing.
 *
 * `menuPosition.ts`'s `anchorPosition` uses the same side rule (`pickSide`, `shiftInside` in
 * `utils/placement.ts`).
 */
import { pickSide, shiftInside } from '@renderer/utils/placement';
import type { LayerRect } from './anchoredEditor';

/** The layer stays this far inside the clip when it has to move. */
export const CLIP_INSET = 8;

/** The least height of a layer cut to a short panel: three rows of the grid. */
export const MIN_LAYER_HEIGHT = 3 * 26;

export interface PlacementInput {
  /** The cell under edit. */
  anchor: LayerRect;
  /** The grid's scroll viewport less its sticky header and, for an unpinned cell, its pinned columns. */
  clip: LayerRect;
  /** The layer's natural size: its width at `max-content` and its whole height. */
  size: { width: number; height: number };
  /** The field covers the cell and stays on it (one line, a list, a calendar, true and false). */
  fixedField?: boolean;
}

export interface LayerPlacement {
  side: 'below' | 'above';
  align: 'left' | 'right';
  /** The horizontal move that keeps the layer 8 px inside the clip; 0 when it fits. */
  shift: number;
  /** The panel's own move into the clip, when the field stays on its cut cell. */
  panelShift: number;
  /** How much of the field's box is cut on each side, in px: where its cell is cut. */
  cut: { left: number; right: number; top: number };
  /** The layer's largest width: the clip's width less 16 px. */
  maxWidth: number;
  /** The layer's largest height when neither side has room for it; undefined when one has. */
  maxHeight: number | undefined;
  /**
   * The layer's content is wider than the clip less 16 px (a calendar on a 280 px panel): its box
   * scrolls, so no part of it is out of reach.
   */
  scrolls: boolean;
  /** The cell is out of the clip: the layer hides and keeps its field. */
  hidden: boolean;
}

const right = (r: LayerRect) => r.left + r.width;
const bottom = (r: LayerRect) => r.top + r.height;

/** Whether `anchor` is fully out of `clip`. A clip with no area has no layout and cuts nothing. */
export function anchorOutOfClip(anchor: LayerRect, clip: LayerRect): boolean {
  if (clip.width <= 0 || clip.height <= 0) return false;
  return (
    right(anchor) <= clip.left ||
    anchor.left >= right(clip) ||
    bottom(anchor) <= clip.top ||
    anchor.top >= bottom(clip)
  );
}

export function placeLayer({
  anchor,
  clip,
  size,
  fixedField = false
}: PlacementInput): LayerPlacement {
  const laidOut = clip.width > 0 && clip.height > 0;
  const maxWidth = laidOut ? Math.max(0, clip.width - 2 * CLIP_INSET) : Number.POSITIVE_INFINITY;
  const width = Math.min(size.width, maxWidth);

  // The side: the layer covers the cell, so the room below starts at the cell's top.
  const roomBelow = bottom(clip) - anchor.top;
  const roomAbove = bottom(anchor) - clip.top;
  const side = laidOut
    ? pickSide(size.height, { side: 'below', room: roomBelow }, { side: 'above', room: roomAbove })
    : 'below';
  const room = side === 'below' ? roomBelow : roomAbove;
  const maxHeight =
    !laidOut || size.height <= room ? undefined : Math.max(MIN_LAYER_HEIGHT, Math.floor(room));

  // The edge: right-align when the left-aligned layer passes the clip's right edge.
  const align = laidOut && anchor.left + width > right(clip) ? 'right' : 'left';
  let shift = 0;
  if (laidOut) {
    const left = align === 'left' ? anchor.left : right(anchor) - width;
    shift = shiftInside(left, width, clip.left, right(clip), CLIP_INSET);
  }

  // A field on its cell stays there: the panel moves alone, and the field is cut with its cell.
  let panelShift = 0;
  const cut = { left: 0, right: 0, top: 0 };
  if (laidOut && fixedField) {
    cut.left = Math.max(0, clip.left - anchor.left);
    cut.right = Math.max(0, right(anchor) - right(clip));
    if (side === 'below') cut.top = Math.max(0, clip.top - anchor.top);
    panelShift = shift;
    shift = 0;
  }

  return {
    side,
    align,
    shift,
    panelShift,
    cut,
    maxWidth,
    maxHeight,
    // A pixel of slack: a fractional clip against a whole `scrollWidth` is no overflow, and
    // reading it as one would turn the box's scrolling on and off at each measure.
    scrolls: size.width > maxWidth + 1,
    hidden: anchorOutOfClip(anchor, clip)
  };
}
