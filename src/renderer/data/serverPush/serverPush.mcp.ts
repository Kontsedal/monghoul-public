/** The MCP events: the approvals queue, the activity feed and the sessions. */
import {
  mcpActivityCountQuery,
  mcpActivityDetailQuery,
  mcpActivityGateCountQuery,
  mcpActivityListQuery,
  mcpPendingApprovalsQuery,
  mcpSettingsQuery
} from '@renderer/data/queries/mcp';
import { bindFor } from '@renderer/data/queries/rootQueries';
import type { AppDeps } from '@renderer/platform/deps';
import type { MCPActivityEntry } from '@shared/mcp/mcpActivity';
import type { MCPApprovalStatus, MCPApprovalSummary } from '@shared/mcp/mcpApprovals';
import type { AtomicEvent } from '@shared/types';

/** `executing`, `completed` and `failed` follow an approval, so they read as approved. */
function settledOutcome(status: MCPApprovalStatus): 'approved' | 'rejected' | 'expired' {
  if (status === 'rejected') return 'rejected';
  if (status === 'expired') return 'expired';
  return 'approved';
}

/** Whether the event was one of these. */
export function applyMcpEvent(
  type: AtomicEvent['type'],
  payload: unknown,
  { trpc, events }: Pick<AppDeps, 'trpc' | 'events'>
): boolean {
  switch (type) {
    /** Peek-gated, since an empty key reads as loaded and empty; append if absent. */
    case 'mcp:approval-requested': {
      const { approval } = payload as { approval: MCPApprovalSummary };
      if (bindFor(trpc, mcpPendingApprovalsQuery).peek() === undefined) {
        bindFor(trpc, mcpPendingApprovalsQuery).invalidate();
      } else {
        bindFor(trpc, mcpPendingApprovalsQuery).write((prev) => {
          if (!prev) return prev ?? [];
          return prev.some((a) => a.id === approval.id) ? prev : [...prev, approval];
        });
      }
      // Emitted even for a known row, since the sidecar never re-broadcasts.
      events.mcpApprovalRequested.emit({
        approvalId: approval.id,
        risk: approval.risk,
        summary: approval.summary
      });
      return true;
    }

    /** Idempotent; only the first transition finds the row and emits. */
    case 'mcp:approval-resolved':
    case 'mcp:approval-expired': {
      const { approval } = payload as { approval: MCPApprovalSummary };
      const queue = bindFor(trpc, mcpPendingApprovalsQuery).peek();
      if (queue === undefined) {
        // Nothing cached: refetch.
        bindFor(trpc, mcpPendingApprovalsQuery).invalidate();
        return true;
      }
      // Post-pending by contract.
      if (approval.status === 'pending') return true;
      if (!queue.some((a) => a.id === approval.id)) return true;
      bindFor(trpc, mcpPendingApprovalsQuery).write((prev) =>
        (prev ?? []).filter((a) => a.id !== approval.id)
      );
      events.mcpApprovalSettled.emit({
        approvalId: approval.id,
        outcome: settledOutcome(approval.status),
        ...(approval.tabId ? { tabId: approval.tabId } : {}),
        // Who ended it: the review banner's note says so.
        ...(approval.decidedBy ? { decidedBy: approval.decidedBy } : {})
      });
      return true;
    }

    case 'mcp:activity': {
      const { activity } = payload as { activity: MCPActivityEntry };
      // Invalidate, not upsert: the reads are keyed by whole filters.
      bindFor(trpc, mcpActivityListQuery).invalidateAll();
      bindFor(trpc, mcpActivityCountQuery).invalidateAll();
      // The Logs switcher gate has no poll.
      bindFor(trpc, mcpActivityGateCountQuery).invalidateAll();
      // Only if cached, or `replace` would bind an entry per call.
      if (bindFor(trpc, mcpActivityDetailQuery).peek(activity.id) !== undefined) {
        bindFor(trpc, mcpActivityDetailQuery).replace(activity.id, activity);
      }
      // The Footer's unread dot rides this and ignores the payload; the drawer's feed reads it.
      events.mcpActivity.emit(activity);
      return true;
    }

    case 'mcp:sessions-changed':
      // `activeSessions` lives on the settings record.
      bindFor(trpc, mcpSettingsQuery).invalidate();
      return true;

    default:
      return false;
  }
}
