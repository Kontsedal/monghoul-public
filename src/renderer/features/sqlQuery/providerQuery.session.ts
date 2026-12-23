/**
 * A SQL draft's Manual-commit transaction: in Manual commit, the
 * tab's first write opens it, and while it is open each Run of the tab joins it until the user
 * commits or rolls it back. The sidecar owns the transaction; this module reads its state on
 * start and from `providerSession:changed`, which also says when the sidecar ended it (idle, a
 * lost connection, a connection edit). The mode stays after an end: the next write opens another.
 */

import type { ReadSignal } from '@kontsedal/olas-core';
import { type Ctx, computed, signal } from '@kontsedal/olas-core';
import { openSessions } from '@renderer/workspace/providers/openSessions';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { SqlSessionEnd, SqlSessionSnapshot } from '@shared/providers/sql/sqlSession';

export interface SessionInputs {
  tabId: string;
  /** The window's runs, which hold each tab's commit mode. */
  runs: Pick<RunSubmissions, 'manualCommit' | 'setManualCommit'>;
  /** The draft's engine has Manual-commit transactions (PostgreSQL). */
  available: ReadSignal<boolean>;
}

/** What a transaction's end says, when the sidecar ended it without the user. */
export const SESSION_END_TEXT: Partial<Record<SqlSessionEnd, string>> = {
  idle: 'The transaction waited 10 minutes with no statement, so it was rolled back.',
  lost: 'The connection was lost, so the transaction was rolled back.',
  closed: 'The connection changed, so the transaction was rolled back.'
};

/** The words of the band over an open transaction. */
export const TRANSACTION_TEXT = {
  commit: 'Commit',
  commitTitle: 'Save every change of the transaction',
  rollback: 'Roll back',
  rollbackTitle: 'Undo every change of the transaction',
  busyTitle: 'A statement runs in the transaction. Stop it or wait for it first.'
} as const;

/** What the band says of an open transaction: whether it changed rows, and how many. */
export function transactionText(wrote: boolean, affectedRows: string | null): string {
  if (!wrote) return 'Transaction open. No changes yet.';
  const rows = affectedRows === null ? 0n : BigInt(affectedRows);
  if (rows === 0n) return 'Transaction open. Changes not committed.';
  const count = rows.toLocaleString('en-US');
  return `Transaction open. ${count} ${rows === 1n ? 'row' : 'rows'} changed, not committed.`;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createProviderSession(ctx: Ctx, inputs: SessionInputs) {
  const { tabId } = inputs;
  const snapshot = signal<SqlSessionSnapshot>({ state: 'none' });
  /** A begin, commit or rollback on the wire: the buttons wait. */
  const pending = signal(false);

  /** Counts the states the window learned, so an older answer never replaces a newer state. */
  let learned = 0;
  /** A transaction the window learns of is the tab's Manual commit, such as after a restart. */
  const take = (next: SqlSessionSnapshot | null | undefined) => {
    // An answer with no state is no transaction: it must never break the tab.
    if (!next || typeof next !== 'object') {
      snapshot.set({ state: 'none' });
      return;
    }
    snapshot.set(next);
    // The sidecar keeps the tab's mode; an open transaction is Manual commit.
    const manual = next.manual === true || next.state === 'open';
    if (manual !== inputs.runs.manualCommit.peek().has(tabId)) {
      inputs.runs.setManualCommit(tabId, manual);
    }
  };
  const show = (next: SqlSessionSnapshot) => {
    learned += 1;
    const before = snapshot.peek();
    take(next);
    // The sidecar ended an open transaction: say why once.
    if (before.state === 'open' && next.state === 'none' && next.ended) {
      const text = SESSION_END_TEXT[next.ended];
      if (text) ctx.deps.toast.warning('Transaction ended', { detail: text });
    }
  };

  ctx.on(ctx.deps.events.providerSessionChanged, (change) => {
    if (change.tabId === tabId) show(change.snapshot);
  });

  /** Reads the tab's transaction once, such as after a restart of the window. */
  async function refresh(): Promise<void> {
    if (!inputs.available.peek()) return;
    try {
      const at = learned;
      const state = await ctx.deps.trpc.providerTabs.sessionState.query({ tabId });
      // An event came meanwhile: it is newer than this answer.
      if (learned === at) take(state);
    } catch {
      // The state comes with the next event.
    }
  }
  /** Commits the transaction and toasts how it ended. */
  async function commit(): Promise<boolean> {
    const answer = await act('Could not commit', () =>
      ctx.deps.trpc.providerTabs.sessionCommit.mutate({ tabId })
    );
    if (!answer) return false;
    if (answer.outcome === 'committed') {
      ctx.deps.toast.success(
        answer.affectedRows === null
          ? 'Transaction committed'
          : `Transaction committed: ${BigInt(answer.affectedRows).toLocaleString('en-US')} rows changed`
      );
      if (answer.notice) ctx.deps.toast.warning('Commit not recorded', { detail: answer.notice });
    } else if (answer.outcome === 'rolled-back') {
      ctx.deps.toast.error('The COMMIT failed, so the transaction rolled back', {
        detail: answer.error?.message ?? ''
      });
    } else {
      ctx.deps.toast.error('Commit outcome unknown', {
        detail: answer.error?.message ?? 'Check the database before you run the writes again.'
      });
    }
    await refresh();
    return true;
  }

  /** Rolls the transaction back; null when the rollback failed. */
  async function rollback(): Promise<SqlSessionSnapshot | null> {
    const at = learned;
    const next = await act('Could not roll back', () =>
      ctx.deps.trpc.providerTabs.sessionRollback.mutate({ tabId })
    );
    // An event came meanwhile, such as another window's new transaction: it is newer than this
    // answer.
    if (next && learned === at) take(next);
    return next;
  }

  // The close of the tab asks about a transaction that wrote.
  ctx.onDispose(
    openSessions.register(tabId, {
      wrote: () => {
        const value = snapshot.peek();
        return value.state === 'open' && value.wrote;
      },
      // A commit that was not sent keeps the tab.
      commit: () => commit(),
      rollback: async () => (await rollback()) !== null
    })
  );

  // The engine is known once the tab's record loads: read the state then, and after a move.
  ctx.effect(() => {
    if (inputs.available.value) void refresh();
  });

  async function act<T>(title: string, call: () => Promise<T>): Promise<T | null> {
    if (pending.peek()) return null;
    pending.set(true);
    try {
      return await call();
    } catch (error) {
      ctx.deps.toast.error(title, { detail: messageOf(error) });
      return null;
    } finally {
      pending.set(false);
    }
  }

  return {
    /** The draft's engine has Manual-commit transactions. */
    available: inputs.available,
    snapshot,
    /** A transaction is open: each Run joins it. */
    open: computed(() => snapshot.value.state === 'open'),
    /** The tab is in Manual commit: a write opens its transaction. */
    manual: computed(() => inputs.runs.manualCommit.value.has(tabId)),
    /** Auto-commit or Manual commit; Auto-commit waits while a transaction is open. */
    setManual(manual: boolean): void {
      if (!manual && snapshot.peek().state === 'open') return;
      // The window shows the choice at once; the sidecar keeps it.
      inputs.runs.setManualCommit(tabId, manual);
      const at = learned;
      void act('Could not change the commit mode', () =>
        ctx.deps.trpc.providerTabs.sessionMode.mutate({ tabId, manual })
      ).then((next) => {
        // An event that came meanwhile, such as the run's open transaction, is newer.
        if (next && learned === at) take(next);
        else if (!next) inputs.runs.setManualCommit(tabId, !manual);
      });
    },
    /** The rows the open transaction changed, as decimal text; null when none is open or not known. */
    affectedRows: computed(() => {
      const value = snapshot.value;
      return value.state === 'open' ? value.affectedRows : null;
    }),
    /** A write ran in the open transaction. */
    wrote: computed(() => {
      const value = snapshot.value;
      return value.state === 'open' && value.wrote;
    }),
    /** A statement of the transaction runs: Commit and Roll back wait. */
    busy: computed(() => {
      const value = snapshot.value;
      return value.state === 'open' && value.busy;
    }),
    pending,
    refresh,
    /** Commits it: a COMMIT with no answer says so, and nothing runs again. */
    commit,
    /** Rolls it back. */
    async rollback(): Promise<void> {
      await rollback();
    }
  };
}

export type ProviderSession = ReturnType<typeof createProviderSession>;
