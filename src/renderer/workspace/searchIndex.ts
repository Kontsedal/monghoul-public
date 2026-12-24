/**
 * Build a search index in a Web Worker, off the main thread, lazily, while a search is active. A
 * composable over `deps.searchWorker` (`services/platform.ts`), used by TableView and TreeView.
 *
 * The signal is `undefined` at construction and while the first build runs (the caller falls back
 * to the synchronous `deepMatchesSearch`), then the finished index, and `undefined` again when
 * `enabled()` goes false or `docs()` empties. A rebuild for new `docs()` keeps the previous index
 * until the new one arrives.
 *
 * The worker is retained per build inside a `ctx.effect` and released in its cleanup, before the
 * next build, and each reply is checked against its request id, so a stale reply never lands.
 */
import { type Ctx, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { SearchIndex } from '@renderer/results/values/searchUtils';

export interface SearchIndexOptions {
  /** Tracked thunk — the documents to index, or `undefined` when there are none. */
  docs: () => unknown[] | undefined;
  /** Tracked thunk — build only while this is true (i.e. while a search is active). */
  enabled: () => boolean;
}

export function searchIndex(
  ctx: Ctx,
  options: SearchIndexOptions
): ReadSignal<SearchIndex | undefined> {
  const index = signal<SearchIndex | undefined>(undefined);

  ctx.effect(() => {
    const docs = options.docs();
    const enabled = options.enabled();
    if (!enabled || !docs || docs.length === 0) {
      // Not searching (or nothing to index): clear and hold no worker slot.
      index.set(undefined);
      return;
    }
    // Retain a worker slot for this build; the reply lands via `onReady`. On a re-run
    // (docs/enabled changed) or on dispose, the returned `release` drops the slot and discards any
    // pending reply — no request-id bookkeeping is needed here, the capability owns it. Note the
    // signal is NOT reset to `undefined` on a rebuild.
    return ctx.deps.searchWorker.build(docs, (built) => index.set(built));
  });

  return index;
}
