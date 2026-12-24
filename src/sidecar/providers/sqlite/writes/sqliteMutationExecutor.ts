/**
 * The run coordinator's executor of a SQLite grid batch (kind `row-changes`), as
 * `postgresqlMutationExecutor.ts`. It takes the claimed batch (`SqliteMutations.claim`) by preview
 * ID, registers the receipt and runs it through `SqliteWrites` as one `applyBatch`
 * (`recordedWrite`), publishing into no tab. A committed or unknown batch ends the file's snapshots
 * and broadcasts `providerData:changed`; every outcome sends `providerMutations:complete`. The log
 * row has the placeholder SQL and counts, never a value.
 */
import type { AtomicEvent } from '@shared/events';
import { ROW_CHANGES_COMMAND } from '@shared/providers/postgresql/postgresqlEdit';
import {
  CAPABILITY_UNAVAILABLE,
  PREVIEW_EXPIRED,
  WRITE_DISABLED,
  WRITE_IN_PROGRESS
} from '@shared/providers/providerErrors';
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { SQL_RESULT_VERSION, type SqlResult } from '@shared/providers/sql/sqlResult';
import type { SqliteMutationRequest } from '@shared/providers/sqlite/sqliteRequest';
import { sqliteActivityTarget } from '../../../operations/activity/sqliteTarget';
import { logger } from '../../../platform/logger';
import { WRITE_BUSY_TEXT } from '../../providerUnavailable';
import type { ExecutorOutcome, QueryExecutor, QueryRunInput } from '../../run/queryRunCoordinator';
import { sqlMutationTrack } from '../../sql/run/sqlExecutorParts';
import { withheldErrorMessage } from '../../sql/run/sqlResultSchema';
import { PREVIEW_EXPIRED_TEXT } from '../../sql/writes/sqlMutationStore';
import { type RecordedWriteDeps, recordedWrite } from '../../sql/writes/sqlRecordedWrite';
import {
  PROFILE_CHANGED_TEXT,
  PROFILE_DELETED_TEXT,
  READ_ONLY_TEXT
} from '../../sql/writes/sqlWriteRules';
import { receiptResult } from '../../writes/writeReceiptResult';
import type { SqliteRunProfile } from '../run/sqliteExecutor';
import type { SqliteEditSnapshots } from './sqliteEditSnapshots';
import type { SqliteMutations, SqlitePreparedBatch } from './sqliteMutations';
import type { SqliteWriteRun } from './sqliteWrites';

/** What the route knows of the batch besides the request. */
export interface SqliteMutationPolicy {
  /** The snapshot the batch's tokens came from, for `providerMutations:complete`. */
  snapshotId: string;
}

type SqliteMutationInput = QueryRunInput<
  SqliteMutationRequest,
  SqliteMutationPolicy,
  SqliteRunProfile
>;

export interface SqliteMutationExecutorDeps extends RecordedWriteDeps<SqliteWriteRun> {
  mutations: Pick<SqliteMutations, 'claimed' | 'release'>;
  snapshots: Pick<SqliteEditSnapshots, 'end'>;
  /** The profile's configuration revision now, with no await, or null. */
  currentRevision: (connectionId: string) => number | null;
  /** After a committed or unknown batch: what a SQL write invalidates too. */
  afterWrite: (
    input: { profile: { id: string }; request: { database: string } },
    result: SqlResult
  ) => void;
  broadcast: (event: AtomicEvent) => void;
}

/** The placeholder SQL of a batch, in its order: what the log keeps (no value is in it). */
function sqlitePlaceholderSql(batch: Pick<SqlitePreparedBatch, 'statements'>): string {
  return batch.statements.map((statement) => `${statement.text};`).join('\n');
}

function envelope(input: SqliteMutationInput, code: string, message: string): SqlResult {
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
    command: ROW_CHANGES_COMMAND,
    writeOutcome: 'not-dispatched',
    error: { code, message, retryable: false }
  };
}

/**
 * The outcome of a batch. Its message names the code only: the operations list shows it, and
 * SQLite's message can quote a value. The result keeps the full error for the window that applied.
 */
function outcomeOf(answer: SqlResult): ExecutorOutcome<SqlResult> {
  const result: SqlResult = { ...answer, command: ROW_CHANGES_COMMAND };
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

export function createSqliteMutationExecutor(
  deps: SqliteMutationExecutorDeps
): QueryExecutor<
  SqliteMutationRequest,
  SqliteMutationPolicy,
  SqliteRunProfile,
  ExecutorOutcome<SqlResult>
> {
  const batchOf = (input: SqliteMutationInput) => deps.mutations.claimed(input.request.mutationId);
  const refusal = (input: SqliteMutationInput, code: string, message: string) => ({
    message,
    result: envelope(input, code, message)
  });

  return {
    providerId: SQLITE_PROVIDER_ID,
    requestKind: 'row-changes',

    describe(input) {
      const batch = batchOf(input);
      const count = batch?.statements.length ?? 0;
      return {
        title: batch
          ? `Apply ${count} ${count === 1 ? 'change' : 'changes'} to ${batch.table}`
          : 'Apply changes',
        progress: 'Applying changes…'
      };
    },

    digest: (input) => input.request.digest,

    refuse(input) {
      if (input.profile.target.config.accessMode === 'read-only') {
        return refusal(input, WRITE_DISABLED, READ_ONLY_TEXT);
      }
      if (!batchOf(input)) return refusal(input, PREVIEW_EXPIRED, PREVIEW_EXPIRED_TEXT);
      return undefined;
    },

    isWrite: () => true,

    writeBusy: (input) => refusal(input, WRITE_IN_PROGRESS, WRITE_BUSY_TEXT),

    recorded(input) {
      const receipt = deps.writeReceipts.get(input.operationId);
      if (!receipt) return undefined;
      // The same batch of the user on the same target answers its receipt; else a conflict.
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

    // The result never goes to the tab, so it is never stored.
    storesDocuments: () => false,

    async execute(input, ctx) {
      const { mutationId } = input.request;
      const batch = batchOf(input);
      if (!batch) return outcomeOf(envelope(input, PREVIEW_EXPIRED, PREVIEW_EXPIRED_TEXT));
      try {
        const result = await recordedWrite(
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
            targetDatabase: batch.database,
            sourceTabId: input.tabId ?? null,
            origin: 'user'
          },
          {
            operationId: ctx.operationId,
            requestDigest: input.request.digest,
            target: input.profile.target,
            text: sqlitePlaceholderSql(batch),
            params: [],
            statementClass: 'dml',
            command: ROW_CHANGES_COMMAND,
            resultLimit: input.executionOptions.resultLimit,
            deadlineAt: ctx.deadlineAt,
            signal: ctx.signal,
            beforeSend: () => {
              const now = deps.currentRevision(input.profile.id);
              if (now === null) return PROFILE_DELETED_TEXT;
              return now === input.configRevision ? null : PROFILE_CHANGED_TEXT;
            },
            onSent: () => ctx.sent?.(),
            batch: {
              op: 'applyBatch',
              table: batch.table,
              factsHash: batch.factsHash,
              key: batch.key,
              statements: batch.statements.map((statement) => ({
                kind: statement.kind,
                sql: statement.text,
                values: statement.values,
                ...(statement.row ? { row: statement.row } : {})
              }))
            }
          },
          (code, message) => envelope(input, code, message)
        );
        // A batch commits itself, so it is never `pending`; one would be read as not known.
        const outcome =
          result.writeOutcome === 'pending' ? 'unknown' : (result.writeOutcome ?? 'not-dispatched');
        if (outcome === 'committed' || outcome === 'unknown') {
          // The read's tokens are spent; the file's other snapshots end too.
          deps.snapshots.end(batch.operationId);
          try {
            deps.afterWrite(
              { profile: input.profile, request: { database: batch.database } },
              result
            );
          } catch (error) {
            logger.warn(
              { operationId: ctx.operationId, error: (error as Error)?.message },
              'A grid apply invalidation failed'
            );
          }
        }
        deps.broadcast({
          type: 'providerMutations:complete',
          payload: {
            operationId: ctx.operationId,
            tabId: input.tabId ?? batch.tabId,
            snapshotId: batch.snapshotId,
            outcome
          }
        });
        return outcomeOf(result);
      } finally {
        deps.mutations.release(mutationId);
      }
    },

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
        // The placeholder SQL, as a draft could open it again; no value is in it.
        request: {
          version: 1,
          providerId: SQLITE_PROVIDER_ID,
          kind: 'sql',
          database: input.request.database,
          schema: null,
          text: batch ? sqlitePlaceholderSql(batch) : '',
          parameters: []
        },
        command: ROW_CHANGES_COMMAND
      };
    },

    async logFinish(_input, outcome, { durationMs }) {
      const { result } = outcome;
      const writeOutcome = result.writeOutcome ? { writeOutcome: result.writeOutcome } : {};
      if (outcome.status === 'success') {
        return {
          state: 'success',
          durationMs,
          counts: typeof result.affectedRows === 'string' ? { affected: result.affectedRows } : {},
          ...writeOutcome,
          responseCapture: 'suppressed'
        };
      }
      const code =
        outcome.status === 'cancelled' ? 'QUERY_CANCELLED' : (result.error?.code ?? 'QUERY_FAILED');
      // SQLite's message can quote a value: the code only.
      return {
        state: outcome.status,
        durationMs,
        error: { code, message: withheldErrorMessage(code) },
        ...writeOutcome
      };
    },

    // One `mutation:applied` a batch, with no value.
    track: (_input, outcome, durationMs) =>
      sqlMutationTrack(SQLITE_PROVIDER_ID, outcome, durationMs)
  };
}
