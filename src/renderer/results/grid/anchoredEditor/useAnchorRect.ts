/**
 * The measures the anchored editor's placement needs: the cell under edit, the clip and the
 * layer's natural size, all in the layer host's coordinates. `placeLayer` turns them into a side
 * and an edge.
 *
 * - **When.** In a layout effect after each render of the owner, so a column resize or a new row
 *   order moves the layer before the paint. Then on a scroll of the grid and on a resize of the
 *   grid or of the layer, batched in one animation frame.
 * - **The clip.** The grid's scroll viewport (its client box, so no scroll bar), less the sticky
 *   header. For a cell that is not pinned, also less the index gutter and the pinned columns: the
 *   sticky cells of the cell's row. A pinned cell is sticky itself, so its box is true while the
 *   grid scrolls, and nothing cuts it on the left.
 * - **No anchor.** A row the virtualizer unmounted has no cell. The last box stays and the layer
 *   hides, so the field keeps its text.
 *
 * A measure that gives the same numbers sets no state, and at most six new measures land in one
 * frame, so the layout effect cannot loop.
 */
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LayerRect } from './anchoredEditor';
import { type LayerPlacement, placeLayer } from './anchorPlacement';

export interface AnchorMeasure {
  anchor: LayerRect;
  clip: LayerRect;
  /** The layer's natural size; zero before the layer draws. */
  size: { width: number; height: number };
  /** The anchor element was not found: its row is out of the virtualizer's range. */
  missing: boolean;
}

export interface AnchorRectInputs {
  /** The layer's host: the box the layer is positioned in. */
  hostRef: RefObject<HTMLElement | null>;
  /** The grid's scroll container. */
  scrollerRef: RefObject<HTMLElement | null>;
  /** The layer's own root, for its natural size. */
  layerRef: RefObject<HTMLElement | null>;
  /** Finds the anchor element in the grid; null when its row is not drawn. */
  findAnchor: () => Element | null;
  /**
   * The anchor's box from its element's box, when it is not the element's own: a JSON node's
   * field covers the node's value, not its key.
   */
  shape?: (box: LayerRect, element: Element, hostBox: DOMRect) => LayerRect;
}

const rectIn = (r: DOMRect, origin: DOMRect): LayerRect => ({
  left: r.left - origin.left,
  top: r.top - origin.top,
  width: r.width,
  height: r.height
});

const sameRect = (a: LayerRect, b: LayerRect) =>
  a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

const sameMeasure = (a: AnchorMeasure | null, b: AnchorMeasure) =>
  a !== null &&
  a.missing === b.missing &&
  sameRect(a.anchor, b.anchor) &&
  sameRect(a.clip, b.clip) &&
  a.size.width === b.size.width &&
  a.size.height === b.size.height;

/** The most new measures in one frame. Placing a layer takes three: the cell, the size, the side. */
const MAX_BURST = 6;

/** The grid's clip for `anchor`, in the coordinates of `hostBox`. */
export function clipOf(scroller: HTMLElement, anchor: Element | null, hostBox: DOMRect): LayerRect {
  const box = scroller.getBoundingClientRect();
  const header = scroller.querySelector('[role="columnheader"]');
  const headerHeight = header ? Math.max(0, header.getBoundingClientRect().bottom - box.top) : 0;
  let cut = 0;
  const pinned = anchor?.classList.contains('tv-cell--sticky') ?? false;
  if (anchor && !pinned) {
    const row = anchor.closest('[role="row"]');
    for (const sticky of row?.querySelectorAll('.tv-cell--sticky-idx, .tv-cell--sticky') ?? []) {
      cut = Math.max(cut, sticky.getBoundingClientRect().right - box.left);
    }
  }
  const width = Math.max(0, scroller.clientWidth - cut);
  const height = Math.max(0, scroller.clientHeight - headerHeight);
  const grid = {
    left: box.left - hostBox.left + cut,
    top: box.top - hostBox.top + headerHeight,
    width,
    height
  };
  // A node in an expanded object's panel clips to the panel's own scroll box too: a node the panel
  // scrolled out of its view hides the layer.
  const panel = anchor?.closest(PANEL_SCROLLER);
  // No layout yet (a test's DOM): nothing to clip by.
  if (!(panel instanceof HTMLElement) || width <= 0 || height <= 0) return grid;
  const own = panel.getBoundingClientRect();
  return intersect(grid, {
    left: own.left - hostBox.left,
    top: own.top - hostBox.top,
    width: panel.clientWidth,
    height: panel.clientHeight
  });
}

/** The scroll box of an expanded object's panel (`NestedDataViewer`), for every engine. */
const PANEL_SCROLLER = '.tv-nested-viewer-content';

/**
 * The part two boxes share. When they do not meet, a 1 px box far away: a clip with no area reads
 * as "no layout yet" to `placeLayer`, which would show the layer, and this one hides it.
 */
function intersect(a: LayerRect, b: LayerRect): LayerRect {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.left + a.width, b.left + b.width);
  const bottom = Math.min(a.top + a.height, b.top + b.height);
  if (right <= left || bottom <= top) return { left: -1e6, top: -1e6, width: 1, height: 1 };
  return { left, top, width: right - left, height: bottom - top };
}

export function useAnchorRect({
  hostRef,
  scrollerRef,
  layerRef,
  findAnchor,
  shape
}: AnchorRectInputs): AnchorMeasure | null {
  const [measure, setMeasure] = useState<AnchorMeasure | null>(null);
  const last = useRef<AnchorMeasure | null>(null);
  // The new measures set in one frame. A layout that answers each place with another place would
  // loop; after a few the measure waits for the next frame's scroll or resize.
  const burst = useRef(0);
  const find = useRef(findAnchor);
  find.current = findAnchor;
  const shapeOf = useRef(shape);
  shapeOf.current = shape;

  /** The resize observer of the grid; it also observes the layer once the layer draws. */
  const observer = useRef<ResizeObserver | null>(null);
  const observed = useRef<HTMLElement | null>(null);

  const run = useCallback(() => {
    const host = hostRef.current;
    const scroller = scrollerRef.current;
    if (!host || !scroller) return;
    const hostBox = host.getBoundingClientRect();
    const element = find.current();
    const before = last.current;
    // A row out of range keeps the last box, and hides the layer.
    if (!element && !before) return;
    const box = element ? rectIn(element.getBoundingClientRect(), hostBox) : before!.anchor;
    const anchor = element && shapeOf.current ? shapeOf.current(box, element, hostBox) : box;
    const layer = layerRef.current;
    if (layer && layer !== observed.current && observer.current) {
      if (observed.current) observer.current.unobserve(observed.current);
      observer.current.observe(layer);
      observed.current = layer;
    }
    const next: AnchorMeasure = {
      anchor,
      clip: clipOf(scroller, element, hostBox),
      // `scrollHeight`: a layer cut to a short panel still says its whole height.
      // `scrollWidth` too: content wider than the layer's largest width still says its width.
      size: layer
        ? {
            width: Math.max(layer.getBoundingClientRect().width, layer.scrollWidth),
            height: layer.scrollHeight
          }
        : { width: 0, height: 0 },
      missing: element === null
    };
    if (sameMeasure(before, next)) return;
    if (burst.current >= MAX_BURST) return;
    if (burst.current === 0) requestAnimationFrame(() => (burst.current = 0));
    burst.current += 1;
    last.current = next;
    setMeasure(next);
  }, [hostRef, scrollerRef, layerRef]);

  // Every render of the owner: a column resize, a sort or a new page moves the cell.
  useLayoutEffect(run);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    let frame = 0;
    const later = () => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        run();
      });
    };
    // Capture: a scroll does not bubble, and the expanded object's panel scrolls inside the grid
    // on its own; its node moves with it.
    scroller.addEventListener('scroll', later, { capture: true, passive: true });
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    resize?.observe(scroller);
    observer.current = resize;
    observed.current = null;
    // The refs are attached by now: a layer drawn in the commit that drew its host measures here.
    run();
    return () => {
      scroller.removeEventListener('scroll', later, { capture: true });
      resize?.disconnect();
      observer.current = null;
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [scrollerRef, run]);

  return measure;
}

/** What the layer takes from its placement: `AnchoredEditor`'s place props and its root's ref. */
export interface LayerPlace extends Omit<LayerPlacement, 'maxWidth'> {
  /** Undefined before the grid has a layout (a test's DOM). */
  maxWidth: number | undefined;
  ref: RefObject<HTMLDivElement | null>;
}

/**
 * The anchor and the place of a layer: `useAnchorRect`'s measures through `placeLayer`. Null until
 * the anchor is first found, so the field mounts where it belongs and takes the focus there.
 */
export function useAnchoredLayer(
  inputs: Omit<AnchorRectInputs, 'layerRef'> & {
    /** The field covers its cell and stays on it (`placeLayer`). */
    fixedField?: boolean;
  }
): { anchor: LayerRect; place: LayerPlace } | null {
  const layerRef = useRef<HTMLDivElement>(null);
  const { fixedField = false, ...rect } = inputs;
  const measure = useAnchorRect({ ...rect, layerRef });
  if (!measure) return null;
  const placement = placeLayer({ ...measure, fixedField });
  return {
    anchor: measure.anchor,
    place: {
      ...placement,
      maxWidth: Number.isFinite(placement.maxWidth) ? placement.maxWidth : undefined,
      hidden: placement.hidden || measure.missing,
      ref: layerRef
    }
  };
}
