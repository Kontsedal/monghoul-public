import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  applyOperationEvent,
  type OperationLifecycleEvent,
  resetOperationsFeed
} from '@renderer/data/operationsFeed';
import {
  BUSY_DRAFT_TEXT,
  createProviderMutation
} from '@renderer/features/sqlQuery/edit/providerQuery.mutation';
import {
  CONFLICT_TEXT,
  createProviderReview,
  PARTIAL_TITLE
} from '@renderer/features/sqlQuery/edit/providerQuery.review';
import { createAppEvents } from '@renderer/platform/events';
import type {
  MutationReviewChoice,
  MutationReviewView
} from '@renderer/platform/services/mutationReview';
import type {
  PgApplyAnswer,
  PgPreparedMutation,
  PgResultEdit
} from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Review and apply of a SQL grid draft: the server's batch in the review, Back keeps the draft, a
 * late answer is dropped, an expired review offers a new one, write protection asks first, and the
 * three outcomes.
 */

const column = (id: string, ordinal: number, name: string) => ({
  id,
  ordinal,
  name,
  typeOid: 25,
  typeName: 'text',
  format: 'postgres-text' as const,
  category: 'text' as const
});

const RESULT = {
  version: 1,
  providerId: 'postgresql',
  operationId: 'op-1',
  requestDigest: 'd',
  status: 'success',
  executedAt: 'x',
  executionTimeMs: 1,
  connectionTimeMs: 1,
  resultLimit: 1000,
  statementClass: 'read',
  payload: {
    kind: 'tabular',
    columns: [column('c0', 0, 'id'), column('c1', 1, 'note')],
    rows: [
      ['1', 'old'],
      ['2', null]
    ],
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete',
      continuation: null,
      rerunRequired: false
    }
  }
} as SqlResult;

const FACTS: PgResultEdit = {
  editable: true,
  snapshotId: 's1',
  relation: { schema: 'sales', name: 'orders' },
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
    { columnId: 'c1', name: 'note', attnum: 2, type: 'text', refusal: null }
  ],
  rowTokens: ['r0', 'r1'],
  insert: { fields: [], refusal: 'no-insert-privilege' },
  canDelete: true
};

function preparedOf(patch: Partial<PgPreparedMutation> = {}): PgPreparedMutation {
  return {
    previewId: 'p1',
    digest: 'a'.repeat(64),
    expiresAt: Date.now() + 60_000,
    relation: { schema: 'sales', name: 'orders' },
    database: 'shop',
    statements: [
      {
        changeIndex: 0,
        kind: 'update',
        sql: 'UPDATE ONLY "sales"."orders" SET "note" = $1::text WHERE ...',
        parameters: [{ index: 1, type: 'text', text: 'new' }],
        target: { rowToken: 'r0' },
        cells: [{ column: 'note', value: { kind: 'value', text: 'new' } }]
      }
    ],
    counts: { updates: 1, deletes: 0, inserts: 0 },
    connectionName: 'Analytics',
    writeProtected: false,
    ...patch
  };
}

const answerOf = (patch: Partial<SqlResult>, status: PgApplyAnswer['status']): PgApplyAnswer => ({
  operationId: 'apply',
  status,
  result: { ...RESULT, statementClass: 'dml', ...patch }
});

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

function setup(
  options: {
    prepare?: (input: unknown) => Promise<PgPreparedMutation>;
    applyBatch?: (input: unknown) => Promise<PgApplyAnswer>;
    choices?: MutationReviewChoice[];
    confirm?: boolean;
    /** The outcome line is out of sight. */
    hidden?: boolean;
    /** The tab can run the draft's read again after a commit. */
    refresh?: (readOperationId: string, resultLimit?: number) => false | Promise<boolean>;
    /** Another engine's read and facts (ClickHouse). */
    result?: SqlResult;
    facts?: PgResultEdit;
  } = {}
) {
  const shown: MutationReviewView[] = [];
  const review = { closed: 0 };
  const choices = [...(options.choices ?? ['apply'])];
  const trpc = {
    providerMutations: {
      editState: { query: async () => options.facts ?? FACTS },
      prepare: { mutate: vi.fn(options.prepare ?? (async () => preparedOf())) },
      applyBatch: {
        mutate: vi.fn(
          options.applyBatch ?? (async () => answerOf({ affectedRows: '1' }, 'success'))
        )
      },
      discard: { mutate: vi.fn(async () => {}) }
    },
    tab: { stopOperation: { mutate: vi.fn(async () => ({ stopped: true })) } }
  };
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
  const confirm = { ask: vi.fn(async () => options.confirm ?? true) };
  const events = createAppEvents();
  const host = defineController((ctx) => {
    const result = signal<SqlResult | null>(options.result ?? RESULT);
    const mutation = createProviderMutation(ctx, {
      tabId: 't1',
      connectionId: signal('pg1'),
      database: signal('shop'),
      revision: signal(1),
      result
    });
    const review = createProviderReview(ctx, {
      tabId: 't1',
      mutation,
      result,
      database: signal('shop'),
      schema: signal('sales'),
      ...(options.hidden ? { outcomeShown: () => false } : {}),
      ...(options.refresh ? { refreshAfterCommit: options.refresh } : {})
    });
    return { mutation, review, result };
  });
  const c = createTestController(host, {
    deps: {
      trpc,
      events,
      toast,
      confirm,
      clipboard: { writeText: async () => {} },
      mutationReview: {
        show: async (view: MutationReviewView) => {
          shown.push(view);
          return choices.shift() ?? 'back';
        },
        close: () => {
          review.closed++;
        }
      }
    } as never,
    props: undefined as never
  });
  return { ...c.api, trpc, toast, confirm, shown, events, closes: () => review.closed };
}

async function staged(options: Parameters<typeof setup>[0] = {}) {
  const m = setup(options);
  await flush();
  expect(m.mutation.setCell('r0', 'c1', { kind: 'value', text: 'new' })).toBeNull();
  return m;
}

describe('review and apply of a grid draft', () => {
  it("shows the server's batch with Before and After, applies under a new operation, and commits", async () => {
    const m = await staged();
    await m.review.review();
    expect(m.trpc.providerMutations.prepare.mutate).toHaveBeenCalledWith({
      tabId: 't1',
      operationId: 'op-1',
      snapshotId: 's1',
      changes: [{ kind: 'update', rowToken: 'r0', values: { c1: { kind: 'value', text: 'new' } } }]
    });
    expect(m.shown[0]).toMatchObject({
      relation: 'sales.orders',
      connectionName: 'Analytics',
      changes: [
        {
          kind: 'update',
          target: 'id = 1',
          cells: [
            {
              column: 'note',
              before: { kind: 'value', text: 'old' },
              after: { kind: 'value', text: 'new' }
            }
          ]
        }
      ]
    });
    const sent = m.trpc.providerMutations.applyBatch.mutate.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(sent).toMatchObject({ tabId: 't1', previewId: 'p1', expectedDigest: 'a'.repeat(64) });
    expect(sent['operationId']).toMatch(/^[0-9a-f-]{36}$/);
    expect(m.review.outcome.peek()).toEqual({ kind: 'committed', count: '1', refreshed: false });
    expect(m.mutation.count.peek()).toBe(0);
    // The outcome line says it once: no toast repeats it.
    expect(m.toast.success).not.toHaveBeenCalled();
    expect(m.review.flow.peek()).toBe('idle');
  });

  // A json or jsonb column's cell is marked, so the review offers the Document Diff window.
  it('marks the cell of a JSON column, and no other', async () => {
    const jsonResult = {
      ...RESULT,
      payload: {
        ...(RESULT.payload as object),
        columns: [column('c0', 0, 'id'), { ...column('c1', 1, 'note'), category: 'json' }]
      }
    } as SqlResult;
    const m = await staged({ result: jsonResult, choices: ['back'] });
    await m.review.review();
    expect(m.shown[0]?.changes[0]?.cells[0]).toMatchObject({ column: 'note', json: true });
    const plain = await staged({ choices: ['back'] });
    await plain.review.review();
    expect(plain.shown[0]?.changes[0]?.cells[0]?.json).toBeUndefined();
  });

  it('discarding the last change ends the review with an empty draft', async () => {
    const m = await staged({ choices: [{ discard: 0 }] });
    await m.review.review();
    expect(m.mutation.count.peek()).toBe(0);
    // The dialog stayed open for the rest; with nothing left it is closed.
    expect(m.closes()).toBe(1);
    expect(m.trpc.providerMutations.prepare.mutate).toHaveBeenCalledTimes(1);
    expect(m.trpc.providerMutations.applyBatch.mutate).not.toHaveBeenCalled();
    expect(m.review.flow.peek()).toBe('idle');
  });

  it('Back keeps the draft and forgets the preview; nothing applies', async () => {
    const m = await staged({ choices: ['back'] });
    await m.review.review();
    expect(m.trpc.providerMutations.discard.mutate).toHaveBeenCalledWith({
      tabId: 't1',
      previewId: 'p1'
    });
    expect(m.trpc.providerMutations.applyBatch.mutate).not.toHaveBeenCalled();
    expect(m.mutation.count.peek()).toBe(1);
  });

  it('a draft change while the batch is built drops the late answer', async () => {
    let release: (value: PgPreparedMutation) => void = () => {};
    const m = await staged({
      prepare: () =>
        new Promise<PgPreparedMutation>((resolve) => {
          release = resolve;
        })
    });
    const running = m.review.review();
    await flush();
    // The draft is held while the batch is built: a new change and a revert are refused.
    expect(m.mutation.setCell('r1', 'c1', { kind: 'value', text: 'x' })).not.toBeNull();
    expect(m.mutation.revertCell('r0', 'c1')).toBe(BUSY_DRAFT_TEXT);
    expect(m.mutation.discard()).toBe(BUSY_DRAFT_TEXT);
    expect(m.mutation.count.peek()).toBe(1);
    // A write elsewhere ends the snapshot while the batch is built: the late answer is dropped.
    m.mutation.markStale();
    release(preparedOf());
    await running;
    expect(m.shown).toEqual([]);
    expect(m.trpc.providerMutations.discard.mutate).toHaveBeenCalled();
  });

  it('an expired review offers a new one', async () => {
    const m = await staged({ choices: ['again', 'back'] });
    await m.review.review();
    expect(m.trpc.providerMutations.prepare.mutate).toHaveBeenCalledTimes(2);
    expect(m.shown).toHaveLength(2);
    // The dialog stayed open for the new review, which showed in it.
    expect(m.closes()).toBe(1);
  });

  it("a write-protected connection asks MongoDB's confirm first; a No applies nothing", async () => {
    const declined = await staged({
      prepare: async () => preparedOf({ writeProtected: true }),
      confirm: false
    });
    await declined.review.review();
    expect(declined.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Write-Protected Connection' })
    );
    expect(declined.trpc.providerMutations.applyBatch.mutate).not.toHaveBeenCalled();
    const accepted = await staged({ prepare: async () => preparedOf({ writeProtected: true }) });
    await accepted.review.review();
    expect(accepted.trpc.providerMutations.applyBatch.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ confirmedProtection: true })
    );
  });

  it('Apply writes the batch with no review dialog; a protected connection still asks', async () => {
    const m = await staged();
    await m.review.applyNow();
    expect(m.shown).toEqual([]);
    expect(m.trpc.providerMutations.applyBatch.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ previewId: 'p1', expectedDigest: 'a'.repeat(64) })
    );
    expect(m.review.outcome.peek()).toEqual({ kind: 'committed', count: '1', refreshed: false });
    expect(m.review.flow.peek()).toBe('idle');
    const protectedOne = await staged({
      prepare: async () => preparedOf({ writeProtected: true }),
      confirm: false
    });
    await protectedOne.review.applyNow();
    expect(protectedOne.shown).toEqual([]);
    expect(protectedOne.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Write-Protected Connection' })
    );
    expect(protectedOne.trpc.providerMutations.applyBatch.mutate).not.toHaveBeenCalled();
  });

  it('an outcome out of sight says itself once in a toast', async () => {
    const m = await staged({ hidden: true });
    await m.review.review();
    expect(m.review.outcome.peek()).toEqual({ kind: 'committed', count: '1', refreshed: false });
    expect(m.toast.success).toHaveBeenCalledWith('1 change committed', {
      detail: 'Results need refresh.'
    });
  });

  it('a conflict rolls back, names the row and keeps the draft', async () => {
    // PostgreSQL's text names the cause, so the line shows it, as ClickHouse's does.
    const ambiguous =
      'A change matched more than one row, so nothing was applied. Run the query again to edit.';
    const m = await staged({
      applyBatch: async () =>
        answerOf(
          {
            status: 'error',
            writeOutcome: 'rolled-back',
            error: { code: 'ROW_CONFLICT', message: ambiguous, retryable: false, changeIndex: 0 }
          },
          'error'
        )
    });
    await m.review.review();
    expect(m.review.outcome.peek()).toEqual({
      kind: 'rolled-back',
      message: ambiguous,
      conflict: true,
      row: 'id = 1'
    });
    expect(m.mutation.count.peek()).toBe(1);
    expect(m.mutation.changes()).not.toBeNull();
    // The outcome line names the row; no toast repeats it.
    expect(m.toast.error).not.toHaveBeenCalled();
    // The grid marks the row, until a new review or Dismiss.
    expect(m.mutation.conflictToken.peek()).toBe('r0');
    m.review.dismissOutcome();
    expect(m.mutation.conflictToken.peek()).toBeNull();
  });

  it('a conflict with no text of its own shows the client text', async () => {
    const m = await staged({
      applyBatch: async () =>
        answerOf(
          {
            status: 'error',
            writeOutcome: 'rolled-back',
            error: { code: 'ROW_CONFLICT', message: '', retryable: false, changeIndex: 0 }
          },
          'error'
        )
    });
    await m.review.review();
    expect(m.review.outcome.peek()).toMatchObject({ message: CONFLICT_TEXT, conflict: true });
  });

  it('an unknown outcome freezes the draft: no new review', async () => {
    const m = await staged({
      applyBatch: async () => answerOf({ status: 'unknown', writeOutcome: 'unknown' }, 'unknown')
    });
    await m.review.review();
    expect(m.review.outcome.peek()).toEqual({ kind: 'unknown' });
    expect(m.mutation.count.peek()).toBe(1);
    expect(m.mutation.changes()).toBeNull();
    await m.review.review();
    expect(m.trpc.providerMutations.prepare.mutate).toHaveBeenCalledTimes(1);
  });

  it('a request with no answer asks once more under the same operation ID', async () => {
    let calls = 0;
    const m = await staged({
      applyBatch: async () => {
        calls += 1;
        if (calls === 1) throw new Error('Failed to fetch');
        return answerOf({ affectedRows: '1' }, 'success');
      }
    });
    await m.review.review();
    const ids = m.trpc.providerMutations.applyBatch.mutate.mock.calls.map(
      (call) => (call[0] as { operationId: string }).operationId
    );
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect(m.review.outcome.peek()).toEqual({ kind: 'committed', count: '1', refreshed: false });
  });

  it('a refusal that ends the read makes the draft stale', async () => {
    const m = await staged({
      prepare: async () => {
        throw Object.assign(new Error('The result is too old to edit.'), {
          data: { appCode: 'EDIT_SNAPSHOT_EXPIRED' }
        });
      }
    });
    await m.review.review();
    expect(m.mutation.state.peek()).toBe('stale');
    expect(m.toast.error).toHaveBeenCalled();
  });
});

describe('Ctrl+K Review pending changes', () => {
  it("reviews this tab's draft; the command of another tab does nothing here", async () => {
    const m = await staged({ choices: ['back'] });
    m.events.reviewChangesHotkey.emit({ tabId: 't2' });
    await flush();
    expect(m.trpc.providerMutations.prepare.mutate).not.toHaveBeenCalled();
    m.events.reviewChangesHotkey.emit({ tabId: 't1' });
    await flush();
    expect(m.trpc.providerMutations.prepare.mutate).toHaveBeenCalledTimes(1);
    expect(m.shown).toHaveLength(1);
    // Back keeps the draft.
    expect(m.mutation.count.peek()).toBe(1);
  });
});

describe('the apply of a grid draft: holds, Committing and stale', () => {
  afterEach(() => resetOperationsFeed());

  it('the draft is held while the apply runs: Revert, Undo, Remove and Discard refuse', async () => {
    let release: (answer: PgApplyAnswer) => void = () => {};
    const m = await staged({
      applyBatch: () =>
        new Promise<PgApplyAnswer>((resolve) => {
          release = resolve;
        })
    });
    expect(m.mutation.deleteRows(['r1'])).toBeNull();
    const running = m.review.review();
    await flush();
    expect(m.review.flow.peek()).toBe('applying');
    expect(m.mutation.revertCell('r0', 'c1')).toBe(BUSY_DRAFT_TEXT);
    expect(m.mutation.undoDelete('r1')).toBe(BUSY_DRAFT_TEXT);
    expect(m.mutation.removeNewRow('new-1')).toBe(BUSY_DRAFT_TEXT);
    expect(m.mutation.discard()).toBe(BUSY_DRAFT_TEXT);
    expect(m.mutation.count.peek()).toBe(2);
    // A rollback keeps the whole draft, and names the row by its key.
    release(
      answerOf(
        {
          status: 'error',
          writeOutcome: 'rolled-back',
          error: { code: 'ROW_CONFLICT', message: 'x', retryable: false, changeIndex: 0 }
        },
        'error'
      )
    );
    await running;
    expect(m.mutation.count.peek()).toBe(2);
    expect(m.review.outcome.peek()).toMatchObject({ kind: 'rolled-back', row: 'id = 1' });
    // The review lets the draft go when it ends.
    expect(m.mutation.busy.peek()).toBe(false);
    expect(m.mutation.discard()).toBeNull();
  });

  it('once the COMMIT went out, the strip says Committing and Stop sends nothing', async () => {
    let release: (answer: PgApplyAnswer) => void = () => {};
    const m = await staged({
      applyBatch: () =>
        new Promise<PgApplyAnswer>((resolve) => {
          release = resolve;
        })
    });
    const running = m.review.review();
    await flush();
    const operationId = m.review.applying.peek();
    expect(operationId).not.toBeNull();
    applyOperationEvent(
      {
        type: 'operation:started',
        payload: {
          operation: {
            id: operationId!,
            kind: 'query',
            status: 'running',
            progress: 0,
            title: 'Apply',
            progressDescription: '',
            createdAt: new Date(0).toISOString(),
            connectionId: 'pg1',
            cancellable: true
          }
        }
      } as OperationLifecycleEvent,
      10_000
    );
    expect(m.review.committing.peek()).toBe(false);
    m.review.stop();
    expect(m.trpc.tab.stopOperation.mutate).toHaveBeenCalledTimes(1);
    applyOperationEvent(
      {
        type: 'operation:updated',
        payload: {
          operation: {
            id: operationId!,
            kind: 'query',
            status: 'running',
            progress: 0,
            title: 'Apply',
            progressDescription: '',
            createdAt: new Date(0).toISOString(),
            connectionId: 'pg1',
            cancellable: false
          }
        }
      } as OperationLifecycleEvent,
      10_000
    );
    expect(m.review.committing.peek()).toBe(true);
    m.review.stop();
    expect(m.trpc.tab.stopOperation.mutate).toHaveBeenCalledTimes(1);
    release(answerOf({ affectedRows: '1' }, 'success'));
    await running;
  });

  it("the second ask's own error is an unknown outcome, never 'not applied'", async () => {
    let calls = 0;
    const m = await staged({
      applyBatch: async () => {
        calls += 1;
        if (calls === 1) throw new Error('Failed to fetch');
        throw Object.assign(new Error('The tab is closed.'), { data: { code: 'NOT_FOUND' } });
      }
    });
    await m.review.review();
    expect(m.review.outcome.peek()).toEqual({ kind: 'unknown' });
    expect(m.mutation.changes()).toBeNull();
    // The outcome line says it; no toast repeats it.
    expect(m.toast.error).not.toHaveBeenCalled();
  });

  it('a commit runs the draft read again, and its line stays over the new rows', async () => {
    const asked: string[] = [];
    const m = await staged({
      refresh: (read) => {
        asked.push(read);
        return Promise.resolve(true);
      }
    });
    const read = m.mutation.stagedOperationId();
    await m.review.review();
    expect(asked).toEqual([read]);
    expect(m.review.outcome.peek()).toEqual({ kind: 'committed', count: '1', refreshed: true });
    // The read the commit ran keeps the line; the next read ends it.
    m.result.set({ ...RESULT, operationId: 'op-2' });
    expect(m.review.outcome.peek()).toEqual({ kind: 'committed', count: '1', refreshed: true });
    m.result.set({ ...RESULT, operationId: 'op-3' });
    expect(m.review.outcome.peek()).toBeNull();
  });

  it('a tab that cannot run the read again says to refresh', async () => {
    const m = await staged({ refresh: () => false });
    await m.review.review();
    expect(m.review.outcome.peek()).toEqual({ kind: 'committed', count: '1', refreshed: false });
  });

  it('a refresh that does not run says to refresh, and the next read ends the line', async () => {
    let answer: (ran: boolean) => void = () => {};
    const m = await staged({
      refresh: () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        })
    });
    await m.review.review();
    expect(m.review.outcome.peek()).toEqual({ kind: 'committed', count: '1', refreshed: true });
    // The text changed after the commit: the read is not run.
    answer(false);
    await Promise.resolve();
    expect(m.review.outcome.peek()).toEqual({ kind: 'committed', count: '1', refreshed: false });
    // An unrelated read ends the line: no read keeps it.
    m.result.set({ ...RESULT, operationId: 'op-2' });
    expect(m.review.outcome.peek()).toBeNull();
  });

  it('a new read ends the committed line', async () => {
    const m = await staged();
    await m.review.review();
    expect(m.review.outcome.peek()).toEqual({ kind: 'committed', count: '1', refreshed: false });
    m.result.set({ ...RESULT, operationId: 'op-2' });
    expect(m.review.outcome.peek()).toBeNull();
  });

  it('an apply refusal that ends the read makes the draft stale', async () => {
    const m = await staged({
      applyBatch: async () => {
        throw Object.assign(new Error('The result is too old to edit.'), {
          data: { appCode: 'EDIT_SNAPSHOT_EXPIRED' }
        });
      }
    });
    await m.review.review();
    expect(m.mutation.state.peek()).toBe('stale');
    expect(m.mutation.count.peek()).toBe(1);
  });

  it('a second review while the first is open does nothing; one batch is built', async () => {
    let release: (value: PgPreparedMutation) => void = () => {};
    const m = await staged({
      prepare: () =>
        new Promise<PgPreparedMutation>((resolve) => {
          release = resolve;
        }),
      choices: ['back']
    });
    const first = m.review.review();
    await flush();
    await m.review.review();
    release(preparedOf());
    await first;
    expect(m.trpc.providerMutations.prepare.mutate).toHaveBeenCalledTimes(1);
    expect(m.shown).toHaveLength(1);
  });
});

describe('a rolled-back draft and an unknown outcome', () => {
  const conflict = async () =>
    answerOf(
      {
        status: 'error',
        writeOutcome: 'rolled-back',
        error: { code: 'ROW_CONFLICT', message: 'x', retryable: false, changeIndex: 0 }
      },
      'error'
    );

  it('a rolled-back draft may be copied; a fresh one may not', async () => {
    const m = await staged({ applyBatch: conflict });
    expect(m.review.copyable.peek()).toBe(false);
    await m.review.review();
    expect(m.review.outcome.peek()).toMatchObject({ kind: 'rolled-back' });
    expect(m.review.copyable.peek()).toBe(true);
    expect(await m.mutation.copyDraft()).toBe(true);
  });

  it('the rolled-back line ends with Discard, and with a new read', async () => {
    const discarded = await staged({ applyBatch: conflict });
    await discarded.review.review();
    expect(discarded.mutation.discard()).toBeNull();
    expect(discarded.review.outcome.peek()).toBeNull();

    const reread = await staged({ applyBatch: conflict });
    await reread.review.review();
    reread.result.set({ ...RESULT, operationId: 'op-2' });
    expect(reread.review.outcome.peek()).toBeNull();
  });

  it('an unknown outcome stays over a new read until it is dismissed', async () => {
    const m = await staged({
      applyBatch: async () => answerOf({ status: 'unknown', writeOutcome: 'unknown' }, 'unknown')
    });
    await m.review.review();
    m.result.set({ ...RESULT, operationId: 'op-2' });
    expect(m.review.outcome.peek()).toEqual({ kind: 'unknown' });
  });
});

describe('a preview that ended at Apply or was left by Back', () => {
  it('a preview that ended at Apply keeps the draft, and Review works again', async () => {
    const m = await staged({
      applyBatch: async () => {
        throw Object.assign(new Error('The review expired. Review the changes again.'), {
          data: { appCode: 'PREVIEW_EXPIRED' }
        });
      }
    });
    await m.review.review();
    expect(m.toast.error).toHaveBeenCalledWith('The changes were not applied', {
      detail: 'The review expired. Review the changes again.'
    });
    expect(m.review.flow.peek()).toBe('idle');
    expect(m.mutation.changes()).not.toBeNull();
  });

  it('Back forgets its own preview by ID, so a late discard never ends a newer review', async () => {
    const m = await staged({ choices: ['back'] });
    await m.review.review();
    expect(m.trpc.providerMutations.discard.mutate).toHaveBeenCalledWith({
      tabId: 't1',
      previewId: 'p1'
    });
  });
});

describe('review and apply of a ClickHouse grid draft', () => {
  const CH_RESULT = {
    ...RESULT,
    providerId: 'clickhouse',
    payload: {
      ...(RESULT.payload as object),
      columns: [
        { ...column('c0', 0, 'id'), typeName: 'UInt64', category: 'integer' },
        { ...column('c1', 1, 'note'), typeName: 'String' }
      ]
    }
  } as SqlResult;
  const CH_FACTS: PgResultEdit = {
    ...FACTS,
    relation: { schema: 'events', name: 'accounts' },
    columns: [
      { columnId: 'c0', name: 'id', attnum: 1, type: 'UInt64', refusal: 'key' },
      { columnId: 'c1', name: 'note', attnum: 2, type: 'String', refusal: null }
    ]
  } as PgResultEdit;
  /** The server's batch: a delete of `id` 2, then an update of `id` 1, one stage each. */
  const chPrepared = (patch: Partial<PgPreparedMutation> = {}): PgPreparedMutation =>
    preparedOf({
      relation: { schema: 'events', name: 'accounts' },
      database: 'events',
      statements: [
        {
          changeIndex: 0,
          changeIndexes: [0],
          kind: 'delete',
          sql: 'DELETE FROM `events`.`accounts` WHERE `id` IN (2)',
          parameters: [],
          target: { rowToken: 'r1' },
          cells: []
        },
        {
          changeIndex: 1,
          changeIndexes: [1],
          kind: 'update',
          sql: "ALTER TABLE `events`.`accounts` UPDATE `note` = 'new' WHERE `id` = 1",
          parameters: [],
          target: { rowToken: 'r0' },
          cells: [{ column: 'note', value: { kind: 'value', text: 'new' } }]
        }
      ],
      changes: [
        { changeIndex: 0, kind: 'delete', target: { rowToken: 'r1' }, cells: [] },
        {
          changeIndex: 1,
          kind: 'update',
          target: { rowToken: 'r0' },
          cells: [{ column: 'note', value: { kind: 'value', text: 'new' } }]
        }
      ],
      counts: { updates: 1, deletes: 1, inserts: 0 },
      ...patch
    });
  const RACE =
    'ClickHouse cannot lock rows. A row with the same key that another session added after the check was changed too.';

  async function chStaged(options: Parameters<typeof setup>[0] = {}) {
    const m = setup({
      result: CH_RESULT,
      facts: CH_FACTS,
      prepare: async () => chPrepared(),
      ...options
    });
    await flush();
    expect(m.mutation.setCell('r0', 'c1', { kind: 'value', text: 'new' })).toBeNull();
    expect(m.mutation.deleteRows(['r1'])).toBeNull();
    return m;
  }

  it('the review warns of hidden rows when the row policies could not be read', async () => {
    const m = await chStaged({
      choices: ['back'],
      prepare: async () => chPrepared({ rowPolicyUnread: true })
    });
    await m.review.review();
    expect(m.shown[0]).toMatchObject({ providerId: 'clickhouse', rowPolicyUnread: true });
  });

  it('the review lists each change, the stages, and no transaction; a large table has its note', async () => {
    const m = await chStaged({
      choices: ['back'],
      prepare: async () => chPrepared({ largeTable: true })
    });
    await m.review.review();
    expect(m.shown[0]).toMatchObject({
      relation: 'events.accounts',
      providerId: 'clickhouse',
      transaction: false,
      largeTable: true,
      changes: [
        { changeIndex: 0, kind: 'delete', target: '`id` = 2', cells: [] },
        {
          changeIndex: 1,
          kind: 'update',
          target: '`id` = 1',
          cells: [{ column: 'note', before: { kind: 'value', text: 'old' } }]
        }
      ],
      statements: [
        { kind: 'delete', changeCount: 1 },
        { kind: 'update', changeCount: 1 }
      ]
    });
  });

  it('a discarded change leaves the draft, and the rest is reviewed again', async () => {
    const m = await chStaged({ choices: [{ discard: 0 }, 'back'] });
    expect(m.mutation.count.peek()).toBe(2);
    await m.review.review();
    // The delete (change 0) is undone; the update stays and is prepared and shown again.
    expect(m.mutation.count.peek()).toBe(1);
    expect(m.trpc.providerMutations.prepare.mutate).toHaveBeenCalledTimes(2);
    expect(m.shown).toHaveLength(2);
    expect(m.trpc.providerMutations.discard.mutate).toHaveBeenCalled();
    expect(m.trpc.providerMutations.applyBatch.mutate).not.toHaveBeenCalled();
    expect(m.review.flow.peek()).toBe('idle');
    // The rest showed in the same dialog, and the close after it finds it already settled.
    expect(m.closes()).toBe(1);
  });

  it('a discard whose rest cannot be prepared closes the dialog it kept open', async () => {
    const m = await chStaged({ choices: [{ discard: 0 }] });
    const prepare = m.trpc.providerMutations.prepare.mutate as unknown as {
      mockRejectedValueOnce: (error: Error) => void;
    };
    // The first prepare answers; the second, for the rest, fails.
    const first = m.review.review();
    prepare.mockRejectedValueOnce(new Error('connection lost'));
    await first;
    expect(m.shown).toHaveLength(1);
    expect(m.closes()).toBe(1);
    expect(m.review.flow.peek()).toBe('idle');
  });

  it('Apply and Back close the dialog themselves, so nothing more is closed', async () => {
    const applied = await chStaged({ choices: ['apply'] });
    await applied.review.review();
    expect(applied.closes()).toBe(0);
    const back = await chStaged({ choices: ['back'] });
    await back.review.review();
    expect(back.closes()).toBe(0);
  });

  it("a delete carries its row's values from the loaded result; an update has none", async () => {
    const m = await chStaged({ choices: ['back'] });
    await m.review.review();
    const [deleted, updated] = m.shown[0]?.changes ?? [];
    expect(deleted?.values?.find((v) => v.column === 'id')?.value).toEqual({
      kind: 'value',
      text: '2'
    });
    expect(updated?.values).toBeUndefined();
  });

  it('a committed batch keeps the race note', async () => {
    const m = await chStaged({
      applyBatch: async () =>
        answerOf(
          {
            providerId: 'clickhouse',
            affectedRows: '2',
            changes: [
              { changeIndex: 0, kind: 'delete', status: 'applied', detail: null },
              { changeIndex: 1, kind: 'update', status: 'applied', detail: null }
            ],
            notices: [{ severity: 'NOTICE', message: RACE }]
          },
          'success'
        )
    });
    await m.review.review();
    expect(m.review.outcome.peek()).toEqual({
      kind: 'committed',
      count: '2',
      refreshed: false,
      notes: [RACE]
    });
  });

  it('a commit with no count says the change count, not the stage count', async () => {
    const [first] = chPrepared().statements;
    const m = await chStaged({
      prepare: async () =>
        chPrepared({ statements: [{ ...first!, changeIndexes: [0, 1] } as never] }),
      applyBatch: async () => answerOf({ providerId: 'clickhouse' }, 'success')
    });
    await m.review.review();
    expect(m.review.outcome.peek()).toMatchObject({ kind: 'committed', count: '2' });
  });

  it('the write-protection confirm cuts a long stage', async () => {
    const [first, second] = chPrepared().statements;
    const long = `${second!.sql}, ${'x'.repeat(10_000)}`;
    const m = await chStaged({
      confirm: false,
      prepare: async () =>
        chPrepared({ writeProtected: true, statements: [first!, { ...second!, sql: long }] })
    });
    await m.review.review();
    const asked = m.confirm.ask.mock.calls[0] as unknown as [{ protection: { statement: string } }];
    const [deleteSql, updateSql] = asked[0].protection.statement.split('\n');
    expect(deleteSql).toBe(`${first!.sql};`);
    expect(updateSql).toBe(`${long.slice(0, 2048)}…;`);
  });

  it("a batch that ended in part lists each change's status with its row and the server's text", async () => {
    const message =
      'Code: 497. Not enough privileges. Some changes may not be applied. ClickHouse has no transactions, so each stage commits on its own. See the status of each change.';
    const m = await chStaged({
      hidden: true,
      applyBatch: async () =>
        answerOf(
          {
            providerId: 'clickhouse',
            status: 'unknown',
            writeOutcome: 'unknown',
            error: { code: 'WRITE_OUTCOME_UNKNOWN', message, retryable: false },
            changes: [
              { changeIndex: 0, kind: 'delete', status: 'applied', detail: null },
              {
                changeIndex: 1,
                kind: 'update',
                status: 'not-applied',
                detail: 'The server refused this stage before it started, so it changed nothing.'
              }
            ],
            notices: [{ severity: 'NOTICE', message: RACE }]
          },
          'unknown'
        )
    });
    await m.review.review();
    expect(m.review.outcome.peek()).toEqual({
      kind: 'unknown',
      partial: {
        message,
        changes: [
          {
            changeIndex: 0,
            kind: 'delete',
            status: 'applied',
            detail: null,
            target: '`id` = 2'
          },
          {
            changeIndex: 1,
            kind: 'update',
            status: 'not-applied',
            detail: 'The server refused this stage before it started, so it changed nothing.',
            target: '`id` = 1'
          }
        ],
        notes: [RACE]
      }
    });
    // The draft freezes as after any unknown outcome: no Reload rows.
    expect(m.mutation.stale.peek()).toBe(true);
    expect(m.mutation.reloadable.peek()).toBe(false);
    expect(m.toast.error).toHaveBeenCalledWith(PARTIAL_TITLE, { detail: message });
  });

  it('a notice the message already says is not repeated (a queued mutation)', async () => {
    const queued = 'The wait for the mutation ended, and the server still holds a mutation.';
    const m = await chStaged({
      applyBatch: async () =>
        answerOf(
          {
            providerId: 'clickhouse',
            status: 'unknown',
            writeOutcome: 'unknown',
            error: {
              code: 'WRITE_OUTCOME_UNKNOWN',
              message: `${queued} Some changes may not be applied.`,
              retryable: false
            },
            changes: [{ changeIndex: 1, kind: 'update', status: 'not-applied', detail: null }],
            notices: [
              { severity: 'NOTICE', code: 'MUTATION_QUEUED', message: queued },
              { severity: 'NOTICE', message: RACE }
            ]
          },
          'unknown'
        )
    });
    await m.review.review();
    const outcome = m.review.outcome.peek();
    expect(outcome?.kind === 'unknown' ? outcome.partial?.notes : null).toEqual([RACE]);
  });

  it("a conflict keeps the server's text and names the row by its change index", async () => {
    const text =
      'More than one row has the key of this row now, so nothing was applied. Run the query again to edit.';
    const m = await chStaged({
      applyBatch: async () =>
        answerOf(
          {
            providerId: 'clickhouse',
            status: 'error',
            writeOutcome: 'rolled-back',
            error: { code: 'ROW_CONFLICT', message: text, retryable: false, changeIndex: 1 }
          },
          'error'
        )
    });
    await m.review.review();
    expect(m.review.outcome.peek()).toEqual({
      kind: 'rolled-back',
      message: text,
      conflict: true,
      row: '`id` = 1'
    });
    expect(m.mutation.conflictToken.peek()).toBe('r0');
  });
});

describe("the review's Before, a discard it cannot make, and a refused apply", () => {
  /** Three rows: a cut note, a NULL note, and bytes that are cut too. */
  const CELLS = {
    ...RESULT,
    payload: {
      ...(RESULT.payload as object),
      rows: [
        ['1', { kind: 'truncated', prefix: 'long te', originalBytes: 90_000 }],
        ['2', null],
        ['3', { kind: 'bytes', hex: 'ff00', originalBytes: 300 }]
      ]
    }
  } as SqlResult;
  const CELL_FACTS = { ...FACTS, rowTokens: ['r0', 'r1', 'r2'] } as PgResultEdit;
  /** A draft over the three rows: the NULL note of `r1` set, since a cut note takes no edit. */
  async function stagedOnCells(options: Parameters<typeof setup>[0]) {
    const m = setup({ result: CELLS, facts: CELL_FACTS, ...options });
    await flush();
    expect(m.mutation.setCell('r1', 'c1', { kind: 'value', text: 'set' })).toBeNull();
    return m;
  }
  const update = (changeIndex: number, rowToken: string, column = 'note') => ({
    changeIndex,
    kind: 'update' as const,
    sql: 'UPDATE ...',
    parameters: [],
    target: { rowToken },
    cells: [{ column, value: { kind: 'value' as const, text: 'new' } }]
  });

  it('shows a cut or bytes Before as the grid showed it, never as a value, and NULL as NULL', async () => {
    const m = await stagedOnCells({
      choices: ['back'],
      prepare: async () =>
        preparedOf({
          statements: [update(0, 'r0'), update(1, 'r1'), update(2, 'r2')],
          counts: { updates: 3, deletes: 0, inserts: 0 }
        })
    });
    await m.review.review();
    const cells = m.shown[0]?.changes.map((change) => change.cells[0]);
    expect(cells?.[0]).toMatchObject({
      before: null,
      beforePreview: { text: 'long te', cut: true }
    });
    expect(cells?.[1]).toMatchObject({ before: { kind: 'null' } });
    expect(cells?.[1]).not.toHaveProperty('beforePreview');
    expect(cells?.[2]).toMatchObject({
      before: null,
      beforePreview: { text: '\\xff00', cut: true }
    });
  });

  it('a delete names its row by the loaded values, a cut one by its preview', async () => {
    const m = await stagedOnCells({
      choices: ['back'],
      prepare: async () =>
        preparedOf({
          statements: [
            {
              changeIndex: 0,
              kind: 'delete',
              sql: 'DELETE ...',
              parameters: [],
              target: { rowToken: 'r0' },
              cells: []
            }
          ],
          counts: { updates: 0, deletes: 1, inserts: 0 }
        })
    });
    await m.review.review();
    expect(m.shown[0]?.changes[0]?.values).toEqual([
      { column: 'id', type: 'integer', value: { kind: 'value', text: '1' } },
      {
        column: 'note',
        type: 'text',
        value: null,
        preview: { text: 'long te', cut: true }
      }
    ]);
  });

  it('a discard of a change whose column left the result keeps the draft and says why', async () => {
    const m = await staged({
      choices: [{ discard: 0 }],
      prepare: async () => preparedOf({ statements: [update(0, 'r0', 'gone')] })
    });
    await m.review.review();
    expect(m.toast.error).toHaveBeenCalledWith('The change could not be discarded', {
      detail: 'The column gone is not in the result.'
    });
    expect(m.mutation.count.peek()).toBe(1);
    expect(m.trpc.providerMutations.discard.mutate).toHaveBeenCalledWith({
      tabId: 't1',
      previewId: 'p1'
    });
  });

  it('a discard of a change the batch does not hold says so', async () => {
    const m = await staged({ choices: [{ discard: 9 }] });
    await m.review.review();
    expect(m.toast.error).toHaveBeenCalledWith('The change could not be discarded', {
      detail: 'The change is not in the batch.'
    });
    expect(m.mutation.count.peek()).toBe(1);
  });

  it('a discard of a delete takes the deletion back, and the rest is reviewed again', async () => {
    const deleteOf = {
      changeIndex: 1,
      kind: 'delete' as const,
      sql: 'DELETE ...',
      parameters: [],
      target: { rowToken: 'r1' },
      cells: []
    };
    const m = await staged({
      choices: [{ discard: 1 }, 'back'],
      prepare: async () =>
        preparedOf({
          statements: [update(0, 'r0'), deleteOf],
          counts: { updates: 1, deletes: 1, inserts: 0 }
        })
    });
    expect(m.mutation.deleteRows(['r1'])).toBeNull();
    await m.review.review();
    expect(m.mutation.draft.peek().deletes.size).toBe(0);
    expect(m.mutation.count.peek()).toBe(1);
    expect(m.trpc.providerMutations.prepare.mutate).toHaveBeenCalledTimes(2);
  });

  it('an apply the sidecar refused applies nothing and keeps the draft, with its words or the default', async () => {
    const m = await staged({
      applyBatch: async () =>
        answerOf(
          {
            status: 'error',
            error: { code: 'RUN_BUSY', message: 'A run of this tab is on.', retryable: true }
          } as Partial<SqlResult>,
          'rejected'
        )
    });
    await m.review.review();
    expect(m.toast.error).toHaveBeenCalledWith('The changes were not applied', {
      detail: 'A run of this tab is on.'
    });
    expect(m.mutation.count.peek()).toBe(1);
    const quiet = await staged({ applyBatch: async () => answerOf({}, 'rejected') });
    await quiet.review.review();
    expect(quiet.toast.error).toHaveBeenCalledWith('The changes were not applied', {
      detail: 'Another run of this tab is on.'
    });
  });
});
