/**
 * Where a gated MCP operation waits for a person and the one place that decides it ran. Shared by
 * the MCP server and tRPC. The SDK is a type only here, since the transport loads lazily.
 */

import type { MCPApprovalStatus, MCPApprovalSummary } from '@shared/mcp/mcpApprovals';
import { nanoid } from 'nanoid';
import { logger } from '../../platform/logger';
import { RequestConflictError } from '../../providers/providerUnavailable';
import { durationBucket, TelemetryEvents } from '../../telemetry';
import { trustToolForSession } from '../access/sessionTrust';
import { hasTransportGenerationEnded } from '../transport/transportGeneration';
import { recordPendingRequest, refuseAtCapacity } from './approvalRecords';

export type {
  ApprovalActivityRecorder,
  ApprovalBroker,
  ApprovalBrokerOptions,
  ApprovalRequestInput,
  ApprovalWaitOutcome,
  MCPToolResult
} from './approvalContract';
export { approvalHoldMs, approvalProgressMs } from './approvalContract';
export { firstToolText } from './approvalRecords';

import type {
  ApprovalBroker,
  ApprovalBrokerOptions,
  ApprovalRequestInput,
  ApprovalRequestOutcome,
  ApprovalWaitOutcome,
  BrokerEntry,
  ResolveApprovalResult
} from './approvalContract';
import {
  approvalFingerprint,
  approvalHoldMs,
  approvalTtlMs,
  DEFAULT_SWEEP_INTERVAL_MS,
  envMs,
  MAX_PENDING,
  resultRetentionMs
} from './approvalContract';
import { createApprovalExecution } from './approvalExecution';
import { createApprovalReports } from './approvalReports';
import { createApprovalRevocations } from './approvalRevocation';
import { createApprovalStore } from './approvalStore';

export function createApprovalBroker(options: ApprovalBrokerOptions = {}): ApprovalBroker {
  const store = createApprovalStore();
  const reports = createApprovalReports(options);
  const { track, emit, settleActivity } = reports;
  const { runApproved, claimQuery, settleClaimedQuery } = createApprovalExecution(store, reports);
  const revocations = createApprovalRevocations(store, resolveInternal);

  // Read once: an interval's period is fixed when armed.
  const sweepTimer = setInterval(
    () => {
      store.sweep(Date.now() - resultRetentionMs());
    },
    envMs('MONGHOUL_MCP_SWEEP_MS', DEFAULT_SWEEP_INTERVAL_MS)
  );
  if (sweepTimer.unref) sweepTimer.unref();

  /** How a refusal reads in the trail. Only reached for the two statuses that refuse. */
  function outcomeFor(status: MCPApprovalStatus): 'rejected' | 'expired' {
    return status === 'rejected' ? 'rejected' : 'expired';
  }

  /** Make a `pending` approval; a caller still connected waits through the hold window. */
  async function request(input: ApprovalRequestInput): Promise<ApprovalRequestOutcome> {
    const now = Date.now();
    const recorder = input.activity ?? options.activity;
    const fingerprint = approvalFingerprint(input);

    // A held operation id: the same submission repeats, other input conflicts.
    if (input.operationId !== undefined) {
      const held = store.byOperation(input.operationId);
      if (held) {
        if (
          input.submittedDigest === undefined ||
          held.summary.submittedDigest !== input.submittedDigest
        ) {
          throw new RequestConflictError(input.operationId);
        }
        held.repeats += 1;
        return { approval: { ...held.summary }, rejectedAtCapacity: false, coalesced: true };
      }
    }

    // Before the capacity check, so a coalesced retry never fills the queue. Not for a
    // client-chosen id.
    const existing = input.clientOperationId ? undefined : store.findPendingEntry(fingerprint);
    if (existing) {
      existing.repeats += 1;
      logger.info(
        { tool: input.toolName, approvalId: existing.summary.id, repeats: existing.repeats },
        'Coalesced a repeated MCP approval request into the one already waiting'
      );
      // Counted, so the retry rate is measurable.
      track(TelemetryEvents.MCP_APPROVAL_REQUESTED, {
        tool: input.toolName,
        risk: input.risk,
        kind: input.kind,
        coalesced: true
      });
      return { approval: { ...existing.summary }, rejectedAtCapacity: false, coalesced: true };
    }

    if (store.countPending() >= MAX_PENDING) {
      const refused = await refuseAtCapacity(input, recorder, now);
      return { approval: refused, rejectedAtCapacity: true, coalesced: false };
    }

    const id = nanoid();
    const summary: MCPApprovalSummary = {
      id,
      kind: input.kind,
      toolName: input.toolName,
      risk: input.risk,
      sessionId: input.sessionId,
      summary: input.summary,
      presentation: input.presentation,
      argsPreview: input.argsPreview,
      tabId: input.tabId,
      connectionId: input.connectionId,
      connectionName: input.connectionName,
      dbName: input.dbName,
      ...(input.dbLabel === undefined ? {} : { dbLabel: input.dbLabel }),
      ...(input.schema === undefined ? {} : { schema: input.schema }),
      destructiveHints: input.destructiveHints,
      writeProtection: input.writeProtection,
      requestedAt: now,
      holdUntil: now + approvalHoldMs(),
      expiresAt: now + approvalTtlMs(),
      status: 'pending',
      ...(input.operationId === undefined ? {} : { operationId: input.operationId }),
      ...(input.configRevision === undefined ? {} : { configRevision: input.configRevision }),
      ...(input.submittedDigest === undefined ? {} : { submittedDigest: input.submittedDigest }),
      ...(input.reviewDigest === undefined ? {} : { reviewDigest: input.reviewDigest })
    };

    let settle!: BrokerEntry['settle'];
    const decided = new Promise<Exclude<ApprovalWaitOutcome, 'hold_elapsed' | 'detached'>>(
      (resolvePromise) => {
        settle = resolvePromise;
      }
    );

    const expiryTimer = setTimeout(() => {
      void resolveInternal(id, 'expired', 'timeout');
    }, approvalTtlMs());
    if (expiryTimer.unref) expiryTimer.unref();

    const seq = store.nextSeq();
    const { transportGeneration } = input;
    const targetConnectionId = targetConnectionOf(input.rawArgs);
    const entry: BrokerEntry = {
      summary,
      fingerprint,
      repeats: 0,
      seq,
      execute: input.execute,
      activity: recorder,
      decided,
      settle,
      expiryTimer,
      executionClaimed: false,
      holders: 0,
      ...(input.onRefused ? { onRefused: input.onRefused } : {}),
      ...(transportGeneration === undefined ? {} : { transportGeneration }),
      ...(targetConnectionId === undefined ? {} : { targetConnectionId })
    };
    store.add(entry);

    const row = await recordPendingRequest(input, recorder);
    if (row) entry.activityId = row.id;

    emit(entry, 'mcp:approval-requested');
    track(TelemetryEvents.MCP_APPROVAL_REQUESTED, {
      tool: input.toolName,
      risk: input.risk,
      kind: input.kind
    });

    // A generation an MCP stop already ended expires the request now.
    if (transportGeneration !== undefined && hasTransportGenerationEnded(transportGeneration)) {
      await resolveInternal(id, 'expired', 'system');
      return { approval: { ...entry.summary }, rejectedAtCapacity: false, coalesced: false };
    }

    return { approval: { ...summary }, rejectedAtCapacity: false, coalesced: false };
  }

  async function waitForDecision(
    id: string,
    holdMs: number,
    signal?: AbortSignal
  ): Promise<ApprovalWaitOutcome> {
    const entry = store.get(id);
    if (!entry) return 'expired';
    if (entry.summary.status !== 'pending') return terminalOutcome(entry.summary.status);

    entry.holders += 1;

    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;

    try {
      const hold = new Promise<ApprovalWaitOutcome>((resolveHold) => {
        holdTimer = setTimeout(() => resolveHold('hold_elapsed'), holdMs);
        if (holdTimer.unref) holdTimer.unref();
      });

      const aborted = new Promise<ApprovalWaitOutcome>((resolveAbort) => {
        if (!signal) return;
        if (signal.aborted) {
          resolveAbort('detached');
          return;
        }
        onAbort = () => resolveAbort('detached');
        signal.addEventListener('abort', onAbort, { once: true });
      });

      const outcome = await Promise.race([entry.decided, hold, aborted]);
      // On `hold_elapsed` or `detached` this caller answers the AI and stops holding.
      if (outcome === 'hold_elapsed' || outcome === 'detached') {
        entry.holders = Math.max(0, entry.holders - 1);
      }
      return outcome;
    } finally {
      if (holdTimer) clearTimeout(holdTimer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  function terminalOutcome(status: MCPApprovalStatus): ApprovalWaitOutcome {
    if (status === 'rejected') return 'rejected';
    if (status === 'expired') return 'expired';
    return 'approved';
  }

  async function resolveInternal(
    id: string,
    decision: 'approved' | 'rejected' | 'expired',
    decidedBy: 'user' | 'timeout' | 'system',
    trustForSession = false
  ): Promise<ResolveApprovalResult> {
    const entry = store.get(id);
    if (!entry) return { applied: false, status: 'expired' };
    if (entry.summary.status !== 'pending') {
      return { applied: false, status: entry.summary.status };
    }
    // A query review is approved only by its claim, which runs it.
    if (decision === 'approved' && entry.summary.kind === 'query') {
      return { applied: false, status: entry.summary.status };
    }
    // Past its expiry, though the timer has not fired yet: it expires now, unapproved.
    if (decision === 'approved' && Date.now() >= entry.summary.expiresAt) {
      await resolveInternal(id, 'expired', 'timeout');
      return { applied: false, status: entry.summary.status };
    }

    clearTimeout(entry.expiryTimer);
    // Before `settle`, so a call that resumes behind this approval already sees the grant.
    if (decision === 'approved' && trustForSession && trustEligible(entry.summary)) {
      trustToolForSession(entry.summary.sessionId, entry.summary.toolName);
    }

    const decidedAt = Date.now();
    const latencyMs = decidedAt - entry.summary.requestedAt;
    const inline = entry.holders > 0;

    entry.summary = {
      ...entry.summary,
      status: decision === 'approved' ? 'approved' : decision,
      decidedAt,
      decidedBy
    };
    entry.settledAt = decidedAt;
    entry.settle(decision === 'approved' ? 'approved' : decision);

    if (decision === 'expired') {
      emit(entry, 'mcp:approval-expired');
      track(TelemetryEvents.MCP_APPROVAL_EXPIRED, {
        tool: entry.summary.toolName,
        risk: entry.summary.risk
      });
    } else {
      emit(entry, 'mcp:approval-resolved');
      track(TelemetryEvents.MCP_APPROVAL_RESOLVED, {
        tool: entry.summary.toolName,
        risk: entry.summary.risk,
        decision,
        inline,
        time_to_decision: durationBucket(latencyMs)
      });
    }

    const approvalPatch = {
      decision: decision === 'approved' ? ('approved' as const) : (decision as 'rejected'),
      decidedAt,
      latencyMs
    };

    if (decision === 'approved') {
      // The audit row stays `pending` until the thunk settles it: one call, one row.
      if (entry.execute && !inline) void runApproved(id);
      if (!entry.execute) await settleActivity(entry, { approval: approvalPatch });
      return { applied: true, status: entry.summary.status };
    }

    // A refused request releases what it reserved (a query review's operation ID).
    entry.onRefused?.();
    await settleActivity(entry, {
      outcome: outcomeFor(entry.summary.status),
      approval: approvalPatch
    });

    return { applied: true, status: entry.summary.status };
  }

  /** Idempotent: a second decision answers `{applied: false}`. */
  async function resolve(
    id: string,
    decision: 'approved' | 'rejected',
    decidedBy: 'user' | 'timeout' | 'system',
    options: { trustForSession?: boolean } = {}
  ): Promise<ResolveApprovalResult> {
    return resolveInternal(id, decision, decidedBy, options.trustForSession === true);
  }

  function dispose(): void {
    for (const entry of store.all()) clearTimeout(entry.expiryTimer);
    clearInterval(sweepTimer);
  }

  return {
    request,
    waitForDecision,
    resolve,
    runApproved,
    claimQuery,
    settleClaimedQuery,

    hasCapacity: () => store.countPending() < MAX_PENDING,

    findPendingDuplicate: (identity) => {
      const entry = store.findPendingEntry(approvalFingerprint(identity));
      return entry ? { ...entry.summary } : undefined;
    },

    get: (id) => {
      const entry = store.get(id);
      return entry ? { ...entry.summary } : undefined;
    },

    getResult: (id) => store.get(id)?.result,

    findByOperationId: (operationId) => {
      const entry = store.byOperation(operationId);
      return entry ? { ...entry.summary } : undefined;
    },

    findByTabId: (tabId) => {
      const entry = store.byTab(tabId);
      return entry ? { ...entry.summary } : undefined;
    },

    listPending: () =>
      store
        .all()
        .filter((e) => e.summary.status === 'pending')
        .sort((a, b) => a.summary.requestedAt - b.summary.requestedAt || a.seq - b.seq)
        .map((e) => ({ ...e.summary })),

    listRecent: (limit = 20) =>
      store
        .all()
        .sort((a, b) => b.summary.requestedAt - a.summary.requestedAt || b.seq - a.seq)
        .slice(0, limit)
        .map((e) => ({ ...e.summary })),

    ...revocations,
    dispose,

    /** For test suites sharing one process. */
    clearForTests: () => {
      dispose();
      store.clear();
    }
  };
}

/**
 * The calls the approval card offers "Allow for session" on: a tool call, not destructive, not
 * into a write-protected target, from a session the transport named.
 */
function trustEligible(approval: MCPApprovalSummary): boolean {
  return (
    approval.kind === 'tool' &&
    approval.risk !== 'destructive' &&
    approval.writeProtection === undefined &&
    Boolean(approval.sessionId)
  );
}

/** The target profile a copy tool names (`mongodb_collection_copy`, `mongodb_database_copy`), if any. */
function targetConnectionOf(rawArgs: unknown): string | undefined {
  if (typeof rawArgs !== 'object' || rawArgs === null) return undefined;
  const value = (rawArgs as Record<string, unknown>)['targetConnectionId'];
  return typeof value === 'string' && value !== '' ? value : undefined;
}
