import { and, eq, sql } from 'drizzle-orm';
import type { DrizzleDB, DrizzleTransaction } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';

/**
 * A pinned collection, as the repository reads it out of `pinned_collections`.
 *
 * **Declared once, here.** A second, identical declaration on the model would be free to drift —
 * which is exactly what this pair did: the model's copy dropped `sortOrder` and `createdAt` while
 * still spreading the row, so its own return type understated what it handed out and a caller
 * reading `sortOrder` was right about the value and wrong about the type. `pinnedCollectionsModel`
 * re-exports this, so every import site works either way.
 */
export type PinnedCollection = {
  /** UUID. */
  id: string;
  connectionId: string;
  dbName: string;
  collectionName: string;
  /** Manual order within the sidebar's Favorites section; ties break on `createdAt` descending. */
  sortOrder: number;
  /** ISO timestamp of the pin. */
  createdAt: string;
};

/**
 * PinnedCollectionsRepository
 * Manages pinned/bookmarked collections for quick access
 */
const toPinned = (row: {
  id: string;
  connectionId: string;
  dbName: string;
  collectionName: string;
  sortOrder: number;
  createdAt: Date | number | string;
}): PinnedCollection => ({
  id: row.id,
  connectionId: row.connectionId,
  dbName: row.dbName,
  collectionName: row.collectionName,
  sortOrder: row.sortOrder,
  createdAt: new Date(row.createdAt).toISOString()
});

export class PinnedCollectionsRepository {
  private db: DrizzleDB;
  constructor(db: DrizzleDB) {
    this.db = db;
  }

  /**
   * Get all pinned collections sorted by sortOrder then createdAt
   */
  async getAll(): Promise<PinnedCollection[]> {
    const pinned = await this.db.query.pinnedCollections.findMany({
      orderBy: (pinnedCollections, { asc, desc }) => [
        asc(pinnedCollections.sortOrder),
        desc(pinnedCollections.createdAt)
      ]
    });

    return pinned.map((p) => ({
      id: p.id,
      connectionId: p.connectionId,
      dbName: p.dbName,
      collectionName: p.collectionName,
      sortOrder: p.sortOrder,
      createdAt: new Date(p.createdAt).toISOString()
    }));
  }

  /** Runs `work` in one synchronous transaction: a pin and its node. */
  inTransaction<T>(work: (tx: DrizzleTransaction) => T): T {
    return this.db.transaction(work);
  }

  /** The pin of one collection, inside the caller's transaction. */
  findIn(
    tx: DrizzleTransaction,
    connectionId: string,
    dbName: string,
    collectionName: string
  ): PinnedCollection | undefined {
    const row = tx
      .select()
      .from(schema.pinnedCollections)
      .where(
        and(
          eq(schema.pinnedCollections.connectionId, connectionId),
          eq(schema.pinnedCollections.dbName, dbName),
          eq(schema.pinnedCollections.collectionName, collectionName)
        )
      )
      .get();
    return row && toPinned(row);
  }

  /** One pin by ID, inside the caller's transaction. */
  byIdIn(tx: DrizzleTransaction, id: string): PinnedCollection | undefined {
    const row = tx
      .select()
      .from(schema.pinnedCollections)
      .where(eq(schema.pinnedCollections.id, id))
      .get();
    return row && toPinned(row);
  }

  /** Inserts a pin at the end of the order, inside the caller's transaction. Returns the row. */
  insertIn(
    tx: DrizzleTransaction,
    connectionId: string,
    dbName: string,
    collectionName: string
  ): PinnedCollection {
    const max = tx
      .select({ max: sql<number>`COALESCE(MAX(sort_order), -1)` })
      .from(schema.pinnedCollections)
      .get();
    const row = {
      id: crypto.randomUUID(),
      connectionId,
      dbName,
      collectionName,
      sortOrder: (max?.max ?? -1) + 1,
      createdAt: new Date()
    };
    // The stored row: the column keeps whole seconds, so the pin matches what a read returns.
    return toPinned(tx.insert(schema.pinnedCollections).values(row).returning().get());
  }

  /** Deletes one pin by ID, inside the caller's transaction. */
  deleteIn(tx: DrizzleTransaction, id: string): void {
    tx.delete(schema.pinnedCollections).where(eq(schema.pinnedCollections.id, id)).run();
  }
}
