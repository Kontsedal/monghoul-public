/**
 * The run coordinator's executor of a ClickHouse Import into Table batch (kind
 * `table-import-batch`), a copy of `postgresqlImportExecutor.ts`. It takes the stored batch
 * (`ClickhouseImportBatches`), registers the receipt (requester `user`, both digests the batch
 * digest) and runs it through `ClickhouseWrites` (`recordedWrite`), so stop, recheck and unknown
 * outcomes are as for any write. No log row (`activity: 'none'`); the message names the code only
 * and the result is marked `TABLE_IMPORT_COMMAND`, so no assistant reads server text that may quote
 * file values.
 */
import type { ClickhouseImportBatchRequest } from '@shared/providers/clickhouse/clickhouseRequest';
import {
  CAPABILITY_UNAVAILABLE,
  PREVIEW_EXPIRED,
  WRITE_DISABLED,
  WRITE_IN_PROGRESS
} from '@shared/providers/providerErrors';
import { CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { SQL_RESULT_VERSION, type SqlResult } from '@shared/providers/sql/sqlResult';
import { TABLE_IMPORT_COMMAND } from '@shared/providers/sql/sqlTableImport';
import { clickhouseTarget } from '../../../operations/activity/clickhouseTarget';
import { logger } from '../../../platform/logger';
import { WRITE_BUSY_TEXT } from '../../providerUnavailable';
import type { ExecutorOutcome, QueryExecutor, QueryRunInput } from '../../run/queryRunCoordinator';
import { withheldErrorMessage } from '../../sql/run/sqlResultSchema';
import { type RecordedWriteDeps, recordedWrite } from '../../sql/writes/sqlRecordedWrite';
import { profileRecheck, READ_ONLY_TEXT } from '../../sql/writes/sqlWriteRules';
import { receiptResult } from '../../writes/writeReceiptResult';
import type { ClickhouseRunProfile } from '../run/clickhouseExecutor';
import type { ClickhouseWriteRun } from '../writes/clickhouseWrites';

/** A stored batch: what the executor runs and what its receipt names. */
export interface PreparedImportBatch {
  database: string;
  name: string;
  /** The statement the run sends in the URL: names only, no value. */
  text: string;
  /** `ddl` for the TRUNCATE of Clear table, then insert. */
  statementClass: 'dml' | 'ddl';
  command: 'INSERT' | 'TRUNCATE';
  /** The rows, TabSeparated; absent for the TRUNCATE. */
  body?: Uint8Array;
  /** The import's settings (`input_format_*`). */
  settings?: Readonly<Record<string, string | number>>;
  /** The batch's time limit. */
  timeLimitMs: number;
}

/** The batches the writer stored for their run, by batch ID. */
export class ClickhouseImportBatches {
  readonly #batches = new Map<string, PreparedImportBatch>();
  put(batchId: string, batch: PreparedImportBatch): void {
    this.#batches.set(batchId, batch);
  }
  get(batchId: string): PreparedImportBatch | undefined {
    return this.#batches.get(batchId);
  }
  delete(batchId: string): void {
    this.#batches.delete(batchId);
  }
}

/** The text of a batch the writer no longer holds. */
const BATCH_GONE_TEXT = 'The import batch is no longer available.';

type ClickhouseImportInput = QueryRunInput<
  ClickhouseImportBatchRequest,
  object,
  ClickhouseRunProfile
>;

export type ClickhouseImportOutcome = ExecutorOutcome<SqlResult>;

export interface ClickhouseImportExecutorDeps extends RecordedWriteDeps<ClickhouseWriteRun> {
  batches: Pick<ClickhouseImportBatches, 'get'>;
  /** The profile's configuration revision now, with no await, or null. */
  currentRevision: (connectionId: string) => number | null;
}

function envelope(input: ClickhouseImportInput, code: string, message: string): SqlResult {
  return {
    version: SQL_RESULT_VERSION,
    providerId: CLICKHOUSE_PROVIDER_ID,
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
function outcomeOf(answer: SqlResult): ClickhouseImportOutcome {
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

export function createClickhouseImportExecutor(
  deps: ClickhouseImportExecutorDeps
): QueryExecutor<
  ClickhouseImportBatchRequest,
  object,
  ClickhouseRunProfile,
  ClickhouseImportOutcome
> {
  const batchOf = (input: ClickhouseImportInput) => deps.batches.get(input.request.batchId);
  const refusal = (input: ClickhouseImportInput, code: string, message: string) => ({
    message,
    result: envelope(input, code, message)
  });

  return {
    providerId: CLICKHOUSE_PROVIDER_ID,
    requestKind: 'table-import-batch',

    describe(input) {
      const batch = batchOf(input);
      return {
        title: batch ? `Import into ${batch.database}.${batch.name}` : 'Import into a table',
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
          { ...receipt, providerId: CLICKHOUSE_PROVIDER_ID },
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
      const result = await recordedWrite<ClickhouseWriteRun>(
        deps,
        {
          operationId: ctx.operationId,
          connectionId: input.profile.id,
          providerId: CLICKHOUSE_PROVIDER_ID,
          requestDigest: input.request.digest,
          submittedDigest: input.request.digest,
          modifiedByUser: false,
          requesterId: 'user',
          targetConnectionId: input.profile.id,
          configRevision: input.configRevision,
          targetDatabase: batch.database,
          sourceTabId: null,
          origin: 'user'
        },
        {
          operationId: ctx.operationId,
          requestDigest: input.request.digest,
          target: input.profile.target,
          database: batch.database,
          text: batch.text,
          statementClass: batch.statementClass,
          command: batch.command,
          resultLimit: input.executionOptions.resultLimit,
          deadlineAt: ctx.deadlineAt,
          signal: ctx.signal,
          timeLimitMs: batch.timeLimitMs,
          ...(batch.body === undefined ? {} : { body: batch.body }),
          ...(batch.settings === undefined ? {} : { settings: batch.settings }),
          beforeSend: () =>
            profileRecheck(deps.currentRevision, input.profile.id, input.configRevision),
          // No COMMIT: a Stop still reaches the KILL after the send.
          onSent: () => ctx.sent?.()
        },
        (code, message) => envelope(input, code, message)
      ).catch((error: unknown) => {
        logger.warn(
          { operationId: ctx.operationId, error: (error as Error)?.message },
          'A ClickHouse import batch failed before its result'
        );
        return envelope(input, 'QUERY_FAILED', withheldErrorMessage('QUERY_FAILED'));
      });
      return outcomeOf(result);
    },

    // No row is made (`activity: 'none'`); the contract needs a start.
    logStart(input) {
      const batch = batchOf(input);
      return {
        providerId: CLICKHOUSE_PROVIDER_ID,
        origin: 'user',
        target: clickhouseTarget(
          { id: input.profile.id, name: input.profile.name, configRevision: input.configRevision },
          input.request.database
        ),
        request: {
          version: 1,
          providerId: CLICKHOUSE_PROVIDER_ID,
          kind: 'sql',
          database: input.request.database,
          schema: null,
          text: batch?.text ?? '',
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
