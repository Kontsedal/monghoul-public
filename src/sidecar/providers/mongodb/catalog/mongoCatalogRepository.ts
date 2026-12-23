import type {
  CollectionSchema,
  CollectionSizeStats,
  DbSizeStats,
  SchemaCuration,
  SchemaField
} from '@shared/connectionTypes';
import type { CatalogListing } from '@shared/providers/mongodb/mongoCatalog';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DrizzleDB, DrizzleTransaction } from '../../../platform/storage/database';
import * as schema from '../../../platform/storage/schema';
import * as schemaCurationRows from '../schema/schemaCurationRepository';
import type { SchemaStoreRepository } from '../schema/schemaStore';
import {
  type CachedIndex,
  CatalogDescriptionReads,
  toCachedIndex
} from './catalogDescriptionReads';

/**
 * The MongoDB catalog cache in SQLite, mirroring what the server last said. Each listing write is
 * one
 * synchronous transaction, so two writes of one parent cannot interleave. `MongoCatalogModel` is
 * its caller.
 */

/** What a `listDatabases` sweep reports back, trimmed to what is cached. */
export interface DbSizeInput {
  dataSize: number;
  storageSize: number;
  indexSize: number;
}

export interface CollectionInfo {
  name: string;
  /** What `listCollections` reports: `collection`, `view` or `timeseries`. */
  type?: string;
  hasValidator?: boolean;
  validationLevel?: string;
  validationAction?: string;
}

export interface CollectionSizeInput {
  dataSize: number;
  storageSize: number;
  documentCount: number;
  avgDocumentSize: number;
  indexCount: number;
  totalIndexSize: number;
}

export interface IndexInfo {
  name?: string;
  key: Record<string, -1 | 1>;
  unique?: boolean;
  sparse?: boolean;
  background?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  /** The planner uses no hidden index. */
  hidden?: boolean;
  /** The index's collation, with every field the server fills in. */
  collation?: Record<string, unknown>;
  size?: number;
  accessOps?: number;
  accessSince?: string;
}

export type CatalogListingKind = 'databases' | 'collections' | 'indexes';

/** One row of the palette projection (`cachedResources`). */
export interface CachedRow {
  connectionId: string;
  database: string;
  /** Null for the database's own row. */
  collection: string | null;
  type: string | null;
  /** The state of the listing the row was cached in; null when the parent was never listed. */
  state: 'complete' | 'stale' | null;
  listedAt: number | null;
}

type Tx = DrizzleTransaction;

const validationOf = (coll: CollectionInfo) =>
  coll.hasValidator
    ? {
        hasValidator: true,
        level: coll.validationLevel ?? 'strict',
        action: coll.validationAction ?? 'error'
      }
    : null;

function normalizeFields(fields: unknown): SchemaField[] {
  if (Array.isArray(fields)) return fields as SchemaField[];
  if (typeof fields === 'string') {
    try {
      const parsed = JSON.parse(fields);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export class MongoCatalogRepository implements SchemaStoreRepository {
  private readonly db: DrizzleDB;
  /** The bulk reads of `describeChildren`. */
  readonly descriptionReads: CatalogDescriptionReads;

  constructor(db: DrizzleDB) {
    this.db = db;
    this.descriptionReads = new CatalogDescriptionReads(db);
  }

  /** The state of one listing; `never` when the cache holds no listing of that parent. */
  getListing(
    connectionId: string,
    listing: CatalogListingKind,
    database = '',
    collection = ''
  ): CatalogListing {
    const row = this.db
      .select()
      .from(schema.mongodbCatalogListings)
      .where(
        and(
          eq(schema.mongodbCatalogListings.connectionId, connectionId),
          eq(schema.mongodbCatalogListings.listing, listing),
          eq(schema.mongodbCatalogListings.database, database),
          eq(schema.mongodbCatalogListings.collection, collection)
        )
      )
      .get();
    return row ? { state: row.state, listedAt: row.listedAt } : { state: 'never', listedAt: null };
  }

  /**
   * Mark every listing `unverified` in the caller's transaction; rows stay hidden until a refresh.
   */
  markUnverifiedIn(tx: Tx, connectionId: string): void {
    tx.update(schema.mongodbCatalogListings)
      .set({ state: 'unverified' })
      .where(eq(schema.mongodbCatalogListings.connectionId, connectionId))
      .run();
    // A cached parent with no listing row (a database a collections listing added, rows an older
    // version stored) gets an unverified row too, so no read shows it.
    tx.run(sql`
      INSERT INTO mongodb_catalog_listings (connection_id, listing, state, listed_at)
      SELECT DISTINCT connection_id, 'databases', 'unverified', 0 FROM databases
      WHERE connection_id = ${connectionId}
      ON CONFLICT DO NOTHING`);
    tx.run(sql`
      INSERT INTO mongodb_catalog_listings (connection_id, listing, database, state, listed_at)
      SELECT DISTINCT d.connection_id, 'collections', d.name, 'unverified', 0
      FROM collections c JOIN databases d ON d.id = c.database_id
      WHERE d.connection_id = ${connectionId}
      ON CONFLICT DO NOTHING`);
    tx.run(sql`
      INSERT INTO mongodb_catalog_listings
        (connection_id, listing, database, collection, state, listed_at)
      SELECT DISTINCT d.connection_id, 'indexes', d.name, c.name, 'unverified', 0
      FROM indexes i
      JOIN collections c ON c.id = i.collection_id
      JOIN databases d ON d.id = c.database_id
      WHERE d.connection_id = ${connectionId}
      ON CONFLICT DO NOTHING`);
  }

  /** Mark a complete collections listing `stale`; returns whether a row changed. */
  markCollectionsStale(connectionId: string, dbName: string): boolean {
    return this.markStale(connectionId, 'collections', dbName);
  }

  /** Sets one complete listing to `stale`. Returns whether a row changed. */
  markStale(
    connectionId: string,
    listing: CatalogListingKind,
    database = '',
    collection = ''
  ): boolean {
    return this.db.transaction((tx) => {
      const where = and(
        eq(schema.mongodbCatalogListings.connectionId, connectionId),
        eq(schema.mongodbCatalogListings.listing, listing),
        eq(schema.mongodbCatalogListings.database, database),
        eq(schema.mongodbCatalogListings.collection, collection),
        eq(schema.mongodbCatalogListings.state, 'complete')
      );
      const row = tx.select().from(schema.mongodbCatalogListings).where(where).get();
      if (!row) return false;
      tx.update(schema.mongodbCatalogListings).set({ state: 'stale' }).where(where).run();
      return true;
    });
  }

  /** Whether the cache holds a row for the collection. */
  hasCollection(connectionId: string, dbName: string, collectionName: string): boolean {
    return this.db.transaction((tx) => {
      const database = this.databaseRow(tx, connectionId, dbName);
      return (
        database !== undefined && this.collectionRow(tx, database.id, collectionName) !== undefined
      );
    });
  }

  /**
   * Names, types and listing states for the palette, in sidebar order; unverified rows left out.
   */
  cachedResources(connectionIds: readonly string[], offset: number, limit: number): CachedRow[] {
    if (connectionIds.length === 0) return [];
    const ids = sql.join(
      connectionIds.map((id) => sql`${id}`),
      sql`, `
    );
    return this.db.all<CachedRow>(sql`
      SELECT * FROM (
        SELECT d.connection_id AS connectionId, d.name AS database, NULL AS collection,
               NULL AS type, ld.state AS state, ld.listed_at AS listedAt,
               k.sort_order AS profileOrder, k.created_at AS profileCreated
        FROM databases d
        JOIN connections k ON k.id = d.connection_id
        LEFT JOIN mongodb_catalog_listings ld
          ON ld.connection_id = d.connection_id AND ld.listing = 'databases'
          AND ld.database = '' AND ld.collection = ''
        WHERE d.connection_id IN (${ids})
          AND (ld.state IS NULL OR ld.state <> 'unverified')
        UNION ALL
        SELECT d.connection_id, d.name, c.name, c.type, lc.state, lc.listed_at,
               k.sort_order, k.created_at
        FROM collections c
        JOIN databases d ON d.id = c.database_id
        JOIN connections k ON k.id = d.connection_id
        LEFT JOIN mongodb_catalog_listings ld
          ON ld.connection_id = d.connection_id AND ld.listing = 'databases'
          AND ld.database = '' AND ld.collection = ''
        LEFT JOIN mongodb_catalog_listings lc
          ON lc.connection_id = d.connection_id AND lc.listing = 'collections'
          AND lc.database = d.name AND lc.collection = ''
        WHERE d.connection_id IN (${ids})
          AND (ld.state IS NULL OR ld.state <> 'unverified')
          AND (lc.state IS NULL OR lc.state <> 'unverified')
      )
      ORDER BY profileOrder, profileCreated, connectionId, database COLLATE NOCASE, database,
               collection IS NOT NULL, collection COLLATE NOCASE, collection
      LIMIT ${limit} OFFSET ${offset}`);
  }

  private markComplete(
    tx: Tx,
    connectionId: string,
    listing: CatalogListingKind,
    database: string,
    collection: string,
    listedAt: number
  ): void {
    tx.insert(schema.mongodbCatalogListings)
      .values({ connectionId, listing, database, collection, state: 'complete', listedAt })
      .onConflictDoUpdate({
        target: [
          schema.mongodbCatalogListings.connectionId,
          schema.mongodbCatalogListings.listing,
          schema.mongodbCatalogListings.database,
          schema.mongodbCatalogListings.collection
        ],
        set: { state: 'complete', listedAt }
      })
      .run();
  }

  /** Whether the MongoDB profile still exists; a write for a deleted one writes nothing. */
  private profileExists(tx: Tx, connectionId: string): boolean {
    return (
      tx
        .select({ id: schema.connections.id })
        .from(schema.connections)
        .where(
          and(
            eq(schema.connections.id, connectionId),
            eq(schema.connections.providerId, MONGODB_PROVIDER_ID)
          )
        )
        .get() !== undefined
    );
  }

  private databaseRow(tx: Tx, connectionId: string, dbName: string) {
    return tx
      .select()
      .from(schema.databases)
      .where(
        and(eq(schema.databases.connectionId, connectionId), eq(schema.databases.name, dbName))
      )
      .get();
  }

  private collectionRow(tx: Tx, databaseId: string, collectionName: string) {
    return tx
      .select()
      .from(schema.collections)
      .where(
        and(
          eq(schema.collections.databaseId, databaseId),
          eq(schema.collections.name, collectionName)
        )
      )
      .get();
  }

  async getDatabases(connectionId: string): Promise<{ name: string; sizeStats?: DbSizeStats }[]> {
    const rows = await this.db.query.databases.findMany({
      where: eq(schema.databases.connectionId, connectionId)
    });
    return rows.map((row) => ({
      name: row.name,
      sizeStats: (row.stats as DbSizeStats | null) ?? undefined
    }));
  }

  /**
   * Write a complete databases listing and the server version; false, writing nothing, when the
   * profile is gone.
   */
  reconcileDatabases(
    connectionId: string,
    names: readonly string[],
    serverVersion: string | undefined,
    listedAt: number
  ): boolean {
    return this.db.transaction((tx) => {
      if (!this.profileExists(tx, connectionId)) return false;
      const existing = tx
        .select({ name: schema.databases.name })
        .from(schema.databases)
        .where(eq(schema.databases.connectionId, connectionId))
        .all()
        .map((row) => row.name);
      const incoming = new Set(names);
      const removed = existing.filter((name) => !incoming.has(name));
      if (removed.length > 0) {
        tx.delete(schema.databases)
          .where(
            and(
              eq(schema.databases.connectionId, connectionId),
              inArray(schema.databases.name, removed)
            )
          )
          .run();
        tx.delete(schema.mongodbCatalogListings)
          .where(
            and(
              eq(schema.mongodbCatalogListings.connectionId, connectionId),
              inArray(schema.mongodbCatalogListings.listing, ['collections', 'indexes']),
              inArray(schema.mongodbCatalogListings.database, removed)
            )
          )
          .run();
      }
      const known = new Set(existing);
      const added = [...incoming].filter((name) => !known.has(name));
      if (added.length > 0) {
        const now = new Date(listedAt);
        tx.insert(schema.databases)
          .values(
            added.map((name) => ({
              id: crypto.randomUUID(),
              connectionId,
              name,
              createdAt: now,
              updatedAt: now
            }))
          )
          .onConflictDoNothing()
          .run();
      }
      if (serverVersion) {
        tx.update(schema.connections)
          .set({ serverVersion })
          .where(eq(schema.connections.id, connectionId))
          .run();
      }
      this.markComplete(tx, connectionId, 'databases', '', '', listedAt);
      return true;
    });
  }

  async updateDbSizeStats(connectionId: string, dbName: string, stats: DbSizeInput): Promise<void> {
    this.db
      .update(schema.databases)
      .set({
        stats: {
          dataSize: stats.dataSize,
          storageSize: stats.storageSize,
          indexSize: stats.indexSize,
          calculatedAt: new Date().toISOString()
        },
        updatedAt: new Date()
      })
      .where(
        and(eq(schema.databases.connectionId, connectionId), eq(schema.databases.name, dbName))
      )
      .run();
  }

  /** The `stats` column is read as `sizeStats`, the name every renderer consumer uses. */
  async getCollections(
    connectionId: string,
    dbName: string
  ): Promise<
    {
      name: string;
      type: string;
      sizeStats?: CollectionSizeStats;
      schema?: CollectionSchema;
      validation?: unknown;
    }[]
  > {
    const database = await this.db.query.databases.findFirst({
      where: and(eq(schema.databases.connectionId, connectionId), eq(schema.databases.name, dbName))
    });
    if (!database) return [];
    const rows = await this.db.query.collections.findMany({
      where: eq(schema.collections.databaseId, database.id)
    });
    return rows.map((row) => ({
      name: row.name,
      type: row.type,
      sizeStats: (row.stats as CollectionSizeStats | null) ?? undefined,
      schema: (row.schema as CollectionSchema | null) ?? undefined,
      validation: row.validation ?? undefined
    }));
  }

  /**
   * Write a complete collections listing; stats and schemas stay. An empty listing of an unknown
   * database answers `no-database`, since MongoDB keeps no empty database.
   */
  reconcileCollections(
    connectionId: string,
    dbName: string,
    collections: readonly CollectionInfo[],
    listedAt: number
  ): 'written' | 'added-database' | 'no-database' | 'profile-gone' {
    return this.db.transaction((tx) => {
      if (!this.profileExists(tx, connectionId)) return 'profile-gone';
      const now = new Date(listedAt);
      let database = this.databaseRow(tx, connectionId, dbName);
      const addedDatabase = !database;
      if (!database) {
        if (collections.length === 0) return 'no-database';
        tx.insert(schema.databases)
          .values({
            id: crypto.randomUUID(),
            connectionId,
            name: dbName,
            createdAt: now,
            updatedAt: now
          })
          .run();
        database = this.databaseRow(tx, connectionId, dbName);
      }
      const databaseId = database!.id;
      const existing = new Map(
        tx
          .select({ id: schema.collections.id, name: schema.collections.name })
          .from(schema.collections)
          .where(eq(schema.collections.databaseId, databaseId))
          .all()
          .map((row) => [row.name, row.id])
      );
      const incoming = new Set(collections.map((coll) => coll.name));
      const removed = [...existing.keys()].filter((name) => !incoming.has(name));
      if (removed.length > 0) {
        tx.delete(schema.collections)
          .where(
            and(
              eq(schema.collections.databaseId, databaseId),
              inArray(schema.collections.name, removed)
            )
          )
          .run();
        tx.delete(schema.mongodbCatalogListings)
          .where(
            and(
              eq(schema.mongodbCatalogListings.connectionId, connectionId),
              eq(schema.mongodbCatalogListings.listing, 'indexes'),
              eq(schema.mongodbCatalogListings.database, dbName),
              inArray(schema.mongodbCatalogListings.collection, removed)
            )
          )
          .run();
      }
      for (const coll of collections) {
        const id = existing.get(coll.name);
        const type = coll.type || 'collection';
        if (id) {
          tx.update(schema.collections)
            .set({ type, validation: validationOf(coll), updatedAt: now })
            .where(eq(schema.collections.id, id))
            .run();
        } else {
          tx.insert(schema.collections)
            .values({
              id: crypto.randomUUID(),
              databaseId,
              name: coll.name,
              type,
              validation: validationOf(coll),
              createdAt: now,
              updatedAt: now
            })
            .onConflictDoNothing()
            .run();
        }
      }
      this.markComplete(tx, connectionId, 'collections', dbName, '', listedAt);
      return addedDatabase ? 'added-database' : 'written';
    });
  }

  async updateCollectionSizeStats(
    connectionId: string,
    dbName: string,
    collectionName: string,
    stats: CollectionSizeInput
  ): Promise<void> {
    this.db.transaction((tx) => {
      const database = this.databaseRow(tx, connectionId, dbName);
      if (!database) return;
      const collection = this.collectionRow(tx, database.id, collectionName);
      if (!collection) return;
      tx.update(schema.collections)
        .set({
          stats: {
            dataSize: stats.dataSize,
            storageSize: stats.storageSize,
            documentCount: stats.documentCount,
            avgDocumentSize: stats.avgDocumentSize,
            indexCount: stats.indexCount,
            totalIndexSize: stats.totalIndexSize,
            calculatedAt: new Date().toISOString()
          },
          updatedAt: new Date()
        })
        .where(eq(schema.collections.id, collection.id))
        .run();
    });
  }

  /** The stored schema as it was written, every key included, or null. */
  async getCollectionSchema(
    connectionId: string,
    dbName: string,
    collectionName: string
  ): Promise<CollectionSchema | null> {
    const stored = this.db.transaction((tx) => {
      const database = this.databaseRow(tx, connectionId, dbName);
      return database ? this.collectionRow(tx, database.id, collectionName)?.schema : undefined;
    }) as CollectionSchema | null | undefined;
    if (!stored || typeof stored !== 'object') return null;
    return { ...stored, fields: normalizeFields(stored.fields) };
  }

  /**
   * Store the schema as given; `schemaStore.ts` decides every key. False without a collection row.
   */
  async updateCollectionSchema(
    connectionId: string,
    dbName: string,
    collectionName: string,
    collectionSchema: CollectionSchema
  ): Promise<boolean> {
    return this.db.transaction((tx) => {
      const database = this.databaseRow(tx, connectionId, dbName);
      const collection = database && this.collectionRow(tx, database.id, collectionName);
      if (!collection) return false;
      tx.update(schema.collections)
        .set({
          schema: {
            ...collectionSchema,
            fields: normalizeFields(collectionSchema.fields),
            analyzedAt: collectionSchema.analyzedAt ?? new Date().toISOString()
          },
          updatedAt: new Date()
        })
        .where(eq(schema.collections.id, collection.id))
        .run();
      return true;
    });
  }

  getSchemaCuration(connectionId: string, dbName: string, collectionName: string) {
    return schemaCurationRows.getSchemaCuration(this.db, connectionId, dbName, collectionName);
  }

  setSchemaCuration(
    connectionId: string,
    dbName: string,
    collectionName: string,
    curation: SchemaCuration
  ) {
    schemaCurationRows.setSchemaCuration(this.db, connectionId, dbName, collectionName, curation);
  }

  deleteSchemaCuration(connectionId: string, dbName: string, collectionName: string) {
    schemaCurationRows.deleteSchemaCuration(this.db, connectionId, dbName, collectionName);
  }

  async getIndexes(
    connectionId: string,
    dbName: string,
    collectionName: string
  ): Promise<CachedIndex[]> {
    const rows = this.db.transaction((tx) => {
      const database = this.databaseRow(tx, connectionId, dbName);
      const collection = database && this.collectionRow(tx, database.id, collectionName);
      if (!collection) return [];
      return tx
        .select()
        .from(schema.indexes)
        .where(eq(schema.indexes.collectionId, collection.id))
        .orderBy(sql`rowid`)
        .all();
    });
    return rows.flatMap((idx) => toCachedIndex(idx, collectionName) ?? []);
  }

  /** Replace the indexes in one transaction, so no reader sees an empty list. */
  replaceIndexes(
    connectionId: string,
    dbName: string,
    collectionName: string,
    indexes: readonly IndexInfo[],
    listedAt: number
  ): boolean {
    return this.db.transaction((tx) => {
      const database = this.databaseRow(tx, connectionId, dbName);
      const collection = database && this.collectionRow(tx, database.id, collectionName);
      if (!collection) return false;
      tx.delete(schema.indexes).where(eq(schema.indexes.collectionId, collection.id)).run();
      if (indexes.length > 0) {
        const now = new Date(listedAt);
        tx.insert(schema.indexes)
          .values(
            indexes.map((idx) => ({
              id: crypto.randomUUID(),
              collectionId: collection.id,
              name: idx.name || Object.keys(idx.key).join('_'),
              keys: idx.key,
              properties: {
                unique: idx.unique,
                sparse: idx.sparse,
                background: idx.background,
                partialFilterExpression: idx.partialFilterExpression,
                expireAfterSeconds: idx.expireAfterSeconds,
                hidden: idx.hidden,
                collation: idx.collation
              },
              stats: { size: idx.size, accessOps: idx.accessOps, accessSince: idx.accessSince },
              createdAt: now,
              updatedAt: now
            }))
          )
          .onConflictDoNothing()
          .run();
      }
      this.markComplete(tx, connectionId, 'indexes', dbName, collectionName, listedAt);
      return true;
    });
  }
}
