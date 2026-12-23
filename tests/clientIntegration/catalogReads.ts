/**
 * The sidecar's catalog cache read over the wire, and its refreshes, for the integration suites.
 * `connectionTree.get` carries no database tree since then, so a case that waited for a collection
 * to reach "the tree" reads the catalog routes the renderer reads.
 */
import type { MongoResourceDescription } from '@shared/providers/mongodb/mongoCatalog';
import type { createTestTrpcClient } from './testTrpcClient';

type Client = ReturnType<typeof createTestTrpcClient>;

const databaseLocator = (database: string) =>
  ({ providerId: 'mongodb', version: 1, kind: 'database', database }) as const;

/** A connection's databases listed on the server (`listChildren` with `refresh`). */
export function refreshDatabases(trpc: Client, connectionId: string) {
  return trpc.providerCatalog.listChildren.query({
    connectionId,
    parent: null,
    refresh: true,
    pageSize: 500
  });
}

/** A database's collections listed on the server. */
export function refreshCollections(trpc: Client, connectionId: string, dbName: string) {
  return trpc.providerCatalog.listChildren.query({
    connectionId,
    parent: databaseLocator(dbName),
    refresh: true,
    pageSize: 500
  });
}

/** A collection's indexes listed on the server (`describe` with `refresh`). */
export function refreshIndexes(
  trpc: Client,
  connectionId: string,
  dbName: string,
  collectionName: string
) {
  return trpc.providerCatalog.describe.query({
    connectionId,
    locator: {
      providerId: 'mongodb',
      version: 1,
      kind: 'collection',
      database: dbName,
      collection: collectionName
    },
    refresh: true
  });
}

/** The names the cache holds for a connection's databases, or for one database's collections. */
export async function cachedNames(
  trpc: Client,
  connectionId: string,
  dbName: string | null = null
): Promise<string[]> {
  const page = await trpc.providerCatalog.listChildren.query({
    connectionId,
    parent: dbName === null ? null : databaseLocator(dbName),
    refresh: false,
    pageSize: 500
  });
  return page.items.map((item) => item.name);
}

/** One cached collection's description, from its database's descriptions. */
export async function describedCollection(
  trpc: Client,
  connectionId: string,
  dbName: string,
  collectionName: string
): Promise<Extract<MongoResourceDescription, { kind: 'collection' }> | undefined> {
  const page = await trpc.providerCatalog.describeChildren.query({
    connectionId,
    parent: databaseLocator(dbName)
  });
  const found = page.items.find(
    (d) => d.kind === 'collection' && d.locator.collection === collectionName
  );
  return found?.kind === 'collection' ? found : undefined;
}

/** One cached database's description. */
export async function describedDatabase(trpc: Client, connectionId: string, dbName: string) {
  const page = await trpc.providerCatalog.describeChildren.query({ connectionId, parent: null });
  const found = page.items.find((d) => d.kind === 'database' && d.locator.database === dbName);
  return found?.kind === 'database' ? found : undefined;
}
