/** The refusals of many pending approvals at once, each decided by the broker's own resolve. */
import { logger } from '../../platform/logger';
import type { ResolveApprovalResult } from './approvalContract';
import type { ApprovalStore } from './approvalStore';

export function createApprovalRevocations(
  store: Pick<ApprovalStore, 'all'>,
  resolveInternal: (
    id: string,
    decision: 'rejected' | 'expired',
    decidedBy: 'user' | 'system'
  ) => Promise<ResolveApprovalResult>
) {
  /** Empty a runaway queue in one step, on a snapshot, since deferred thunks change the map. */
  async function rejectAll(): Promise<number> {
    const pending = store.all().filter((e) => e.summary.status === 'pending');
    if (pending.length === 0) return 0;
    logger.info({ count: pending.length }, 'User declined every pending MCP approval');
    for (const entry of pending) {
      await resolveInternal(entry.summary.id, 'rejected', 'user');
    }
    return pending.length;
  }

  async function expireGeneration(generation: number): Promise<number> {
    const pending = store
      .all()
      .filter((e) => e.summary.status === 'pending' && e.transportGeneration === generation);
    if (pending.length === 0) return 0;
    logger.info({ generation, count: pending.length }, 'MCP stop: expiring its pending approvals');
    // Each status changes before its first await, so none is pending once this starts.
    await Promise.all(
      pending.map((entry) => resolveInternal(entry.summary.id, 'expired', 'system'))
    );
    return pending.length;
  }

  /** A narrower scope takes back pending requests; ones with no connection target stay. */
  async function rejectOutsideScope(
    allows: (connectionId: string, dbName: string | undefined) => boolean
  ): Promise<number> {
    const pending = store.all().filter((e) => {
      if (e.summary.status !== 'pending') return false;
      const { connectionId, dbName } = e.summary;
      if (connectionId !== undefined && !allows(connectionId, dbName)) return true;
      return e.targetConnectionId !== undefined && !allows(e.targetConnectionId, undefined);
    });
    if (pending.length === 0) return 0;
    logger.info({ count: pending.length }, 'MCP scope narrowed: rejecting pending approvals');
    await Promise.all(
      pending.map((entry) => resolveInternal(entry.summary.id, 'rejected', 'system'))
    );
    return pending.length;
  }

  /** A tool or group switched off takes back its pending requests, query reviews included. */
  async function rejectBlocked(isBlocked: (toolName: string) => boolean): Promise<number> {
    const pending = store
      .all()
      .filter((e) => e.summary.status === 'pending' && isBlocked(e.summary.toolName));
    if (pending.length === 0) return 0;
    logger.info({ count: pending.length }, 'MCP tool switched off: rejecting pending approvals');
    await Promise.all(
      pending.map((entry) => resolveInternal(entry.summary.id, 'rejected', 'system'))
    );
    return pending.length;
  }

  async function rejectForProfile(connectionId: string): Promise<number> {
    const pending = store
      .all()
      .filter(
        (e) =>
          e.summary.status === 'pending' &&
          (e.summary.connectionId === connectionId || e.targetConnectionId === connectionId)
      );
    if (pending.length === 0) return 0;
    logger.info({ count: pending.length }, 'Profile deleted: rejecting its pending approvals');
    await Promise.all(
      pending.map((entry) => resolveInternal(entry.summary.id, 'rejected', 'system'))
    );
    return pending.length;
  }

  async function expireAll(reason: string): Promise<void> {
    const pending = store.all().filter((e) => e.summary.status === 'pending');
    if (pending.length === 0) return;
    logger.info({ reason, count: pending.length }, 'Expiring pending MCP approvals');
    for (const entry of pending) {
      await resolveInternal(entry.summary.id, 'expired', 'system');
    }
  }

  return {
    expireAll,
    rejectAll,
    expireGeneration,
    rejectForProfile,
    rejectOutsideScope,
    rejectBlocked
  };
}
