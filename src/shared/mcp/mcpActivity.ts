/**
 * One row of the MCP audit trail. `outcome` comes from the tool result, since a failed MCP tool
 * still answers HTTP 200.
 */

import type { MCPRiskClass } from './mcpApprovals';

export type MCPActivityOutcome =
  | 'success'
  | 'error'
  | 'denied_scope'
  | 'rejected'
  | 'expired'
  /** A write whose COMMIT went out with no reply: neither a success nor a failure. */
  | 'unknown'
  | 'pending';

export type MCPApprovalDecision = 'approved' | 'rejected' | 'expired';

export interface MCPActivityEntry {
  id: string;
  type: 'session_init' | 'tool_call';
  toolName?: string;
  sessionId?: string;
  /** Self-reported in `initialize`: a label, never a decision key. */
  clientName?: string;
  clientVersion?: string;
  riskClass?: MCPRiskClass;
  connectionId?: string;
  connectionName?: string;
  dbName?: string;
  argsSummary?: Record<string, unknown>;
  /** Only under `activityArgsMode: 'full'`, and only on the by-id read. */
  argsFull?: unknown;
  /** A sentence built at read time from the approval card's presenters. */
  title?: string;
  outcome: MCPActivityOutcome;
  error?: string;
  approvalDecision?: MCPApprovalDecision;
  approvalDecidedAt?: number;
  approvalLatencyMs?: number;
  durationMs?: number;
  /** Soft links for cross-navigation — the target may have been deleted since. */
  operationLogId?: string;
  tabId?: string;
  /**
   * The operation, the submitted and approved digests, and whether the user edited. The two digest
   * encodings differ and are never compared.
   */
  operationId?: string;
  submittedDigest?: string;
  executedDigest?: string;
  modifiedByUser?: boolean;
  /** Epoch ms. */
  createdAt: number;
}
