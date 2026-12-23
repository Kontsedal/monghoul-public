import { createEmitter, defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  createProviderSession,
  SESSION_END_TEXT,
  transactionText
} from '@renderer/features/sqlQuery/providerQuery.session';
import type { SqlSessionCommitAnswer, SqlSessionSnapshot } from '@shared/providers/sql/sqlSession';
import { describe, expect, it, vi } from 'vitest';

/**
 * A draft's Manual-commit transaction: its state from the route and the event, the tab's commit
 * mode, the notice when the sidecar ended it, and the toast of each COMMIT outcome.
 */

const OPEN: SqlSessionSnapshot = {
  state: 'open',
  openedAt: 1,
  busy: false,
  connectionId: 'p',
  database: 'shop',
  wrote: false,
  affectedRows: '0'
};

/** The window's commit modes, as `RunSubmissions` holds them. */
function fakeRuns() {
  const manualCommit = signal<ReadonlySet<string>>(new Set());
  return {
    manualCommit,
    setManualCommit: (tabId: string, on: boolean) => {
      const next = new Set(manualCommit.peek());
      if (on) next.add(tabId);
      else next.delete(tabId);
      manualCommit.set(next);
    }
  };
}

function setup(commit: SqlSessionCommitAnswer = { outcome: 'committed', affectedRows: '3' }) {
  const changed = createEmitter<{ tabId: string; snapshot: SqlSessionSnapshot }>();
  const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
  const trpc = {
    providerTabs: {
      sessionState: { query: vi.fn(async () => ({ state: 'none' }) as SqlSessionSnapshot) },
      sessionCommit: { mutate: vi.fn(async () => commit) },
      sessionRollback: { mutate: vi.fn(async () => ({ state: 'none', ended: 'rolled-back' })) },
      // The sidecar keeps the mode and answers its snapshot.
      sessionMode: {
        mutate: vi.fn(async ({ manual }: { manual: boolean }) =>
          manual ? { state: 'none', manual: true } : { state: 'none' }
        )
      }
    }
  };
  const runs = fakeRuns();
  const c = createTestController(
    defineController((ctx) =>
      createProviderSession(ctx, { tabId: 't1', runs, available: signal(true) })
    ),
    {
      props: undefined as never,
      deps: { trpc, toast, events: { providerSessionChanged: changed } } as never
    }
  );
  return { s: c.api, changed, toast, trpc, runs };
}

describe('the Manual-commit transaction of a draft', () => {
  it('rolls back through the route', async () => {
    const { s, trpc, changed } = setup();
    changed.emit({ tabId: 't1', snapshot: OPEN });
    expect(s.open.peek()).toBe(true);
    await s.rollback();
    expect(s.open.peek()).toBe(false);
    expect(trpc.providerTabs.sessionRollback.mutate).toHaveBeenCalledWith({ tabId: 't1' });
  });

  it("follows the tab's event only, and says why when the sidecar ended it", () => {
    const { s, changed, toast } = setup();
    changed.emit({ tabId: 'other', snapshot: OPEN });
    expect(s.open.peek()).toBe(false);
    changed.emit({ tabId: 't1', snapshot: { ...OPEN, busy: true } });
    expect(s.busy.peek()).toBe(true);
    changed.emit({ tabId: 't1', snapshot: { state: 'none', ended: 'idle' } });
    expect(toast.warning).toHaveBeenCalledWith('Transaction ended', {
      detail: SESSION_END_TEXT.idle
    });
  });

  it('a commit says how it ended: committed, rolled back, or not known', async () => {
    const done = setup();
    await done.s.commit();
    expect(done.toast.success).toHaveBeenCalledWith('Transaction committed: 3 rows changed');
    const refused = setup({
      outcome: 'rolled-back',
      affectedRows: null,
      error: { code: 'DATABASE_ERROR', message: 'violates foreign key', retryable: false }
    });
    await refused.s.commit();
    expect(refused.toast.error).toHaveBeenCalledWith(
      'The COMMIT failed, so the transaction rolled back',
      { detail: 'violates foreign key' }
    );
    const lost = setup({ outcome: 'unknown', affectedRows: null });
    await lost.s.commit();
    expect(lost.toast.error.mock.calls[0]?.[0]).toBe('Commit outcome unknown');
  });

  it('a refused rollback toasts its reason and keeps the transaction', async () => {
    const { s, trpc, toast, changed } = setup();
    changed.emit({ tabId: 't1', snapshot: OPEN });
    trpc.providerTabs.sessionRollback.mutate.mockRejectedValueOnce(new Error('busy'));
    await s.rollback();
    expect(toast.error).toHaveBeenCalledWith('Could not roll back', { detail: 'busy' });
    expect(s.open.peek()).toBe(true);
  });
});

describe('the commit mode of a draft', () => {
  it('is per tab, the sidecar keeps it, and it stays after the transaction ends', async () => {
    const { s, runs, changed, trpc } = setup();
    expect(s.manual.peek()).toBe(false);
    s.setManual(true);
    expect([...runs.manualCommit.peek()]).toEqual(['t1']);
    await vi.waitFor(() =>
      expect(trpc.providerTabs.sessionMode.mutate).toHaveBeenCalledWith({
        tabId: 't1',
        manual: true
      })
    );
    changed.emit({ tabId: 't1', snapshot: { ...OPEN, manual: true } });
    changed.emit({ tabId: 't1', snapshot: { state: 'none', ended: 'committed', manual: true } });
    expect(s.manual.peek()).toBe(true);
    s.setManual(false);
    expect(s.manual.peek()).toBe(false);
    // A snapshot with no mark is Auto-commit, as the sidecar says after a restart.
    s.setManual(true);
    changed.emit({ tabId: 't1', snapshot: { state: 'none' } });
    expect(s.manual.peek()).toBe(false);
  });

  it('a refused mode change goes back', async () => {
    const { s, trpc, toast } = setup();
    trpc.providerTabs.sessionMode.mutate.mockRejectedValueOnce(new Error('assistant draft'));
    s.setManual(true);
    await vi.waitFor(() => expect(s.manual.peek()).toBe(false));
    expect(toast.error).toHaveBeenCalledWith('Could not change the commit mode', {
      detail: 'assistant draft'
    });
  });

  it('Auto-commit waits while a transaction is open', () => {
    const { s, changed } = setup();
    s.setManual(true);
    changed.emit({ tabId: 't1', snapshot: OPEN });
    s.setManual(false);
    expect(s.manual.peek()).toBe(true);
  });

  it('a transaction the window learns of puts the tab in Manual commit', () => {
    const { s, changed } = setup();
    changed.emit({ tabId: 't1', snapshot: { ...OPEN, wrote: true, affectedRows: '2' } });
    expect(s.manual.peek()).toBe(true);
    expect(s.wrote.peek()).toBe(true);
    expect(s.affectedRows.peek()).toBe('2');
  });

  it('the band says what the transaction changed', () => {
    expect(transactionText(false, '0')).toBe('Transaction open. No changes yet.');
    expect(transactionText(true, '0')).toBe('Transaction open. Changes not committed.');
    expect(transactionText(true, null)).toBe('Transaction open. Changes not committed.');
    expect(transactionText(true, '1')).toBe('Transaction open. 1 row changed, not committed.');
    expect(transactionText(true, '12000')).toBe(
      'Transaction open. 12,000 rows changed, not committed.'
    );
  });
});

describe('the state of a draft that loads', () => {
  it('reads the state once the engine is known, such as a window that opens on an open transaction', async () => {
    const available = signal(false);
    const query = vi.fn(async () => OPEN);
    const c = createTestController(
      defineController((ctx) =>
        createProviderSession(ctx, { tabId: 't1', runs: fakeRuns(), available })
      ),
      {
        props: undefined as never,
        deps: {
          trpc: { providerTabs: { sessionState: { query } } },
          toast: {},
          events: {
            providerSessionChanged: createEmitter<{ tabId: string; snapshot: SqlSessionSnapshot }>()
          }
        } as never
      }
    );
    expect(query).not.toHaveBeenCalled();
    available.set(true);
    await vi.waitFor(() => expect(c.api.open.peek()).toBe(true));
  });
});

describe('a late rollback answer', () => {
  it('does not replace a newer transaction that an event showed', async () => {
    let answer!: (value: SqlSessionSnapshot) => void;
    const { s, trpc, changed } = setup();
    changed.emit({ tabId: 't1', snapshot: OPEN });
    trpc.providerTabs.sessionRollback.mutate.mockImplementationOnce(
      () =>
        new Promise<SqlSessionSnapshot>((resolve) => {
          answer = resolve;
        }) as never
    );
    const rolling = s.rollback();
    // Another window opens and writes in a new transaction before the answer comes.
    changed.emit({ tabId: 't1', snapshot: { state: 'none', ended: 'rolled-back' } });
    changed.emit({ tabId: 't1', snapshot: { ...OPEN, openedAt: 2, wrote: true } });
    answer({ state: 'none', ended: 'rolled-back' });
    await rolling;
    expect(s.open.peek()).toBe(true);
    expect(s.wrote.peek()).toBe(true);
  });
});

describe('an answer with no state', () => {
  it('reads as no transaction and keeps the tab', async () => {
    const { s, trpc } = setup();
    trpc.providerTabs.sessionState.query.mockResolvedValueOnce(null as never);
    await s.refresh();
    expect(s.snapshot.peek()).toEqual({ state: 'none' });
    expect(s.open.peek()).toBe(false);
  });
});

describe('a commit not sent and a late state answer', () => {
  it('a commit that was not sent keeps the tab at its close', async () => {
    const { s: api, trpc } = setup();
    trpc.providerTabs.sessionCommit.mutate.mockRejectedValueOnce(new Error('busy'));
    expect(await api.commit()).toBe(false);
    expect(await api.commit()).toBe(true);
  });

  it('a state answer that comes after a newer event does not replace it', async () => {
    let answer!: (value: SqlSessionSnapshot) => void;
    const { s: api, trpc, changed } = setup();
    trpc.providerTabs.sessionState.query.mockImplementationOnce(
      () =>
        new Promise<SqlSessionSnapshot>((resolve) => {
          answer = resolve;
        })
    );
    const refreshing = api.refresh();
    changed.emit({ tabId: 't1', snapshot: { state: 'none', ended: 'lost' } });
    answer(OPEN);
    await refreshing;
    expect(api.open.peek()).toBe(false);
  });
});
