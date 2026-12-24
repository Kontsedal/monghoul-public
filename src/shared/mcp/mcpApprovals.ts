/**
 * The MCP risk taxonomy and approval record. Risk belongs to the tool; the policy is the user's.
 */

export type MCPRiskClass = 'read' | 'write' | 'destructive';
export type MCPPolicyDecision = 'allow' | 'ask';

/** Where a tool's effect lands, so un-gating themes does not un-gate a database copy. */
export type MCPToolTouches = 'monghoul' | 'database';

/**
 * What a user is asked to decide: the two axes crossed, collapsed to three rows.
 *
 * |            | reversible  | permanent   |
 * |------------|-------------|-------------|
 * | Monghoul   | `workspace` | `appDelete` |
 * | a database | `database`  | `database`  |
 *
 * Anything that reaches a server is one decision, so the database column is one row.
 */
export type MCPPermissionTier = 'workspace' | 'appDelete' | 'database';

/** In the order they are shown, which is ascending stakes. */
export const MCP_PERMISSION_TIERS: readonly MCPPermissionTier[] = [
  'workspace',
  'appDelete',
  'database'
];

/** One Permissions row; the count is computed server-side. */
export type MCPPermissionTierRow = {
  tier: MCPPermissionTier;
  toolCount: number;
};

/** Written out, not mapped: a mapped type would hide `toolOverrides` behind an index signature. */
export type MCPToolPolicy = {
  workspace: MCPPolicyDecision;
  appDelete: MCPPolicyDecision;
  database: MCPPolicyDecision;
  /** Wins over the tier. To `save`, absent keeps the stored map and `{}` clears it. */
  toolOverrides?: Record<string, MCPPolicyDecision>;
};

/** The governing row, or `null` for a read; `database` wins. */
export function permissionTier(
  risk: MCPRiskClass,
  touches: MCPToolTouches
): MCPPermissionTier | null {
  if (risk === 'read') return null;
  if (touches === 'database') return 'database';
  return risk === 'destructive' ? 'appDelete' : 'workspace';
}

export type MCPApprovalKind = 'query' | 'tool';

/** The card's per-tool copy (`toolPresenters.ts`). No risk info: `TOOL_RISK` is the one source. */
export type MCPApprovalPresentation = {
  /** Imperative, naming the action and its target: `Delete collection 'orders_archive'`. */
  title: string;
  /** What happens — and, where that is the reassuring half, what does not. */
  consequence: string;
  /** The confirming button's label: `Delete collection`. */
  verb: string;
};

/** A protected-scope write: confirm stays inert until the user ticks the override. */
export type MCPWriteProtectionNotice = {
  /** The connection whose setting this is, by the name the user gave it. */
  connectionName: string;
  /** What the protection covers for this call — `shop` or `shop.orders`. */
  target: string;
  /** Whether `target` names a whole database or one collection, so the copy can say which. */
  scope: 'database' | 'collection';
};

export type MCPApprovalStatus =
  | 'pending'
  /** Kind `tool` only: a query review is claimed instead. */
  | 'approved'
  /** A tool's deferred thunk, or a claimed query review's run. */
  | 'executing'
  | 'completed'
  | 'failed'
  | 'rejected'
  | 'expired';

/** How much of a submitted query `argsPreview.code` keeps; the renderer compares only up to it. */
export const ARGS_CODE_MAX_BYTES = 10 * 1024;

export type MCPApprovalSummary = {
  /** nanoid */
  id: string;
  kind: MCPApprovalKind;
  toolName: string;
  risk: Exclude<MCPRiskClass, 'read'>;
  sessionId: string | null;
  /** Server-built and redacted; the model's copy too, and the card's fallback. */
  summary: string;
  /** Per-tool card copy. Absent for a tool with no presenter; see the type. */
  presentation?: MCPApprovalPresentation;
  /** Redacted args. `code` is the submitted query, capped: read it through `proposedCodeOf`. */
  argsPreview: Record<string, unknown>;
  /** Kind `query` only. */
  tabId?: string;
  connectionId?: string;
  /** Display name, resolved when the approval is requested — never re-read. */
  connectionName?: string;
  dbName?: string;
  /** How the card names the database when it is not `dbName`: `db0` for Redis. */
  dbLabel?: string;
  /** The SQL draft's schema, for `connection › database · schema`. Absent for the default path. */
  schema?: string;
  /** `query_execute` only: the destructive method names found in the submitted code. */
  destructiveHints?: string[];
  /** Approving carries `bypassWriteProtection` to the run: the only way MCP crosses the setting. */
  writeProtection?: MCPWriteProtectionNotice;
  /** Epoch ms. */
  requestedAt: number;
  /** End of the live hold window — what the card counts down to. */
  holdUntil: number;
  /** Full TTL; reaching it auto-rejects. */
  expiresAt: number;
  status: MCPApprovalStatus;
  decidedAt?: number;
  decidedBy?: 'user' | 'timeout' | 'system';
  /** The review's operation id; the approve claims and runs it once. */
  operationId?: string;
  /** The profile's configuration revision when the query review was requested. */
  configRevision?: number;
  /** The submitted code's digest, compared at the claim for `modifiedByUser`. */
  submittedDigest?: string;
  /** In the claim's encoding; never compared with `submittedDigest`. */
  reviewDigest?: string;
  /** The claimed run's code differs from the code the assistant submitted. */
  modifiedByUser?: boolean;
  /** The digest of what the claimed run executed. The client reads it. */
  executedDigest?: string;
};

/** Here, not in `@shared/events`, to keep the router's types light. */
export type MCPApprovalEvent =
  | { type: 'mcp:approval-requested'; payload: { approval: MCPApprovalSummary } }
  | { type: 'mcp:approval-resolved'; payload: { approval: MCPApprovalSummary } }
  | { type: 'mcp:approval-expired'; payload: { approval: MCPApprovalSummary } };

/** The decision for a call; `tier` is `null` for a read. A per-tool override wins both ways. */
export function effectiveDecision(
  policy: MCPToolPolicy,
  toolName: string,
  tier: MCPPermissionTier | null
): MCPPolicyDecision {
  if (tier === null) return 'allow';
  return policy.toolOverrides?.[toolName] ?? policy[tier];
}

/** Fresh-install defaults; `appDelete` asks. */
export function defaultMCPToolPolicy(): MCPToolPolicy {
  return { workspace: 'allow', appDelete: 'ask', database: 'ask' };
}

/** What a pre-1.9.2 `reviewModeEnabled` switch means as a policy. */
export function toolPolicyFromReviewMode(on: boolean): MCPToolPolicy {
  const permanent = on ? 'ask' : 'allow';
  return { workspace: 'allow', appDelete: permanent, database: permanent };
}
