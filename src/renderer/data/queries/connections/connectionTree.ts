/**
 * The `connectionTree` reads. `getConnectionStatuses` polls every 30s, the only way to notice a
 * vanished pool without a push, with a 10s `staleTime` so a re-shown sidebar re-reads soon. The
 * poll stops with the last subscriber.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';

/** `connectionId → 'online' | 'offline'`, as the procedure returns it. */
export type ConnectionStatusMap = Awaited<
  ReturnType<TrpcClient['connectionTree']['getConnectionStatuses']['query']>
>;

export const connectionStatusesQuery = defineQuery({
  id: 'connectionTree.getConnectionStatuses',
  key: () => [],
  fetcher: ({ signal, deps }) =>
    deps.trpc.connectionTree.getConnectionStatuses.query(undefined, { signal }),
  refetchInterval: 30_000,
  staleTime: 10_000
});

/** The replica-set status for a connection, or `null`, as the procedure returns it. */
export type ReplicaSetStatus = Awaited<
  ReturnType<TrpcClient['connectionTree']['getReplicaSetStatus']['query']>
>;

/**
 * Nothing invalidates it: topology is server-side. The 5-minute `staleTime` is restated, not
 * inherited.
 */
export const replicaSetStatusQuery = defineQuery({
  id: 'connectionTree.getReplicaSetStatus',
  key: (connectionId: string) => [connectionId],
  fetcher: ({ signal, deps }, connectionId: string) =>
    deps.trpc.connectionTree.getReplicaSetStatus.query({ connectionId }, { signal }),
  staleTime: 5 * 60 * 1000
});

/** A collection's validation rules, as the procedure returns them. */
export type CollectionValidation = Awaited<
  ReturnType<TrpcClient['connectionTree']['getCollectionValidation']['query']>
>;

/**
 * Read only by `ValidationRulesModal`, which invalidates it after its writes. The sidebar's
 * Remove Validation does not: the modal blocks, so they never coexist.
 */
export const collectionValidationQuery = defineQuery({
  id: 'connectionTree.getCollectionValidation',
  key: (connectionId: string, dbName: string, collectionName: string) => [
    connectionId,
    dbName,
    collectionName
  ],
  fetcher: ({ signal, deps }, connectionId: string, dbName: string, collectionName: string) =>
    deps.trpc.connectionTree.getCollectionValidation.query(
      { connectionId, dbName, collectionName },
      { signal }
    ),
  staleTime: 5 * 60 * 1000
});

/** The sampled schemas for every collection in a database, as the procedure returns them. */
export type DbSchemas = Awaited<ReturnType<TrpcClient['connectionTree']['getDbSchemas']['query']>>;

/**
 * The analysed schemas; their writers invalidate this key. `structuralShare: true` matters: the
 * auto-schema guard and `seedFields` key off the array's identity.
 */
export const dbSchemasQuery = defineQuery({
  id: 'connectionTree.getDbSchemas',
  key: (connectionId: string, dbName: string) => [connectionId, dbName],
  fetcher: ({ signal, deps }, connectionId: string, dbName: string) =>
    deps.trpc.connectionTree.getDbSchemas.query({ connectionId, dbName }, { signal }),
  staleTime: 10_000,
  structuralShare: true
});

/** The Schema modal's curation, which only that modal writes. */
export const schemaCurationQuery = defineQuery({
  id: 'connectionTree.getSchemaCuration',
  key: (connectionId: string, dbName: string, collectionName: string) => [
    connectionId,
    dbName,
    collectionName
  ],
  fetcher: ({ signal, deps }, connectionId: string, dbName: string, collectionName: string) =>
    deps.trpc.connectionTree.getSchemaCuration.query(
      { connectionId, dbName, collectionName },
      { signal }
    ),
  staleTime: 5 * 60 * 1000
});

/** One collection's indexes, as the procedure returns them. */
export type CollectionIndexes = Awaited<
  ReturnType<TrpcClient['connectionTree']['getIndexes']['query']>
>;

/**
 * One collection's index list, keyed by the full triple so another connection's answer is never
 * reused. The `providerCatalog:invalidate` push is its only invalidator, index writes included.
 */
export const indexesQuery = defineQuery({
  id: 'connectionTree.getIndexes',
  key: (connectionId: string, dbName: string, collectionName: string) => [
    connectionId,
    dbName,
    collectionName
  ],
  fetcher: ({ signal, deps }, connectionId: string, dbName: string, collectionName: string) =>
    deps.trpc.connectionTree.getIndexes.query({ connectionId, dbName, collectionName }, { signal }),
  staleTime: 30_000
});

/** Every pin the procedure returns (takes no input): MongoDB's and PostgreSQL's. */
type AnyPin = Awaited<ReturnType<TrpcClient['providerCatalog']['listPins']['query']>>[number];

/** The pinned collections: the MongoDB pins. */
export type PinnedCollections = Extract<AnyPin, { dbName: string }>[];

/**
 * Pinned collections. The pin writes and the MCP pin events invalidate it; olas has no `getData`,
 * so a removal refetches instead of filtering.
 */
export const pinnedCollectionsQuery = defineQuery({
  id: 'providerCatalog.listPins',
  key: () => [],
  fetcher: async ({ signal, deps }): Promise<PinnedCollections> =>
    (await deps.trpc.providerCatalog.listPins.query(undefined, { signal })).filter(
      (pin): pin is PinnedCollections[number] => 'dbName' in pin
    ),
  staleTime: 5 * 60 * 1000
});
