import type { MCPApprovalSummary } from '@shared/mcp/mcpApprovals';
import { nanoid } from 'nanoid';
import { logger } from '../../platform/logger';
import type {
  ApprovalActivityRecorder,
  ApprovalRequestInput,
  MCPToolResult
} from './approvalContract';

/** The two audit rows a broker request writes. */

/**
 * A request refused because `MAX_PENDING` requests already wait. No event and no `pending` row:
 * there is nothing for a human to decide, so putting it on the queue would only make the queue
 * harder to clear. One `error` row records that it happened.
 */
export async function refuseAtCapacity(
  input: ApprovalRequestInput,
  recorder: ApprovalActivityRecorder | undefined,
  now: number
): Promise<MCPApprovalSummary> {
  await recorder
    ?.record({
      type: 'tool_call',
      toolName: input.toolName,
      sessionId: input.sessionId ?? undefined,
      riskClass: input.risk,
      target: {
        connectionId: input.connectionId,
        connectionName: input.connectionName,
        dbName: input.dbName
      },
      args: input.rawArgs,
      ...(input.engine === undefined ? {} : { engine: input.engine }),
      ...(input.subject === undefined ? {} : { subject: input.subject }),
      outcome: 'error',
      error: 'Refused: too many approvals are already waiting for a decision',
      ...(input.operationId === undefined ? {} : { operationId: input.operationId }),
      ...(input.submittedDigest === undefined ? {} : { submittedDigest: input.submittedDigest })
    })
    .catch(() => {});
  return {
    id: nanoid(),
    kind: input.kind,
    toolName: input.toolName,
    risk: input.risk,
    sessionId: input.sessionId,
    summary: input.summary,
    argsPreview: input.argsPreview,
    requestedAt: now,
    holdUntil: now,
    expiresAt: now,
    status: 'rejected',
    decidedAt: now,
    decidedBy: 'system',
    ...(input.operationId === undefined ? {} : { operationId: input.operationId })
  };
}

/**
 * The `pending` row of a request the user must decide. The broker settles this same row on the
 * decision, so the renderer upserts one entry rather than two. Answers `null` when the write
 * failed: the request still stands, and only its audit row is missing.
 */
export async function recordPendingRequest(
  input: ApprovalRequestInput,
  recorder: ApprovalActivityRecorder | undefined
): Promise<{ id: string } | null | undefined> {
  return recorder
    ?.record({
      type: 'tool_call',
      toolName: input.toolName,
      sessionId: input.sessionId ?? undefined,
      riskClass: input.risk,
      target: {
        connectionId: input.connectionId,
        connectionName: input.connectionName,
        dbName: input.dbName
      },
      args: input.rawArgs,
      ...(input.engine === undefined ? {} : { engine: input.engine }),
      ...(input.subject === undefined ? {} : { subject: input.subject }),
      outcome: 'pending',
      tabId: input.tabId,
      ...(input.operationId === undefined ? {} : { operationId: input.operationId }),
      ...(input.submittedDigest === undefined ? {} : { submittedDigest: input.submittedDigest })
    })
    .catch((err: unknown) => {
      logger.warn({ err, tool: input.toolName }, 'Failed to record pending MCP approval');
      return null;
    });
}

/** The sentence a tool answered with, which is what an audit row records as its error. */
export function firstToolText(result: MCPToolResult): string | undefined {
  const first = result.content?.[0];
  return first && first.type === 'text' ? first.text : undefined;
}
