/**
 * The rows of `provider_write_receipts`.
 * Only `ProviderWriteReceiptsModel` calls it. Each write is one synchronous transaction, so a
 * check and the write it guards see the same row: a transition is a compare-and-set on the phase.
 */
import {
  UNFINISHED_WRITE_PHASES,
  type WriteReceipt,
  type WriteReceiptPhase
} from '@shared/providers/writeReceipts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { DrizzleDB } from '../../platform/storage/database';
import * as schema from '../../platform/storage/schema';

type Row = typeof schema.providerWriteReceipts.$inferSelect;

/**
 * The unfinished phases as SQL literals. SQLite uses the partial index only when the query's
 * condition is the index's own text, and a bound parameter is not.
 */
const UNFINISHED_CONDITION = sql.raw(
  `phase IN (${UNFINISHED_WRITE_PHASES.map((phase) => `'${phase}'`).join(', ')})`
);

function receiptOf(row: Row): WriteReceipt {
  return {
    operationId: row.operationId,
    connectionId: row.connectionId,
    providerId: row.providerId,
    requestDigest: row.requestDigest,
    submittedDigest: row.submittedDigest,
    modifiedByUser: row.modifiedByUser === 1,
    ...(row.inTransaction === 1 ? { transaction: true as const } : {}),
    // A value that is not `user` reads as the less trusted principal.
    requesterId: row.requesterId === 'user' ? 'user' : 'mcp',
    targetConnectionId: row.targetConnectionId,
    configRevision: row.configRevision,
    targetDatabase: row.targetDatabase,
    sourceTabId: row.sourceTabId,
    origin: row.origin,
    phase: row.phase,
    command: row.command,
    affectedRows: row.affectedRows,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

/** The columns a transition may set beside the phase. */
export interface TransitionColumns {
  command?: string | null;
  affectedRows?: string | null;
}

export class ProviderWriteReceiptsRepository {
  private db: DrizzleDB;
  constructor(db: DrizzleDB) {
    this.db = db;
  }

  /**
   * Inserts a new receipt, or answers the stored one when its operation ID exists: the caller
   * decides whether that is the same request or a conflict. Nothing is overwritten.
   */
  insert(receipt: WriteReceipt): { inserted: true } | { inserted: false; stored: WriteReceipt } {
    return this.db.transaction((tx) => {
      const stored = tx
        .select()
        .from(schema.providerWriteReceipts)
        .where(eq(schema.providerWriteReceipts.operationId, receipt.operationId))
        .get();
      if (stored) return { inserted: false, stored: receiptOf(stored) };
      tx.insert(schema.providerWriteReceipts)
        .values({
          ...receipt,
          modifiedByUser: receipt.modifiedByUser ? 1 : 0,
          inTransaction: receipt.transaction ? 1 : 0
        })
        .run();
      return { inserted: true };
    });
  }

  /** Moves a receipt to `to` only from one of `from`; answers whether it moved. */
  transition(
    operationId: string,
    from: readonly WriteReceiptPhase[],
    to: WriteReceiptPhase,
    columns: TransitionColumns,
    at: number
  ): boolean {
    return this.db.transaction((tx) => {
      const where = and(
        eq(schema.providerWriteReceipts.operationId, operationId),
        inArray(schema.providerWriteReceipts.phase, [...from])
      );
      const row = tx
        .select({ phase: schema.providerWriteReceipts.phase })
        .from(schema.providerWriteReceipts)
        .where(where)
        .get();
      if (!row) return false;
      tx.update(schema.providerWriteReceipts)
        .set({ phase: to, ...columns, updatedAt: at })
        .where(where)
        .run();
      return true;
    });
  }

  get(operationId: string): WriteReceipt | null {
    const row = this.db
      .select()
      .from(schema.providerWriteReceipts)
      .where(eq(schema.providerWriteReceipts.operationId, operationId))
      .get();
    return row ? receiptOf(row) : null;
  }

  /** Every receipt a write has not finished, oldest first: what a restart settles. */
  unfinished(): WriteReceipt[] {
    return this.db
      .select()
      .from(schema.providerWriteReceipts)
      .where(UNFINISHED_CONDITION)
      .orderBy(asc(schema.providerWriteReceipts.updatedAt))
      .all()
      .map(receiptOf);
  }

  /** The receipts of a target, newest first, at most `limit`. */
  forTarget(targetConnectionId: string, targetDatabase: string, limit: number): WriteReceipt[] {
    return this.db
      .select()
      .from(schema.providerWriteReceipts)
      .where(
        and(
          eq(schema.providerWriteReceipts.targetConnectionId, targetConnectionId),
          eq(schema.providerWriteReceipts.targetDatabase, targetDatabase)
        )
      )
      .orderBy(desc(schema.providerWriteReceipts.createdAt))
      .limit(limit)
      .all()
      .map(receiptOf);
  }
}
