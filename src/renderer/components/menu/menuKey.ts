/**
 * Shift+F10 and the Menu key open the focused element's menu on every surface; a text input keeps
 * the native text menu. One app-wide keydown handler sends a `contextmenu` to the focused element
 * (at its lower left), so each surface's right-click handler opens its menu unchanged. A container
 * that owns the menu for its focused cell marks itself `data-menu-key-target`; a surface that
 * handles the key itself prevents the keydown. On Windows the real key's own `contextmenu` echo is
 * stopped. A key-opened menu takes focus (`openedFromKeyboard`).
 */

/** How long after the key a menu counts as opened from it, and its echo is stopped. */
const KEY_WINDOW_MS = 500;
let keyAt = 0;
/** The element the key sent its `contextmenu` to: only an echo on it is stopped. */
let echoTarget: HTMLElement | null = null;

/** Whether a menu opening now was opened from the key. */
export function openedFromKeyboard(): boolean {
  return Date.now() - keyAt < KEY_WINDOW_MS;
}

/** A text field: its menu is the native one, with Cut, Copy and Paste. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA';
}

/** Whether the key event is Shift+F10 or the Menu key. */
export function isMenuKey(e: KeyboardEvent): boolean {
  return e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey);
}

/** Send the focused element a `contextmenu`, as a right-click on it would. */
export function openMenuOfFocus(doc: Document): void {
  const active = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
  const target =
    (active?.querySelector('[data-menu-key-target]') as HTMLElement | null) ?? active ?? doc.body;
  const rect = target.getBoundingClientRect();
  keyAt = Date.now();
  echoTarget = target;
  target.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + Math.min(rect.width / 2, 32),
      clientY: rect.bottom
    })
  );
}

/**
 * Install the key and the native-menu rule on a document; answers the uninstall. Each window
 * installs it once (`main.tsx`).
 */
export function installMenuKey(doc: Document): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !isMenuKey(e)) return;
    if (isEditableTarget(doc.activeElement)) return;
    e.preventDefault();
    openMenuOfFocus(doc);
  };
  const onContextMenu = (e: MouseEvent) => {
    // The key's own echo: one trusted `contextmenu` on the element the key opened, soon after it.
    // A right-click elsewhere in that time is the user's own and goes through.
    const onEcho =
      echoTarget !== null &&
      e.target instanceof Node &&
      (e.target === echoTarget || echoTarget.contains(e.target));
    if (e.isTrusted && openedFromKeyboard() && onEcho) {
      echoTarget = null;
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    // A text field keeps the native menu; every other element gets the app's or none.
    if (!isEditableTarget(e.target)) e.preventDefault();
  };
  doc.addEventListener('keydown', onKeyDown);
  doc.addEventListener('contextmenu', onContextMenu, true);
  return () => {
    doc.removeEventListener('keydown', onKeyDown);
    doc.removeEventListener('contextmenu', onContextMenu, true);
  };
}
