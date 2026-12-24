/**
 * The `operations` router's queries. `OperationsModel` broadcasts every change and
 * `data/operationsFeed.ts` merges them, so the push is the main channel and this poll is
 * reconciliation: it repairs a feed that missed events and is the whole channel when the stream is
 * down. Hence 5000ms while anything runs and 30000ms when nothing does.
 *
 * `longTask()` and the Footer share one cache entry, so there is one request per interval however
 * many subscribe.
 */
import { defineQuery } from '@kontsedal/olas-core';
import { activeLongTaskRuns } from '@renderer/workspace/longTaskRuns';

/** While anything is in flight — a server operation, or a run waiting for one to appear. */
const ACTIVE_RECONCILE_MS = 5000;
/** Nothing running anywhere: the poll is a liveness check on the feed, nothing more. */
const IDLE_RECONCILE_MS = 30000;

/**
 * Every operation the sidecar has in flight, plus those lingering with a verdict: the
 * reconciliation snapshot behind `data/operationsFeed.ts`.
 *
 * `refetchInterval` is a thunk resolved for each next gap, with two inputs: the server's list
 * (something runs), and `activeLongTaskRuns` (this client waits for an operation the server does
 * not report yet; with the stream down this poll is the modal's only completion signal). The
 * counter lives in `workspace/longTaskRuns.ts` to avoid an import cycle.
 *
 * The signal read inside the thunk is not reactive: a change applies at the next tick. The thunk
 * must never throw or return a non-positive number, either of which stops this entry's timer for
 * good. The interval belongs to the shared entry, skips ticks while the document is hidden, and
 * skips a tick while a fetch is in flight.
 */
export const operationsQuery = defineQuery({
  id: 'operations.listOperations',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.operations.listOperations.query(undefined, { signal }),
  refetchInterval: (operations) =>
    (operations !== undefined && operations.length > 0) || activeLongTaskRuns.value > 0
      ? ACTIVE_RECONCILE_MS
      : IDLE_RECONCILE_MS,
  /** Progress is worthless once stale; every subscriber wants the live value. */
  staleTime: 0
});
