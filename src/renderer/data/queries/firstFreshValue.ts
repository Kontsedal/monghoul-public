import type { ReadSignal } from '@kontsedal/olas-core';
import { whenIdle } from '@renderer/data/queries/whenIdle';

/** The parts of a query subscription that {@link firstFreshValue} reads. */
export interface FreshValueSource<T> {
  readonly isStale: ReadSignal<boolean>;
  readonly isFetching: ReadSignal<boolean>;
  refetch(): Promise<T>;
  firstValue(): Promise<T>;
}

/**
 * The first value of a query that reflects every invalidation so far: for a one-shot seed that
 * copies server data into a form once.
 *
 * In olas 1.x, `invalidate()` on an entry with no subscriber only marks it stale, and
 * `firstValue()` answers from any cached data at once. So a modal opened after an unwatched
 * invalidate would seed its form from the old value and never correct it. When the entry is stale
 * this waits for fresh data instead: for the fetch
 * the new subscription already started, when there is one, so the seed costs no second request
 * (a `refetch()` would abort that fetch and send another, and an abort does not stop the server).
 */
export function firstFreshValue<T>(query: FreshValueSource<T>): Promise<T> {
  if (!query.isStale.peek()) return query.firstValue();
  if (query.isFetching.peek()) return whenIdle(query.isFetching).then(() => query.firstValue());
  return query.refetch();
}
