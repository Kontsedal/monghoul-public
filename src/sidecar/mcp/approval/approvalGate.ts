/**
 * Between a tool call and the approval broker: the user's card and the audit trail share one
 * redacted summary, and the model gets one of five JSON answers it can act on alone.
 */

import type { MCPRiskClass, MCPWriteProtectionNotice } from '@shared/mcp/mcpApprovals';
import { logger } from '../../platform/logger';
import type { ConnectionService } from '../../providers/mongodb/catalog/connectionService';
import type { MCPScopeGuard } from '../access/mcpScopeGuard';
import type { MCPWriteProtectionGuard } from '../access/mcpWriteProtectionGuard';
import { setMCPActivityContext } from '../activity/mcpActivityContext';
import type { MCPActivityModel } from '../activity/mcpActivityModel';
import { summarizeMCPArgs } from '../activity/mcpArgsSummary';
import { CANCELLED_BY_APP_TEXT } from '../answers/operationAnswers';
import { presentTool } from '../toolInfo/toolPresenters';
import type { MCPSubjectResolver } from '../toolInfo/toolSubjects';
import {
  type ApprovalBroker,
  type ApprovalWaitOutcome,
  approvalHoldMs,
  approvalProgressMs,
  type MCPToolResult
} from './approvalBroker';

/** The SDK's `RequestHandlerExtra`, typed structurally to keep the SDK out of this graph. */
export interface MCPRequestExtra {
  signal?: AbortSignal;
  sessionId?: string;
  _meta?: { progressToken?: string | number };
}

export interface ApprovalGateInput {
  name: string;
  risk: Exclude<MCPRiskClass, 'read'>;
  toolArgs: unknown;
  extra: MCPRequestExtra | undefined;
  run: () => Promise<MCPToolResult>;
  /**
   * Forwarded to the card, which keeps its confirm button inert until the user ticks the override.
   */
  writeProtection?: MCPWriteProtectionNotice;
  /** The transport generation the call arrived in; its stop expires the request. */
  transportGeneration?: number;
  /** The engine of the args' code when they name none, for the redaction (`trailEngine.ts`). */
  engine?: string;
}

interface ApprovalHoldInput {
  approvalId: string;
  toolName: string;
  extra: MCPRequestExtra | undefined;
  /** A shorter hold than the default: `query_execute`'s wait bounds its hold. */
  maxMs?: number;
}

export interface ApprovalGate {
  gate(input: ApprovalGateInput): Promise<MCPToolResult>;
  /** The hold window on its own — `query_execute` gates itself and reuses the mechanics. */
  hold(input: ApprovalHoldInput): Promise<ApprovalWaitOutcome>;
  /** Tolerates an id that names nothing: a gated call may well be the one that gets that wrong. */
  resolveConnectionName(connectionId: string | undefined): Promise<string | undefined>;
}

/** To the assistant, when the user switched the tool off while it waited for review. */
export const BLOCKED_DURING_REVIEW_TEXT =
  "The user switched this tool off in Monghoul's AI Access settings while the request waited. Nothing ran. This is a settled decision, not a transient failure — do not retry it.";

/** To the assistant, when write protection changed while the user reviewed a tool call. */
export const PROTECTION_CHANGED_TEXT =
  'Write protection changed while the user reviewed this request. Nothing ran. Ask again so the user sees the protection.';

/** Whether the protection a call meets now is the one its card showed the user. */
function sameProtection(
  shown: MCPWriteProtectionNotice | undefined,
  now: MCPWriteProtectionNotice | null
): boolean {
  if (now === null) return true;
  return shown !== undefined && shown.target === now.target && shown.scope === now.scope;
}

export interface ApprovalGateDeps {
  broker: ApprovalBroker;
  scope: MCPScopeGuard;
  /** Rechecked when an approved call runs, as the scope is. */
  writeProtection: MCPWriteProtectionGuard;
  /** Whether the user has switched the tool off now (`toolBlockOf`); rechecked at the run. */
  isBlocked?: (toolName: string) => boolean;
  connectionService: ConnectionService;
  /** The name of a profile of any provider; `connectionService` reads MongoDB's only. */
  profileName?: (connectionId: string) => Promise<string | undefined>;
  /** Names the subject of an id argument for the card; injected, since `presentTool` stays pure. */
  subjects: MCPSubjectResolver;
  activity: MCPActivityModel;
  /** Sends one hold-window progress ping. See `mcpServer.ts` for why it carries no request id. */
  notify: (progressToken: string | number, progress: number, message: string) => void;
  /** Every gated call gets an operation id. */
  newOperationId: () => string;
}

export function createApprovalGate(deps: ApprovalGateDeps): ApprovalGate {
  const { broker, scope, writeProtection, connectionService, activity, subjects, notify } = deps;
  const { newOperationId } = deps;

  async function resolveConnectionName(connectionId?: string): Promise<string | undefined> {
    if (!connectionId) return undefined;
    try {
      if (deps.profileName) return await deps.profileName(connectionId);
      return (await connectionService.getById(connectionId))?.name;
    } catch (err) {
      logger.warn({ err, connectionId }, 'Failed to resolve connection name for MCP approval');
      return undefined;
    }
  }

  /** The fallback sentence, which `operation_get` reads back; it names the tool. */
  function describe(
    toolName: string,
    target: { connectionName?: string; dbName?: string }
  ): string {
    const where = [target.connectionName, target.dbName].filter(Boolean).join(' / ');
    return where
      ? `An AI assistant wants to call ${toolName} on ${where}.`
      : `An AI assistant wants to call ${toolName}.`;
  }

  async function hold(input: ApprovalHoldInput): Promise<ApprovalWaitOutcome> {
    const progressToken = input.extra?._meta?.progressToken;
    const startedAt = Date.now();
    let pingTimer: ReturnType<typeof setInterval> | undefined;

    // Only when the client asked for progress; unsolicited notifications break the spec.
    if (progressToken !== undefined) {
      const interval = approvalProgressMs();
      pingTimer = setInterval(() => {
        const elapsed = Math.round((Date.now() - startedAt) / 1000);
        notify(
          progressToken,
          elapsed,
          `Waiting for the user to approve ${input.toolName} (${elapsed}s). If nobody answers in time this call returns a pending approval you can poll with operation_get.`
        );
      }, interval);
      if (pingTimer.unref) pingTimer.unref();
    }

    try {
      const holdMs =
        input.maxMs === undefined ? approvalHoldMs() : Math.min(approvalHoldMs(), input.maxMs);
      return await broker.waitForDecision(input.approvalId, holdMs, input.extra?.signal);
    } finally {
      if (pingTimer) clearInterval(pingTimer);
    }
  }

  async function gate(input: ApprovalGateInput): Promise<MCPToolResult> {
    const { name, risk, toolArgs, extra, run } = input;

    // A workspace tool's code takes its engine's redaction on the card and in the trail too.
    const argsPreview = summarizeMCPArgs(name, toolArgs, 'summary', input.engine).summary;
    // The tab a call names counts as its target too.
    const target = await scope.targetOf(toolArgs);
    const connectionName = await resolveConnectionName(target.connectionId);
    // `undefined` for most tools or a gone subject; never throws (`toolSubjects.ts`).
    const subject = await subjects.resolve(name, toolArgs);
    const operationId = newOperationId();

    const { approval, rejectedAtCapacity } = await broker.request({
      kind: 'tool',
      operationId,
      toolName: name,
      risk,
      sessionId: extra?.sessionId ?? null,
      summary: describe(name, { connectionName, dbName: target.dbName }),
      // From the redacted preview, never `toolArgs`, so no password reaches a card.
      presentation:
        presentTool(name, {
          args: argsPreview,
          connectionName,
          dbName: target.dbName,
          ...(subject === undefined ? {} : { subject })
        }) ?? undefined,
      argsPreview,
      rawArgs: toolArgs,
      ...(input.engine === undefined ? {} : { engine: input.engine }),
      // The value the card used, so feed and request agree.
      ...(subject === undefined ? {} : { subject }),
      connectionId: target.connectionId,
      connectionName,
      dbName: target.dbName,
      writeProtection: input.writeProtection,
      ...(input.transportGeneration === undefined
        ? {}
        : { transportGeneration: input.transportGeneration }),
      activity,
      // Re-checked at run time, since an approval can outlive the switch and the allowlist. The
      // switch goes first, as in `invokeTool`, so a blocked tool reveals no target.
      execute: async () => {
        if (deps.isBlocked?.(name)) {
          setMCPActivityContext({ deniedScope: true });
          return errorJson({
            status: 'blocked',
            toolName: name,
            message: BLOCKED_DURING_REVIEW_TEXT
          });
        }
        const denial = await scope.rejectOutOfScope(toolArgs);
        if (denial) {
          setMCPActivityContext({ deniedScope: true });
          return denial;
        }
        // And protection: a target protected during the review runs nothing.
        const protection = await writeProtection.check(name, toolArgs);
        if (!sameProtection(input.writeProtection, protection)) {
          return errorJson({
            status: 'rejected',
            toolName: name,
            message: PROTECTION_CHANGED_TEXT
          });
        }
        return run();
      }
    });

    if (rejectedAtCapacity) {
      return errorJson({
        status: 'rejected',
        toolName: name,
        message:
          "Too many operations are waiting for the user's decision. Do not retry automatically — ask the user to clear the pending approvals in Monghoul first."
      });
    }

    const outcome = await hold({ approvalId: approval.id, toolName: name, extra });
    // A coalesced retry answers with the waiting review's id.
    const heldOperationId = approval.operationId ?? operationId;

    switch (outcome) {
      case 'approved': {
        const result = await broker.runApproved(approval.id);
        return (
          result ??
          errorJson({
            status: 'error',
            approvalId: approval.id,
            message: 'The approved operation produced no result.'
          })
        );
      }
      case 'rejected':
        return errorJson({
          status: 'rejected',
          operationId: heldOperationId,
          approvalId: approval.id,
          message:
            broker.get(approval.id)?.decidedBy === 'system'
              ? CANCELLED_BY_APP_TEXT
              : 'The user rejected this operation. This is a decision, not a transient failure — do not retry it. Ask the user what they want instead.'
        });
      case 'expired':
        return errorJson({
          status: 'expired',
          operationId: heldOperationId,
          approvalId: approval.id,
          message:
            'The approval request expired without an answer and nothing was run. Ask the user before requesting it again.'
        });
      default:
        return pendingJson(heldOperationId, approval.id, approval.expiresAt);
    }
  }

  return { gate, hold, resolveConnectionName };
}

/** A hold becomes a poll of `operation_get`; not an error. */
function pendingJson(operationId: string, approvalId: string, expiresAt: number): MCPToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(
          {
            status: 'pending_approval',
            operationId,
            approvalId,
            expiresAt,
            message: `Waiting for the user to approve this. Poll operation_get({operationId: "${operationId}"}) about every 15 seconds. It auto-rejects at ${new Date(expiresAt).toISOString()} if nobody answers.`
          },
          null,
          2
        )
      }
    ]
  };
}

export function errorJson(payload: Record<string, unknown>): MCPToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError: true
  };
}
