/**
 * Where the menu goes, as pure arithmetic over two rects and the viewport. A dropdown sits by its
 * anchor and flips if it would overflow; a context menu sits at the cursor, clamped 8px inside the
 * edge. The vertical flip is `placeLayer`'s rule (`utils/placement.ts`): the asked side when it
 * fits, else the roomier side, never covering the anchor; only a menu that fits neither is moved
 * inside the edge.
 */
import { pickSide, shiftInside } from '@renderer/utils/placement';

/** The margin a menu keeps from a window edge it would pass. */
const EDGE_INSET = 8;

export type MenuOrigin = { vertical: 'top' | 'bottom'; horizontal: 'left' | 'right' };

export interface CalculatedPosition {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

/**
 * Anchor-relative placement. Vertically, flipped to the other side of the anchor when the menu
 * does not fit and that side has more room. Horizontally, pinned 8px inside the edge it would
 * pass.
 */
export function anchorPosition(
  anchorRect: DOMRect,
  menuRect: DOMRect,
  anchorOrigin: MenuOrigin,
  transformOrigin: MenuOrigin
): CalculatedPosition {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const pos: CalculatedPosition = {};

  if (anchorOrigin.horizontal === 'left') {
    if (transformOrigin.horizontal === 'left') {
      pos.left = anchorRect.left;
    } else {
      pos.right = viewportWidth - anchorRect.left;
    }
  } else {
    if (transformOrigin.horizontal === 'right') {
      pos.right = viewportWidth - anchorRect.right;
    } else {
      pos.left = anchorRect.right;
    }
  }

  // The menu opens down from `edge` (its top there) or up to it (its bottom there). The flip opens
  // the other way from the anchor's other edge, so a dropdown under a button opens above it.
  const down = transformOrigin.vertical === 'top';
  const edge = anchorOrigin.vertical === 'top' ? anchorRect.top : anchorRect.bottom;
  const mirror = anchorOrigin.vertical === 'top' ? anchorRect.bottom : anchorRect.top;
  const roomDown = (from: number) => viewportHeight - from;
  const side = pickSide(
    menuRect.height,
    down ? { side: 'down', room: roomDown(edge) } : { side: 'up', room: edge },
    down ? { side: 'up', room: mirror } : { side: 'down', room: roomDown(mirror) }
  );
  const from = (side === 'down') === down ? edge : mirror;
  const room = side === 'down' ? roomDown(from) : from;
  if (menuRect.height > room) {
    // Neither side has room: the larger side, moved 8px inside the edge it passes.
    const top = side === 'down' ? from : from - menuRect.height;
    pos.top = top + shiftInside(top, menuRect.height, 0, viewportHeight, EDGE_INSET);
  } else if (side === 'down') {
    pos.top = from;
  } else {
    pos.bottom = viewportHeight - from;
  }

  if (pos.left !== undefined && pos.left + menuRect.width > viewportWidth) {
    pos.left = undefined;
    pos.right = EDGE_INSET;
  }
  if (pos.right !== undefined && viewportWidth - pos.right - menuRect.width < 0) {
    pos.right = undefined;
    pos.left = EDGE_INSET;
  }

  // An anchor outside the window, scrolled out or below a short window, leaves the menu partly off
  // screen on the side it chose. Only then does it move, 8px inside the edge it passes.
  const top = pos.top ?? viewportHeight - (pos.bottom ?? 0) - menuRect.height;
  if (top < 0 || top + menuRect.height > viewportHeight) {
    pos.top = top + shiftInside(top, menuRect.height, 0, viewportHeight, EDGE_INSET);
    pos.bottom = undefined;
  }
  if (pos.left !== undefined && pos.left < 0) pos.left = EDGE_INSET;
  if (pos.right !== undefined && pos.right < 0) pos.right = EDGE_INSET;

  return pos;
}

/**
 * Cursor placement for a context menu, kept 8px inside every viewport edge. `menuSize` is the
 * menu's LAYOUT size: see `getContextMenuPosition` for why it is not a `getBoundingClientRect`.
 */
export function clampToViewport(
  position: { x: number; y: number },
  menuRect: { width: number; height: number }
): CalculatedPosition {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;

  let x = position.x;
  let y = position.y;

  if (x + menuRect.width > viewportWidth - 8) x = viewportWidth - menuRect.width - 8;
  if (x < 8) x = 8;
  if (y + menuRect.height > viewportHeight - 8) y = viewportHeight - menuRect.height - 8;
  if (y < 8) y = 8;

  return { left: x, top: y };
}

/**
 * A submenu's place beside its parent row: right of the row, overlapping it 2px, else left of it.
 * When neither side fits it stays on the screen over the parent menu. Vertically it lines up with
 * the row, lifts when it would run off the bottom, and stays 8px below the top. `height` is the
 * submenu's estimated height.
 */
export function submenuPosition(
  parentRect: DOMRect,
  minWidth: number,
  height: number
): { left: number; top: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = parentRect.right + 2;
  let top = parentRect.top - 4;
  if (left + minWidth > vw - 8) left = parentRect.left - minWidth - 2;
  left = Math.max(8, Math.min(left, vw - minWidth - 8));
  if (top + height > vh - 8) top = vh - height - 8;
  // A row at or above the top edge: the submenu starts 8px inside it.
  return { left, top: Math.max(8, top) };
}
