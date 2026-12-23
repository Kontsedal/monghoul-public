/**
 * The PostgreSQL sidebar's reads.
 *
 * - `postgresqlListingQuery`: one listing from the sidecar's cache, as many pages as the row has
 *   asked for. Its key holds the profile, its revision, the parent, the kinds, `showSystem` and
 *   the page count, so an edit, a filter change or a Load more is another entry, and a late
 *   answer never fills another listing. It never reaches the server.
 * - `refreshPostgresqlPage`: one page listed on the server, which the sidecar writes into the
 *   cache (`refresh: true`).
 * - `providerStateQuery`: a connection's `Show system schemas` and saved expansion.
 * - `sqlPinsQuery`: the pins of every engine but MongoDB, with their state.
 *
 * **Invalidators** (`serverPush.catalog.ts`): `providerCatalog:invalidate` of a PostgreSQL
 * listing re-reads every listing entry, which reads the local cache only, and the pins, whose
 * state reads the same cache; `providerPins:changed` and `providerProfiles:invalidate` re-read
 * the pins. A profile edit changes the revision in a listing's key, so the listings start again.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';
import type { ClickhousePin } from '@shared/providers/clickhouse/clickhouseCatalog';
import type {
  PostgresqlCatalogItem,
  PostgresqlCatalogPage,
  PostgresqlCatalogRequest
} from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlResourceDescription } from '@shared/providers/postgresql/postgresqlDescription';
import type {
  PostgresqlLocator,
  PostgresqlSchemaObjectLocator
} from '@shared/providers/postgresql/postgresqlLocator';
import { postgresqlLocatorKey } from '@shared/providers/postgresql/postgresqlNavigation';
import type { PostgresqlPin } from '@shared/providers/postgresql/postgresqlPin';
import type { ProviderUiState } from '@shared/providers/providerUiState';
import type { RedisPin } from '@shared/providers/redis/redisCatalog';
import type { SqlitePin } from '@shared/providers/sqlite/sqliteCatalog';
import {
  CACHED_PAGE_SIZE,
  fetchCachedSqlListing,
  REFRESH_PAGE_SIZE,
  refreshSqlPage,
  type SqlListing,
  type SqlListingRequest,
  sqlListingKey
} from './sqlCatalog';

export { CACHED_PAGE_SIZE, REFRESH_PAGE_SIZE };

/** One listing: its parent, its kinds and its filter. */
export type PostgresqlListingRequest = SqlListingRequest<
  NonNullable<PostgresqlCatalogRequest['parent']>,
  NonNullable<PostgresqlCatalogRequest['kinds']>[number]
>;

/** What the cache holds for a listing, after `pages` cached pages. */
export type PostgresqlListing = SqlListing<PostgresqlCatalogItem>;

export const postgresqlListingQuery = defineQuery({
  id: 'providerCatalog.listChildren.postgresql',
  key: sqlListingKey,
  fetcher: ({ signal, deps }, listing: PostgresqlListingRequest, pages: number) =>
    fetchCachedSqlListing<PostgresqlCatalogItem, PostgresqlListingRequest['parent'], string>(
      deps.trpc,
      'postgresql',
      listing,
      pages,
      signal
    ),
  staleTime: 5 * 60 * 1000,
  keepPreviousData: true,
  structuralShare: true
});

/** One page listed on the server and written into the cache. */
export function refreshPostgresqlPage(
  trpc: TrpcClient,
  listing: PostgresqlListingRequest,
  nextToken: string | undefined,
  signal: AbortSignal
): Promise<PostgresqlCatalogPage> {
  return refreshSqlPage(
    trpc,
    'postgresql',
    listing,
    nextToken,
    signal
  ) as Promise<PostgresqlCatalogPage>;
}

export const providerStateQuery = defineQuery({
  id: 'uiState.getProviderState',
  key: (connectionId: string) => [connectionId],
  fetcher: ({ signal, deps }, connectionId: string): Promise<ProviderUiState> =>
    deps.trpc.uiState.getProviderState.query({ connectionId }, { signal }),
  staleTime: Number.POSITIVE_INFINITY
});

/** A pin of a non-MongoDB engine with its state. */
export type SqlPin = PostgresqlPin | ClickhousePin | SqlitePin | RedisPin;

/**
 * The SQL pins with their state, every engine's: the Pinned section's resource rows and
 * the delete modal's count read them. MongoDB's pins are `pinnedCollectionsQuery`'s.
 */
export const sqlPinsQuery = defineQuery({
  id: 'providerCatalog.listPins.sql',
  key: () => [],
  fetcher: async ({ signal, deps }): Promise<SqlPin[]> =>
    (await deps.trpc.providerCatalog.listPins.query(undefined, { signal })).filter(
      (pin): pin is SqlPin =>
        'providerId' in pin &&
        (pin.providerId === 'postgresql' ||
          pin.providerId === 'clickhouse' ||
          pin.providerId === 'sqlite' ||
          pin.providerId === 'redis')
    ),
  staleTime: 5 * 60 * 1000
});

/**
 * One object's description: `providerCatalog.describe`, which reads the
 * server each time, so Refresh is a refetch. Keyed by the profile, the revision the
 * caller read and the locator key, so an answer read before a profile edit never shows after it.
 * The route takes no revision.
 */
/** A schema object's locator: what a description takes. */
export type PostgresqlObjectLocator = PostgresqlSchemaObjectLocator;

/**
 * A relation's description for its columns and indexes in the tree. Its own
 * query with a 60-second life, so a row that closes and opens again does not ask the server each
 * time; the details window keeps its own read, which is always fresh.
 */
export const postgresqlTreeDescriptionQuery = defineQuery({
  id: 'providerCatalog.describe.tree.postgresql',
  key: (connectionId: string, revision: number, locator: PostgresqlObjectLocator) => [
    connectionId,
    revision,
    postgresqlLocatorKey(locator)
  ],
  fetcher: async (
    { signal, deps },
    connectionId: string,
    _revision: number,
    locator: PostgresqlObjectLocator
  ): Promise<PostgresqlResourceDescription> =>
    (await deps.trpc.providerCatalog.describe.query(
      { connectionId, providerId: 'postgresql', locator },
      { signal }
    )) as PostgresqlResourceDescription,
  staleTime: 60_000
});

/** A relation's CREATE text from the catalog, for the details window. */
export const postgresqlDdlQuery = defineQuery({
  id: 'providerCatalog.ddl.postgresql',
  key: (connectionId: string, revision: number, locator: PostgresqlObjectLocator) => [
    connectionId,
    revision,
    postgresqlLocatorKey(locator)
  ],
  fetcher: async (
    { signal, deps },
    connectionId: string,
    _revision: number,
    locator: PostgresqlObjectLocator
  ): Promise<{ text: string; truncated: boolean }> =>
    deps.trpc.providerCatalog.ddl.query(
      { connectionId, providerId: 'postgresql', locator },
      { signal }
    ),
  staleTime: 0
});

export const postgresqlDescriptionQuery = defineQuery({
  id: 'providerCatalog.describe.postgresql',
  key: (connectionId: string, revision: number, locator: PostgresqlObjectLocator) => [
    connectionId,
    revision,
    postgresqlLocatorKey(locator)
  ],
  fetcher: async (
    { signal, deps },
    connectionId: string,
    _revision: number,
    locator: PostgresqlObjectLocator
  ): Promise<PostgresqlResourceDescription> =>
    (await deps.trpc.providerCatalog.describe.query(
      { connectionId, providerId: 'postgresql', locator },
      { signal }
    )) as PostgresqlResourceDescription,
  staleTime: 0
});

/**
 * The Details window's read of one object: the same read with `log`, so
 * the server writes one catalog row. Completion and the hover cards use the read above, with none.
 */
export const postgresqlDetailsQuery = defineQuery({
  id: 'providerCatalog.describe.details.postgresql',
  key: (connectionId: string, revision: number, locator: PostgresqlObjectLocator) => [
    connectionId,
    revision,
    postgresqlLocatorKey(locator)
  ],
  fetcher: async (
    { signal, deps },
    connectionId: string,
    _revision: number,
    locator: PostgresqlObjectLocator
  ): Promise<PostgresqlResourceDescription> =>
    (await deps.trpc.providerCatalog.describe.query(
      { connectionId, providerId: 'postgresql', locator, log: true },
      { signal }
    )) as PostgresqlResourceDescription,
  staleTime: 0
});

/**
 * A hover card's numbers: `providerCatalog.postgresqlStats`, one catalog
 * read, kept a minute so a pointer that moves back and forth reads once.
 */
export const postgresqlStatsQuery = defineQuery({
  id: 'providerCatalog.postgresqlStats',
  key: (connectionId: string, locator: PostgresqlLocator) => [
    connectionId,
    postgresqlLocatorKey(locator)
  ],
  fetcher: ({ signal, deps }, connectionId: string, locator: PostgresqlLocator) =>
    deps.trpc.providerCatalog.postgresqlStats.query({ connectionId, locator }, { signal }),
  staleTime: 60 * 1000
});

/**
 * A SQL profile's safe view for its hover card: host, database, TLS, SSH, limits.
 * Read on hover and kept 30 s; the view holds no secret.
 */
export const sqlProfileViewQuery = defineQuery({
  id: 'providerProfiles.get.sql',
  key: (connectionId: string) => [connectionId],
  fetcher: ({ signal, deps }, connectionId: string) =>
    deps.trpc.providerProfiles.get.query({ connectionId }, { signal }),
  staleTime: 30 * 1000
});

/**
 * The app code of a route error (`CATALOG_ACCESS_DENIED`, ...), or its tRPC code. A profile that
 * saves no password answers UNAUTHORIZED with the message `PASSWORD_REQUIRED` (the sidecar's one
 * signal for it, `trpc.ts`), which this answers as `PASSWORD_REQUIRED`.
 */
export function catalogErrorCode(error: unknown): string | undefined {
  if (error instanceof Error && error.message.includes('PASSWORD_REQUIRED')) {
    return 'PASSWORD_REQUIRED';
  }
  const data = (error as { data?: { appCode?: string; code?: string } } | null)?.data;
  return data?.appCode ?? data?.code;
}
