/**
 * The parts every SQL engine's executor shares: the error envelope of a run that
 * never reached the server, the outcome of a result, the end of the log row, and telemetry. They
 * were PostgreSQL's; ClickHouse's executor takes the same, so the log rows and the
 * events of both engines read alike.
 */
import type { SqlStatementClass } from '@shared/providers/sql/sqlAnalysis';
import type { SqlProviderId } from '@shared/providers/sql/sqlRequest';
import { SQL_RESULT_VERSION, type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import type { OperationLogsModel } from '../../../operations/operationLogsModel';
import type { ActivityFinish } from '../../../operations/operationLogsService';
import {
  docCountBucket,
  durationBucket,
  errorCategory,
  getTelemetry,
  TelemetryEvents
} from '../../../telemetry';
import type { ExecutorOutcome } from '../../run/queryRunTypes';
import { withheldErrorMessage } from './sqlResultSchema';

/** What the shared parts read of a SQL run's input. */
export interface SqlRunFacts {
  operationId: string;
  origin: 'user' | 'mcp';
  executionOptions: { resultLimit: number };
  policy: { statementClass: SqlStatementClass; requestRevision?: number };
  profile: { storeResultDocs: 'on' | 'off' };
}

/** An error result of a run that never reached the server; a write's says it was not sent. */
export function sqlErrorEnvelope(
  providerId: SqlProviderId,
  requestDigest: string,
  input: SqlRunFacts,
  code: string,
  message: string
): SqlResult {
  const { statementClass } = input.policy;
  const write = statementClass === 'dml' || statementClass === 'ddl';
  return {
    version: SQL_RESULT_VERSION,
    providerId,
    operationId: input.operationId,
    requestDigest,
    status: 'error',
    executedAt: new Date().toISOString(),
    executionTimeMs: 0,
    connectionTimeMs: 0,
    resultLimit: input.executionOptions.resultLimit,
    statementClass: write ? statementClass : 'read',
    ...(input.policy.requestRevision === undefined
      ? {}
      : { requestRevision: input.policy.requestRevision }),
    ...(write ? { writeOutcome: 'not-dispatched' as const } : {}),
    error: { code, message, retryable: false }
  };
}

/** The outcome of a result, with its failure text when it did not succeed. */
export function sqlOutcomeOf(result: SqlResult): ExecutorOutcome<SqlResult> {
  if (result.status === 'success') return { status: result.status, result };
  return { status: result.status, result, message: result.error?.message ?? 'Operation cancelled' };
}

/** The end of a SQL run's log row. */
export async function sqlLogFinish(
  operationLogsModel: Pick<OperationLogsModel, 'prepareQueryResponse'> | undefined,
  input: SqlRunFacts,
  outcome: ExecutorOutcome<SqlResult>,
  { durationMs, superseded }: { durationMs: number; superseded: boolean }
): Promise<ActivityFinish> {
  const { result } = outcome;
  if (outcome.status === 'success') {
    const rows = tabularOf(result)?.rows ?? [];
    // The rows follow the existing response capture setting, and the profile's own one first.
    // The response is a table: a row of the column names, then the rows, so each cell
    // sits at the depth the stripped mode keeps.
    const names = (tabularOf(result)?.columns ?? []).map((column) => column.name);
    const write = result.writeOutcome ? { writeOutcome: result.writeOutcome } : {};
    const response = operationLogsModel
      ? await operationLogsModel.prepareQueryResponse(
          [names, ...rows],
          input.profile.storeResultDocs
        )
      : undefined;
    return {
      state: 'success',
      durationMs,
      counts: {
        returned: String(rows.length),
        ...(typeof result.affectedRows === 'string' ? { affected: result.affectedRows } : {})
      },
      ...write,
      ...(response === undefined ? { responseCapture: 'suppressed' } : { response })
    };
  }
  const code = result.error?.code ?? 'QUERY_FAILED';
  // A database message can quote values: a profile that keeps result data off disk logs the
  // code only.
  const message =
    input.profile.storeResultDocs === 'off'
      ? withheldErrorMessage(code)
      : (result.error?.message ?? outcome.message ?? 'Query failed');
  const error =
    outcome.status === 'cancelled'
      ? { code: 'QUERY_CANCELLED', message: outcome.message ?? 'Operation cancelled' }
      : {
          code,
          message,
          ...(result.error?.sqlState ? { sqlState: result.error.sqlState } : {})
        };
  return {
    state: outcome.status,
    durationMs,
    error,
    ...(result.writeOutcome ? { writeOutcome: result.writeOutcome } : {}),
    // `superseded` is a reason, not a status: the row is `cancelled`.
    ...(superseded ? { reason: 'superseded' } : {})
  };
}

/** Telemetry of a SQL run: the code only, never a value. */
export function sqlTrack(
  providerId: SqlProviderId,
  input: Pick<SqlRunFacts, 'origin'>,
  outcome: ExecutorOutcome<SqlResult>,
  durationMs: number
): void {
  const base = {
    provider: providerId,
    duration_bucket: durationBucket(durationMs),
    origin: input.origin
  };
  if (outcome.status === 'success') {
    getTelemetry().track(TelemetryEvents.QUERY_EXECUTED, {
      success: true,
      doc_count_bucket: docCountBucket(tabularOf(outcome.result)?.rows.length ?? 0),
      ...base
    });
  } else if (outcome.status === 'cancelled') {
    getTelemetry().track(TelemetryEvents.QUERY_CANCELLED, base);
  } else {
    // The code only: a database error's text can quote values.
    getTelemetry().track(TelemetryEvents.QUERY_FAILED, {
      error_category: errorCategory(outcome.result.error?.code ?? ''),
      ...base
    });
  }
}

/** Telemetry of a grid apply: the engine, the outcome and the bucketed row count only. */
export function sqlMutationTrack(
  providerId: SqlProviderId,
  outcome: ExecutorOutcome<SqlResult>,
  durationMs: number
): void {
  const success = outcome.status === 'success';
  getTelemetry().track(TelemetryEvents.MUTATION_APPLIED, {
    provider: providerId,
    success,
    duration_bucket: durationBucket(durationMs),
    ...(success
      ? { doc_count_bucket: docCountBucket(Number(outcome.result.affectedRows ?? 0)) }
      : {
          // The code only: a database error's text can quote values.
          error_category:
            outcome.status === 'cancelled'
              ? 'cancelled'
              : errorCategory(outcome.result.error?.code ?? '')
        })
  });
}
