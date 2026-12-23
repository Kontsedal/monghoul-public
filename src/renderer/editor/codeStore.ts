/**
 * In-memory store of the latest editor code per tab. The editor is uncontrolled, so its text
 * diverges from the cached tab body; readers that need the current code (such as write-protection
 * checks) read it here.
 *
 * Most readers ask once, when they act. The MCP review banner must re-render as the user types and
 * is not under the query tab's controller, so `subscribeEditorCode` is a `useSyncExternalStore`
 * pair with `getEditorCode`. Listeners are per tab, so a keystroke in one tab re-renders nothing in
 * the others.
 */
const codeByTab = new Map<string, string>();
const listenersByTab = new Map<string, Set<() => void>>();

export function getEditorCode(tabId: string): string | undefined {
  return codeByTab.get(tabId);
}

export function setEditorCode(tabId: string, code: string) {
  // Every keystroke reaches this. Identical text is not a change, and publishing it would wake
  // subscribers for nothing — the editor emits on paste, on format and on a programmatic set.
  if (codeByTab.get(tabId) === code) return;
  codeByTab.set(tabId, code);
  notify(tabId);
}

export function deleteEditorCode(tabId: string) {
  if (!codeByTab.delete(tabId)) return;
  notify(tabId);
}

/**
 * Subscribe to this tab's buffer. Returns the unsubscribe, so it is usable as-is as
 * `useSyncExternalStore`'s first argument.
 */
export function subscribeEditorCode(tabId: string, listener: () => void): () => void {
  let listeners = listenersByTab.get(tabId);
  if (!listeners) {
    listeners = new Set();
    listenersByTab.set(tabId, listeners);
  }
  listeners.add(listener);

  return () => {
    const current = listenersByTab.get(tabId);
    if (!current) return;
    current.delete(listener);
    // The map is keyed by tab id and a window opens and closes tabs for as long as it runs, so an
    // emptied set is deleted rather than left behind.
    if (current.size === 0) listenersByTab.delete(tabId);
  };
}

function notify(tabId: string): void {
  const listeners = listenersByTab.get(tabId);
  if (!listeners) return;
  // A copy: a listener that unsubscribes while being called must not shorten the set mid-walk.
  for (const listener of [...listeners]) listener();
}
