/**
 * The row-level writes of the log owner. Only `OperationLogsService` calls it. Each method is one synchronous
 * transaction, so a check and the write it guards see the same rows.
 */
import { ACTIVE_STATES, ACTIVITY_BOUNDS } from '@shared/activity';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DrizzleDB } from '../../platform/storage/database';
import type { NewOperationLog, OperationLog } from '../../platform/storage/schema';
import * as schema from '../../platform/storage/schema';

/** The columns `begin` writes, less the ID and the profile link the repository decides. */
export type BeginRow = Omit<NewOperationLog, 'id' | 'connectionId'> & {
  operationId: string;
  connectionId: string | null;
};

/** The columns `finish` may change. */
export type FinishColumns = Pick<
  NewOperationLog,
  | 'status'
  | 'durationMs'
  | 'finishedAt'
  | 'error'
  | 'activityMetadata'
  | 'queryResponse'
  | 'targetSnapshot'
  | 'collectionName'
  | 'resultMetadata'
  | 'operationType'
>;

export type StepResult = 'recorded' | 'truncated' | 'no-parent';

export class ActivityRepository {
  private db: DrizzleDB;
  constructor(db: DrizzleDB) {
    this.db = db;
  }

  findByOperationId(operationId: string): OperationLog | undefined {
    return this.db
      .select()
      .from(schema.operationLogs)
      .where(eq(schema.operationLogs.operationId, operationId))
      .get();
  }

  /**
   * Inserts the row unless one has the operation ID, and answers the stored row. The profile
   * link is NULL when the profile is gone, as the foreign key's SET NULL treats older rows; the
   * target snapshot keeps the ID.
   */
  insertOrGet(id: string, row: BeginRow): { row: OperationLog; inserted: boolean } {
    return this.db.transaction((tx) => {
      const existing = tx
        .select()
        .from(schema.operationLogs)
        .where(eq(schema.operationLogs.operationId, row.operationId))
        .get();
      if (existing) return { row: existing, inserted: false };
      const linked =
        row.connectionId !== null &&
        tx
          .select({ id: schema.connections.id })
          .from(schema.connections)
          .where(eq(schema.connections.id, row.connectionId))
          .get() !== undefined;
      tx.insert(schema.operationLogs)
        .values({ ...row, id, connectionId: linked ? row.connectionId : null })
        .run();
      const stored = tx
        .select()
        .from(schema.operationLogs)
        .where(eq(schema.operationLogs.id, id))
        .get();
      if (!stored) throw new Error('The operation log row was not stored.');
      return { row: stored, inserted: true };
    });
  }

  /**
   * Ends every active row (the startup sweep): sets `columns`, and the metadata
   * from each row's own (`merge`), in one transaction. Returns how many rows it ended.
   */
  endAllActive(
    columns: (
      operationId: string | null,
      metadata: string | null
    ) => Pick<FinishColumns, 'status' | 'durationMs' | 'finishedAt' | 'error'>,
    merge: (stored: string | null, operationId: string | null) => string
  ): number {
    return this.db.transaction((tx) => {
      const rows = tx
        .select({
          id: schema.operationLogs.id,
          operationId: schema.operationLogs.operationId,
          metadata: schema.operationLogs.activityMetadata
        })
        .from(schema.operationLogs)
        .where(inArray(schema.operationLogs.status, [...ACTIVE_STATES]))
        .all();
      for (const row of rows) {
        tx.update(schema.operationLogs)
          .set({
            ...columns(row.operationId, row.metadata),
            activityMetadata: merge(row.metadata, row.operationId)
          })
          .where(eq(schema.operationLogs.id, row.id))
          .run();
      }
      return rows.length;
    });
  }

  /** Sets an active row's metadata from its own (`merge`). False when no active row has the id. */
  mergeActiveMetadata(operationId: string, merge: (stored: string | null) => string): boolean {
    return this.db.transaction((tx) => {
      const active = and(
        eq(schema.operationLogs.operationId, operationId),
        inArray(schema.operationLogs.status, [...ACTIVE_STATES])
      );
      const row = tx
        .select({ id: schema.operationLogs.id, metadata: schema.operationLogs.activityMetadata })
        .from(schema.operationLogs)
        .where(active)
        .get();
      if (!row) return false;
      tx.update(schema.operationLogs)
        .set({ activityMetadata: merge(row.metadata) })
        .where(eq(schema.operationLogs.id, row.id))
        .run();
      return true;
    });
  }

  /**
   * The terminal compare-and-set: changes the row only while it is active, and sets its
   * metadata from the one stored at that moment (`merge`), in the same transaction. True when it
   * changed the row.
   */
  finishIfActive(
    operationId: string,
    columns: Omit<FinishColumns, 'activityMetadata'>,
    merge: (stored: string | null) => string
  ): boolean {
    return this.db.transaction((tx) => {
      const active = and(
        eq(schema.operationLogs.operationId, operationId),
        inArray(schema.operationLogs.status, [...ACTIVE_STATES])
      );
      const row = tx
        .select({ metadata: schema.operationLogs.activityMetadata })
        .from(schema.operationLogs)
        .where(active)
        .get();
      if (!row) return false;
      tx.update(schema.operationLogs)
        .set({ ...columns, activityMetadata: merge(row.metadata) })
        .where(active)
        .run();
      return true;
    });
  }

  /**
   * Appends a step with the next sequence. At the step caps it stores nothing and marks the
   * parent's metadata `stepsTruncated` through `markTruncated`; with no parent it stores nothing.
   */
  insertStep(
    operationId: string,
    step: Omit<typeof schema.operationLogSteps.$inferInsert, 'operationId' | 'sequence'>,
    markTruncated: (metadata: string | null) => string
  ): StepResult {
    return this.db.transaction((tx) => {
      const parent = tx
        .select({ id: schema.operationLogs.id, metadata: schema.operationLogs.activityMetadata })
        .from(schema.operationLogs)
        .where(eq(schema.operationLogs.operationId, operationId))
        .get();
      if (!parent) return 'no-parent';
      const stats = tx
        .select({
          count: sql<number>`count(*)`,
          last: sql<number>`coalesce(max(${schema.operationLogSteps.sequence}), 0)`,
          bytes: sql<number>`coalesce(sum(length(CAST(coalesce(${schema.operationLogSteps.metadata}, '') AS BLOB)) + length(CAST(${schema.operationLogSteps.phase} AS BLOB)) + length(CAST(coalesce(${schema.operationLogSteps.outcome}, '') AS BLOB))), 0)`
        })
        .from(schema.operationLogSteps)
        .where(eq(schema.operationLogSteps.operationId, operationId))
        .get() ?? { count: 0, last: 0, bytes: 0 };
      const size =
        Buffer.byteLength(step.phase, 'utf8') +
        Buffer.byteLength(step.outcome ?? '', 'utf8') +
        Buffer.byteLength(step.metadata ?? '', 'utf8');
      if (stats.count >= ACTIVITY_BOUNDS.steps || stats.bytes + size > ACTIVITY_BOUNDS.stepBytes) {
        tx.update(schema.operationLogs)
          .set({ activityMetadata: markTruncated(parent.metadata) })
          .where(eq(schema.operationLogs.id, parent.id))
          .run();
        return 'truncated';
      }
      tx.insert(schema.operationLogSteps)
        .values({ ...step, operationId, sequence: stats.last + 1 })
        .run();
      return 'recorded';
    });
  }
}
