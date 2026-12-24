/**
 * A SQL write's result from its receipt alone. A repeated operation ID the
 * registry no longer keeps, and a tab whose write a stopped sidecar left, answer from the receipt:
 * it holds the outcome, the command tag and the count, and no row. Nothing runs again.
 */

import { isClickhouseMutationCommand } from '@shared/providers/clickhouse/clickhouseReviewReasons';
import {
  WRITE_NOT_SENT,
  WRITE_OUTCOME_UNKNOWN,
  WRITE_ROLLED_BACK
} from '@shared/providers/providerErrors';
import { isSqlProviderId, type SqlProviderId } from '@shared/providers/sql/sqlRequest';
import {
  SQL_RESULT_VERSION,
  type SqlResult,
  WRITE_OUTCOME_UNKNOWN_TEXT
} from '@shared/providers/sql/sqlResult';
import type { WriteOutcomePhase, WriteReceiptPhase } from '@shared/providers/writeReceipts';

/** The text of a write the database rolled back, read from its receipt. */
export const RECORDED_ROLLED_BACK_TEXT = 'The database rolled this write back. Nothing changed.';
/** The text of a write that never reached the database, read from its receipt. */
export const RECORDED_NOT_SENT_TEXT = 'This write was not sent to the database. Nothing changed.';

/**
 * ClickHouse's text of a write that changed nothing, read from its receipt: ClickHouse has no
 * rollback, so its `rolled-back` receipt is a write the server refused before it started, or one
 * that was not sent.
 */
export const CLICKHOUSE_RECORDED_REFUSED_TEXT =
  'This write changed no data: it was not sent, or ClickHouse refused it before it started.';

/**
 * ClickHouse's text of a write whose outcome its receipt does not know. The receipt keeps no
 * reason, so the text says what holds for every such write: there is no COMMIT, the server may
 * still run it, and part of it may be saved.
 */
export const CLICKHOUSE_RECORDED_UNKNOWN_TEXT =
  'Monghoul did not get the end of this write. ClickHouse has no transactions and the server may still run it, so part of it may be saved. Check the data before you run it again.';

/**
 * The outcome a receipt stands for after a restart: a write
 * that only registered was not sent; one that started may have committed, so it is unknown.
 */
export function recoveredPhase(phase: WriteReceiptPhase): WriteOutcomePhase {
  if (phase === 'registered') return 'not-dispatched';
  if (phase === 'executing' || phase === 'commit-pending') return 'unknown';
  return phase;
}

/**
 * The result of a stored receipt, or null for a receipt of an engine this build does not know: a
 * newer build's receipt never reads as a PostgreSQL write. The readers
 * of stored receipts (MCP's result read, a lost tab run) take this one.
 */
export function storedReceiptResult(
  receipt: Omit<Parameters<typeof receiptResult>[0], 'providerId'> & { providerId: string },
  run: { resultLimit: number; requestRevision?: number }
): SqlResult | null {
  const { providerId } = receipt;
  return isSqlProviderId(providerId) ? receiptResult({ ...receipt, providerId }, run) : null;
}

/** The command tags of DDL; any other tag is a data change. */
const DDL_COMMANDS = new Set([
  'CREATE',
  'ALTER',
  'DROP',
  'COMMENT',
  // The classifier's other ddl tags: TRUNCATE TABLE, and the maintenance commands.
  'TRUNCATE',
  'ANALYZE',
  'REINDEX',
  'REFRESH',
  'CLUSTER'
]);

/**
 * ClickHouse's DDL commands (its classifier's `ddl` class): a mutation, `ALTER
 * TABLE UPDATE` or `DELETE`, is a data change although it starts with ALTER.
 */
const CLICKHOUSE_DDL_COMMANDS = new Set([
  'CREATE',
  'ALTER',
  'DROP',
  'TRUNCATE',
  'RENAME',
  'EXCHANGE',
  'OPTIMIZE'
]);

/**
 * Whether a receipt's command is DDL, by its engine's classifier. A receipt that ended with no
 * command (a throw after the point of no return) takes the run's own class when the caller knows
 * it, else it reads as a data change.
 */
function isDdl(
  providerId: SqlProviderId,
  command: string | null,
  runClass: 'dml' | 'ddl' | undefined
): boolean {
  if (command === null) return runClass === 'ddl';
  const first = command.split(' ')[0] ?? '';
  if (providerId !== 'clickhouse') return DDL_COMMANDS.has(first);
  if (isClickhouseMutationCommand(command)) return false;
  return CLICKHOUSE_DDL_COMMANDS.has(first);
}

/**
 * The result a receipt stands for. The receipt's engine is a SQL engine this build knows: a
 * caller that reads a stored receipt checks it first (`isSqlProviderId`), and answers no result
 * for another one.
 */
export function receiptResult(
  receipt: {
    operationId: string;
    /** The receipt's engine. */
    providerId: SqlProviderId;
    requestDigest: string;
    phase: WriteReceiptPhase;
    command: string | null;
    affectedRows: string | null;
    createdAt: number;
  },
  run: {
    resultLimit: number;
    requestRevision?: number;
    /** The class of the run that wrote the receipt, for a receipt with no command. */
    statementClass?: 'dml' | 'ddl';
  }
): SqlResult {
  const outcome = recoveredPhase(receipt.phase);
  const clickhouse = receipt.providerId === 'clickhouse';
  const base = {
    version: SQL_RESULT_VERSION as typeof SQL_RESULT_VERSION,
    providerId: receipt.providerId,
    operationId: receipt.operationId,
    requestDigest: receipt.requestDigest,
    executedAt: new Date(receipt.createdAt).toISOString(),
    executionTimeMs: 0,
    connectionTimeMs: 0,
    resultLimit: run.resultLimit,
    statementClass: isDdl(receipt.providerId, receipt.command, run.statementClass)
      ? ('ddl' as const)
      : ('dml' as const),
    ...(run.requestRevision === undefined ? {} : { requestRevision: run.requestRevision })
  };
  if (outcome === 'committed') {
    // A receipt keeps no row: the result is the command and its count.
    const command = receipt.command ?? 'COMMIT';
    return {
      ...base,
      status: 'success',
      command,
      payload: { kind: 'command', command, affectedRows: receipt.affectedRows },
      affectedRows: receipt.affectedRows,
      writeOutcome: 'committed'
    };
  }
  if (outcome === 'unknown') {
    return {
      ...base,
      status: 'unknown',
      writeOutcome: 'unknown',
      error: {
        code: WRITE_OUTCOME_UNKNOWN,
        // ClickHouse has no COMMIT: PostgreSQL's words would name one.
        message: clickhouse ? CLICKHOUSE_RECORDED_UNKNOWN_TEXT : WRITE_OUTCOME_UNKNOWN_TEXT,
        retryable: false
      }
    };
  }
  const rolledBack = outcome === 'rolled-back';
  const rolledBackText = clickhouse ? CLICKHOUSE_RECORDED_REFUSED_TEXT : RECORDED_ROLLED_BACK_TEXT;
  return {
    ...base,
    status: 'error',
    writeOutcome: outcome,
    error: rolledBack
      ? { code: WRITE_ROLLED_BACK, message: rolledBackText, retryable: false }
      : { code: WRITE_NOT_SENT, message: RECORDED_NOT_SENT_TEXT, retryable: false }
  };
}
