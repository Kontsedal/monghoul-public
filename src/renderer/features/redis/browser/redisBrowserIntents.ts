/**
 * What a key browser tab does when it first shows: a Browse keys of a new tab runs one Scan
 * action, and a pin's open reads its key. The intent is the window's that shows the tab and never
 * stored, so a restore, a clone or a move reads nothing. The sidecar sends it to every window
 * (`redisBrowser:intent`).
 *
 * The pattern is `utils/freshTabs.ts`'s: the open's answer comes after the push that adds the tab,
 * so the tab's controller can exist first; it takes its intent at construction and on each mark.
 */

export type RedisBrowserIntent = { kind: 'scan' } | { kind: 'goTo'; key: string };

const intents = new Map<string, RedisBrowserIntent>();
const listeners = new Set<() => void>();

/** Calls `listener` after each mark; answers the unsubscribe. */
export function subscribeRedisIntents(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Records the tab's intent, in place of one it had. */
export function markRedisIntent(tabId: string, intent: RedisBrowserIntent): void {
  intents.set(tabId, intent);
  for (const listener of [...listeners]) listener();
}

/** The tab's intent, once: a second call answers none. */
export function takeRedisIntent(tabId: string): RedisBrowserIntent | undefined {
  const intent = intents.get(tabId);
  intents.delete(tabId);
  return intent;
}
