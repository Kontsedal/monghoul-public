import type { ReadSignal } from '@kontsedal/olas-core';

/**
 * Resolves once a query subscription's `isFetching` reads false: at once when nothing is in
 * flight. Olas 1.x's `firstValue()` answers from the data on hand even while a fetch runs, so a
 * caller that needs the result of that fetch waits here first.
 */
export function whenIdle(isFetching: ReadSignal<boolean>): Promise<void> {
  if (!isFetching.peek()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = isFetching.subscribeChanges((fetching) => {
      if (fetching) return;
      unsubscribe();
      resolve();
    });
  });
}
