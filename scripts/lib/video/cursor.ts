/**
 * The pointer you see in a recording, because the recording does not come with one.
 *
 * ## Why this has to exist
 *
 * Playwright records the PAGE, through the same screencast a screenshot comes from. The operating
 * system's cursor is not part of a page, so it is not in the frames: a recording of a real click
 * on a real button shows the button changing state with nothing arriving to change it.
 *
 * ## Why it follows events rather than coordinates
 *
 * The obvious build is to tell the overlay where the mouse is at the same moment we tell
 * Playwright, from the same numbers. That is two sources of truth for one position, and they come
 * apart in exactly the cases that matter: a `click(selector)` resolves its own point, an
 * auto-scroll moves the target under a stationary pointer, a drag is dispatched in steps the
 * caller never sees. Then the drawn pointer is beside the button while the app highlights the
 * button, and the video is a lie about what was clicked.
 *
 * So the overlay listens in the CAPTURE phase on `window` and draws wherever the event says. It is
 * downstream of the real input, and cannot disagree with what the app received.
 *
 * ## Why it listens for BOTH `pointermove` and `mousemove`
 *
 * `mousemove` alone loses the pointer during a drag, which is the one motion where a viewer is
 * watching it most closely. A compatibility mouse event is only synthesized from a pointer event
 * that was NOT `preventDefault()`ed, and a splitter that wants to stop text selection while it is
 * being dragged calls exactly that on `pointermove` (`react-resizable-panels` does). The drawn
 * pointer would then sit still while the splitter it holds moves under it.
 *
 * Both are bound, and the last one to fire wins. They carry the same `clientX`/`clientY` for the
 * same physical motion, so a frame that receives both draws the same place twice.
 *
 * ## The zoom trap
 *
 * `stage.ts` puts CSS `zoom` on the root element so the app lays itself out for a smaller window.
 * A `position: fixed` element inside a zoomed subtree is still positioned against the viewport,
 * but its LENGTHS are in the zoomed coordinate space, while `MouseEvent.clientX` is, and stays,
 * in real unzoomed viewport pixels. Translating the arrow by `clientX` would draw it at
 * `clientX × zoom`, well below and right of the control that visibly reacts to the click. Nothing
 * errors, and the video is subtly wrong in the one way that makes a viewer distrust all of it.
 *
 * The fix is one line rather than arithmetic at every use: nested `zoom` multiplies, so giving the
 * host `zoom: 1 / rootZoom` puts its children back in real viewport pixels and `clientX` means
 * what it says again. It also keeps the arrow a constant size on screen no matter how a scene is
 * zoomed, which is how a real cursor behaves.
 *
 * ## Shape
 *
 * A macOS-style arrow, drawn as an inline SVG so no asset has to load and nothing can be missing
 * from the first frame, with a soft drop shadow so it stays visible over both a dark editor and a
 * white modal. A click grows a ring and fades it, the same feedback a screen-recording tool adds,
 * and for the same reason: a press and a release inside 90 ms are otherwise two frames nobody
 * sees.
 *
 * `pointer-events: none` throughout, and every node lives under one host element, so nothing here
 * can be hit-tested, focused, matched by a selector, or read by the app.
 */

/** Where the pointer starts, before any mouse event has happened. Off-screen, so it cannot flash. */
export const CURSOR_ORIGIN = { x: -100, y: -100 };

/** Arrow size in REAL screen pixels, chosen against a system cursor at 150% display scaling. */
const ARROW_PX = 30;

/**
 * The overlay's source, for `context.addInitScript`.
 *
 * `rootZoom` must be the same number `stage.ts` puts on the root element — see the zoom trap
 * above. It is passed rather than sniffed with `getComputedStyle` so there is one source of truth
 * for it and no ordering question between two init scripts.
 */
export function cursorInitScript(rootZoom: number): string {
  const inverse = 1 / rootZoom;
  const ring = Math.round(ARROW_PX * 1.4);
  return `(() => {
  const HOST_ID = '__monghoul_video_cursor__';
  if (window.top !== window.self) return;         // an iframe gets no pointer of its own

  const install = () => {
    if (document.getElementById(HOST_ID)) return true;
    const parent = document.body || document.documentElement;
    if (!parent) return false;

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = [
      'position:fixed', 'left:0', 'top:0', 'width:0', 'height:0',
      'pointer-events:none', 'z-index:2147483647', 'contain:layout style',
      // Undo the root's zoom, so the children below live in real viewport pixels and
      // MouseEvent.clientX/Y can be used directly.
      'zoom:${inverse}'
    ].join(';');

    const arrow = document.createElement('div');
    arrow.style.cssText = [
      'position:absolute', 'left:0', 'top:0',
      'width:${ARROW_PX}px', 'height:${ARROW_PX}px',
      'pointer-events:none',
      'transform:translate3d(${CURSOR_ORIGIN.x}px, ${CURSOR_ORIGIN.y}px, 0)',
      'will-change:transform',
      'filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))'
    ].join(';');
    // viewBox 0 0 24 24 with the tip at (4,2): the SVG is drawn from the element's top-left, so
    // the tip sits a little inside it. The offsets below put the TIP on the event coordinate.
    arrow.innerHTML =
      '<svg width="${ARROW_PX}" height="${ARROW_PX}" viewBox="0 0 24 24" fill="none" ' +
      'xmlns="http://www.w3.org/2000/svg">' +
      '<path d="M4 2.2 4 18.4 8.2 14.6 11.1 21 14.1 19.6 11.2 13.4 16.8 13.1 Z" ' +
      'fill="#ffffff" stroke="#101014" stroke-width="1.3" stroke-linejoin="round"/>' +
      '</svg>';

    const ripple = document.createElement('div');
    ripple.style.cssText = [
      'position:absolute', 'left:0', 'top:0',
      'width:${ring}px', 'height:${ring}px',
      'margin:${-Math.round(ring / 2)}px 0 0 ${-Math.round(ring / 2)}px',
      'border-radius:50%',
      'border:2px solid rgba(255,255,255,.92)',
      'box-shadow:0 0 0 1px rgba(0,0,0,.35)',
      'pointer-events:none', 'opacity:0',
      'transform:translate3d(${CURSOR_ORIGIN.x}px, ${CURSOR_ORIGIN.y}px, 0) scale(.35)'
    ].join(';');

    host.appendChild(ripple);
    host.appendChild(arrow);
    parent.appendChild(host);

    // The arrow's tip, not its box, is the pointer. viewBox units are 24 wide, so the tip at
    // (4, 2.2) is this far into the rendered square.
    const TIP_X = ${ARROW_PX} * (4 / 24);
    const TIP_Y = ${ARROW_PX} * (2.2 / 24);

    let x = ${CURSOR_ORIGIN.x};
    let y = ${CURSOR_ORIGIN.y};
    let scale = 0.35;

    const draw = () => {
      arrow.style.transform =
        'translate3d(' + (x - TIP_X) + 'px,' + (y - TIP_Y) + 'px,0)';
      ripple.style.transform =
        'translate3d(' + x + 'px,' + y + 'px,0) scale(' + scale + ')';
    };
    draw();

    // Capture phase, on window: this runs before anything in the app can stop propagation, so
    // the drawn pointer cannot fall behind the pointer the app is reacting to.
    var track = function (e) { x = e.clientX; y = e.clientY; draw(); };
    window.addEventListener('pointermove', track, true);
    window.addEventListener('mousemove', track, true);

    window.addEventListener('mousedown', (e) => {
      x = e.clientX; y = e.clientY;
      ripple.style.transition = 'none';
      ripple.style.opacity = '0.95';
      scale = 0.35;
      draw();
      // Two frames, so the transition has a start value to animate FROM. One is not enough:
      // the style set above may not have been committed yet.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        ripple.style.transition = 'opacity 380ms ease-out, transform 380ms ease-out';
        ripple.style.opacity = '0';
        scale = 1;
        draw();
      }));
    }, true);

    return true;
  };

  if (!install()) {
    document.addEventListener('DOMContentLoaded', install, { once: true });
  }
})();`;
}
