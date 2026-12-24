/**
 * Tauri's rule for a window drag, as a function a test can call.
 *
 * Tauri injects `drag.js` into each window. On a left `mousedown` it walks the event path from the
 * target up, and it starts a window drag when this function returns `true`. No renderer code runs
 * for that drag, so a rendered test cannot observe it. A test calls this function with the path of
 * an element and reads the same answer Tauri gets.
 *
 * This is a port of `isDragRegion` and `isClickableElement` from
 * `tauri-2.12.7/src/window/scripts/drag.js`, which is the version in `src-tauri/Cargo.lock`. Check
 * it against that file when the `tauri` crate moves.
 *
 * The values of `data-tauri-drag-region`:
 * - bare or `"true"`: only a press on the element itself starts a drag;
 * - `"deep"`: a press anywhere in the subtree starts a drag;
 * - `"false"`: no drag here, and the walk stops.
 * A clickable element with no attribute stops the walk too.
 */
const ATTR = 'data-tauri-drag-region';
const CLICKABLE_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'LABEL', 'SUMMARY']);
const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'menuitem',
  'tab',
  'checkbox',
  'radio',
  'switch',
  'option'
]);

function isClickableElement(el: HTMLElement): boolean {
  return (
    CLICKABLE_TAGS.has(el.tagName) ||
    (el.hasAttribute('contenteditable') && el.getAttribute('contenteditable') !== 'false') ||
    (el.hasAttribute('tabindex') && el.getAttribute('tabindex') !== '-1') ||
    INTERACTIVE_ROLES.has(el.getAttribute('role') ?? '')
  );
}

/** The DOM path from `target` up to the document element, which is what `composedPath()` gives. */
function pathOf(target: Element): Element[] {
  const path: Element[] = [];
  for (let el: Element | null = target; el; el = el.parentElement) path.push(el);
  return path;
}

/** Whether a left press on `target` starts a window drag in the Tauri window. */
export function startsWindowDrag(target: Element): boolean {
  const path = pathOf(target);
  for (const el of path) {
    if (!(el instanceof HTMLElement)) continue;
    const attr = el.getAttribute(ATTR);
    if (isClickableElement(el) && attr === null) return false;
    if (attr === null) continue;
    if (attr === 'false') return false;
    if (attr === 'deep') return true;
    if (attr === '' || attr === 'true') return el === path[0];
  }
  return false;
}
