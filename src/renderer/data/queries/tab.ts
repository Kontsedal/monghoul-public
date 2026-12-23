/**
 * The `tab` read procedures. `tab.search` and `tab.listClosedTabs` have one reader each and no
 * invalidator, so the recently-closed list can be up to `staleTime` (5 min) old. `tab.get` is the
 * tab-body spine; its invalidators are listed on `tabGetQuery`.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';
import type { Tab } from '@shared/types';

/**
 * A procedure with an *optional* input types its first parameter as `void | Input | undefined`,
 * so `Extract<…, object>` picks the member that is the input.
 */
type QueryInput<F extends (...args: never[]) => unknown> = Extract<Parameters<F>[0], object>;

/** The filter set `tab.search` accepts (`src/sidecar/query/mongodbTabs.ts`). */
export type TabSearchInput = QueryInput<TrpcClient['tab']['search']['query']>;

/**
 * One tab row as both procedures return it — derived rather than restated: the shape lives in
 * `WorkspaceRepository.searchTabs` and is not in `@shared`, so a hand copy here would be a second
 * source of truth.
 */
export type TabSearchRow = Awaited<ReturnType<TrpcClient['tab']['search']['query']>>[number];

/**
 * Tabs matching a filter set. Keyed by the whole input object so a different
 * filter set is a different subscription; the palette passes one constant set
 * (`{ status: 'active', limit: 200 }`).
 */
export const tabSearchQuery = defineQuery({
  id: 'tab.search',
  key: (input: TabSearchInput) => [input],
  fetcher: ({ signal, deps }, input: TabSearchInput) =>
    deps.trpc.tab.search.query(input, { signal })
});

/** The 100 most recently closed tabs, for the palette's "Recently Closed" group. */
export const closedTabsQuery = defineQuery({
  id: 'tab.listClosedTabs',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.tab.listClosedTabs.query(undefined, { signal })
});

/**
 * One tab's full body. An unknown id resolves to `undefined`. Keyed by the bare id string, so
 * `setData(id, …)`, `invalidate(id)` and `prefetch(id)` take the id, not `{ id }`.
 *
 * `staleTime: 30_000` and no refetch on focus. The readers stay mounted, so `staleTime` only
 * governs the refetch of a tab resumed after `suspendItem`.
 *
 * What writes this entry:
 *
 * - Optimistic body writes (`setData`): the add-tab prefill, `applyExplainResult`,
 *   `applyResultPatch`.
 * - Server pushes (`serverPush.controller.ts`): `tab:invalidate`, an SSE reconnect,
 *   `tab:execute-start` and `-complete` (`replace` with the body, or `invalidate`),
 *   `workspace:tab-updated` (`write`), and `favoriteQueries:removed`.
 * - `WorkspaceLayout`'s active-tab `prefetch(id)`.
 *
 * Invalidation refetches only with a subscribed reader, so a tab never shown fetches nothing.
 */
export const tabGetQuery = defineQuery({
  id: 'tab.get',
  key: (id: string) => [id],
  fetcher: ({ signal, deps }, id: string): Promise<Tab | undefined> =>
    deps.trpc.tab.get.query({ id }, { signal }),
  staleTime: 30_000,
  refetchOnWindowFocus: false
});
