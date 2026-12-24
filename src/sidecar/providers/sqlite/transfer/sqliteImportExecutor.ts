/**
 * The run coordinator's executor of a SQLite Import into Table batch (kind `table-import-batch`), a
 * copy of `clickhouseImportExecutor.ts`. It takes the stored batch (`SqliteImportBatches`),
 * registers the receipt (requester `user`, both digests the batch digest) and runs it through
 * `SqliteWrites` as one `importRows` (`recordedWrite`). No log row (`activity: 'none'`); the
 * message names the code only and the result is marked `TABLE_IMPORT_COMMAND`, so no assistant
 * reads SQLite text quoting file values.
 */
import {
  CAPABILITY_UNAVAILABLE,
  PREVIEW_EXPIRED,
  WRITE_DISABLED,
  WRITE_IN_PROGRESS
} from '@shared/providers/providerErrors';
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { SQL_RESULT_VERSION, type SqlResult } from '@shared/providers/sql/sqlResult';
import { TABLE_IMPORT_COMMAND } from '@shared/providers/sql/sqlTableImport';
import { quoteSqliteName } from '@shared/providers/sqlite/sqliteQuote';
import type { SqliteImportBatchRequest } from '@shared/providers/sqlite/sqliteRequest';
import { sqliteActivityTarget } from '../../../operations/activity/sqliteTarget';
import { logger } from '../../../platform/logger';
import { WRITE_BUSY_TEXT } from '../../providerUnavailable';
import type { ExecutorOutcome, QueryExecutor, QueryRunInput } from '../../run/queryRunCoordinator';
import { withheldErrorMessage } from '../../sql/run/sqlResultSchema';
import { type RecordedWriteDeps, recordedWrite } from '../../sql/writes/sqlRecordedWrite';
import { profileRecheck, READ_ONLY_TEXT } from '../../sql/writes/sqlWriteRules';
import { receiptResult } from '../../writes/writeReceiptResult';
import type { SqliteRunProfile } from '../run/sqliteExecutor';
import type { SqliteWriteRun } from '../writes/sqliteWrites';

/** A stored batch: what the executor runs and what its receipt names. */
export interface PreparedSqliteImportBatch {
  table: string;
  /** The table's facts hash at the describe. */
  factsHash: string;
  /** Clear table, then insert: the batch's DELETE first. */
  clear: boolean;
  /** The INSERT of one row: names and placeholders only, no value. */
  text: string;
  /** A BLOB value is its hex. */
  rows: (string | number | null | { hex: string })[][];
}

/** The batches the writer stored for their run, by batch ID. */
export class SqliteImportBatches {
  readonly #batches = new Map<string, PreparedSqliteImportBatch>();
  put(batchId: string, batch: PreparedSqliteImportBatch): void {
    this.#batches.set(batchId, batch);
  }
  get(batchId: string): PreparedSqliteImportBatch | undefined {
    return this.#batches.get(batchId);
  }
  delete(batchId: string): void {
    this.#batches.delete(batchId);
  }
}

/** The text of a batch the writer no longer holds. */
const BATCH_GONE_TEXT = 'The import batch is no longer available.';

type SqliteImportInput = QueryRunInput<SqliteImportBatchRequest, object, SqliteRunProfile>;

export type SqliteImportOutcome = ExecutorOutcome<SqlResult>;

export interface SqliteImportExecutorDeps extends RecordedWriteDeps<SqliteWriteRun> {
  batches: Pick<SqliteImportBatches, 'get'>;
  /** The profile's configuration revision now, with no await, or null. */
  currentRevision: (connectionId: string) => number | null;
}

/** The text a batch's receipt and the log keep: the DELETE of Clear table, then the INSERT. */
const importBatchText = (batch: Pick<PreparedSqliteImportBatch, 'table' | 'clear' | 'text'>) =>
  batch.clear ? `DELETE FROM main.${quoteSqliteName(batch.table)};\n${batch.text}` : batch.text;

function envelope(input: SqliteImportInput, code: string, message: string): SqlResult {
  return {
    version: SQL_RESULT_VERSION,
    providerId: SQLITE_PROVIDER_ID,
    operationId: input.operationId,
    requestDigest: input.request.digest,
    status: 'error',
    executedAt: new Date().toISOString(),
    executionTimeMs: 0,
    connectionTimeMs: 0,
    resultLimit: input.executionOptions.resultLimit,
    statementClass: 'dml',
    command: TABLE_IMPORT_COMMAND,
    writeOutcome: 'not-dispatched',
    error: { code, message, retryable: false }
  };
}

/** The outcome of a batch: its message names the code only (see the header). */
function outcomeOf(answer: SqlResult): SqliteImportOutcome {
  const result: SqlResult = { ...answer, command: TABLE_IMPORT_COMMAND };
  if (result.status === 'success') return { status: 'success', result };
  return {
    status: result.status,
    result,
    message:
      result.status === 'cancelled'
        ? 'Operation cancelled'
        : withheldErrorMessage(result.error?.code ?? 'QUERY_FAILED')
  };
}

export function createSqliteImportExecutor(
  deps: SqliteImportExecutorDeps
): QueryExecutor<SqliteImportBatchRequest, object, SqliteRunProfile, SqliteImportOutcome> {
  const batchOf = (input: SqliteImportInput) => deps.batches.get(input.request.batchId);
  const refusal = (input: SqliteImportInput, code: string, message: string) => ({
    message,
    result: envelope(input, code, message)
  });

  return {
    providerId: SQLITE_PROVIDER_ID,
    requestKind: 'table-import-batch',

    describe(input) {
      const batch = batchOf(input);
      return {
        title: batch ? `Import into ${batch.table}` : 'Import into a table',
        progress: 'Importing…'
      };
    },

    digest: (input) => input.request.digest,

    refuse(input) {
      if (input.profile.target.config.accessMode === 'read-only') {
        return refusal(input, WRITE_DISABLED, READ_ONLY_TEXT);
      }
      if (!batchOf(input)) return refusal(input, PREVIEW_EXPIRED, BATCH_GONE_TEXT);
      return undefined;
    },

    isWrite: () => true,

    writeBusy: (input) => refusal(input, WRITE_IN_PROGRESS, WRITE_BUSY_TEXT),

    recorded(input) {
      const receipt = deps.writeReceipts.get(input.operationId);
      if (!receipt) return undefined;
      const same =
        receipt.submittedDigest === input.request.digest &&
        receipt.requesterId === 'user' &&
        receipt.targetConnectionId === input.profile.id &&
        receipt.targetDatabase === input.request.database;
      if (!same) return 'conflict';
      return outcomeOf(
        receiptResult(
          { ...receipt, providerId: SQLITE_PROVIDER_ID },
          { resultLimit: input.executionOptions.resultLimit }
        )
      );
    },

    refusalResult: (input, message) => envelope(input, CAPABILITY_UNAVAILABLE, message),

    failedResult: (input, message) => envelope(input, 'QUERY_FAILED', message),

    storesDocuments: () => false,

    async execute(input, ctx) {
      const batch = batchOf(input);
      if (!batch) return outcomeOf(envelope(input, PREVIEW_EXPIRED, BATCH_GONE_TEXT));
      const result = await recordedWrite<SqliteWriteRun>(
        deps,
        {
          operationId: ctx.operationId,
          connectionId: input.profile.id,
          providerId: SQLITE_PROVIDER_ID,
          requestDigest: input.request.digest,
          submittedDigest: input.request.digest,
          modifiedByUser: false,
          requesterId: 'user',
          targetConnectionId: input.profile.id,
          configRevision: input.configRevision,
          targetDatabase: input.request.database,
          sourceTabId: null,
          origin: 'user'
        },
        {
          operationId: ctx.operationId,
          requestDigest: input.request.digest,
          target: input.profile.target,
          text: importBatchText(batch),
          params: [],
          statementClass: 'dml',
          command: 'INSERT',
          resultLimit: input.executionOptions.resultLimit,
          deadlineAt: ctx.deadlineAt,
          signal: ctx.signal,
          beforeSend: () =>
            profileRecheck(deps.currentRevision, input.profile.id, input.configRevision),
          onSent: () => ctx.sent?.(),
          batch: {
            op: 'importRows',
            table: batch.table,
            factsHash: batch.factsHash,
            clear: batch.clear,
            sql: batch.text,
            rows: batch.rows
          }
        },
        (code, message) => envelope(input, code, message)
      ).catch((error: unknown) => {
        logger.warn(
          { operationId: ctx.operationId, error: (error as Error)?.message },
          'A SQLite import batch failed before its result'
        );
        return envelope(input, 'QUERY_FAILED', withheldErrorMessage('QUERY_FAILED'));
      });
      // A batch commits itself, so it is never `pending`; one would be read as not known.
      return outcomeOf(
        result.writeOutcome === 'pending' ? { ...result, writeOutcome: 'unknown' } : result
      );
    },

    // No row is made (`activity: 'none'`); the contract needs a start.
    logStart(input) {
      const batch = batchOf(input);
      return {
        providerId: SQLITE_PROVIDER_ID,
        origin: 'user',
        target: sqliteActivityTarget({
          id: input.profile.id,
          name: input.profile.name,
          configRevision: input.configRevision
        }),
        request: {
          version: 1,
          providerId: SQLITE_PROVIDER_ID,
          kind: 'sql',
          database: input.request.database,
          schema: null,
          text: batch ? importBatchText(batch) : '',
          parameters: []
        },
        command: TABLE_IMPORT_COMMAND
      };
    },

    async logFinish(_input, outcome, { durationMs }) {
      const code =
        outcome.status === 'success'
          ? null
          : outcome.status === 'cancelled'
            ? 'QUERY_CANCELLED'
            : (outcome.result.error?.code ?? 'QUERY_FAILED');
      return code === null
        ? { state: 'success', durationMs, responseCapture: 'suppressed' }
        : {
            state: outcome.status,
            durationMs,
            error: { code, message: withheldErrorMessage(code) }
          };
    },

    track() {}
  };
}
