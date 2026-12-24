/**
 * The pending-write registry: one place the window's close path drains before the webview dies.
 * Some preferences persist through a debounce (the sidebar width, the table and tree view config,
 * the window bounds), and closing a window does not unmount React, so the controllers'
 * `ctx.onDispose` flushes never run.
 *
 * No `beforeunload` write is needed: Tauri's `onCloseRequested` awaits its handler before it
 * destroys the window, so an ordinary awaited mutation completes. `preventDefault()` would cancel
 * the close and is not used.
 *
 * Every flush must be safe to call with nothing pending, and returns a promise only when it has
 * something to wait for. `drain()` starts every flush before awaiting any, swallows rejections (the
 * user is quitting), and gives up after {@link DRAIN_TIMEOUT_MS}, because a hung write must not
 * hang the close. The module singleton is per webview, so each detached window has its own.
 */

/**
 * A pending write's flush. Return a promise to have {@link PendingWritesService.drain} wait for
 * it; return nothing when there was nothing to write. Typed `unknown` rather than
 * `void | Promise<unknown>` so a flush that simply falls off the end still fits — `drain` puts
 * whatever comes back through `Promise.resolve`, and a non-thenable settles immediately.
 */
export type PendingFlush = () => unknown;

/**
 * How long `drain` waits for the writes it started. Generous against a slow disk, short enough
 * that a hung sidecar cannot make the window feel stuck.
 */
export const DRAIN_TIMEOUT_MS = 2000;

export interface PendingWritesService {
  /**
   * Register a flush and get back its unregister. A controller should pass that straight to
   * `ctx.onDispose`, so a torn-down subtree stops being drained.
   */
  register: (flush: PendingFlush) => () => void;
  /** Run every registered flush and wait for the ones that returned a promise. Never rejects. */
  drain: (timeoutMs?: number) => Promise<void>;
  /** How many flushes are registered. For tests and for nothing else. */
  count: () => number;
}

export function createPendingWrites(): PendingWritesService {
  const flushes = new Set<PendingFlush>();

  return {
    register(flush) {
      flushes.add(flush);
      return () => {
        flushes.delete(flush);
      };
    },

    async drain(timeoutMs = DRAIN_TIMEOUT_MS) {
      const started: Promise<unknown>[] = [];
      // A copy, because a flush is allowed to unregister itself.
      for (const flush of [...flushes]) {
        try {
          const result = flush();
          if (result) started.push(Promise.resolve(result).catch(() => undefined));
        } catch {
          // One broken flush must not cost the others their write.
        }
      }
      if (started.length === 0) return;

      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all(started),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        })
      ]);
      if (timer !== undefined) clearTimeout(timer);
    },

    count() {
      return flushes.size;
    }
  };
}

/**
 * The document's registry. A module singleton for the same reason the platform services are —
 * the React side (`useWindowBounds`, `useFlushOnClose`) reaches it without a `ctx`, while
 * controllers take the same object through `ctx.deps.pendingWrites`.
 */
export const pendingWritesService = createPendingWrites();
