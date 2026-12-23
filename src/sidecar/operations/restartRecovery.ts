/**
 * What a start does with the work a stopped sidecar left. Nothing runs again.
 *
 * The order is the rule. The tabs read the write receipts, so the receipts bind first, and a lost
 * write's tab gets its receipt's outcome, never "Run it again". The tab sweep settles each
 * unfinished receipt: a PostgreSQL write left executing inside its transaction settles rolled
 * back. The log rows end after that, from the settled receipts, so a row says what its tab says.
 */
import { logger } from '../platform/logger';
import type { DrizzleDB } from '../platform/storage/database';
import { createWriteReceipts } from '../providers/writes/providerWriteReceiptsModel';
import type { WorkspaceModel } from '../workspace/workspaceModel';
import { endInterruptedLogs, type OperationLogsService } from './operationLogsService';

export interface RestartRecoveryDeps {
  db: DrizzleDB;
  workspaceModel: Pick<
    WorkspaceModel,
    'providerTabRuns' | 'redisTabRuns' | 'clearStaleExecutingFlags'
  >;
  operationLogs: Pick<OperationLogsService, 'interruptActive'>;
}

/** Runs before any new work begins a log row or marks a tab. It never throws. */
export async function recoverInterruptedWork(deps: RestartRecoveryDeps): Promise<void> {
  const receipts = createWriteReceipts(deps.db);
  // The SQL drafts and the Redis tabs read the same receipts.
  deps.workspaceModel.providerTabRuns.bindWriteReceipts(receipts);
  deps.workspaceModel.redisTabRuns.bindWriteReceipts(receipts);
  try {
    const cleared = await deps.workspaceModel.clearStaleExecutingFlags();
    if (cleared > 0) logger.info({ count: cleared }, 'Cleared stale tab execution flags');
  } catch (err) {
    logger.warn({ err }, 'Failed to clear stale tab execution flags');
  }
  endInterruptedLogs(deps.operationLogs, receipts);
}
