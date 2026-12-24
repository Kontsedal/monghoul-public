/**
 * The catalog refreshes through the routes the renderer calls. The v1 routes
 * `connectionTree.syncDatabases`, `syncCollections` and `syncIndexes` are gone: a list refreshes
 * through `providerCatalog.listChildren` with `refresh`, and a collection's indexes through
 * `providerCatalog.describe` with `refresh`.
 */
import type { TestApp } from '../testApp';

type Caller = TestApp['caller'];

export function refreshDatabases(caller: Caller, { connectionId }: { connectionId: string }) {
  return caller.providerCatalog.listChildren({
    connectionId,
    parent: null,
    refresh: true,
    pageSize: 500
  });
}

export function refreshCollections(
  caller: Caller,
  { connectionId, dbName }: { connectionId: string; dbName: string }
) {
  return caller.providerCatalog.listChildren({
    connectionId,
    parent: { providerId: 'mongodb', version: 1, kind: 'database', database: dbName },
    refresh: true,
    pageSize: 500
  });
}

export function refreshIndexes(
  caller: Caller,
  {
    connectionId,
    dbName,
    collectionName
  }: { connectionId: string; dbName: string; collectionName: string }
) {
  return caller.providerCatalog.describe({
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
