import type { MCPRiskClass, MCPWriteProtectionNotice } from '@shared/mcp/mcpApprovals';
import {
  setMCPActivityContext,
  unattendedTransportGeneration
} from '../../activity/mcpActivityContext';
import { summarizeMCPArgs } from '../../activity/mcpArgsSummary';
import { codedError, REVIEW_QUEUE_FULL, rejectedAnswer } from '../../answers/operationAnswers';
import type { MCPToolResult } from '../../approval/approvalBroker';
import type { MCPRequestExtra } from '../../approval/approvalGate';
import type { MCPToolContext } from '../../mcpToolContext';
import { presentTool, type ToolPresenterInput } from '../../toolInfo/toolPresenters';

/**
 * The review half of `query_execute`, for every engine: the answer to a retry of an ID a review
 * holds, and a new review in a tab the user reads. The run of an approved review is `providerApprovals.approveAndExecute`'s; this
 * module never runs a query.
 */

const QUEUE_FULL_TEXT =
  "Too many operations are waiting for the user's decision. Do not retry automatically. Ask the user to clear the pending approvals in Monghoul first.";

/** What the handler shares with the review half. */
export interface QueryReviewContext {
  deps: Pick<
    MCPToolContext,
    'approvalBroker' | 'approvals' | 'queryRunCoordinator' | 'mcpActivityModel' | 'workspaceModel'
  >;
  settledWithin(operationId: string, ms: number): Promise<boolean>;
  operationAnswer(operationId: string, tabId?: string): Promise<MCPToolResult>;
  afterDecision(
    outcome: string,
    operationId: string,
    approvalId: string,
    tabId: string,
    expiresAt: number,
    left: () => number
  ): Promise<MCPToolResult>;
}

/** The call's identity: what a retry must repeat to be the same request. */
export interface QuerySubmission {
  operationId: string;
  /** The review digest of the submitted request. */
  submittedDigest: string;
  /** What `reserveClientReview` binds: the digest and the parts it leaves out. */
  submission: string;
  extra: unknown;
  left(): number;
  /** Ends the setup lock; called before any wait. */
  release(): void;
  /**
   * The tool the review is for, in the trail and the wait's notice: `query_explain`'s Analyze
   * takes this review too. Absent: `query_execute`.
   */
  toolName?: 'query_execute' | 'query_explain';
}

/**
 * The answer for an ID a review already holds, or `undefined` when none does. Another request
 * under the ID is REQUEST_CONFLICT; a pending review is held again; a decided one answers its run.
 */
export async function heldReviewAnswer(
  context: QueryReviewContext,
  call: QuerySubmission
): Promise<MCPToolResult | undefined> {
  const { approvalBroker, approvals, queryRunCoordinator } = context.deps;
  const { operationId, left, release } = call;
  const held = approvalBroker.findByOperationId(operationId);
  if (held === undefined) return undefined;
  const sameReview = (): boolean => {
    try {
      queryRunCoordinator.reserveClientReview(operationId, call.submission);
      return true;
    } catch {
      return false;
    }
  };
  if (
    held.submittedDigest !== call.submittedDigest ||
    (held.status === 'pending' && !sameReview())
  ) {
    return rejectedAnswer(
      {
        code: 'REQUEST_CONFLICT',
        message: `Operation ${operationId} was already used for another request. Choose a new operationId for a new query.`
      },
      operationId
    );
  }
  if (held.status === 'pending' && held.tabId !== undefined) {
    setMCPActivityContext({ tabId: held.tabId, ownsAuditRow: true });
    release();
    const outcome =
      left() === 0
        ? 'hold_elapsed'
        : await approvals.hold({
            approvalId: held.id,
            toolName: call.toolName ?? 'query_execute',
            extra: call.extra as MCPRequestExtra | undefined,
            maxMs: left()
          });
    return context.afterDecision(outcome, operationId, held.id, held.tabId, held.expiresAt, left);
  }
  release();
  await context.settledWithin(operationId, left());
  return context.operationAnswer(operationId, held.tabId);
}

/** A new review: its card, its tab, and the decision or the wait's end. */
export interface QueryReviewRequest {
  connectionId: string;
  connectionName: string;
  database: string;
  /** How the card names the database when it is not `database`: `db0` for Redis. */
  databaseLabel?: string;
  /** A SQL draft's schema; absent for MongoDB and for the default search path. */
  schema?: string;
  /** A SQL statement's class and command: the card's title names them. */
  statement?: ToolPresenterInput['statement'];
  configRevision: number;
  /** The audit arguments, in the flat form every tool's row has. */
  args: Record<string, unknown>;
  risk: Exclude<MCPRiskClass, 'read'>;
  /** What the assistant is told it asked for. */
  summary: string;
  destructiveHints?: string[];
  writeProtection?: MCPWriteProtectionNotice;
  /** Opens the tab the user reviews, and answers its ID. */
  openTab(): Promise<string>;
}

export async function openQueryReview(
  context: QueryReviewContext,
  call: QuerySubmission,
  review: QueryReviewRequest
): Promise<MCPToolResult> {
  const { approvalBroker, approvals, queryRunCoordinator, mcpActivityModel, workspaceModel } =
    context.deps;
  const { operationId, left, release } = call;
  // A full queue is refused before anything is built for a request nobody will be shown.
  if (!approvalBroker.hasCapacity()) {
    return rejectedAnswer({ code: REVIEW_QUEUE_FULL, message: QUEUE_FULL_TEXT }, operationId);
  }
  // The client's ID is the review's: the claim runs it under this ID, once.
  try {
    queryRunCoordinator.reserveClientReview(operationId, call.submission);
  } catch (error) {
    return rejectedAnswer(codedError(error), operationId);
  }

  let tabId: string;
  try {
    tabId = await review.openTab();
  } catch (error) {
    queryRunCoordinator.releaseReview(operationId);
    throw error;
  }
  // The broker records and settles this call's audit row from here — see the wrapper in
  // `mcpServer.ts`, which stands down when it sees this.
  setMCPActivityContext({ tabId, ownsAuditRow: true });

  const toolName = call.toolName ?? 'query_execute';
  const argsSummary = summarizeMCPArgs(toolName, review.args, 'summary').summary;
  const transportGeneration = unattendedTransportGeneration();
  // A failure here leaves no reserved ID and no review tab behind.
  const requested = approvalBroker
    .request({
      // No thunk. An approved query is claimed and run by `providerApprovals.approveAndExecute`
      // in the user's sandbox; the broker never executes a query.
      kind: 'query',
      toolName,
      risk: review.risk,
      sessionId: (call.extra as MCPRequestExtra | undefined)?.sessionId ?? null,
      summary: review.summary,
      // Same registry the generic gate uses, so the tab's banner and a corner card for the
      // same call cannot say different things about what running it means.
      presentation:
        presentTool('query_execute', {
          args: argsSummary,
          connectionName: review.connectionName,
          dbName: review.databaseLabel ?? review.database,
          ...(review.statement ? { statement: review.statement } : {})
        }) ?? undefined,
      argsPreview: argsSummary,
      rawArgs: review.args,
      tabId,
      connectionId: review.connectionId,
      connectionName: review.connectionName,
      dbName: review.database,
      ...(review.databaseLabel ? { dbLabel: review.databaseLabel } : {}),
      ...(review.schema ? { schema: review.schema } : {}),
      ...(review.destructiveHints ? { destructiveHints: review.destructiveHints } : {}),
      // Carried onto the card, which holds Approve inert until the override is ticked; the
      // claim turns the bypass on only when this notice exists.
      ...(review.writeProtection ? { writeProtection: review.writeProtection } : {}),
      activity: mcpActivityModel,
      // The call's generation (the wrapper's context): its MCP stop expires this review.
      ...(transportGeneration === undefined ? {} : { transportGeneration }),
      operationId,
      clientOperationId: true,
      configRevision: review.configRevision,
      submittedDigest: call.submittedDigest,
      reviewDigest: call.submittedDigest,
      onRefused: () => queryRunCoordinator.releaseReview(operationId)
    })
    .catch(async (error: unknown) => {
      queryRunCoordinator.releaseReview(operationId);
      await workspaceModel.removeTab(tabId).catch(() => {});
      throw error;
    });
  const { approval, rejectedAtCapacity } = await requested;

  // The capacity check above raced another session, and the tab is already open. Say so:
  // the AI can tell the user which tab to close.
  if (rejectedAtCapacity) {
    queryRunCoordinator.releaseReview(operationId);
    return rejectedAnswer({ code: REVIEW_QUEUE_FULL, message: QUEUE_FULL_TEXT }, operationId);
  }

  release();
  const outcome =
    left() === 0
      ? 'hold_elapsed'
      : await approvals.hold({
          approvalId: approval.id,
          toolName,
          extra: call.extra as MCPRequestExtra | undefined,
          maxMs: left()
        });
  return context.afterDecision(outcome, operationId, approval.id, tabId, approval.expiresAt, left);
}
