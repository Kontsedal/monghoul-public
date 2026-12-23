/**
 * The sidebar's catalog reads for every SQL engine: one
 * listing request and its cached pages, read through `providerCatalog.listChildren`. Each engine
 * binds them in its own query module (`postgresqlCatalog.ts`, `clickhouseCatalog.ts`), with its
 * own query ID, so one engine's entries never answer another's.
 *
 * - `fetchCachedSqlListing`: one listing from the sidecar's cache, as many pages as the row asked
 *   for. It never reaches the server.
 * - `refreshSqlPage`: one page listed on the server, which the sidecar writes into the cache
 *   (`refresh: true`).
 */
import type { TrpcClient } from '@renderer/platform/deps';

/** A cached read's page: the most rows the route gives. */
export const CACHED_PAGE_SIZE = 500;
/** A server page. */
export const REFRESH_PAGE_SIZE = 200;

/** One listing: its engine, its parent, its kinds and its filter. */
export interface SqlListingRequest<Parent, Kind extends string> {
  connectionId: string;
  /** The profile's revision: an edit makes every listing another entry. */
  revision: number;
  parent: Parent | null;
  /** The parent's locator key, or `root`: the entry's key, so it names no object. */
  parentKey: string;
  kinds: Kind[] | undefined;
  showSystem: boolean;
}

/** What a listing page holds, for every SQL engine. */
export interface SqlCatalogPage<Item> {
  items: Item[];
  nextToken: string | null;
  coverage: 'never' | 'partial' | 'complete' | 'stale';
  listedAt: number | null;
  listingError?: string;
}

/**
 * What the cache holds for a listing, after `pages` cached pages. `Facts` is what an engine's
 * listing says beside its rows: Redis's database count and where its key counts came from.
 */
export interface SqlListing<Item, Facts = unknown> {
  items: Item[];
  /** More rows in the cache: a Load more reads another page. */
  hasMore: boolean;
  coverage: SqlCatalogPage<Item>['coverage'];
  listedAt: number | null;
  listingError?: string;
  facts?: Facts;
}

const requestOf = <Parent, Kind extends string>(
  providerId: string,
  listing: SqlListingRequest<Parent, Kind>,
  refresh: boolean,
  pageSize: number,
  nextToken: string | undefined
) => ({
  connectionId: listing.connectionId,
  providerId,
  parent: listing.parent,
  pageSize,
  refresh,
  showSystem: listing.showSystem,
  ...(listing.kinds ? { kinds: listing.kinds } : {}),
  ...(nextToken ? { nextToken } : {})
});

/** The cached pages of one listing. */
export async function fetchCachedSqlListing<Item, Parent, Kind extends string>(
  trpc: TrpcClient,
  providerId: string,
  listing: SqlListingRequest<Parent, Kind>,
  pages: number,
  signal: AbortSignal
): Promise<SqlListing<Item>> {
  const items: Item[] = [];
  let token: string | undefined;
  let page: SqlCatalogPage<Item> | undefined;
  for (let read = 0; read < pages; read++) {
    // The route takes the union of every engine's request; the engine's module gives its own.
    page = (await trpc.providerCatalog.listChildren.query(
      requestOf(providerId, listing, false, CACHED_PAGE_SIZE, token) as never,
      { signal }
    )) as unknown as SqlCatalogPage<Item>;
    items.push(...page.items);
    token = page.nextToken ?? undefined;
    if (!token) break;
  }
  const last = page as SqlCatalogPage<Item>;
  return {
    items,
    hasMore: token !== undefined,
    coverage: last.coverage,
    listedAt: last.listedAt,
    ...(last.listingError ? { listingError: last.listingError } : {})
  };
}

/** One page listed on the server and written into the cache. */
export function refreshSqlPage<Item, Parent, Kind extends string>(
  trpc: TrpcClient,
  providerId: string,
  listing: SqlListingRequest<Parent, Kind>,
  nextToken: string | undefined,
  signal: AbortSignal
): Promise<SqlCatalogPage<Item>> {
  return trpc.providerCatalog.listChildren.query(
    requestOf(providerId, listing, true, REFRESH_PAGE_SIZE, nextToken) as never,
    { signal }
  ) as unknown as Promise<SqlCatalogPage<Item>>;
}

/** The key of a listing's cached entry: the profile, its revision, the parent, the kinds. */
export const sqlListingKey = <Parent, Kind extends string>(
  listing: SqlListingRequest<Parent, Kind>,
  pages: number
) => [
  listing.connectionId,
  listing.revision,
  listing.parentKey,
  listing.kinds?.join(',') ?? '',
  listing.showSystem,
  pages
];
