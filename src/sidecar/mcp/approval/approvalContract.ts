import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type {
  MCPApprovalEvent,
  MCPApprovalKind,
  MCPApprovalPresentation,
  MCPApprovalStatus,
  MCPApprovalSummary,
  MCPRiskClass,
  MCPWriteProtectionNotice
} from '@shared/mcp/mcpApprovals';
import { nanoid } from 'nanoid';
import type { RecordMCPActivityInput, ResolveMCPActivityInput } from '../activity/mcpActivityModel';

/**
 * The approval broker's types and tunables, apart from `approvalBroker.ts` so modules needing the
 * types skip the state machine. The env overrides let tests shorten the windows.
 */

/** What a gated tool answers. Stored verbatim so `operation_get` can hand it back unchanged. */
export type MCPToolResult = CallToolResult;

/** How long a gated call blocks before converting to a poll: under the SDK client's 60s timeout. */
export const DEFAULT_HOLD_MS = 55_000;
/** Reaching this auto-rejects: an approval nobody answered is a decision not to run it. */
const DEFAULT_TTL_MS = 10 * 60 * 1000;
/** How long a deferred result stays readable by `operation_get` after it is produced. */
const DEFAULT_RESULT_RETENTION_MS = 10 * 60 * 1000;
/** Gap between hold-window progress pings, when the client asked for progress at all. */
const DEFAULT_PROGRESS_MS = 15_000;

/**
 * The 26th outstanding approval is refused. A looping model would otherwise pile up cards nobody
 * can dismiss and `pending` rows retention may not evict.
 */
export const MAX_PENDING = 25;

/** What makes two requests the same operation. Two sessions asking the same thing are two asks. */
export interface ApprovalIdentity {
  kind: MCPApprovalKind;
  toolName: string;
  sessionId: string | null;
  rawArgs?: unknown;
}

/** Keys sorted, so two serialisations of one call coalesce. */
function stableStringify(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/** Fails open, toward asking: an unfingerprintable value gets a key nothing else matches. */
export function approvalFingerprint(identity: ApprovalIdentity): string {
  try {
    // Through the same serialiser rather than joined on a separator: JSON quoting is what makes
    // the four fields unambiguous, so no two identities can run into each other and hash alike.
    return stableStringify({
      kind: identity.kind,
      toolName: identity.toolName,
      sessionId: identity.sessionId ?? '',
      args: identity.rawArgs
    });
  } catch {
    return `unfingerprintable:${nanoid()}`;
  }
}

/** Housekeeping cadence for expired results. Unref'd — it must never hold the process open. */
export const DEFAULT_SWEEP_INTERVAL_MS = 60_000;

/** Read at call time, so a test can set the env var after import. */
export function envMs(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function approvalHoldMs(): number {
  return envMs('MONGHOUL_MCP_HOLD_MS', DEFAULT_HOLD_MS);
}

export function approvalTtlMs(): number {
  return envMs('MONGHOUL_MCP_APPROVAL_TTL_MS', DEFAULT_TTL_MS);
}

export function approvalProgressMs(): number {
  return envMs('MONGHOUL_MCP_PROGRESS_MS', DEFAULT_PROGRESS_MS);
}

export function resultRetentionMs(): number {
  return envMs('MONGHOUL_MCP_RESULT_RETENTION_MS', DEFAULT_RESULT_RETENTION_MS);
}

/** The model slice the broker writes through, handed in per request: the broker is a singleton. */
export interface ApprovalActivityRecorder {
  record(input: RecordMCPActivityInput): Promise<{ id: string } | null>;
  resolve(id: string, patch: ResolveMCPActivityInput): Promise<unknown>;
}

export interface ApprovalRequestInput {
  kind: MCPApprovalKind;
  toolName: string;
  risk: Exclude<MCPRiskClass, 'read'>;
  sessionId: string | null;
  /** Human sentence, already redacted, built by the gate. What the MODEL is told. */
  summary: string;
  /** Per-tool card copy from `toolPresenters.ts`. Absent for an unregistered tool. */
  presentation?: MCPApprovalPresentation;
  argsPreview: Record<string, unknown>;
  /** RAW arguments for the audit row — `MCPActivityModel` summarises and redacts them. */
  rawArgs?: unknown;
  /** The engine of the raw arguments' code when they name none (`trailEngine.ts`). */
  engine?: string;
  tabId?: string;
  connectionId?: string;
  connectionName?: string;
  /** How the card names the database when it is not `dbName` (`db0` for Redis). */
  dbLabel?: string;
  dbName?: string;
  /** A SQL review's schema, for the card's `connection › database · schema`. */
  schema?: string;
  destructiveHints?: string[];
  /** The subject by name, as the card showed it, copied onto the audit row. */
  subject?: string;
  /** Set when the call writes into write-protected scope; the card gates on it. */
  writeProtection?: MCPWriteProtectionNotice;
  /** What approval releases. Absent for a `query` review, which the run coordinator claims. */
  execute?: () => Promise<MCPToolResult>;
  activity?: ApprovalActivityRecorder;
  /** The request's operation ID: a query review's, or a gated tool call's. */
  operationId?: string;
  /** The client chose `operationId`, so it is never coalesced into another operation. */
  clientOperationId?: true;
  /** The profile revision a query review was requested at. */
  configRevision?: number;
  submittedDigest?: string;
  /**
   * The submitted request's confirmation digest, compared with the approved one for
   * `modifiedByUser`.
   */
  reviewDigest?: string;
  /** Told once when the request is rejected or expires, so its operation ID is released. */
  onRefused?: () => void;
  /** The MCP transport generation of the call; stopping it expires the request. */
  transportGeneration?: number;
}

export interface ApprovalRequestOutcome {
  approval: MCPApprovalSummary;
  /** The pending cap refused it; no card, no event. */
  rejectedAtCapacity: boolean;
  /** `approval` is an identical waiting request; this caller holds on it and gets its result. */
  coalesced: boolean;
}

export type ApprovalWaitOutcome =
  | 'approved'
  | 'rejected'
  | 'expired'
  /** The hold window ran out with the approval still pending — convert to a poll. */
  | 'hold_elapsed'
  /** The client cancelled or disconnected. The approval stays up; the card does not move. */
  | 'detached';

export interface ResolveApprovalResult {
  applied: boolean;
  status: MCPApprovalStatus;
}

export interface BrokerEntry {
  summary: MCPApprovalSummary;
  /** What a retry of this same operation would hash to. See `approvalFingerprint`. */
  fingerprint: string;
  /** How many identical requests attached to this one. Logged and measured, never shown. */
  repeats: number;
  /** Insertion order, the tiebreak for approvals raised in the same millisecond. */
  seq: number;
  execute?: () => Promise<MCPToolResult>;
  activity?: ApprovalActivityRecorder;
  activityId?: string;
  decided: Promise<Exclude<ApprovalWaitOutcome, 'hold_elapsed' | 'detached'>>;
  settle: (outcome: Exclude<ApprovalWaitOutcome, 'hold_elapsed' | 'detached'>) => void;
  expiryTimer: ReturnType<typeof setTimeout>;
  /**
   * Claimed once, by `runApproved` or `claimQuery`: the approved operation happens at most once.
   */
  executionClaimed: boolean;
  /** A count: coalesced callers share an approval, and the first timeout must not zero it. */
  holders: number;
  /** The running thunk, which a second caller awaits. */
  executing?: Promise<MCPToolResult>;
  result?: MCPToolResult;
  /** See `ApprovalRequestInput.onRefused`. */
  onRefused?: () => void;
  /** See `ApprovalRequestInput.transportGeneration`. */
  transportGeneration?: number;
  /** The copy tools' target profile, from the raw arguments: a delete of it rejects the request. */
  targetConnectionId?: string;
  /** When the result became readable — the sweep's clock. */
  settledAt?: number;
}

export interface ApprovalBrokerOptions {
  broadcast?: (event: MCPApprovalEvent) => void;
  track?: (event: string, properties?: Record<string, unknown>) => void;
  /** Fallback recorder when a request brings none — the tests' injection point. */
  activity?: ApprovalActivityRecorder;
}

export interface ApprovalBroker {
  request(input: ApprovalRequestInput): Promise<ApprovalRequestOutcome>;
  waitForDecision(id: string, holdMs: number, signal?: AbortSignal): Promise<ApprovalWaitOutcome>;
  /**
   * `trustForSession` grants session trust only in the same step as a pending approval turning
   * approved, and only for a call the card offers trust on.
   */
  resolve(
    id: string,
    decision: 'approved' | 'rejected',
    decidedBy: 'user' | 'timeout' | 'system',
    options?: { trustForSession?: boolean }
  ): Promise<ResolveApprovalResult>;
  runApproved(id: string): Promise<MCPToolResult | null>;
  /** Synchronous and at most once; a second call answers `claimed: false`. */
  claimQuery(
    id: string,
    /** The audit row takes both: whether the user edited, and what they approved. */
    claim: { modifiedByUser: boolean; executedDigest?: string }
  ): { claimed: boolean; approval: MCPApprovalSummary | undefined };
  /** Close a claimed query review with its run's own outcome: the entry and the audit row. */
  settleClaimedQuery(
    id: string,
    run: {
      outcome: 'success' | 'error' | 'cancelled' | 'unknown';
      answer: MCPToolResult;
      error?: string;
      operationLogId?: string;
      durationMs?: number;
    }
  ): Promise<void>;
  /** Asked before setup work, so a refusal leaves no orphan review tab. */
  hasCapacity(): boolean;
  /** Asked before setup work, so a coalesced retry leaves no orphan review tab. */
  findPendingDuplicate(identity: ApprovalIdentity): MCPApprovalSummary | undefined;
  get(id: string): MCPApprovalSummary | undefined;
  getResult(id: string): MCPToolResult | undefined;
  findByTabId(tabId: string): MCPApprovalSummary | undefined;
  /** The approval of an operation, pending or still retained. */
  findByOperationId(operationId: string): MCPApprovalSummary | undefined;
  /** Reject the pending requests whose target the scope no longer allows. */
  rejectOutsideScope(
    allows: (connectionId: string, dbName: string | undefined) => boolean
  ): Promise<number>;
  /** Reject the pending requests of the tools the user switched off. Answers how many. */
  rejectBlocked(isBlocked: (toolName: string) => boolean): Promise<number>;
  listPending(): MCPApprovalSummary[];
  listRecent(limit?: number): MCPApprovalSummary[];
  expireAll(reason: string): Promise<void>;
  /**
   * Decline everything waiting as the user's decision: the client hears "rejected, do not retry",
   * unlike `expireAll`. Answers how many.
   */
  rejectAll(): Promise<number>;
  /** Expire every pending request of `generation`; approved work runs on. Answers how many. */
  expireGeneration(generation: number): Promise<number>;
  /** Reject every pending request that targets the deleted profile. Answers how many. */
  rejectForProfile(connectionId: string): Promise<number>;
  /** Stops the expiry timers and the sweep. The runtime's dispose calls it, once. */
  dispose(): void;
  clearForTests(): void;
}
