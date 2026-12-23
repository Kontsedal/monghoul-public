/**
 * The one run of an approved request: `runApproved` for a tool's own thunk, and `claimQuery` for a
 * query review, which its run settles. Each claims the entry in the same step as its checks.
 */
import type { MCPApprovalSummary } from '@shared/mcp/mcpApprovals';
import { logger } from '../../platform/logger';
import { durationBucket, TelemetryEvents } from '../../telemetry';
import { type MCPActivityContext, runWithMCPActivityContext } from '../activity/mcpActivityContext';
import type { BrokerEntry, MCPToolResult } from './approvalContract';
import { firstToolText } from './approvalRecords';
import type { ApprovalReports } from './approvalReports';
import type { ApprovalStore } from './approvalStore';

export function createApprovalExecution(
  store: Pick<ApprovalStore, 'get'>,
  { track, emit, settleActivity }: ApprovalReports
) {
  /**
   * Inline for a live holder, else here for `operation_get`; `executionClaimed` makes it run once.
   */
  async function runApproved(id: string): Promise<MCPToolResult | null> {
    const entry = store.get(id);
    if (!entry) return null;
    // Already claimed: await the run rather than read a result that is not there yet.
    if (entry.executionClaimed) return (await entry.executing) ?? entry.result ?? null;
    if (entry.summary.status !== 'approved') return entry.result ?? null;
    if (!entry.execute) return null;
    entry.executionClaimed = true;
    const running = execute(entry, id);
    entry.executing = running;
    return running;
  }

  /** Run once; the promise is parked on the entry so every caller awaits the same run. */
  async function execute(entry: BrokerEntry, id: string): Promise<MCPToolResult> {
    entry.summary = { ...entry.summary, status: 'executing' };
    emit(entry, 'mcp:approval-resolved');

    const startedAt = Date.now();
    // The user approved it, so the run is the user's and an MCP stop leaves it.
    const activity: MCPActivityContext = {};
    const approval = {
      decision: 'approved' as const,
      decidedAt: entry.summary.decidedAt ?? startedAt,
      latencyMs: (entry.summary.decidedAt ?? startedAt) - entry.summary.requestedAt
    };

    /** Written and awaited before the thunk runs, so a late write cannot overwrite it. */
    await settleActivity(entry, { approval });

    try {
      const result = await runWithMCPActivityContext(activity, () => entry.execute!());
      entry.result = result;
      entry.summary = { ...entry.summary, status: result.isError ? 'failed' : 'completed' };
      entry.settledAt = Date.now();
      emit(entry, 'mcp:approval-resolved');
      await settleActivity(entry, {
        // The thunk re-checks scope, which may have narrowed; that refusal is `denied_scope`.
        outcome: activity.deniedScope ? 'denied_scope' : result.isError ? 'error' : 'success',
        error: result.isError ? firstToolText(result) : undefined,
        approval,
        durationMs: Date.now() - startedAt,
        tabId: activity.tabId,
        operationLogId: activity.operationLogId
      });
      return result;
    } catch (err) {
      // A thrown thunk becomes a result `operation_get` can return.
      const message = err instanceof Error ? err.message : String(err);
      logger.warn({ err, approvalId: id }, 'Approved MCP operation threw');
      const result: MCPToolResult = {
        content: [{ type: 'text', text: message }],
        isError: true
      };
      entry.result = result;
      entry.summary = { ...entry.summary, status: 'failed' };
      entry.settledAt = Date.now();
      emit(entry, 'mcp:approval-resolved');
      await settleActivity(entry, {
        outcome: 'error',
        error: message,
        approval,
        durationMs: Date.now() - startedAt,
        tabId: activity.tabId,
        operationLogId: activity.operationLogId
      });
      return result;
    }
  }

  /** Synchronous, so the caller registers the run before any other decision can land. */
  function claimQuery(
    id: string,
    claim: { modifiedByUser: boolean; executedDigest?: string }
  ): { claimed: boolean; approval: MCPApprovalSummary | undefined } {
    const entry = store.get(id);
    if (!entry) return { claimed: false, approval: undefined };
    if (entry.summary.kind !== 'query' || entry.summary.status !== 'pending') {
      return { claimed: false, approval: { ...entry.summary } };
    }
    // Past its expiry, though the timer has not fired yet: it is not claimable.
    if (Date.now() >= entry.summary.expiresAt) {
      return { claimed: false, approval: { ...entry.summary } };
    }
    clearTimeout(entry.expiryTimer);
    const decidedAt = Date.now();
    const latencyMs = decidedAt - entry.summary.requestedAt;
    const inline = entry.holders > 0;
    entry.executionClaimed = true;
    entry.summary = {
      ...entry.summary,
      status: 'executing',
      decidedAt,
      decidedBy: 'user',
      modifiedByUser: claim.modifiedByUser,
      ...(claim.executedDigest === undefined ? {} : { executedDigest: claim.executedDigest })
    };
    entry.settledAt = decidedAt;
    entry.settle('approved');
    emit(entry, 'mcp:approval-resolved');
    track(TelemetryEvents.MCP_APPROVAL_RESOLVED, {
      tool: entry.summary.toolName,
      risk: entry.summary.risk,
      decision: 'approved',
      inline,
      time_to_decision: durationBucket(latencyMs)
    });
    void settleActivity(entry, {
      approval: { decision: 'approved', decidedAt, latencyMs },
      modifiedByUser: claim.modifiedByUser,
      ...(claim.executedDigest === undefined ? {} : { executedDigest: claim.executedDigest })
    });
    return { claimed: true, approval: { ...entry.summary } };
  }

  /** Close a claimed query review with its run's own outcome. */
  async function settleClaimedQuery(
    id: string,
    run: {
      outcome: 'success' | 'error' | 'cancelled' | 'unknown';
      answer: MCPToolResult;
      error?: string;
      operationLogId?: string;
      durationMs?: number;
    }
  ): Promise<void> {
    const entry = store.get(id);
    if (entry?.summary.status !== 'executing') return;
    entry.result = run.answer;
    entry.summary = {
      ...entry.summary,
      status: run.outcome === 'success' ? 'completed' : 'failed'
    };
    entry.settledAt = Date.now();
    emit(entry, 'mcp:approval-resolved');
    await settleActivity(entry, {
      // A lost COMMIT reply is unknown in the audit too: never success, never error.
      outcome:
        run.outcome === 'success' ? 'success' : run.outcome === 'unknown' ? 'unknown' : 'error',
      ...(run.error === undefined ? {} : { error: run.error }),
      ...(run.operationLogId === undefined ? {} : { operationLogId: run.operationLogId }),
      ...(run.durationMs === undefined ? {} : { durationMs: run.durationMs })
    });
  }

  return { runApproved, claimQuery, settleClaimedQuery };
}
