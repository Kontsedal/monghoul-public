import type { MCPApprovalSummary } from '@shared/mcp/mcpApprovals';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { RESULT_API_VERSION } from '@shared/providers/resultEnvelope';
import { SQL_MAINTENANCE_MS } from '@shared/providers/sql/sqlLimits';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import { TRPCError } from '@trpc/server';
import { ANSWER_RESULT_BUDGET_BYTES } from '../../mcp/answers/operationAnswers';
import type { MCPToolResult } from '../../mcp/approval/approvalBroker';
import type { ApprovalBroker } from '../../mcp/approval/approvalContract';
import { logger, serializeError } from '../../platform/logger';
import { projectSqlResult } from '../assistant/resultProjection';
import {
  RequestConflictError,
  SqlSelectionError,
  StatementNotSupportedError
} from '../providerUnavailable';
import { assistantResult } from '../run/operationResults';
import type { CoordinatedOutcome, QueryRunCoordinator } from '../run/queryRunCoordinator';
import { bindsValues } from './run/sqlBoundValues';
import type { SqlRun, SqlRunPlan, SqlRunProfile } from './run/sqlProviders';

/**
 * The atomic approval of an assistant's SQL statement, for every engine through its adapter's run
 * (`providerApprovals.approveAndExecute` sends SQL reviews here; MongoDB keeps its own branch).
 * Before the claim, and leaving the review pending on failure, it checks: the target, request
 * revision and profile revision are the reviewed ones; the scope allows it; the stored request's
 * digest is the approved one; the edited text is one supported statement whose writes this review,
 * profile and build allow; the profile has its password. Then it claims the review and registers
 * the run under its operation ID with nothing awaited between. The run is the user's, logged as
 * MCP, and its outcome settles the review.
 */

/** An edit made the text destructive, and the card the user approved did not say so. */
export const EDIT_MADE_DESTRUCTIVE_TEXT =
  'The edited query can drop data or change every row, and this review did not say so. Undo the edit, or reject the request and run the draft yourself to confirm it.';
/** An edit made the text a write on a write-protected connection, and the card had no notice. */
export const EDIT_WRITES_PROTECTED_TEXT =
  'The edited query writes to a write-protected connection, and this review did not say so. Undo the edit, or reject the request and run the draft yourself to confirm it.';
/** An edit made the text a write on a read-only connection. */
export const EDIT_WRITES_READ_ONLY_TEXT =
  'The edited query changes data, and this connection is read-only. Undo the edit to approve the request.';
/** The texts of the refusals; `providerApprovals.ts` has MongoDB's same four. */
export interface ReviewTexts {
  stale: string;
  changed: string;
  targetChanged: string;
  noReview: string;
}

export interface SqlApprovalDeps {
  queryRunCoordinator: Pick<QueryRunCoordinator, 'authorize'>;
  approvalBroker: Pick<ApprovalBroker, 'claimQuery' | 'settleClaimedQuery'>;
  /** The run of the draft's engine; absent: the engine runs nothing here. */
  run?: SqlRun;
  /**
   * Why the edited text reads outside the assistant's database allowlist, or null
   * (`namedScopeRefusal`); absent: no allowlist is checked.
   */
  namedScope?: (text: string, plan: SqlRunPlan) => string | null;
}

export interface SqlApprovalInput {
  approval: MCPApprovalSummary;
  tab: ProviderQueryTab;
  operationId: string;
  expectedDigest: string;
  expectedRequestRevision: number | undefined;
  /** The user ticked the card's override of the profile's write protection. */
  overrideWriteProtection: boolean;
}

export function isClaimed(status: string): boolean {
  return status === 'executing' || status === 'completed' || status === 'failed';
}

export async function approveSqlReview(
  deps: SqlApprovalDeps,
  input: SqlApprovalInput,
  texts: ReviewTexts
): Promise<{ state: 'accepted'; operationId: string }> {
  const { approval, tab, operationId } = input;
  const { run } = deps;
  if (!run) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: texts.noReview });
  if (tab.unavailable) throw new TRPCError({ code: 'NOT_FOUND', message: texts.noReview });
  // The review named a connection and a database; the toolbar can move the draft while it waits.
  if (tab.connectionId !== approval.connectionId || tab.request.database !== approval.dbName) {
    throw new TRPCError({ code: 'CONFLICT', message: texts.targetChanged });
  }
  // The revision the user saw: a save after it (another window, an assistant's update) is
  // something nobody approved.
  if (input.expectedRequestRevision !== tab.requestRevision) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: texts.changed,
      cause: new RequestConflictError(operationId)
    });
  }
  // A profile that needs its password typed throws PASSWORD_REQUIRED here: the user types it
  // and approves again.
  const profile = await run.profile(tab.connectionId);
  const capturedRevision = approval.configRevision ?? 1;
  if (profile.target.revision !== capturedRevision) {
    throw new TRPCError({ code: 'CONFLICT', message: texts.stale });
  }
  const digest = await sqlReviewDigest({
    connectionId: tab.connectionId,
    configRevision: capturedRevision,
    database: tab.request.database,
    schema: tab.request.schema,
    text: tab.request.text,
    resultLimit: tab.resultLimit,
    // The draft's values, as its strip showed them: an edit of a value is an edit.
    parameters: tab.request.parameters
  });
  // Before the claim: a review AI Access no longer allows stays pending.
  const authorization = {
    kind: 'mcp' as const,
    toolName: approval.toolName,
    scope: { connectionId: tab.connectionId, database: tab.request.database }
  };
  const denied = deps.queryRunCoordinator.authorize(authorization);
  if (denied !== undefined) throw new TRPCError({ code: 'FORBIDDEN', message: denied });
  if (digest !== input.expectedDigest) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: texts.changed,
      cause: new RequestConflictError(operationId)
    });
  }
  // The edited text is revalidated: an old read cannot authorize a new write.
  let plan: SqlRunPlan;
  try {
    plan = await run.plan(
      tab.request.text,
      { selectionStart: 0, selectionEnd: tab.request.text.length, cursorOffset: 0 },
      // The approved text is classified again: an edit that made it a write runs by the
      // write rules.
      { explain: false, parameters: tab.request.parameters, writes: true, maintenance: 'light' }
    );
  } catch (error) {
    if (error instanceof SqlSelectionError || error instanceof StatementNotSupportedError) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
    }
    throw error;
  }
  // A write in the edited text needs what the user's own Run would ask: before the claim, so a
  // refusal leaves the review pending and the user can undo the edit.
  // The edited statement's own reasons, as the card names them.
  // The databases the edited text names, as the submission checked them: a value such as a
  // ClickHouse `{db:Identifier}` can name another one.
  const outside = deps.namedScope?.(tab.request.text, plan) ?? null;
  if (outside !== null) throw new TRPCError({ code: 'FORBIDDEN', message: outside });
  const reasons = run.reasons(plan).map((reason) => reason.label);
  const refusal = editRefusal(plan, approval, profile, reasons);
  if (refusal !== undefined) throw new TRPCError({ code: 'BAD_REQUEST', message: refusal });

  // From here to the registration nothing is awaited: one critical section.
  const modifiedByUser = approval.reviewDigest !== undefined && approval.reviewDigest !== digest;
  const claim = deps.approvalBroker.claimQuery(approval.id, {
    modifiedByUser,
    // The digest of an edited review with values can hold the user's values, and `operation_get`
    // shows it to the assistant: a short value can be found by trial.
    ...(modifiedByUser && bindsValues(tab.request) ? {} : { executedDigest: digest })
  });
  if (!claim.claimed) {
    if (claim.approval && isClaimed(claim.approval.status)) {
      return { state: 'accepted', operationId };
    }
    throw new TRPCError({ code: 'CONFLICT', message: texts.noReview });
  }
  const running = run.run({
    operationId,
    tabId: tab.id,
    profile,
    configRevision: profile.target.revision,
    request: { ...tab.request, text: plan.text, parameters: plan.bind ?? [] },
    origin: 'mcp',
    // The user approved it, so it runs as theirs; an assistant wrote it.
    owner: { kind: 'user' },
    authorization,
    policy: {
      // The approval is the user's review of a destructive write; on a protected profile only
      // with the card's override ticked, and only on a card that showed the notice, as MongoDB's
      // claim does.
      ...run.policyOf(
        plan,
        'mcp',
        tab.requestRevision,
        !profile.writeProtection ||
          (approval.writeProtection !== undefined && input.overrideWriteProtection)
      ),
      // The receipt keeps the assistant's own submission and the edit.
      ...(approval.submittedDigest === undefined
        ? {}
        : { submittedDigest: approval.submittedDigest }),
      modifiedByUser
    },
    executionOptions: {
      resultLimit: tab.resultLimit,
      // A plain VACUUM has the maintenance limit, as the user's Run gives it.
      timeoutMs: plan.facts.noTransaction
        ? Math.max(SQL_MAINTENANCE_MS, profile.target.config.queryTimeoutMs)
        : profile.target.config.queryTimeoutMs
    },
    publication: 'query-result',
    // Only the claim takes the review's reserved ID.
    reviewClaim: true
  });
  void running.then(
    (outcome) => settleReview(deps.approvalBroker, approval.id, tab.id, outcome),
    (error: unknown) => settleFailedReview(deps.approvalBroker, approval.id, error)
  );
  return { state: 'accepted', operationId };
}

/**
 * Why the claim refuses the edited text, or undefined. A read passes. A write passes only
 * where the user's own Run of it would not ask for more than this card showed: its class is
 * destructive only under a destructive card whose reasons hold every reason of the edited text
 * (`reasons`, the labels the card shows), a protected profile only under a card with the
 * notice, and never on a read-only profile.
 */
function editRefusal(
  plan: Pick<SqlRunPlan, 'facts'>,
  approval: Pick<MCPApprovalSummary, 'risk' | 'writeProtection' | 'destructiveHints'>,
  profile: Pick<SqlRunProfile, 'target' | 'writeProtection'>,
  reasons: readonly string[] = []
): string | undefined {
  if (plan.facts.statementClass === 'read') return undefined;
  if (profile.target.config.accessMode === 'read-only') return EDIT_WRITES_READ_ONLY_TEXT;
  if (plan.facts.destructive) {
    // A DELETE card does not cover an edit to a DROP: each reason the edit has must be on it.
    const shown = approval.destructiveHints ?? [];
    if (approval.risk !== 'destructive' || reasons.some((reason) => !shown.includes(reason))) {
      return EDIT_MADE_DESTRUCTIVE_TEXT;
    }
  }
  if (profile.writeProtection && approval.writeProtection === undefined) {
    return EDIT_WRITES_PROTECTED_TEXT;
  }
  return undefined;
}

/** The review's own run settles it: the bounded v2 envelope, and the audit row. */
async function settleReview(
  approvalBroker: SqlApprovalDeps['approvalBroker'],
  approvalId: string,
  tabId: string,
  outcome: CoordinatedOutcome<SqlResult>
): Promise<void> {
  // The answer and the trail read the result as result_get gives it to an assistant: the error of
  // a run with the user's values has a fixed text.
  const result = assistantResult(outcome.result);
  const envelope = projectSqlResult(
    {
      apiVersion: RESULT_API_VERSION,
      operationId: outcome.operationId,
      providerId: result.providerId,
      payloadAvailability: 'live'
    },
    result,
    ANSWER_RESULT_BUDGET_BYTES
  );
  await approvalBroker.settleClaimedQuery(approvalId, {
    outcome:
      outcome.state === 'rejected'
        ? 'error'
        : outcome.status === 'success'
          ? 'success'
          : outcome.status,
    answer: { content: [{ type: 'text', text: JSON.stringify({ tabId, ...envelope }) }] },
    ...(result.error === undefined ? {} : { error: result.error.message }),
    ...(outcome.state === 'completed' && outcome.operationLogId !== undefined
      ? { operationLogId: outcome.operationLogId }
      : {}),
    durationMs: result.executionTimeMs
  });
}

/** A run that threw: its message may name a host, so the assistant reads a fixed text. */
const APPROVED_RUN_FAILED_TEXT = 'The approved query failed. Check the app log.';

/** A claimed run that threw settles its review with a fixed text; Redis's claim takes it too. */
export async function settleFailedReview(
  approvalBroker: SqlApprovalDeps['approvalBroker'],
  approvalId: string,
  error: unknown
): Promise<void> {
  logger.warn({ approvalId, error: serializeError(error) }, 'Approved query run failed');
  const answer: MCPToolResult = {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ status: 'error', error: APPROVED_RUN_FAILED_TEXT }, null, 2)
      }
    ],
    isError: true
  };
  await approvalBroker.settleClaimedQuery(approvalId, {
    outcome: 'error',
    answer,
    error: APPROVED_RUN_FAILED_TEXT
  });
}
