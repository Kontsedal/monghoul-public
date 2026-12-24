/**
 * The SQLite sidebar's reads: the profile's one listing through
 * `providerCatalog.sqliteListChildren`, in the shape of every SQL engine's listing
 * (`sqlCatalog.ts`), so the shared listing member reads it. SQLite's listing has no pages: the
 * cached read and the server read each give the whole file. The cached read lists the file when
 * the sidecar's cache holds no complete listing of the profile's revision.
 *
 * **Invalidators** (`serverPush.catalog.ts`): a profile edit changes the revision in a
 * listing's key, so the listing starts again.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';
import type {
  SqliteCatalogItem,
  SqliteObjectDescription
} from '@shared/providers/sqlite/sqliteCatalog';
import type { SqliteLocator, SqliteObjectKind } from '@shared/providers/sqlite/sqliteLocator';
import { sqliteLocatorKey } from '@shared/providers/sqlite/sqliteNavigation';
import {
  type SqlCatalogPage,
  type SqlListing,
  type SqlListingRequest,
  sqlListingKey
} from './sqlCatalog';

/** A SQLite profile's listing: the whole file, with no parent. */
export type SqliteListingRequest = SqlListingRequest<never, SqliteObjectKind>;

export const sqliteListingQuery = defineQuery({
  id: 'providerCatalog.sqliteListChildren',
  key: sqlListingKey,
  fetcher: async (
    { signal, deps },
    listing: SqliteListingRequest,
    _pages: number
  ): Promise<SqlListing<SqliteCatalogItem>> => {
    const page = await deps.trpc.providerCatalog.sqliteListChildren.query(
      { connectionId: listing.connectionId, refresh: false },
      { signal }
    );
    return {
      items: page.items,
      hasMore: false,
      coverage: page.coverage,
      listedAt: page.listedAt,
      ...(page.listingError ? { listingError: page.listingError } : {})
    };
  },
  staleTime: 5 * 60 * 1000,
  keepPreviousData: true,
  structuralShare: true
});

/** The file listed again and written into the cache. */
export async function refreshSqlitePage(
  trpc: TrpcClient,
  listing: SqliteListingRequest,
  _nextToken: string | undefined,
  signal: AbortSignal
): Promise<SqlCatalogPage<SqliteCatalogItem>> {
  const page = await trpc.providerCatalog.sqliteListChildren.query(
    { connectionId: listing.connectionId, refresh: true },
    { signal }
  );
  return {
    items: page.items,
    nextToken: null,
    coverage: page.coverage,
    listedAt: page.listedAt,
    ...(page.listingError ? { listingError: page.listingError } : {})
  };
}

/** An object's description for its columns in the tree, kept 60 seconds. */
export const sqliteTreeDescriptionQuery = defineQuery({
  id: 'providerCatalog.sqliteDescribe.tree',
  key: (connectionId: string, revision: number, locator: SqliteLocator) => [
    connectionId,
    revision,
    sqliteLocatorKey(locator)
  ],
  fetcher: (
    { signal, deps },
    connectionId: string,
    _revision: number,
    locator: SqliteLocator
  ): Promise<SqliteObjectDescription> =>
    deps.trpc.providerCatalog.sqliteDescribe.query({ connectionId, locator }, { signal }),
  staleTime: 60_000
});

/** One object's description: it reads the file each time, so Refresh is a refetch. */
export const sqliteDescriptionQuery = defineQuery({
  id: 'providerCatalog.sqliteDescribe',
  key: (connectionId: string, revision: number, locator: SqliteLocator) => [
    connectionId,
    revision,
    sqliteLocatorKey(locator)
  ],
  fetcher: (
    { signal, deps },
    connectionId: string,
    _revision: number,
    locator: SqliteLocator
  ): Promise<SqliteObjectDescription> =>
    deps.trpc.providerCatalog.sqliteDescribe.query({ connectionId, locator }, { signal }),
  staleTime: 0
});

/**
 * The Details window's read of one object: the same read with `log`, so
 * the server writes one catalog row. Completion and the hover cards use the read above, with none.
 */
export const sqliteDetailsQuery = defineQuery({
  id: 'providerCatalog.sqliteDescribe.details',
  key: (connectionId: string, revision: number, locator: SqliteLocator) => [
    connectionId,
    revision,
    sqliteLocatorKey(locator)
  ],
  fetcher: (
    { signal, deps },
    connectionId: string,
    _revision: number,
    locator: SqliteLocator
  ): Promise<SqliteObjectDescription> =>
    deps.trpc.providerCatalog.sqliteDescribe.query(
      { connectionId, locator, log: true },
      { signal }
    ),
  staleTime: 0
});
