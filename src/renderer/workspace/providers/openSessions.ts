/**
 * The open Manual-commit transactions of this window's tabs: each SQL
 * draft registers its own, so a close of the tab can ask Commit, Roll back or Cancel when the
 * transaction wrote. A transaction with no write needs no question: the sidecar rolls it back
 * when the tab closes.
 */

export interface OpenSession {
  /** A write ran in the open transaction. */
  wrote(): boolean;
  /** Commits it; false when the commit was not sent, so the tab stays. */
  commit(): Promise<boolean>;
  /** Rolls it back; false when the rollback was not sent, so the tab stays. */
  rollback(): Promise<boolean>;
}

const open = new Map<string, OpenSession>();

export const openSessions = {
  /** Registers a tab's transaction; answers the unregister. */
  register(tabId: string, session: OpenSession): () => void {
    open.set(tabId, session);
    return () => {
      if (open.get(tabId) === session) open.delete(tabId);
    };
  },
  get(tabId: string): OpenSession | undefined {
    return open.get(tabId);
  },
  /** How many of this window's open transactions wrote, for the question at quit. */
  wroteCount(): number {
    let count = 0;
    for (const session of open.values()) if (session.wrote()) count += 1;
    return count;
  }
};

/** The question at quit when open transactions wrote: quitting rolls them back. */
export const quitWithTransactionsText = (count: number) =>
  `${count === 1 ? 'A tab has an open transaction' : `${count} tabs have open transactions`} with changes that are not committed. Quitting rolls them back.`;

/** The question at the close of a tab whose open transaction wrote. */
export const OPEN_TRANSACTION_QUESTION = {
  title: 'Open transaction',
  message:
    'This tab has an open transaction with changes that are not committed. Closing the tab ends it.',
  rollback: 'Roll back',
  commit: 'Commit'
} as const;
