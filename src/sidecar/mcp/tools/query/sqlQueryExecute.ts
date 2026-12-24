import { effectiveDecision } from '@shared/mcp/mcpApprovals';
import {
  CAPABILITY_UNAVAILABLE,
  PROFILE_NOT_FOUND,
  WRITE_DISABLED
} from '@shared/providers/providerErrors';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import { SQL_MAINTENANCE_MS, SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import {
  PASSWORD_REQUIRED,
  PasswordRequiredError
} from '../../../providers/profile/sessionPasswords';
import {
  OperationExpiredError,
  StatementNotSupportedError
} from '../../../providers/providerUnavailable';
import type { CoordinatedOutcome } from '../../../providers/run/queryRunCoordinator';
import type {
  SqlProviders,
  SqlRunPlan,
  SqlRunProfile
} from '../../../providers/sql/run/sqlProviders';
import { namedScopeRefusal } from '../../../providers/sql/sqlNamedScope';
import { setMCPActivityContext, toolRunOwner } from '../../activity/mcpActivityContext';
import { type AnswerError, codedError, rejectedAnswer } from '../../answers/operationAnswers';
import type { MCPToolResult } from '../../approval/approvalBroker';
import type { MCPRequestExtra } from '../../approval/approvalGate';
import type { MCPToolContext } from '../../mcpToolContext';
import { tierOf } from '../../toolInfo/toolTouches';
import { heldReviewAnswer, openQueryReview, type QueryReviewContext } from './queryReviews';
import { within } from './waits';

/**
 * `query_execute` for a SQL request, for every engine through its adapter. The text must hold one
 * supported statement, selected by the same plan the draft route uses. Missing or empty parameters,
 * two statements, and a write on a read-only profile are `rejected` before any review. A destructive write or one on a write-protected profile always
 * opens a review (`queryReviews.ts`, approved through `providerApprovals.approveAndExecute`);
 * anything else follows AI Access and runs at once with an MCP owner. A write id from an earlier
 * runtime answers from its receipt.
 */

/** An ID of an earlier runtime with no write receipt: its outcome is not known here. */

export const SQL_OPERATION_EXPIRED_TEXT =
  'The outcome of this operation is no longer available: it ran before the app restarted. If it was a write, check the database before you run it again. Never resend a write with a new operationId automatically.';

/** What the tool's handler shares with this path. */
export interface SqlQueryContext {
  deps: Pick<
    MCPToolContext,
    'mcpSettings' | 'workspaceModel' | 'queryRunCoordinator' | 'profileService'
  > & {
    /** The SQL engines of this runtime; absent in a MongoDB-only test. */
    sqlProviders?: SqlProviders | undefined;
  };
  exclusiveSetup(operationId: string): Promise<() => void>;
  operationAnswer(operationId: string, tabId?: string): Promise<MCPToolResult>;
  review: QueryReviewContext;
}

export interface SqlQueryCall {
  operationId: string;
  connectionId: string;
  request: SqlRequest;
  resultLimit: number | undefined;
  mode: 'tab' | 'headless' | undefined;
  title: string | undefined;
  extra: unknown;
  /** The milliseconds left of the call's one deadline. */
  left(): number;
  /**
   * `query_explain`'s request: the run is the statement's Explain, by the engine's own
   * check of the request. An estimate runs nothing, so it asks no review. An analyze runs the
   * statement, so it takes the review, the policy and the trail of a read.
   */
  explain?: SqlExplainRequest;
}

/**
 * The submitted digest of each recent run with no review: the run's own
 * digest covers the executed statement, so another text that selects the same statement would
 * answer the first run. A review keeps its submitted digest on the broker. The bound is the
 * registry's: an ID evicted here is compared by the run digest alone.
 */
const submittedRuns = new Map<string, string>();
const SUBMITTED_RUNS_MAX = 1000;

function rememberSubmission(operationId: string, digest: string): void {
  submittedRuns.delete(operationId);
  submittedRuns.set(operationId, digest);
  if (submittedRuns.size > SUBMITTED_RUNS_MAX) {
    const oldest = submittedRuns.keys().next().value;
    if (oldest !== undefined) submittedRuns.delete(oldest);
  }
}

/**
 * A failure before registration, with its code; anything without one is rethrown. Redis's arm
 * takes it too.
 */
export function refusalOf(error: unknown): AnswerError {
  if (error instanceof PasswordRequiredError) {
    return {
      code: PASSWORD_REQUIRED,
      message:
        'This connection does not store its password. Ask the user to connect to it in Monghoul first.'
    };
  }
  return codedError(error);
}

export async function executeSqlQuery(
  context: SqlQueryContext,
  call: SqlQueryCall
): Promise<MCPToolResult> {
  const { deps } = context;
  const { operationId, connectionId, request } = call;
  const adapter = deps.sqlProviders?.of(request.providerId);
  const run = adapter?.run;
  if (!adapter || !run) {
    return rejectedAnswer(
      {
        code: CAPABILITY_UNAVAILABLE,
        message: `This build runs no ${adapter?.displayName ?? request.providerId} query.`
      },
      operationId
    );
  }
  if (
    call.resultLimit !== undefined &&
    (call.resultLimit < SQL_RESULT_CAP.min || call.resultLimit > SQL_RESULT_CAP.max)
  ) {
    return rejectedAnswer(
      {
        code: 'INVALID_REQUEST',
        message: `limits.resultLimit must be ${SQL_RESULT_CAP.min} to ${SQL_RESULT_CAP.max} for ${adapter.displayName}.`
      },
      operationId
    );
  }
  // An ID of an earlier runtime: a SQL write keeps its receipt across a restart, so the receipt
  // answers it below. Any other refusal of the ID stands.
  let earlierRuntime = false;
  try {
    deps.queryRunCoordinator.checkClientId(operationId);
  } catch (error) {
    if (!(error instanceof OperationExpiredError)) {
      return rejectedAnswer(codedError(error), operationId);
    }
    earlierRuntime = true;
  }

  // One statement, or a refusal with its code: before any review, tab or run. An
  // assistant's write runs by the user's rules.
  let plan: SqlRunPlan;
  try {
    plan = await run.plan(
      request.text,
      { selectionStart: 0, selectionEnd: request.text.length, cursorOffset: 0 },
      // An assistant may run a plain VACUUM outside a transaction, and nothing heavier.
      {
        explain: call.explain !== undefined,
        ...(call.explain === undefined ? {} : { request: call.explain }),
        parameters: request.parameters,
        writes: true,
        maintenance: 'light'
      }
    );
  } catch (error) {
    return rejectedAnswer(codedError(error), operationId);
  }

  // SQLite's statement that reads the file's path. An approval asks it again.
  const forbidden = adapter.assistantRefusal?.(request.text) ?? null;
  if (forbidden !== null) {
    return rejectedAnswer({ code: 'FORBIDDEN_FOR_ASSISTANT', message: forbidden }, operationId);
  }

  // A database allowlist holds for the databases a statement names, as far as the engine reads
  // them, and refuses a read of the whole server. An
  // approval asks it again of the edited text.
  const outside = namedScopeRefusal(
    adapter,
    deps.mcpSettings.get().scope,
    connectionId,
    request.database,
    request.text,
    plan
  );
  if (outside !== null) {
    return rejectedAnswer({ code: 'OUT_OF_SCOPE', message: outside }, operationId);
  }

  // The profile with no secret: a review needs no password until the user approves it.
  const view = await deps.profileService.get(connectionId).catch(() => undefined);
  if (view?.providerId !== adapter.providerId || view.availability !== 'available') {
    return rejectedAnswer(
      { code: PROFILE_NOT_FOUND, message: `Connection ${connectionId} not found` },
      operationId
    );
  }
  // An Explain's answer is one plan, never cut at the rows per fetch (`runResultLimit`).
  const resultLimit = plan.explain
    ? SQL_RESULT_CAP.max
    : (call.resultLimit ?? view.config.resultCap);
  const { facts } = plan;
  const write = facts.statementClass === 'dml' || facts.statementClass === 'ddl';
  // An Explain's review holds the text that runs, prefix and all: the user reads what Analyze
  // runs, and the claim runs it as a typed EXPLAIN.
  const submitted = plan.explain ? { ...request, text: plan.text } : request;
  // What a retry must repeat, and what the user's approval is compared with: the target,
  // the schema, the text, the row cap at the profile's revision, and the values.
  const submittedDigest = await sqlReviewDigest({
    connectionId,
    configRevision: view.configRevision,
    database: request.database,
    schema: request.schema,
    text: submitted.text,
    resultLimit,
    parameters: request.parameters
  });
  if (earlierRuntime) {
    // The receipt of the same request answers, with no review and no run; another request under
    // the ID conflicts; with no receipt the outcome is not known, and the text says so.
    const receipt = run.receiptOf?.(operationId) ?? null;
    if (receipt === null) {
      return rejectedAnswer(
        { code: 'OPERATION_EXPIRED', message: SQL_OPERATION_EXPIRED_TEXT },
        operationId
      );
    }
    // Another requester's write under the ID, such as the user's own Run, is never the
    // assistant's to answer.
    if (receipt.submittedDigest !== submittedDigest || receipt.requesterId === 'user') {
      return rejectedAnswer(
        {
          code: 'REQUEST_CONFLICT',
          message: `Operation ${operationId} was already used for another request. Choose a new operationId for a new query.`
        },
        operationId
      );
    }
    return context.operationAnswer(operationId);
  }
  // A read-only profile refuses a write before any review.
  if (write && view.config.accessMode === 'read-only') {
    return rejectedAnswer(
      {
        code: WRITE_DISABLED,
        message:
          'This connection is read-only. Ask the user to change its access mode to run a write.'
      },
      operationId
    );
  }
  const destructive = write && facts.destructive;
  const writeProtected = write && view.settings.writeProtection;
  // An Explain the server does not run is refused before any review: ClickHouse's
  // Analyze where the probe did not answer `supported`.
  if (plan.explain && run.explainRefusal) {
    let refused: string | null;
    try {
      refused = await run.explainRefusal(connectionId, plan);
    } catch (error) {
      return rejectedAnswer(refusalOf(error), operationId);
    }
    if (refused !== null) {
      return rejectedAnswer(
        codedError(new StatementNotSupportedError('explain-option', refused)),
        operationId
      );
    }
  }
  // An Explain estimate runs nothing, so it asks no review; an Analyze runs the statement.
  const runs = plan.explain === undefined || plan.explain.mode === 'analyze';

  // One setup per operation ID at a time, as for MongoDB.
  const release = await context.exclusiveSetup(operationId);
  try {
    const known = deps.queryRunCoordinator.registry.lookup(operationId).kind;
    const submission = {
      operationId,
      submittedDigest,
      submission: submittedDigest,
      extra: call.extra,
      left: call.left,
      release,
      ...(plan.explain ? { toolName: 'query_explain' as const } : {})
    };
    const held = await heldReviewAnswer(context.review, submission);
    if (held !== undefined) return held;

    // A write the registry no longer keeps (a restart, an expiry) answers from its receipt
    // through the run below, with no second review; another request under its ID conflicts.
    const receipt = known === 'unknown' ? (run.receiptOf?.(operationId) ?? null) : null;
    if (
      receipt !== null &&
      (receipt.submittedDigest !== submittedDigest || receipt.requesterId === 'user')
    ) {
      return rejectedAnswer(
        {
          code: 'REQUEST_CONFLICT',
          message: `Operation ${operationId} was already used for another request. Choose a new operationId for a new query.`
        },
        operationId
      );
    }
    // A destructive write and a write to a protected connection always ask, as
    // MongoDB's protected writes do; any other write and a read follow AI Access.
    // An Explain's Analyze asks as `query_execute` asks for a read.
    const gated =
      runs &&
      (destructive ||
        writeProtected ||
        effectiveDecision(
          deps.mcpSettings.get().toolPolicy,
          'query_execute',
          tierOf('query_execute')
        ) === 'ask');
    if (gated && known === 'unknown' && receipt === null) {
      const reasons = destructive ? run.reasons(plan) : [];
      return openQueryReview(context.review, submission, {
        connectionId,
        connectionName: view.name,
        database: request.database,
        // The card's `connection › database · schema` and its class.
        ...(request.schema ? { schema: request.schema } : {}),
        statement: { statementClass: facts.statementClass, command: facts.command },
        configRevision: view.configRevision,
        args: {
          operationId,
          connectionId,
          dbName: request.database,
          schema: request.schema,
          code: submitted.text,
          // The engine, so the card's preview takes that engine's redaction.
          providerId: request.providerId,
          title: call.title,
          resultLimit: call.resultLimit
        },
        // The broker gates no read class; a reviewed read takes its lowest gated class.
        risk: destructive ? 'destructive' : 'write',
        summary: write
          ? `An AI assistant wants to run a ${destructive ? 'destructive ' : ''}write (${facts.command}) on ${view.name} / ${request.database}.`
          : plan.explain
            ? `An AI assistant wants to run a read query on ${view.name} / ${request.database} to measure its plan.`
            : `An AI assistant wants to run a read query on ${view.name} / ${request.database}.`,
        // The reasons as MongoDB's card lists its destructive methods.
        ...(reasons.length > 0 ? { destructiveHints: reasons.map((reason) => reason.label) } : {}),
        // The protection notice: the card's button waits for the override.
        ...(writeProtected
          ? {
              writeProtection: {
                connectionName: view.name,
                target: request.database,
                scope: 'database' as const
              }
            }
          : {}),
        openTab: async () =>
          (
            await deps.workspaceModel.addProviderTab({
              connectionId,
              title: call.title || 'MCP Query (Review)',
              request: submitted,
              origin: 'mcp',
              // The claim runs the draft's stored request and cap, never this call's arguments.
              resultLimit
            })
          ).id
      });
    }

    const prior = submittedRuns.get(operationId);
    if (known !== 'unknown' && prior !== undefined && prior !== submittedDigest) {
      return rejectedAnswer(
        {
          code: 'REQUEST_CONFLICT',
          message: `Operation ${operationId} was already used for another request. Choose a new operationId for a new query.`
        },
        operationId
      );
    }
    let profile: SqlRunProfile;
    try {
      profile = await run.profile(connectionId);
    } catch (error) {
      return rejectedAnswer(refusalOf(error), operationId);
    }
    const mode = call.mode ?? (deps.mcpSettings.get().skipQueryTabs ? 'headless' : 'tab');
    let tabId: string | undefined;
    // A retry of a known ID opens no second draft (as for MongoDB), nor one of a receipt.
    if (mode === 'tab' && known === 'unknown' && receipt === null) {
      tabId = (
        await deps.workspaceModel.addProviderTab({
          connectionId,
          title: call.title || 'MCP Query',
          request,
          origin: 'mcp',
          resultLimit
        })
      ).id;
      setMCPActivityContext({ tabId });
    }
    if (known === 'unknown') rememberSubmission(operationId, submittedDigest);
    const running = run.run({
      operationId,
      ...(tabId === undefined ? {} : { tabId }),
      profile,
      configRevision: profile.target.revision,
      request: { ...request, text: plan.text, parameters: plan.bind ?? [] },
      origin: 'mcp',
      owner: toolRunOwner((call.extra as MCPRequestExtra | undefined)?.sessionId),
      authorization: {
        kind: 'mcp',
        toolName: plan.explain ? 'query_explain' : 'query_execute',
        scope: { connectionId, database: request.database }
      },
      // A new draft is at revision 1: its result is the draft's current result. The
      // receipt of a write keeps the call's own digest, as the review does.
      policy: {
        ...run.policyOf(plan, 'mcp', tabId === undefined ? undefined : 1),
        submittedDigest
      },
      executionOptions: {
        resultLimit: plan.explain
          ? SQL_RESULT_CAP.max
          : (call.resultLimit ?? profile.target.config.resultCap),
        // A plain VACUUM has the maintenance limit, as the user's Run gives it.
        timeoutMs: plan.facts.noTransaction
          ? Math.max(SQL_MAINTENANCE_MS, profile.target.config.queryTimeoutMs)
          : profile.target.config.queryTimeoutMs
      },
      publication: 'query-result'
    });
    let settled: CoordinatedOutcome<SqlResult> | undefined;
    try {
      release();
      settled = await within(running, call.left());
    } catch (error) {
      return rejectedAnswer(codedError(error), operationId);
    }
    // The run goes on after the wait; its failure is its own outcome, never this call's.
    running.catch(() => {});
    if (settled?.state === 'completed' && settled.operationLogId !== undefined) {
      setMCPActivityContext({ operationLogId: settled.operationLogId });
    }
    return context.operationAnswer(operationId, tabId);
  } finally {
    release();
  }
}
