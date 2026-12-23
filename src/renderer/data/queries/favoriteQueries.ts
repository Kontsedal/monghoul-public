/**
 * The `favoriteQueries` reads. `getAll` has two readers, the Sidebar and the command palette.
 * Writers invalidate it directly (the three writes in `writes/favorites.ts`, the tab rename in
 * `writes/tabs.ts`, the edit favorite modal), each with `refreshSidebarSection('favorites')`. The
 * MCP pushes `favoriteQueries:added`, `removed` and `invalidate` invalidate it too, rather than
 * splicing the cached list.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';

/** The saved favorite queries, as the procedure returns them (takes no input). */
export type FavoriteQueries = Awaited<ReturnType<TrpcClient['favoriteQueries']['getAll']['query']>>;

export const favoriteQueriesQuery = defineQuery({
  id: 'favoriteQueries.getAll',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.favoriteQueries.getAll.query(undefined, { signal }),
  staleTime: 5 * 60 * 1000
});
