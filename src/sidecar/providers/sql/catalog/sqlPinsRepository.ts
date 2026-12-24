/**
 * The rows of `provider_pins` for every SQL engine: a pin by its durable locator. The engine
 * supplies its provider, locator schema and keys, display name and hidden system parents
 * (`SqlPinEngine`); each lists only its own rows. The one pin writer, `ProviderPinsModel`, calls
 * the `...In` steps in its transaction with the sidebar node. A pin's ID is `pp:` plus the SHA-256
 * of profile and locator key, so a second pin finds the first and the sidebar tells the node type
 * from the ID. A pin keeps its locator through a drop, recreate or rename; its state says whether
 * the current cache still holds the object, and it never points at a guessed replacement.
 */
import { createHash } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import type z from 'zod';
import type { DrizzleDB, DrizzleTransaction } from '../../../platform/storage/database';
import * as schema from '../../../platform/storage/schema';

/**
 * The prefix of a SQL engine's pin ID; a MongoDB pin's ID is a UUID. Every SQL engine's pin takes
 * it: the locator key the ID hashes names the engine.
 */
export const POSTGRESQL_PIN_PREFIX = 'pp:';

export function postgresqlPinId(connectionId: string, key: string): string {
  const hash = createHash('sha256')
    .update(JSON.stringify([connectionId, key]), 'utf8')
    .digest('hex');
  return `${POSTGRESQL_PIN_PREFIX}${hash}`;
}

export interface SqlPinEngine<Locator extends { kind: string }> {
  providerId: string;
  locatorSchema: z.ZodType<Locator>;
  locatorKey(locator: Locator): string;
  parentKey(locator: Locator): string;
  displayName(locator: Locator): string;
  /** A locator that a listing with no `showSystem` does not cover (a system schema or database). */
  isSystem(locator: Locator): boolean;
}

/** A pin as `list` answers it, before the engine's own pin type names its provider. */
export interface SqlPinRow<Locator> {
  id: string;
  connectionId: string;
  locator: Locator;
  displayName: string;
  pinnedAt: string;
  state: 'available' | 'unavailable' | 'unknown';
}

type Row = typeof schema.providerPins.$inferSelect;

export class SqlPinsRepository<Locator extends { kind: string }> {
  readonly #db: DrizzleDB;
  readonly #engine: SqlPinEngine<Locator>;

  constructor(engine: SqlPinEngine<Locator>, db: DrizzleDB) {
    this.#engine = engine;
    this.#db = db;
  }

  byIdIn(tx: DrizzleTransaction, id: string): Row | undefined {
    return tx.select().from(schema.providerPins).where(eq(schema.providerPins.id, id)).get();
  }

  /** Inserts a pin at the end of the order, inside the caller's transaction. */
  insertIn(tx: DrizzleTransaction, connectionId: string, locator: Locator, now: number): Row {
    const key = this.#engine.locatorKey(locator);
    const max = tx
      .select({ max: sql<number>`COALESCE(MAX(sort_order), -1)` })
      .from(schema.providerPins)
      .get();
    return tx
      .insert(schema.providerPins)
      .values({
        id: postgresqlPinId(connectionId, key),
        connectionId,
        providerId: this.#engine.providerId,
        locatorVersion: 1,
        locatorKey: key,
        locator: JSON.stringify(locator),
        displayName: this.#engine.displayName(locator),
        sortOrder: (max?.max ?? -1) + 1,
        createdAt: now
      })
      .returning()
      .get();
  }

  deleteIn(tx: DrizzleTransaction, id: string): void {
    tx.delete(schema.providerPins).where(eq(schema.providerPins.id, id)).run();
  }

  /** The pin IDs of one profile, for the delete of its sidebar nodes. */
  idsOfProfileIn(tx: DrizzleTransaction, connectionId: string): string[] {
    return tx
      .select({ id: schema.providerPins.id })
      .from(schema.providerPins)
      .where(eq(schema.providerPins.connectionId, connectionId))
      .all()
      .map((row) => row.id);
  }

  /** Every pin ID in pin order, for the pinned section's items. */
  ids(): string[] {
    return this.#db
      .select({ id: schema.providerPins.id })
      .from(schema.providerPins)
      .orderBy(asc(schema.providerPins.sortOrder), asc(schema.providerPins.createdAt))
      .all()
      .map((row) => row.id);
  }

  /**
   * Every pin with its state: `available` when the cache of the profile's current revision holds
   * the object, `unavailable` when it marked it stale (the object is gone, or renamed) or when a
   * complete listing of its parent at that revision covers its kind and has no row of it, and
   * `unknown` otherwise. Nothing is read from a server.
   */
  list(): SqlPinRow<Locator>[] {
    const rows = this.#db
      .select({
        pin: schema.providerPins,
        stale: schema.providerResources.stale,
        revision: schema.connections.configRevision
      })
      .from(schema.providerPins)
      .leftJoin(schema.connections, eq(schema.connections.id, schema.providerPins.connectionId))
      .leftJoin(
        schema.providerResources,
        and(
          eq(schema.providerResources.connectionId, schema.providerPins.connectionId),
          eq(schema.providerResources.locatorKey, schema.providerPins.locatorKey),
          eq(schema.providerResources.configRevision, schema.connections.configRevision)
        )
      )
      // The engine's own pins: another engine's locator is not this engine's to read.
      .where(eq(schema.providerPins.providerId, this.#engine.providerId))
      .orderBy(asc(schema.providerPins.sortOrder), asc(schema.providerPins.createdAt))
      .all();
    return rows.map(({ pin, stale, revision }) => {
      const locator = this.#engine.locatorSchema.parse(JSON.parse(pin.locator));
      return {
        id: pin.id,
        connectionId: pin.connectionId,
        locator,
        displayName: pin.displayName,
        pinnedAt: new Date(pin.createdAt).toISOString(),
        state:
          stale === 0
            ? 'available'
            : stale === 1 || this.#listedWithout(pin.connectionId, revision, locator)
              ? 'unavailable'
              : 'unknown'
      };
    });
  }

  /**
   * Whether a complete listing of the locator's parent at `revision` covers its kind: a listing
   * that saw no row of it, so the object is gone. A complete listing removes
   * the rows of other revisions, so after an edit no row says so.
   */
  #listedWithout(connectionId: string, revision: number | null, locator: Locator) {
    if (revision === null) return false;
    const scopes = this.#db
      .select({ filter: schema.providerCatalogScopes.filter })
      .from(schema.providerCatalogScopes)
      .where(
        and(
          eq(schema.providerCatalogScopes.connectionId, connectionId),
          eq(schema.providerCatalogScopes.configRevision, revision),
          eq(schema.providerCatalogScopes.parentKey, this.#engine.parentKey(locator)),
          eq(schema.providerCatalogScopes.coverage, 'complete')
        )
      )
      .all();
    // A listing with no `showSystem` covers no system schema or database.
    const system = this.#engine.isSystem(locator);
    return scopes.some(({ filter }) => {
      const [, kinds, showSystem] = JSON.parse(filter) as [number, string[], boolean];
      return kinds.includes(locator.kind) && (showSystem || !system);
    });
  }
}
