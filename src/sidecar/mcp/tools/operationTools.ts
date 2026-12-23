import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { MCPApprovalSummary } from '@shared/mcp/mcpApprovals';
import { RESULT_API_VERSION } from '@shared/providers/resultEnvelope';
import { z } from 'zod';
import { resultErrorText, resultOutcome } from '../../providers/run/operationResults';
import {
  boundedAnswer,
  CANCELLED_BY_APP_TEXT,
  OPERATION_UNKNOWN,
  REVIEW_EXPIRED,
  REVIEW_REJECTED,
  RUN_REFUSED,
  resultGetOutputSchema,
  reviewOf,
  v2Answer
} from '../answers/operationAnswers';
import type { MCPToolContext } from '../mcpToolContext';

/**
 * The listing shape: enough to identify a request and decide whether to keep waiting, and no
 * arguments. `argsPreview` carries the submitted query code verbatim (capped at 10 KB), so a full
 * listing would be mostly what the client already wrote. Naming one operation gives the whole.
 */
function brief(approval: MCPApprovalSummary) {
  return {
    approvalId: approval.id,
    toolName: approval.toolName,
    kind: approval.kind,
    risk: approval.risk,
    status: approval.status,
    summary: approval.summary,
    ...(approval.tabId ? { tabId: approval.tabId } : {}),
    ...(approval.operationId ? { operationId: approval.operationId } : {}),
    requestedAt: approval.requestedAt,
    holdUntil: approval.holdUntil,
    expiresAt: approval.expiresAt
  };
}

const UNKNOWN_TEXT =
  'No operation of this app has this ID. It may have ended before the app restarted. Re-issue the original call with a new operationId if the user still wants it.';

/**
 * `operation_get` and `result_get`. Both read an operation by its ID and
 * never the tab it ran in. The wrapper's scope guard has already checked the operation's target
 * (`mcpScopeGuard.ts`), so knowing an ID grants no authority.
 */
export function registerOperationTools(server: MCPServer, deps: MCPToolContext) {
  const { approvalBroker, operationResults, scope } = deps;

  server.tool(
    'operation_get',
    'The state of a request you made: a query, or a tool call that waits for the user. Pass its operationId. The state is awaiting-review, running, completed (read the result with result_get), rejected (with error.code), expired or unknown. With no operationId it lists the requests that wait for the user or were decided recently, which is how you recover when a call timed out on your side. Other app operations, such as exports, are in operation_list.',
    {
      operationId: z
        .string()
        .optional()
        .describe('The operation to check. Omit to list pending and recent requests.')
    },
    async ({ operationId }) => {
      if (operationId === undefined) {
        // Not filtered by session: a session ID is not a trust boundary here, the bearer token is,
        // and the transport makes a new session ID on recovery, the case this listing is for. It
        // is filtered by the scope, because a request names its target.
        const pending = scope.filterRows(approvalBroker.listPending()).map(brief);
        return v2Answer({
          apiVersion: RESULT_API_VERSION,
          pending,
          recent: scope.filterRows(approvalBroker.listRecent()).map(brief),
          tip: pending.length
            ? 'Poll operation_get({operationId}) about every 15 seconds until one of these settles.'
            : 'Nothing is waiting. Re-issue the original call if you still need it.'
        });
      }

      const base = { apiVersion: RESULT_API_VERSION, operationId };
      const approval = approvalBroker.findByOperationId(operationId);
      if (approval?.status === 'pending') {
        return v2Answer({
          ...base,
          state: 'awaiting-review',
          approvalId: approval.id,
          toolName: approval.toolName,
          expiresAt: approval.expiresAt,
          ...(approval.tabId ? { tabId: approval.tabId } : {}),
          // The whole request, and only here: naming one operation is the recovery path for a
          // client that lost the context it made the call in.
          summary: approval.summary,
          argsPreview: approval.argsPreview,
          message: 'Still waiting for the user. Poll again in about 15 seconds.'
        });
      }
      if (approval?.status === 'rejected' || approval?.status === 'expired') {
        const rejected = approval.status === 'rejected';
        return v2Answer(
          {
            ...base,
            state: 'rejected',
            approvalId: approval.id,
            error: {
              code: rejected ? REVIEW_REJECTED : REVIEW_EXPIRED,
              message: !rejected
                ? 'The request expired without an answer and nothing ran. Ask the user before you request it again.'
                : approval.decidedBy === 'system'
                  ? CANCELLED_BY_APP_TEXT
                  : 'The user rejected this request. This is a decision, not a transient failure. Do not retry it.'
            }
          },
          true
        );
      }
      if (approval !== undefined && approval.kind !== 'query') {
        // A gated tool's answer, handed back exactly as the tool produced it: a deferred call is
        // the same as an inline one once the client reads it.
        const stored = approvalBroker.getResult(approval.id);
        if (stored) return stored;
        return v2Answer({
          ...base,
          state: 'running',
          approvalId: approval.id,
          toolName: approval.toolName,
          message: 'Approved and running. Poll again in a few seconds.'
        });
      }

      const read = await operationResults.read(operationId);
      switch (read.kind) {
        case 'running':
          return v2Answer({
            ...base,
            state: 'running',
            message: 'The query is running. Poll again in a few seconds.'
          });
        case 'awaiting-review':
          return v2Answer({ ...base, state: 'awaiting-review' });
        case 'expired':
          return v2Answer({
            ...base,
            state: 'expired',
            message: 'The operation ended and its result is no longer held.'
          });
        case 'unknown':
          return v2Answer(
            {
              ...base,
              state: 'unknown',
              error: { code: OPERATION_UNKNOWN, message: UNKNOWN_TEXT }
            },
            true
          );
        default:
          if (read.status === 'rejected') {
            return v2Answer(
              {
                ...base,
                state: 'rejected',
                error: {
                  code: RUN_REFUSED,
                  message: resultErrorText(read) ?? 'The run was refused.'
                }
              },
              true
            );
          }
          return v2Answer({
            ...base,
            state: 'completed',
            outcome: resultOutcome(read),
            payloadAvailability: read.payloadAvailability,
            ...reviewOf(approval, read.receipt),
            ...(read.target.tabId === undefined ? {} : { tabId: read.target.tabId }),
            message: 'Read the result with result_get.'
          });
      }
    }
  );

  server.registerTool(
    'result_get',
    {
      description:
        "The result of a query operation, by its operationId, bounded to 1 MiB: {apiVersion, operationId, providerId, payloadAvailability, result, projection}. It is that operation's own result, never a later run of its tab. payloadAvailability is live, stored, suppressed (the connection keeps documents off disk and the app no longer holds them) or expired. projection.complete is false when documents were left out to fit. While the query runs or waits for review, the answer has a state instead: poll again. To read a run the user started, take the tab's latestOperationId from tab_get or workspace_get.",
      inputSchema: z.strictObject({
        operationId: z.string().describe('The operation whose result to read')
      }),
      outputSchema: resultGetOutputSchema
    },
    async ({ operationId }) => {
      const read = await operationResults.read(operationId);
      const base = { apiVersion: RESULT_API_VERSION, operationId };
      if (read.kind === 'running' || read.kind === 'awaiting-review') {
        return v2Answer({
          ...base,
          state: read.kind,
          message:
            read.kind === 'running'
              ? 'The query is still running. Poll again in a few seconds.'
              : 'The query waits for the user. Poll operation_get about every 15 seconds.'
        });
      }
      if (read.kind === 'unknown') {
        return v2Answer(
          { ...base, error: { code: OPERATION_UNKNOWN, message: UNKNOWN_TEXT } },
          true
        );
      }
      return v2Answer(
        boundedAnswer(
          (budget) => operationResults.envelope(read, budget) as unknown as Record<string, unknown>
        )
      );
    }
  );
}
