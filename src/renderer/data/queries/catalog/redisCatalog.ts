/**
 * The Redis sidebar's reads: a profile's databases through `providerCatalog.redisListDatabases`,
 * shaped like a SQL listing (`sqlCatalog.ts`) so the shared listing member reads it. One page: the
 * cached read gives the cache's databases, the server read lists the server and writes the cache.
 * The listing also carries the database count and the key-count source when this sidecar run read
 * them. A failed server read throws. Invalidators (`serverPush.catalog.ts`):
 * `providerCatalog:invalidate` with `redis` rereads every listing; a profile edit changes the
 * revision in the key.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';
import type {
  RedisDatabaseItem,
  RedisDatabasePage,
  RedisServerInfo
} from '@shared/providers/redis/redisCatalog';
import {
  type SqlCatalogPage,
  type SqlListing,
  type SqlListingRequest,
  sqlListingKey
} from './sqlCatalog';

/** A Redis profile's listing: its databases, with no parent. */
export type RedisListingRequest = SqlListingRequest<never, 'database'>;

/** What a Redis listing says beside its rows. */
export type RedisListingFacts = Pick<
  RedisDatabasePage,
  'databases' | 'databasesAssumed' | 'own' | 'counts' | 'counted' | 'cut'
>;

export type RedisListing = SqlListing<RedisDatabaseItem, RedisListingFacts>;

const factsOf = (page: RedisDatabasePage): RedisListingFacts => ({
  databases: page.databases,
  databasesAssumed: page.databasesAssumed,
  own: page.own,
  counts: page.counts,
  counted: page.counted,
  cut: page.cut
});

export const redisListingQuery = defineQuery({
  id: 'providerCatalog.redisListDatabases',
  key: sqlListingKey,
  fetcher: async (
    { signal, deps },
    listing: RedisListingRequest,
    _pages: number
  ): Promise<RedisListing> => {
    const page = await deps.trpc.providerCatalog.redisListDatabases.query(
      { connectionId: listing.connectionId, refresh: false },
      { signal }
    );
    return {
      items: page.items,
      hasMore: false,
      coverage: page.coverage,
      listedAt: page.listedAt,
      ...(page.factsKnown ? { facts: factsOf(page) } : {})
    };
  },
  staleTime: 5 * 60 * 1000,
  keepPreviousData: true,
  structuralShare: true
});

/**
 * A server's INFO sections for the server info window, keyed by the profile and
 * its revision. Stale at once, so each open of the window reads; a window focus
 * or a reconnect reads nothing, because the read opens the connection. Refresh refetches.
 */
export const redisServerInfoQuery = defineQuery({
  id: 'providerCatalog.redisServerInfo',
  key: (connectionId: string, revision: number) => [connectionId, revision],
  fetcher: async (
    { signal, deps },
    connectionId: string,
    _revision: number
  ): Promise<RedisServerInfo> =>
    deps.trpc.providerCatalog.redisServerInfo.query({ connectionId }, { signal }),
  staleTime: 0,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false
});

/** The server listed again and written into the cache. */
export async function refreshRedisPage(
  trpc: TrpcClient,
  listing: RedisListingRequest,
  _nextToken: string | undefined,
  signal: AbortSignal
): Promise<SqlCatalogPage<RedisDatabaseItem>> {
  const page = await trpc.providerCatalog.redisListDatabases.query(
    { connectionId: listing.connectionId, refresh: true },
    { signal }
  );
  return {
    items: page.items,
    nextToken: null,
    coverage: page.coverage,
    listedAt: page.listedAt
  };
}
