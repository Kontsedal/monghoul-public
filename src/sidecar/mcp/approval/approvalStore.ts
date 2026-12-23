import type { BrokerEntry } from './approvalContract';

/**
 * The approvals one broker holds, with their indexes by tab and by operation. Every call is
 * synchronous, so a caller's check and the change after it stay in one step.
 */
export type ApprovalStore = ReturnType<typeof createApprovalStore>;

export function createApprovalStore() {
  const entries = new Map<string, BrokerEntry>();
  const byTabId = new Map<string, string>();
  /** Approval id by operation id, so a repeat answers with its entry or REQUEST_CONFLICT. */
  const byOperationId = new Map<string, string>();
  let sequence = 0;

  /** Drop each settled approval whose result was readable before `cutoff`. */
  function sweep(cutoff: number): void {
    for (const [id, entry] of entries) {
      // `executing` may run for minutes; sweeping it would orphan a live write.
      if (entry.summary.status === 'pending' || entry.summary.status === 'executing') continue;
      if ((entry.settledAt ?? entry.summary.decidedAt ?? entry.summary.requestedAt) > cutoff)
        continue;
      entries.delete(id);
      // Only if the index still points here: a tab's newer approval must stay hooked.
      if (entry.summary.tabId && byTabId.get(entry.summary.tabId) === id) {
        byTabId.delete(entry.summary.tabId);
      }
      const { operationId } = entry.summary;
      if (operationId !== undefined && byOperationId.get(operationId) === id) {
        byOperationId.delete(operationId);
      }
    }
  }

  /** An identical waiting request attaches here, so a client polling by retry adds no cards. */
  function findPendingEntry(fingerprint: string): BrokerEntry | undefined {
    for (const entry of entries.values()) {
      if (entry.summary.status === 'pending' && entry.fingerprint === fingerprint) return entry;
    }
    return undefined;
  }

  function countPending(): number {
    let count = 0;
    for (const entry of entries.values()) if (entry.summary.status === 'pending') count += 1;
    return count;
  }

  function add(entry: BrokerEntry): void {
    const { id, tabId, operationId } = entry.summary;
    entries.set(id, entry);
    if (tabId) byTabId.set(tabId, id);
    if (operationId !== undefined) byOperationId.set(operationId, id);
  }

  return {
    add,
    sweep,
    findPendingEntry,
    countPending,
    /** The insertion order of the next entry. */
    nextSeq: (): number => {
      sequence += 1;
      return sequence;
    },
    get: (id: string): BrokerEntry | undefined => entries.get(id),
    byTab: (tabId: string): BrokerEntry | undefined => {
      const id = byTabId.get(tabId);
      return id ? entries.get(id) : undefined;
    },
    byOperation: (operationId: string): BrokerEntry | undefined =>
      entries.get(byOperationId.get(operationId) ?? ''),
    /** A snapshot of every entry, in insertion order. */
    all: (): BrokerEntry[] => [...entries.values()],
    clear: (): void => {
      entries.clear();
      byTabId.clear();
      byOperationId.clear();
    }
  };
}
