/**
 * One write with its durable receipt: the receipt registers, then the engine's write executor runs
 * the write with the receipt's steps. A free-form SQL write, a grid batch and an import batch of
 * every engine go through here, so they keep one receipt order and one answer for a throw after
 * the point of no return (PostgreSQL's COMMIT, ClickHouse's send).
 */

import { REQUEST_CONFLICT, WRITE_NOT_RECORDED } from '@shared/providers/providerErrors';
import type { SqlProviderId } from '@shared/providers/sql/sqlRequest';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { WriteOutcomePhase } from '@shared/providers/writeReceipts';
import { logger } from '../../../platform/logger';
import type {
  ProviderWriteReceiptsModel,
  ReceiptRegistration
} from '../../writes/providerWriteReceiptsModel';
import { receiptResult } from '../../writes/writeReceiptResult';

/** A write whose receipt could not be registered: nothing was sent. */
export const RECEIPT_NOT_REGISTERED_TEXT = 'The write was not sent: its record could not be saved.';

/** A write's receipt steps, bound to its operation: the caller registered it. */
export interface WriteReceiptSteps {
  markExecuting(): boolean;
  markCommitPending(): boolean;
  settle(
    outcome: WriteOutcomePhase,
    facts?: { command?: string | null; affectedRows?: string | null }
  ): boolean;
}

/** What every engine's write run carries for the receipt and its answer. */
export interface SqlWriteRunBase {
  receipt: WriteReceiptSteps;
  resultLimit: number;
  requestRevision?: number;
  /** The write's class: a throw after the point of no return keeps it. */
  statementClass?: 'dml' | 'ddl';
}

/** An engine's write executor: it runs one write and never throws before its point of no return. */
export interface SqlWriteRunner<R extends SqlWriteRunBase> {
  run(run: R): Promise<SqlResult>;
}

export interface RecordedWriteDeps<R extends SqlWriteRunBase> {
  writes: SqlWriteRunner<R>;
  writeReceipts: Pick<
    ProviderWriteReceiptsModel,
    'register' | 'markExecuting' | 'markCommitPending' | 'settle' | 'get'
  >;
}

/**
 * Registers the receipt and runs the write. A throw is possible only after the point of no return,
 * so its outcome is the receipt's, or unknown. `notSent` builds the result of a write that never
 * reached the server; it never throws. The engine is the registration's.
 */
export async function recordedWrite<R extends SqlWriteRunBase>(
  deps: RecordedWriteDeps<R>,
  registration: ReceiptRegistration,
  run: Omit<R, 'receipt'>,
  notSent: (code: string, message: string) => SqlResult
): Promise<SqlResult> {
  const receipts = deps.writeReceipts;
  const { operationId } = registration;
  // A SQL write's receipt names its SQL engine.
  const providerId = registration.providerId as SqlProviderId;
  let registered: boolean;
  try {
    registered = receipts.register(registration).registered;
  } catch (error) {
    logger.warn({ operationId, error: (error as Error)?.message }, 'A write receipt failed');
    return notSent(WRITE_NOT_RECORDED, RECEIPT_NOT_REGISTERED_TEXT);
  }
  // The coordinator answered an ID with a receipt from it; one here came in between.
  if (!registered) return notSent(REQUEST_CONFLICT, 'Another write holds this operation ID.');
  try {
    return await deps.writes.run({
      ...run,
      receipt: {
        markExecuting: () => receipts.markExecuting(operationId),
        markCommitPending: () => receipts.markCommitPending(operationId),
        settle: (outcome, facts) => receipts.settle(operationId, outcome, facts)
      }
    } as R);
  } catch (error) {
    logger.error(
      { operationId, error: (error as Error)?.message },
      'A write ended after its point of no return'
    );
    let stored: ReturnType<typeof receipts.get> = null;
    try {
      receipts.settle(operationId, 'unknown');
      stored = receipts.get(operationId);
    } catch {
      // The receipt store failed too: the outcome stays unknown.
    }
    return receiptResult(
      stored
        ? { ...stored, providerId }
        : {
            operationId,
            providerId,
            requestDigest: registration.requestDigest,
            phase: 'unknown',
            command: null,
            affectedRows: null,
            createdAt: Date.now()
          },
      {
        resultLimit: run.resultLimit,
        ...(run.requestRevision === undefined ? {} : { requestRevision: run.requestRevision }),
        // The receipt has no command yet: DDL keeps its class, so its effects mark the catalog.
        ...(run.statementClass === undefined ? {} : { statementClass: run.statementClass })
      }
    );
  }
}
