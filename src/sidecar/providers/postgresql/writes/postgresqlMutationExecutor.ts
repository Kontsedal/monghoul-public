/**
 * The run coordinator's executor of a grid batch (kind `row-changes`). It takes the claimed batch
 * (`PostgresqlMutations.claim`) by preview ID, registers the receipt (requester `user`, both
 * digests the batch digest) and runs it through `PostgresqlWrites` with `mutationBody`, so stop,
 * recheck, commit and unknown outcomes are as for any write. It publishes into no tab (the tab
 * keeps the edited result). A committed or unknown batch ends the database's snapshots and
 * broadcasts `providerData:changed`; every outcome sends `providerMutations:complete`. The log row
 * has the placeholder SQL and counts, never a value.
 */
import type { AtomicEvent } from '@shared/events';
import { ROW_CHANGES_COMMAND } from '@shared/providers/postgresql/postgresqlEdit';
import type { PostgresqlMutationRequest } from '@shared/providers/postgresql/postgresqlRequest';
import {
  CAPABILITY_UNAVAILABLE,
  PREVIEW_EXPIRED,
  WRITE_DISABLED,
  WRITE_IN_PROGRESS
} from '@shared/providers/providerErrors';
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import { SQL_RESULT_VERSION, type SqlResult } from '@shared/providers/sql/sqlResult';
import { postgresqlTarget } from '../../../operations/activity/postgresqlTarget';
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
import type { PostgresqlRunProfile } from '../run/postgresqlExecutor';
import type { PostgresqlEditSnapshots } from './postgresqlEditSnapshots';
import { mutationBody } from './postgresqlMutationApply';
import type { PostgresqlMutations, PreparedBatch } from './postgresqlMutations';
import type { PostgresqlWriteRun } from './postgresqlWrites';

/** What the route knows of the batch besides the request. */
export interface PostgresqlMutationPolicy {
  /** The snapshot the batch's tokens came from, for `providerMutations:complete`. */
  snapshotId: string;
}

type PostgresqlMutationInput = QueryRunInput<
  PostgresqlMutationRequest,
  PostgresqlMutationPolicy,
  PostgresqlRunProfile
>;

export type PostgresqlMutationOutcome = ExecutorOutcome<SqlResult>;

export interface PostgresqlMutationExecutorDeps extends RecordedWriteDeps<PostgresqlWriteRun> {
  mutations: Pick<PostgresqlMutations, 'claimed' | 'release'>;
  snapshots: Pick<PostgresqlEditSnapshots, 'end'>;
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
function placeholderSql(batch: Pick<PreparedBatch, 'statements'>): string {
  return batch.statements.map((statement) => `${statement.text};`).join('\n');
}

function envelope(input: PostgresqlMutationInput, code: string, message: string): SqlResult {
  return {
    version: SQL_RESULT_VERSION,
    providerId: POSTGRESQL_PROVIDER_ID,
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
 * The outcome of a batch. Its message names the code only: the operations list shows it, and a
 * database message can quote a draft value. The result keeps the full error for the window that
 * applied.
 */
function outcomeOf(answer: SqlResult): PostgresqlMutationOutcome {
  // Every result of a batch names it, also a refused or a rolled-back one: the MCP read of an
  // operation withholds it by this mark.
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

/**
 * A batch's error has no place in one text: the statement it names is in the preview, by its
 * `changeIndex`, so the run's joined text gives no position.
 */
function withoutPosition(result: SqlResult): SqlResult {
  if (result.error?.position === undefined) return result;
  const { position: _position, ...error } = result.error;
  return { ...result, error };
}

export function createPostgresqlMutationExecutor(
  deps: PostgresqlMutationExecutorDeps
): QueryExecutor<
  PostgresqlMutationRequest,
  PostgresqlMutationPolicy,
  PostgresqlRunProfile,
  PostgresqlMutationOutcome
> {
  const batchOf = (input: PostgresqlMutationInput) =>
    deps.mutations.claimed(input.request.mutationId);
  const refusal = (input: PostgresqlMutationInput, code: string, message: string) => ({
    message,
    result: envelope(input, code, message)
  });

  return {
    providerId: POSTGRESQL_PROVIDER_ID,
    requestKind: 'row-changes',

    describe(input) {
      const batch = batchOf(input);
      const count = batch?.statements.length ?? 0;
      return {
        title: batch
          ? `Apply ${count} ${count === 1 ? 'change' : 'changes'} to ${batch.relation.schema}.${batch.relation.name}`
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
      // The receipt of this executor's own run: its engine is PostgreSQL.
      return outcomeOf(
        receiptResult(
          { ...receipt, providerId: POSTGRESQL_PROVIDER_ID },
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
        const result = withoutPosition(
          await recordedWrite(
            deps,
            {
              operationId: ctx.operationId,
              connectionId: input.profile.id,
              providerId: POSTGRESQL_PROVIDER_ID,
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
              database: batch.database,
              schema: null,
              text: placeholderSql(batch),
              statementClass: 'dml',
              command: ROW_CHANGES_COMMAND,
              resultLimit: input.executionOptions.resultLimit,
              deadlineAt: ctx.deadlineAt,
              signal: ctx.signal,
              beforeCommit: () => {
                const now = deps.currentRevision(input.profile.id);
                if (now === null) return PROFILE_DELETED_TEXT;
                return now === input.configRevision ? null : PROFILE_CHANGED_TEXT;
              },
              onCommitSent: () => ctx.committing(),
              body: mutationBody(batch, () => deps.snapshots.end(batch.operationId))
            },
            (code, message) => envelope(input, code, message)
          )
        );
        // A batch commits itself, so it is never `pending`; one would be read as not known.
        const outcome =
          result.writeOutcome === 'pending' ? 'unknown' : (result.writeOutcome ?? 'not-dispatched');
        if (outcome === 'committed' || outcome === 'unknown') {
          // The read's tokens are spent; its database's other snapshots end too.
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
        providerId: POSTGRESQL_PROVIDER_ID,
        origin: 'user',
        target: postgresqlTarget(
          { id: input.profile.id, name: input.profile.name, configRevision: input.configRevision },
          input.request.database,
          batch?.relation.schema ?? null
        ),
        // The placeholder SQL, as a draft could open it again; no value is in it.
        request: {
          version: 1,
          providerId: POSTGRESQL_PROVIDER_ID,
          kind: 'sql',
          database: input.request.database,
          schema: null,
          text: batch ? placeholderSql(batch) : '',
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
          // The RETURNING rows hold values: they never go to the log.
          responseCapture: 'suppressed'
        };
      }
      const code =
        outcome.status === 'cancelled' ? 'QUERY_CANCELLED' : (result.error?.code ?? 'QUERY_FAILED');
      // A database message can quote a value ("invalid input syntax ... "): the code only.
      return {
        state: outcome.status,
        durationMs,
        error: { code, message: withheldErrorMessage(code) },
        ...writeOutcome
      };
    },

    // One `mutation:applied` a batch, with no value.
    track: (_input, outcome, durationMs) =>
      sqlMutationTrack(POSTGRESQL_PROVIDER_ID, outcome, durationMs)
  };
}
