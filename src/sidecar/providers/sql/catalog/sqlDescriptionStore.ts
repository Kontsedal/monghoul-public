/**
 * The stored Browse part of each SQL object's description (`provider_descriptions`), written by
 * every engine's describe and read by Browse, so a tab opens at once from the last read. Only that
 * part: a definition or CREATE text can hold credentials and never reaches disk. A row belongs to
 * the profile revision it was described at; a read takes only its revision's row, an older write
 * never replaces a newer one, a newer one removes older rows, and a DDL Monghoul ran removes the
 * profile's rows. A store failure never fails a describe or Browse.
 */
import { and, eq, lt, sql } from 'drizzle-orm';
import { logger, serializeError } from '../../../platform/logger';
import type { DrizzleDB } from '../../../platform/storage/database';
import * as schema from '../../../platform/storage/schema';

export interface StoredBrowseInput {
  connectionId: string;
  providerId: string;
  revision: number;
  locatorKey: string;
  /** The description's `browse` part. */
  browse: object;
  describedAt: number;
}

/** A stored Browse part and when its describe ran. */
export interface StoredBrowse<Browse> {
  browse: Browse;
  describedAt: number;
}

export class SqlDescriptionStore {
  readonly #db: DrizzleDB;

  constructor(db: DrizzleDB) {
    this.#db = db;
  }

  /** Keeps the Browse part, over the row of the same or an older revision. It never throws. */
  save(input: StoredBrowseInput): void {
    const table = schema.providerDescriptions;
    const values = {
      connectionId: input.connectionId,
      locatorKey: input.locatorKey,
      providerId: input.providerId,
      configRevision: input.revision,
      description: JSON.stringify({ browse: input.browse }),
      describedAt: input.describedAt
    };
    try {
      this.#db.transaction((tx) => {
        tx.insert(table)
          .values(values)
          .onConflictDoUpdate({
            target: [table.connectionId, table.locatorKey],
            set: {
              providerId: values.providerId,
              configRevision: values.configRevision,
              description: values.description,
              describedAt: values.describedAt
            },
            setWhere: sql`excluded.config_revision >= ${table.configRevision}`
          })
          .run();
        tx.delete(table)
          .where(
            and(
              eq(table.connectionId, input.connectionId),
              lt(table.configRevision, input.revision)
            )
          )
          .run();
      });
    } catch (error) {
      // The profile was deleted meanwhile, or the disk failed: the describe's answer still stands.
      logger.warn(
        { connectionId: input.connectionId, error: serializeError(error) },
        'The Browse part of a description was not stored'
      );
    }
  }

  /**
   * The Browse part stored at `revision`, or null when none is or the row does not read as one
   * (`isBrowse`).
   */
  load<Browse>(
    connectionId: string,
    revision: number,
    locatorKey: string,
    isBrowse: (value: unknown) => value is Browse
  ): StoredBrowse<Browse> | null {
    const table = schema.providerDescriptions;
    try {
      const row = this.#db
        .select({ description: table.description, describedAt: table.describedAt })
        .from(table)
        .where(
          and(
            eq(table.connectionId, connectionId),
            eq(table.locatorKey, locatorKey),
            eq(table.configRevision, revision)
          )
        )
        .get();
      if (!row) return null;
      const browse = (JSON.parse(row.description) as { browse?: unknown } | null)?.browse;
      return isBrowse(browse) ? { browse, describedAt: row.describedAt } : null;
    } catch {
      return null;
    }
  }

  /** Removes every stored row of the profile: a DDL changed what its objects hold. */
  forgetProfile(connectionId: string): void {
    const table = schema.providerDescriptions;
    try {
      this.#db.delete(table).where(eq(table.connectionId, connectionId)).run();
    } catch (error) {
      logger.warn(
        { connectionId, error: serializeError(error) },
        'The stored Browse parts of a profile were not removed'
      );
    }
  }
}
