/**
 * The ClickHouse sidebar's reads: the SQL listing of every engine
 * (`sqlCatalog.ts`) bound to ClickHouse's request, with its own query ID.
 *
 * **Invalidators** (`serverPush.catalog.ts`): `providerCatalog:invalidate` of a ClickHouse
 * listing re-reads every ClickHouse listing entry, which reads the local cache only, and the pins.
 * A profile edit changes the revision in a listing's key, so the listings start again.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';
import type {
  ClickhouseCatalogItem,
  ClickhouseCatalogPage,
  ClickhouseObjectDescription
} from '@shared/providers/clickhouse/clickhouseCatalog';
import type {
  ClickhouseLocator,
  ClickhouseObjectKind
} from '@shared/providers/clickhouse/clickhouseLocator';
import { clickhouseLocatorKey } from '@shared/providers/clickhouse/clickhouseNavigation';
import {
  fetchCachedSqlListing,
  refreshSqlPage,
  type SqlListing,
  type SqlListingRequest,
  sqlListingKey
} from './sqlCatalog';

/** One ClickHouse listing: the databases (no parent), or a database's objects of some kinds. */
export type ClickhouseListingRequest = SqlListingRequest<
  Extract<ClickhouseLocator, { kind: 'database' }>,
  ClickhouseObjectKind
>;

export type ClickhouseListing = SqlListing<ClickhouseCatalogItem>;

export const clickhouseListingQuery = defineQuery({
  id: 'providerCatalog.listChildren.clickhouse',
  key: sqlListingKey,
  fetcher: ({ signal, deps }, listing: ClickhouseListingRequest, pages: number) =>
    fetchCachedSqlListing<ClickhouseCatalogItem, ClickhouseListingRequest['parent'], string>(
      deps.trpc,
      'clickhouse',
      listing,
      pages,
      signal
    ),
  staleTime: 5 * 60 * 1000,
  keepPreviousData: true,
  structuralShare: true
});

/** One page listed on the server and written into the cache. */
export function refreshClickhousePage(
  trpc: TrpcClient,
  listing: ClickhouseListingRequest,
  nextToken: string | undefined,
  signal: AbortSignal
): Promise<ClickhouseCatalogPage> {
  return refreshSqlPage(
    trpc,
    'clickhouse',
    listing,
    nextToken,
    signal
  ) as Promise<ClickhouseCatalogPage>;
}

/** A ClickHouse object's locator: what a description takes. */
export type ClickhouseObjectLocator = Extract<ClickhouseLocator, { kind: ClickhouseObjectKind }>;

/** An object's description for its columns in the tree, kept 60 seconds. */
export const clickhouseTreeDescriptionQuery = defineQuery({
  id: 'providerCatalog.describe.tree.clickhouse',
  key: (connectionId: string, revision: number, locator: ClickhouseObjectLocator) => [
    connectionId,
    revision,
    clickhouseLocatorKey(locator)
  ],
  fetcher: async (
    { signal, deps },
    connectionId: string,
    _revision: number,
    locator: ClickhouseObjectLocator
  ): Promise<ClickhouseObjectDescription> =>
    (await deps.trpc.providerCatalog.describe.query(
      { connectionId, providerId: 'clickhouse', locator },
      { signal }
    )) as ClickhouseObjectDescription,
  staleTime: 60_000
});

/**
 * One object's description: `providerCatalog.describe`, which reads the server
 * each time, so Refresh is a refetch. Keyed by the profile, the revision the caller read and the
 * locator key, as PostgreSQL's (`postgresqlDescriptionQuery`).
 */
export const clickhouseDescriptionQuery = defineQuery({
  id: 'providerCatalog.describe.clickhouse',
  key: (connectionId: string, revision: number, locator: ClickhouseObjectLocator) => [
    connectionId,
    revision,
    clickhouseLocatorKey(locator)
  ],
  fetcher: async (
    { signal, deps },
    connectionId: string,
    _revision: number,
    locator: ClickhouseObjectLocator
  ): Promise<ClickhouseObjectDescription> =>
    (await deps.trpc.providerCatalog.describe.query(
      { connectionId, providerId: 'clickhouse', locator },
      { signal }
    )) as ClickhouseObjectDescription,
  staleTime: 0
});

/**
 * The Details window's read of one object: the same read with `log`, so
 * the server writes one catalog row. Completion and the hover cards use the read above, with none.
 */
export const clickhouseDetailsQuery = defineQuery({
  id: 'providerCatalog.describe.details.clickhouse',
  key: (connectionId: string, revision: number, locator: ClickhouseObjectLocator) => [
    connectionId,
    revision,
    clickhouseLocatorKey(locator)
  ],
  fetcher: async (
    { signal, deps },
    connectionId: string,
    _revision: number,
    locator: ClickhouseObjectLocator
  ): Promise<ClickhouseObjectDescription> =>
    (await deps.trpc.providerCatalog.describe.query(
      { connectionId, providerId: 'clickhouse', locator, log: true },
      { signal }
    )) as ClickhouseObjectDescription,
  staleTime: 0
});
