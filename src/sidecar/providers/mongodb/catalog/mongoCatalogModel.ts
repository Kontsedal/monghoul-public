import type { CollectionSchema, CollectionSizeStats, DbSizeStats } from '@shared/connectionTypes';
import type { CatalogListing } from '@shared/providers/mongodb/mongoCatalog';
import { broadcastEvent } from '../../../platform/eventBus';
import type { DrizzleTransaction } from '../../../platform/storage/database';
import { type SchemaRef, SchemaStore } from '../schema/schemaStore';
import type { CachedIndex } from './catalogDescriptionReads';
import type {
  CatalogListingKind,
  CollectionInfo,
  IndexInfo,
  MongoCatalogRepository
} from './mongoCatalogRepository';

/** Which list a listing holds. Re-exported, so a service imports the model, never its repository. */
export type { CatalogListingKind } from './mongoCatalogRepository';

/**
 * The one writer of the MongoDB catalog cache. It holds the cache repository and the SchemaStore:
 * the stored schema lives in the collection row, so the two share one owner.
 *
 * Each listing write commits the rows and the listing row together. The refresh
 * generations, the operations and the events are ProviderCatalogService's.
 */
export class MongoCatalogModel {
  /**
   * The schema store the schema service, the Database Map and the written-collection marks
   * share, so its per-collection lock is process-wide (`schemaStore.ts`).
   */
  readonly schemaStore: SchemaStore;
  private readonly repository: MongoCatalogRepository;
  private readonly now: () => number;

  constructor(repository: MongoCatalogRepository, now: () => number = Date.now) {
    this.repository = repository;
    this.now = now;
    this.schemaStore = new SchemaStore(repository);
  }

  getListing(
    connectionId: string,
    listing: CatalogListingKind,
    database?: string,
    collection?: string
  ): CatalogListing {
    return this.repository.getListing(connectionId, listing, database, collection);
  }

  /**
   * The cached databases. Every read leaves out the rows of an `unverified` listing: they describe
   * the server the profile pointed at before an edit of its server identity.
   */
  async getDatabases(connectionId: string) {
    if (this.isUnverified(connectionId, 'databases')) return [];
    return this.repository.getDatabases(connectionId);
  }

  /** Return type inferred from the repository on purpose: see its `getCollections`. */
  async getCollections(connectionId: string, dbName: string) {
    if (this.isUnverified(connectionId, 'collections', dbName)) return [];
    return this.repository.getCollections(connectionId, dbName);
  }

  async getIndexes(connectionId: string, dbName: string, collectionName: string) {
    if (this.isUnverified(connectionId, 'indexes', dbName, collectionName)) return [];
    return this.repository.getIndexes(connectionId, dbName, collectionName);
  }

  /**
   * Each cached database and how many collections the cache holds for it. A
   * database whose collections listing is unverified counts none, as `getCollections` reads it.
   */
  collectionCounts(connectionId: string): Map<string, number> {
    const reads = this.repository.descriptionReads;
    const counts = reads.collectionCounts(connectionId);
    for (const [dbName, listing] of reads.listingsUnder(connectionId, 'collections')) {
      if (listing.state === 'unverified' && counts.has(dbName)) counts.set(dbName, 0);
    }
    return counts;
  }

  /**
   * The indexes and the indexes listing of each cached collection of one database, one read each.
   * An unverified indexes listing holds no rows, as `getIndexes` reads it.
   */
  indexDetails(
    connectionId: string,
    dbName: string
  ): { indexes: Map<string, CachedIndex[]>; listings: Map<string, CatalogListing> } {
    const reads = this.repository.descriptionReads;
    const listings = reads.listingsUnder(connectionId, 'indexes', dbName);
    const indexes = reads.indexesOfDatabase(connectionId, dbName);
    for (const [collection, listing] of listings) {
      if (listing.state === 'unverified') indexes.delete(collection);
    }
    return { indexes, listings };
  }

  private isUnverified(
    connectionId: string,
    listing: CatalogListingKind,
    database?: string,
    collection?: string
  ): boolean {
    return (
      this.repository.getListing(connectionId, listing, database, collection).state === 'unverified'
    );
  }

  /** The palette's projection of the cached resources, unverified rows left out. */
  cachedResources(connectionIds: readonly string[], offset: number, limit: number) {
    return this.repository.cachedResources(connectionIds, offset, limit);
  }

  /** Whether the cache holds a row for the collection (an index listing needs one). */
  hasCollection(connectionId: string, dbName: string, collectionName: string): boolean {
    return this.repository.hasCollection(connectionId, dbName, collectionName);
  }

  /**
   * A write changed a list and its refresh did not commit: the listing becomes `stale` and the
   * tree hears about it.
   */
  markStale(
    connectionId: string,
    listing: CatalogListingKind,
    database?: string,
    collection?: string
  ): boolean {
    return this.repository.markStale(connectionId, listing, database, collection);
  }

  /** Inside the profile edit's transaction: its server identity changed. */
  markUnverifiedIn(tx: DrizzleTransaction, connectionId: string): void {
    this.repository.markUnverifiedIn(tx, connectionId);
  }

  /**
   * Monghoul wrote to a collection (a query, an import, generate). Its stored schema may have
   * changed, and so may its database's collection list: the listing becomes `stale` and the tree
   * hears about it. Nothing is listed again here.
   */
  async collectionWritten(ref: SchemaRef): Promise<void> {
    if (this.repository.markCollectionsStale(ref.connectionId, ref.dbName)) {
      broadcastEvent({
        type: 'providerCatalog:invalidate',
        payload: { connectionId: ref.connectionId, listing: 'collections', database: ref.dbName }
      });
    }
    await this.schemaStore.markChanged(ref);
  }

  /** A deleted profile: the schema store forgets its locks and its write times. */
  forgetProfile(connectionId: string): void {
    this.schemaStore.forgetProfile(connectionId);
  }

  /** One complete databases listing, with the server version. */
  async syncDatabases({
    connectionId,
    databases,
    serverVersion
  }: {
    connectionId: string;
    databases: string[];
    serverVersion?: string;
  }): Promise<void> {
    this.repository.reconcileDatabases(connectionId, databases, serverVersion, this.now());
  }

  /**
   * One complete collections listing of a database, each collection with its type.
   * Answers whether it added the database's row, so the caller can say so to the tree. An empty
   * listing of a database the cache does not hold throws "Database X not found".
   */
  async syncCollections({
    connectionId,
    dbName,
    collections
  }: {
    connectionId: string;
    dbName: string;
    collections: CollectionInfo[];
  }): Promise<{ addedDatabase: boolean }> {
    const outcome = this.repository.reconcileCollections(
      connectionId,
      dbName,
      collections,
      this.now()
    );
    if (outcome === 'no-database') {
      throw new Error(`Database ${dbName} not found for connection ${connectionId}`);
    }
    return { addedDatabase: outcome === 'added-database' };
  }

  /**
   * One complete indexes listing of a collection. Throws when the cache has no row for the
   * collection, so a caller can list its parents and try again.
   */
  async syncIndexes({
    connectionId,
    dbName,
    collectionName,
    indexes
  }: {
    connectionId: string;
    dbName: string;
    collectionName: string;
    indexes: IndexInfo[];
  }): Promise<void> {
    if (
      !this.repository.replaceIndexes(connectionId, dbName, collectionName, indexes, this.now())
    ) {
      throw new Error(`Collection ${collectionName} not found`);
    }
  }

  /**
   * One complete indexes listing of a collection. Returns false, having written nothing, when the
   * cache has no row for the collection (ProviderCatalogService lists its parent and retries).
   */
  replaceIndexes(
    connectionId: string,
    dbName: string,
    collectionName: string,
    indexes: IndexInfo[]
  ): boolean {
    return this.repository.replaceIndexes(
      connectionId,
      dbName,
      collectionName,
      indexes,
      this.now()
    );
  }

  async getDbSchemas({ connectionId, dbName }: { connectionId: string; dbName: string }): Promise<
    {
      collectionName: string;
      schema: CollectionSchema;
      indexes?: { name: string; keys: Record<string, number>; unique?: boolean }[];
    }[]
  > {
    // The reads below leave out unverified listings, as every cache read does.
    const collections = await this.getCollections(connectionId, dbName);
    return Promise.all(
      collections.map(async (c) => ({
        collectionName: c.name,
        schema: c.schema || { fields: [], sampleSize: 0, analyzedAt: '0' },
        // `unique` rides along because the data generator needs it: a unique index is a
        // constraint on what may be generated (without it a batch can fail on E11000).
        indexes: (await this.getIndexes(connectionId, dbName, c.name)).map((idx) => ({
          name: idx.name || '',
          // A text, geo or hashed key holds a string, which the declared type leaves out.
          keys: idx.key as Record<string, number>,
          unique: idx.unique
        }))
      }))
    );
  }

  async setDbSizeStats({
    connectionId,
    dbName,
    sizeStats
  }: {
    connectionId: string;
    dbName: string;
    sizeStats: DbSizeStats;
  }): Promise<void> {
    await this.repository.updateDbSizeStats(connectionId, dbName, sizeStats);
    // Every window shows the new size.
    broadcastEvent({
      type: 'providerCatalog:invalidate',
      payload: { connectionId, listing: 'databases' }
    });
  }

  async setCollectionSizeStats({
    connectionId,
    dbName,
    collectionName,
    sizeStats
  }: {
    connectionId: string;
    dbName: string;
    collectionName: string;
    sizeStats: CollectionSizeStats;
  }): Promise<void> {
    await this.repository.updateCollectionSizeStats(connectionId, dbName, collectionName, {
      dataSize: sizeStats.dataSize,
      storageSize: sizeStats.storageSize,
      documentCount: sizeStats.documentCount,
      avgDocumentSize: sizeStats.avgDocumentSize,
      indexCount: sizeStats.indexCount,
      totalIndexSize: sizeStats.totalIndexSize
    });
    broadcastEvent({
      type: 'providerCatalog:invalidate',
      payload: { connectionId, listing: 'collections', database: dbName }
    });
  }
}
