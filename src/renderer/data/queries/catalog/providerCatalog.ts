/**
 * The MongoDB `providerCatalog` reads.
 *
 * - `catalogListQuery`: one listing, a connection's databases (`database` null) or one
 *   database's collections. The page carries the listing's state and `listedAt`, so the
 *   sidebar can tell a list never listed from an empty one, also after a restart, and knows how
 *   old it is. The pickers in the modals and the query toolbar read it for a list's names.
 * - `catalogDescriptionsQuery`: one listing's details (stats, collection counts, indexes,
 *   validation, schema size).
 * - `cachedResourcesQuery`: every cached row of every list, open or not.
 *
 * None of them reaches the server: they read the sidecar's cache. A refresh is `listChildren`
 * or `describe` with `refresh` (`fetchListing`, `refreshIndexListing`).
 *
 * **Invalidators.** The `providerCatalog:invalidate` push of the listing, and every entry on
 * `connectionTree:invalidate` and `providerProfiles:invalidate` (`serverPush.catalog.ts`).
 *
 * `staleTime` is the sidebar's five minutes (`STALE_AFTER_MS`), restated here.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';
import type {
  MongoCachedResource,
  MongoCatalogPage,
  MongoDescriptionsPage,
  MongoLocator,
  MongoResourceDescription
} from '@shared/providers/mongodb/mongoCatalog';
import { OPERATION_CANCELLED } from '@shared/providers/providerErrors';

/** The largest page the route takes. A MongoDB page is the whole listing anyway. */
const PAGE_SIZE = 500;

const databaseLocator = (database: string): Extract<MongoLocator, { kind: 'database' }> => ({
  providerId: 'mongodb',
  version: 1,
  kind: 'database',
  database
});

/** One listing from the cache, or, with `refresh`, listed on the server first. */
export function fetchListing(
  trpc: TrpcClient,
  connectionId: string,
  database: string | null,
  options: { refresh?: boolean; signal?: AbortSignal } = {}
): Promise<MongoCatalogPage> {
  return trpc.providerCatalog.listChildren.query(
    {
      connectionId,
      parent: database === null ? null : databaseLocator(database),
      refresh: options.refresh === true,
      pageSize: PAGE_SIZE
    },
    { signal: options.signal }
  ) as Promise<MongoCatalogPage>;
}

export const catalogListQuery = defineQuery({
  id: 'providerCatalog.listChildren',
  key: (connectionId: string, database: string | null) => [connectionId, database],
  fetcher: ({ signal, deps }, connectionId: string, database: string | null) =>
    fetchListing(deps.trpc, connectionId, database, { signal }),
  staleTime: 5 * 60 * 1000,
  structuralShare: true
});

/** The descriptions of one listing's cached children, from the cache. */
export function fetchDescriptions(
  trpc: TrpcClient,
  connectionId: string,
  database: string | null,
  options: { signal?: AbortSignal } = {}
): Promise<MongoDescriptionsPage> {
  return trpc.providerCatalog.describeChildren.query(
    { connectionId, parent: database === null ? null : databaseLocator(database) },
    { signal: options.signal }
  ) as Promise<MongoDescriptionsPage>;
}

/** One cached collection's description, from the cache (`describe` with no refresh). */
export function describeCollection(
  trpc: TrpcClient,
  connectionId: string,
  database: string,
  collection: string
): Promise<MongoResourceDescription> {
  return trpc.providerCatalog.describe.query({
    connectionId,
    locator: { providerId: 'mongodb', version: 1, kind: 'collection', database, collection }
  }) as Promise<MongoResourceDescription>;
}

/**
 * A collection's indexes listed on the server, then its description (`describe` with `refresh`).
 * The sidebar's indexes row calls it behind its own request generation.
 */
export function refreshIndexListing(
  trpc: TrpcClient,
  connectionId: string,
  database: string,
  collection: string
): Promise<MongoResourceDescription> {
  return trpc.providerCatalog.describe.query({
    connectionId,
    locator: { providerId: 'mongodb', version: 1, kind: 'collection', database, collection },
    refresh: true
  }) as Promise<MongoResourceDescription>;
}

/**
 * One listing's details: each database's stats and collection count, or each collection's
 * stats, indexes, validation and schema size. The sidebar reads it for each open
 * list and for a hovered connection; the palette, the schema modal and the query tab's
 * stale-schema strip read it for one database.
 *
 * **Invalidators** (`serverPush.catalog.ts`): the `providerCatalog:invalidate` of its own
 * listing, of an indexes listing under it, and, for the databases entry, of a collections
 * listing (the count); every entry on `connectionTree:invalidate` and
 * `providerProfiles:invalidate`.
 */
export const catalogDescriptionsQuery = defineQuery({
  id: 'providerCatalog.describeChildren',
  key: (connectionId: string, database: string | null) => [connectionId, database],
  fetcher: ({ signal, deps }, connectionId: string, database: string | null) =>
    fetchDescriptions(deps.trpc, connectionId, database, { signal }),
  staleTime: 5 * 60 * 1000,
  structuralShare: true
});

/** Every cached database and collection of every MongoDB profile, every page read. */
async function fetchCachedResources(
  trpc: TrpcClient,
  signal: AbortSignal | undefined
): Promise<MongoCachedResource[]> {
  const all: MongoCachedResource[] = [];
  let cursor: string | undefined;
  do {
    const page = await trpc.providerCatalog.listCachedResources.query(
      cursor === undefined ? { pageSize: PAGE_SIZE } : { pageSize: PAGE_SIZE, cursor },
      { signal }
    );
    all.push(...(page.items as MongoCachedResource[]));
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return all;
}

/**
 * The rows of every list, open or not, as the cache holds them (`listCachedResources`): names,
 * collection types and listing states, in the sidebar's order. The palette's
 * items, the sidebar's search, the MCP modal's database rows and the connection modal's name
 * suggestions read it. Local only: it never reaches a server.
 *
 * **Invalidators**: every `providerCatalog:invalidate` of a databases or collections listing,
 * and `connectionTree:invalidate` and `providerProfiles:invalidate`.
 */
export const cachedResourcesQuery = defineQuery({
  id: 'providerCatalog.listCachedResources',
  key: () => [],
  fetcher: ({ signal, deps }) => fetchCachedResources(deps.trpc, signal),
  staleTime: 5 * 60 * 1000,
  structuralShare: true
});

/** One connection's cached rows, grouped: its databases in order, and each one's collections. */
export interface CachedConnectionRows {
  databases: string[];
  collections: Map<string, { name: string; collectionType: string }[]>;
}

/**
 * The cached rows grouped by connection, in one pass, so a reader that walks
 * every connection and database does not scan every row for each of them.
 */
export function groupCachedResources(
  resources: readonly MongoCachedResource[]
): Map<string, CachedConnectionRows> {
  const byConnection = new Map<string, CachedConnectionRows>();
  for (const r of resources) {
    let rows = byConnection.get(r.connectionId);
    if (!rows) {
      rows = { databases: [], collections: new Map() };
      byConnection.set(r.connectionId, rows);
    }
    if (r.item.kind === 'database') {
      rows.databases.push(r.item.name);
      continue;
    }
    const database = r.item.locator.database;
    const list = rows.collections.get(database);
    const row = { name: r.item.name, collectionType: r.item.metadata.collectionType };
    if (list) list.push(row);
    else rows.collections.set(database, [row]);
  }
  return byConnection;
}

/** The names of one connection's cached databases, in the sidebar's order. */
export function cachedDatabaseNames(
  resources: readonly MongoCachedResource[],
  connectionId: string
): string[] {
  return resources
    .filter((r) => r.connectionId === connectionId && r.item.kind === 'database')
    .map((r) => r.item.name);
}

/** One connection's cached collections, each with its database, in the sidebar's order. */
export function cachedCollections(
  resources: readonly MongoCachedResource[],
  connectionId: string
): { database: string; name: string }[] {
  const out: { database: string; name: string }[] = [];
  for (const r of resources) {
    if (r.connectionId === connectionId && r.item.kind === 'collection') {
      out.push({ database: r.item.locator.database, name: r.item.name });
    }
  }
  return out;
}

/**
 * Whether a refresh failed because it was stopped: a disconnect, a delete, an edit of the
 * client, a Cancel or an MCP stop. The sidecar puts the code in the error's data. Such a
 * refresh wrote nothing, so the sidebar shows no error and the list keeps its rows.
 */
export function isRefreshCancelled(error: unknown): boolean {
  const data = (error as { data?: { appCode?: string } } | null)?.data;
  return data?.appCode === OPERATION_CANCELLED;
}
