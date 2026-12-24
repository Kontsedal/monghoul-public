import type { MongoClient } from 'mongodb';
import { withAbort } from '../../../platform/abort';
import { logger } from '../../../platform/logger';
import { collectionValidation, indexUsage } from '../client/driverResponse';
import type { CollectionInfo, IndexInfo } from './mongoCatalogRepository';

/**
 * The three catalog listings, read from a connected client. They write nothing:
 * ProviderCatalogService commits what they return.
 *
 * Every read answers to `signal`, and an abort must propagate rather than degrade. The optional
 * reads (the server version, `$indexStats`, `collStats`) fall back to nothing when the server
 * cannot answer them, which is right for a failure and wrong for a cancel: the commit would land
 * with the cached values overwritten by undefined for a refresh the user cancelled. A read the
 * driver takes no signal for (`listDatabases`, `listIndexes`) has its awaiter detached instead.
 */

const byName = (a: string, b: string) => a.toLowerCase().localeCompare(b.toLowerCase());

/** The database names, sorted, and the server version when the server reports one. */
export async function readDatabases(
  client: MongoClient,
  signal: AbortSignal
): Promise<{ names: string[]; serverVersion: string | undefined }> {
  const adminDb = client.db().admin();
  const listing = adminDb.listDatabases();
  const [databasesList, buildInfo] = await Promise.all([
    withAbort(listing, signal),
    adminDb.command({ buildInfo: 1 }, { signal }).catch((err) => {
      if (signal.aborted) throw err;
      return null;
    })
  ]);
  return {
    names: databasesList.databases.map((db) => db.name).sort(byName),
    serverVersion: buildInfo?.['version']
  };
}

/** A database's collections, as the tree's rows (`collectionInfosFrom`). */
export async function readCollections(
  client: MongoClient,
  dbName: string,
  signal: AbortSignal
): Promise<CollectionInfo[]> {
  const collectionsList = await client
    .db(dbName)
    .listCollections({}, { nameOnly: false, signal })
    .toArray();
  return collectionInfosFrom(collectionsList);
}

/** A collection's indexes, each with its size and usage when the server reports them. */
export async function readIndexes(
  client: MongoClient,
  dbName: string,
  collectionName: string,
  signal: AbortSignal
): Promise<IndexInfo[]> {
  const db = client.db(dbName);
  const collection = db.collection(collectionName);
  const listing = collection.listIndexes().toArray();
  const [indexes, indexStats, collStats] = await Promise.all([
    withAbort(listing, signal),
    collection
      .aggregate([{ $indexStats: {} }], { signal })
      .toArray()
      .catch((err) => {
        if (signal.aborted) throw err;
        logger.warn({ error: err, collection: collectionName }, 'Failed to get $indexStats');
        return [];
      }),
    db.command({ collStats: collectionName }, { signal }).catch((err) => {
      if (signal.aborted) throw err;
      logger.warn({ error: err, collection: collectionName }, 'Failed to get collStats');
      return null;
    })
  ]);

  const statsMap = new Map<string, { ops: number; since: string }>();
  for (const stat of indexStats) {
    const usage = indexUsage(stat);
    if (usage) statsMap.set(usage.name, { ops: usage.ops, since: usage.since });
  }
  const sizeMap = new Map<string, number>();
  if (collStats?.['indexSizes']) {
    for (const [name, size] of Object.entries(collStats['indexSizes'])) {
      sizeMap.set(name, size as number);
    }
  }
  return indexes.map((idx) => {
    const name = idx.name || Object.keys(idx.key).join('_');
    const stats = statsMap.get(name);
    return {
      ...(idx as IndexInfo),
      size: sizeMap.get(name),
      accessOps: stats?.ops,
      accessSince: stats?.since
    };
  });
}

/**
 * The connection tree's rows for a `listCollections` answer, sorted by name. Shared with the
 * Database Map scan, which lists the collections for its own use.
 */
export function collectionInfosFrom(collectionsList: readonly { name: string; type?: unknown }[]) {
  return collectionsList
    .map((col) => {
      // `collectionValidation` rather than a cast: the two enums are narrowed against their
      // real value sets, so what is logged here is what the rest of the app will act on.
      const validation = collectionValidation(col);
      const hasValidator =
        validation.validator !== null && Object.keys(validation.validator).length > 0;
      if (hasValidator) {
        logger.info(
          {
            collection: col.name,
            validationLevel: validation.validationLevel,
            validationAction: validation.validationAction
          },
          'Collection has validator'
        );
      }
      return {
        name: col.name,
        // `listCollections` reports a view and a time-series collection by type, also with
        // `nameOnly`; anything else is cached as a collection.
        type: col.type === 'view' || col.type === 'timeseries' ? col.type : 'collection',
        hasValidator,
        // A collection WITH a validator and no level declared is 'strict', which is the
        // server's own default and not `collectionValidation`'s 'off'.
        validationLevel: hasValidator
          ? validation.validationLevel === 'off'
            ? 'strict'
            : validation.validationLevel
          : undefined,
        validationAction: hasValidator ? validation.validationAction : undefined
      };
    })
    .sort((a, b) => byName(a.name, b.name));
}
