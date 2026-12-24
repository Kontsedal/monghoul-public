/**
 * The `snippets` read.
 *
 * `getAll` — the user's saved query snippets. No key (the procedure takes no input). Its
 * readers, all via `createQuery`: the root controller's `getDefaultCode` (the App bridge's
 * command-palette collection open), the `Sidebar` controller (the context menu's "open with
 * snippet" submenu and the default code for a new tab), and the `SnippetsModal` controller (the
 * manager list).
 *
 * The only writer is `SnippetsModal` (add / update / remove / reorder / resetToDefaults), and it
 * invalidates this key directly. There is **no server-push invalidator** — `serverPush.controller.ts`
 * carries no `snippets:*` event.
 *
 * The default is derived from `getAll` on the client, so it needs no olas query or route of its
 * own.
 *
 * `staleTime: 5 * 60 * 1000` restates the root default rather than tuning it.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';

/** The saved snippets, as the procedure returns them (takes no input). */
export type Snippets = Awaited<ReturnType<TrpcClient['snippets']['getAll']['query']>>;
/** One snippet row. */
export type Snippet = Snippets[number];

export const snippetsQuery = defineQuery({
  id: 'snippets.getAll',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.snippets.getAll.query(undefined, { signal }),
  staleTime: 5 * 60 * 1000
});
