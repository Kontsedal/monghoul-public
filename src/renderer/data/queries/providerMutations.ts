/**
 * The grid edit reads of a SQL draft.
 *
 * - `providerEditStateQuery`: what the draft's last result may stage (`providerMutations.editState`):
 *   the opaque row tokens, the column facts and the insert descriptor, or why it cannot be edited.
 *   Its key holds the tab, the read's operation and the profile's revision, so a rerun or a
 *   profile edit is another entry. The answer is session-only and never stored.
 *
 * **Invalidators**: `providerData:changed` of the draft's database ends the server's snapshots, so
 * the grid draft (`providerQuery.mutation.ts`) re-reads its entry, which then says `expired`.
 */
import { defineQuery } from '@kontsedal/olas-core';

export const providerEditStateQuery = defineQuery({
  id: 'providerMutations.editState',
  // The profile's revision is in the key only: a new one reads the facts again.
  key: (tabId: string, operationId: string, revision: number) => [tabId, operationId, revision],
  fetcher: ({ signal, deps }, tabId: string, operationId: string, _revision: number) =>
    deps.trpc.providerMutations.editState.query({ tabId, operationId }, { signal }),
  // The server ends a snapshot after 5 minutes: an older answer may name tokens it no longer has.
  staleTime: 60 * 1000
});
