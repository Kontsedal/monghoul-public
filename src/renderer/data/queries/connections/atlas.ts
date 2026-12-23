/** Queries for the `atlas` router. `AtlasApiKeysModal` is the one reader. */
import { defineQuery } from '@kontsedal/olas-core';

/**
 * Whether this connection has Atlas Admin API credentials stored, and which
 * project/cluster they resolved to. The keys themselves are never returned.
 *
 * `retry: 0` is stated because the root default is `retry: 1` and this procedure rejects for a
 * connection that is not Atlas.
 */
export const atlasConfigQuery = defineQuery({
  id: 'atlas.getConfigState',
  key: (connectionId: string) => [connectionId],
  fetcher: ({ signal, deps }, connectionId: string) =>
    deps.trpc.atlas.getConfigState.query({ connectionId }, { signal }),
  retry: 0
});
