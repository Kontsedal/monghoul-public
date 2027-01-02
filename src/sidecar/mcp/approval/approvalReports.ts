import type { MCPApprovalEvent } from '@shared/mcp/mcpApprovals';
import { broadcastEvent } from '../../platform/eventBus';
import { logger } from '../../platform/logger';
import type { ResolveMCPActivityInput } from '../activity/mcpActivityModel';
import type { ApprovalBrokerOptions, BrokerEntry } from './approvalContract';

/** What a broker tells about an approval: the windows' event and the audit row. */
export type ApprovalReports = ReturnType<typeof createApprovalReports>;

export function createApprovalReports(options: ApprovalBrokerOptions) {
  const broadcast = (event: MCPApprovalEvent): void => (options.broadcast ?? broadcastEvent)(event);

  function emit(entry: BrokerEntry, type: MCPApprovalEvent['type']): void {
    const approval = { ...entry.summary };
    if (type === 'mcp:approval-requested') {
      broadcast({ type: 'mcp:approval-requested', payload: { approval } });
    } else if (type === 'mcp:approval-expired') {
      broadcast({ type: 'mcp:approval-expired', payload: { approval } });
    } else {
      broadcast({ type: 'mcp:approval-resolved', payload: { approval } });
    }
  }

  async function settleActivity(entry: BrokerEntry, patch: ResolveMCPActivityInput): Promise<void> {
    const recorder = entry.activity ?? options.activity;
    if (!recorder || !entry.activityId) return;
    await recorder.resolve(entry.activityId, patch).catch((err: unknown) => {
      logger.warn({ err, approvalId: entry.summary.id }, 'Failed to settle MCP approval audit row');
    });
  }

  return { emit, settleActivity };
}
