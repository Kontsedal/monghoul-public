/**
 * The run of a SQL script, for every SQL engine. The script is one run of
 * the coordinator: it holds its tab, its Stop and its time limit, and it publishes one result, the
 * summary of its statements. Each statement runs as a run of its own, owned by the script's
 * operation (`owner: job`), with its own operation ID, log row and write receipt, and with no tab:
 * only the script writes the tab. A statement's run stops with the script's (`parentSignal`).
 *
 * The engine can open a session for the script (PostgreSQL's held lease), so every statement runs
 * on one connection, and `reset` puts its settings back after each statement. A statement that
 * leaves the session in a state that is not known stops the script.
 *
 * The summary is a read: on a success its table has one line per statement, and on any other
 * status it has no table (a result's rule), so `script.steps` is what says how each one ended.
 *
 * The script stops at the first statement that does not succeed, or runs the next ones when the
 * user asked so (`continue`). A stop, a write whose commit is not known and a session that is no
 * longer usable stop it in both cases. The statements after the stop are `skipped`.
 */

import { WRITE_OUTCOME_UNKNOWN } from '@shared/providers/providerErrors';
import { SQL_MAINTENANCE_MS, SQL_RESULT_PAYLOAD_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlParameter, SqlProviderId } from '@shared/providers/sql/sqlRequest';
import {
  type ProviderError,
  SQL_RESULT_VERSION,
  type SqlCategory,
  type SqlColumn,
  type SqlResult,
  type SqlScriptStep,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import {
  SCRIPT_SESSION_LOST,
  SCRIPT_WRITE_UNKNOWN,
  SQL_SCRIPT_MAX_GRIDS,
  scriptProgressText,
  scriptSessionLostText,
  scriptStatementText,
  scriptTimeLimitText
} from '@shared/providers/sql/sqlScript';
import { QueryCancelledError, QueryTimeoutError } from '../../run/abortReasons';
import type { CoordinatedOutcome } from '../../run/queryRunCoordinator';
import type { ProviderRunContext } from '../../run/queryRunTypes';
import type {
  SqlRunInput,
  SqlRunPlan,
  SqlScriptInput,
  SqlScriptPolicy,
  SqlScriptProfile,
  SqlScriptStepPlan
} from './sqlProviders';
import { SQL_MESSAGE_BYTES, utf8Prefix } from './sqlResultSchema';

export type { SqlScriptInput, SqlScriptPolicy, SqlScriptProfile };

/** The connection a script holds for all its statements (PostgreSQL's held lease). */
export interface SqlScriptSession {
  /** What each statement's policy takes to run in the session. */
  readonly policy: object;
  /** False once a statement left the connection in a state that is not known. */
  usable(): boolean;
  /**
   * Puts the session's settings back after a statement: until S08 lets a
   * setting last, nothing a statement changed reaches the next one. A failure makes the session
   * not usable; it never throws.
   */
  reset?(): Promise<void>;
  /** Ends the session; it never throws. */
  end(): Promise<void>;
}

export interface SqlScriptRunnerDeps {
  providerId: SqlProviderId;
  newOperationId(): string;
  /** The coordinator's run of one statement. */
  run(input: SqlRunInput): Promise<CoordinatedOutcome<SqlResult>>;
  /** Opens the script's session; absent: each statement takes its own connection. */
  open?(input: SqlScriptInput, signal: AbortSignal): Promise<SqlScriptSession>;
  /** A column of the summary table, in the engine's column shape. */
  column(ordinal: number, name: string, category: 'integer' | 'text'): SqlColumn;
}

const SUMMARY_COLUMNS: [string, Extract<SqlCategory, 'integer' | 'text'>][] = [
  ['#', 'integer'],
  ['statement', 'text'],
  ['status', 'text'],
  ['rows', 'integer'],
  ['time_ms', 'integer'],
  ['message', 'text']
];

/** A step's error as the summary keeps it: the code and the message, within the bound. */
const stepError = (error: Pick<ProviderError, 'code' | 'message'>) => ({
  code: error.code,
  message: utf8Prefix(error.message, SQL_MESSAGE_BYTES).text
});

/** A statement the script did not run. */
const skipped = (index: number, plan: SqlRunPlan): SqlScriptStep => ({
  index,
  sourceStartUtf16: plan.sourceStartUtf16,
  sourceEndUtf16: plan.sourceEndUtf16,
  command: plan.facts.command,
  status: 'skipped',
  executionTimeMs: 0
});

/** The result of a statement whose run threw before it had one. */
function thrownResult(input: SqlScriptInput, digest: string, error: unknown): SqlResult {
  const code = (error as { code?: unknown })?.code;
  return {
    version: SQL_RESULT_VERSION,
    providerId: input.request.providerId,
    operationId: input.operationId,
    requestDigest: digest,
    status: 'error',
    executedAt: new Date().toISOString(),
    executionTimeMs: 0,
    connectionTimeMs: 0,
    resultLimit: input.executionOptions.resultLimit,
    statementClass: 'read',
    error: {
      code: typeof code === 'string' && code.length > 0 ? code : 'QUERY_FAILED',
      message: error instanceof Error ? error.message : String(error),
      retryable: false
    }
  };
}

/** The UTF-8 size of a result's payload, as the shared budget counts it. */
const payloadBytes = (result: SqlResult) =>
  Buffer.byteLength(JSON.stringify(result.payload ?? null), 'utf8');

/** The rows a step's line of the summary shows: a read's rows, else a write's count. */
function rowsOf(step: SqlScriptStep): string | null {
  if (step.rowCount !== undefined) return String(step.rowCount);
  return step.affectedRows ?? null;
}

/**
 * Runs `input`'s statements in order and answers the script's summary. It never throws: a
 * statement that fails is a step of the summary.
 */
export async function runSqlScript(
  deps: SqlScriptRunnerDeps,
  input: SqlScriptInput,
  ctx: ProviderRunContext,
  digest: string
): Promise<SqlResult> {
  const { policy } = input;
  const started = performance.now();
  const steps: SqlScriptStep[] = [];
  const kept: SqlResult[] = [];
  let keptBytes = 0;
  let connectionTimeMs = 0;
  let session: SqlScriptSession | undefined;
  let stopped = false;
  let opening: ProviderError | undefined;
  /** The step the unusable session stopped the script after. */
  let lostAfter: number | undefined;
  /** How the server confirmed the stop of the running statement, as its result says. */
  let confirmation: string | undefined;
  try {
    if (deps.open) {
      const opened = performance.now();
      try {
        session = await deps.open(input, ctx.signal);
      } catch (error) {
        // No statement ran: the script stops before the first one.
        opening = thrownResult(input, digest, error).error;
        stopped = true;
      }
      connectionTimeMs = Math.round(performance.now() - opened);
    }
    // Each statement runs on its own; a script that could not open skips every one.
    for (const [index, step] of policy.steps.entries()) {
      if (!stopped && ctx.signal.aborted) stopped = true;
      if (!stopped && session !== undefined && !session.usable()) {
        stopped = true;
        lostAfter = Math.max(0, index - 1);
      }
      if (stopped) {
        steps.push(skipped(index, step.plan));
        continue;
      }
      ctx.progress?.(index, policy.steps.length, scriptProgressText(index, policy.steps.length));
      const result = await runStep(deps, input, ctx, step, session).catch((error: unknown) =>
        thrownResult(input, digest, error)
      );
      if (session?.usable()) await session.reset?.();
      const table = tabularOf(result);
      let keptAt: number | undefined;
      // A grid stays while the script keeps fewer than the most and the shared budget holds it.
      if (table && kept.length < SQL_SCRIPT_MAX_GRIDS) {
        const bytes = payloadBytes(result);
        if (keptBytes + bytes <= SQL_RESULT_PAYLOAD_BYTES) {
          keptBytes += bytes;
          keptAt = kept.push(result) - 1;
        }
      }
      const record: SqlScriptStep = {
        index,
        sourceStartUtf16: step.plan.sourceStartUtf16,
        sourceEndUtf16: step.plan.sourceEndUtf16,
        command: step.plan.facts.command,
        status: result.status,
        executionTimeMs: result.executionTimeMs,
        ...(result.affectedRows === undefined ? {} : { affectedRows: result.affectedRows }),
        ...(result.writeOutcome === undefined ? {} : { writeOutcome: result.writeOutcome }),
        ...(table ? { rowCount: table.rows.length } : {}),
        ...(result.error ? { error: stepError(result.error) } : {}),
        ...(keptAt === undefined ? {} : { result: keptAt })
      };
      steps.push(record);
      if (result.cancellation) confirmation = result.cancellation.confirmation;
      if (record.status === 'success') continue;
      // Only a plain error lets the script go on, and only when the user asked so.
      if (record.status !== 'error' || policy.onError !== 'continue') stopped = true;
    }
  } finally {
    await session?.end();
  }
  return summaryOf(deps, input, ctx, digest, {
    steps,
    kept,
    opening,
    lostAfter,
    confirmation,
    executionTimeMs: Math.round(performance.now() - started),
    connectionTimeMs
  });
}

/** One statement's run, as a run of its own owned by the script. */
async function runStep(
  deps: SqlScriptRunnerDeps,
  input: SqlScriptInput,
  ctx: ProviderRunContext,
  step: SqlScriptStepPlan,
  session: SqlScriptSession | undefined
): Promise<SqlResult> {
  const { request, policy } = input;
  const parameters: SqlParameter[] = step.plan.bind ?? [];
  const outcome = await deps.run({
    operationId: deps.newOperationId(),
    profile: input.profile,
    configRevision: input.configRevision,
    request: {
      version: 1,
      providerId: request.providerId,
      kind: 'sql',
      database: request.database,
      schema: request.schema,
      text: step.plan.text,
      parameters
    },
    origin: input.origin,
    owner: { kind: 'job', operationId: input.operationId },
    authorization: input.authorization,
    policy: {
      ...step.policy,
      requestedResultLimit: policy.requestedResultLimit,
      ...(session?.policy ?? {})
    },
    executionOptions: {
      resultLimit: input.executionOptions.resultLimit,
      // A command outside a transaction has the maintenance limit.
      timeoutMs: step.plan.facts.noTransaction
        ? Math.max(policy.stepTimeoutMs, SQL_MAINTENANCE_MS)
        : policy.stepTimeoutMs
    },
    publication: 'query-result',
    parentSignal: ctx.signal
  });
  // A refusal before the statement registered has its result too, as the engine built it.
  return outcome.result;
}

/** The script's summary: one line per statement, and the steps with their kept grids. */
function summaryOf(
  deps: SqlScriptRunnerDeps,
  input: SqlScriptInput,
  ctx: ProviderRunContext,
  digest: string,
  ran: {
    steps: SqlScriptStep[];
    kept: SqlResult[];
    opening: ProviderError | undefined;
    lostAfter: number | undefined;
    confirmation: string | undefined;
    executionTimeMs: number;
    connectionTimeMs: number;
  }
): SqlResult {
  const { policy } = input;
  // A rolled-back step ran well: the transaction it was in did not commit.
  const failed = ran.steps.find(
    (step) =>
      step.status !== 'success' && step.status !== 'skipped' && step.status !== 'rolled-back'
  );
  // A write whose commit is not known says so before anything else, also before an earlier error,
  // a stop or the time limit: a run again could repeat a committed write.
  const unknown = ran.steps.find(
    (step) => step.status === 'unknown' || step.error?.code === WRITE_OUTCOME_UNKNOWN
  );
  const failure = (step: SqlScriptStep, code: string): ProviderError => ({
    code,
    message: utf8Prefix(
      scriptStatementText(
        step.index,
        (step.error ?? { message: 'The statement did not run.' }).message
      ),
      SQL_MESSAGE_BYTES
    ).text,
    retryable: false
  });
  let status: SqlResult['status'] = 'success';
  let error: ProviderError | undefined;
  let cancellation: SqlResult['cancellation'];
  const reason = ctx.signal.reason;
  // Every statement succeeded, so a time limit or a Stop that came after the last one changed
  // nothing: a transaction's COMMIT was confirmed, and a run again would repeat its writes.
  const finished = ran.steps.length > 0 && ran.steps.every((step) => step.status === 'success');
  const stopped = ctx.signal.aborted && !finished;
  if (unknown) {
    status = 'error';
    error = failure(unknown, SCRIPT_WRITE_UNKNOWN);
  } else if (stopped && reason instanceof QueryTimeoutError) {
    status = 'error';
    error = {
      code: 'QUERY_TIMEOUT',
      message: scriptTimeLimitText(reason.timeoutMs),
      retryable: true
    };
  } else if (stopped || failed?.status === 'cancelled') {
    // A cancelled result has its cancellation and no error (the result's rule). A
    // stop before the first statement was sent dispatched nothing.
    status = 'cancelled';
    cancellation = {
      reason: reason instanceof QueryCancelledError ? reason.stopReason : 'user',
      confirmation: ran.confirmation ?? 'not-dispatched'
    };
  } else if (ran.opening) {
    status = 'error';
    error = ran.opening;
  } else if (failed) {
    status = 'error';
    error = failure(failed, failed.error?.code ?? 'QUERY_FAILED');
  } else if (ran.lostAfter !== undefined) {
    // No statement failed, and the script did not finish: never a success.
    status = 'error';
    error = {
      code: SCRIPT_SESSION_LOST,
      message: scriptSessionLostText(ran.lostAfter),
      retryable: false
    };
  }
  const columns = SUMMARY_COLUMNS.map(([name, category], ordinal) =>
    deps.column(ordinal, name, category)
  );
  const rows = ran.steps.map((step) => [
    String(step.index + 1),
    step.command,
    step.status,
    rowsOf(step),
    String(step.executionTimeMs),
    step.error?.message ?? null
  ]);
  return {
    version: SQL_RESULT_VERSION,
    providerId: deps.providerId,
    operationId: input.operationId,
    requestDigest: digest,
    status,
    executedAt: new Date().toISOString(),
    executionTimeMs: ran.executionTimeMs,
    connectionTimeMs: ran.connectionTimeMs,
    // The summary has a line for each statement, whatever the cap of a grid.
    resultLimit: Math.max(input.executionOptions.resultLimit, ran.steps.length),
    statementClass: 'read',
    requestRevision: policy.requestRevision,
    statement: { sourceStartUtf16: policy.sourceStartUtf16, sourceEndUtf16: policy.sourceEndUtf16 },
    // Only a success has a payload (the result's rule); `script` always holds every step.
    ...(status === 'success'
      ? {
          payload: {
            kind: 'tabular' as const,
            columns,
            rows,
            completeness: {
              rowsComplete: true,
              valuesComplete: true,
              reason: 'complete' as const,
              continuation: null,
              rerunRequired: false
            }
          }
        }
      : {}),
    ...(error ? { error } : {}),
    ...(cancellation ? { cancellation } : {}),
    script: { steps: ran.steps, results: ran.kept }
  };
}
