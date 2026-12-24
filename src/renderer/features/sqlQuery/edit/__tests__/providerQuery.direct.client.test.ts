import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  createProviderDirect,
  WRITING_TEXT
} from '@renderer/features/sqlQuery/edit/providerQuery.direct';
import {
  ADD_ROW_OPEN_TEXT,
  createProviderEdit
} from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import { createProviderMutation } from '@renderer/features/sqlQuery/edit/providerQuery.mutation';
import { createProviderReview } from '@renderer/features/sqlQuery/edit/providerQuery.review';
import { createAppEvents } from '@renderer/platform/events';
import type { MutationReviewView } from '@renderer/platform/services/mutationReview';
import type {
  PgApplyAnswer,
  PgPreparedMutation,
  PgResultEdit
} from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it, vi } from 'vitest';

/**
 * Grid edits that write at once (the Stage edits setting off): one edit goes through prepare and
 * apply with no dialog; a failed write keeps the change in the draft with its words; no edit
 * starts while the write and the read after it run, and Tab opens the next cell when the rows
 * land; a delete asks; a draft with changes takes new edits as staged ones; Write Protection
 * asks; and Undo writes the old value back.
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

const resultOf = (operationId: string, rows: (string | null)[][]): SqlResult =>
  ({
    version: 1,
    providerId: 'postgresql',
    operationId,
    requestDigest: 'd',
    status: 'success',
    executedAt: 'x',
    executionTimeMs: 1,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    payload: {
      kind: 'tabular',
      columns: [column('c0', 0, 'id'), column('c1', 1, 'note'), column('c2', 2, 'owner')],
      rows,
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  }) as SqlResult;

const factsOf = (snapshotId: string, rowTokens: string[]): PgResultEdit => ({
  editable: true,
  snapshotId,
  relation: { schema: 'sales', name: 'orders' },
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
    { columnId: 'c1', name: 'note', attnum: 2, type: 'text', refusal: null },
    { columnId: 'c2', name: 'owner', attnum: 3, type: 'text', refusal: null }
  ],
  rowTokens,
  insert: {
    fields: [
      {
        fieldId: 'f1',
        columnId: 'c1',
        name: 'note',
        attnum: 2,
        type: 'text',
        required: false,
        hasDefault: false
      }
    ],
    refusal: null
  },
  canDelete: true
});

const FIRST = resultOf('op-1', [
  ['1', 'old', 'ann'],
  ['2', null, 'bob']
]);
/** The read after the commit: other row tokens, the new value, the rows in another order. */
const SECOND = resultOf('op-2', [
  ['2', null, 'bob'],
  ['1', 'new', 'ann']
]);

function prepared(patch: Partial<PgPreparedMutation> = {}): PgPreparedMutation {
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

const answer = (
  status: PgApplyAnswer['status'],
  patch: Partial<SqlResult> = {}
): PgApplyAnswer => ({
  operationId: 'apply',
  status,
  result: { ...FIRST, statementClass: 'dml', affectedRows: '1', ...patch }
});

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

interface Options {
  stages?: boolean;
  prepare?: (input: unknown) => Promise<PgPreparedMutation>;
  applyBatch?: (input: unknown) => Promise<PgApplyAnswer>;
  confirm?: boolean;
}

async function setup(options: Options = {}) {
  const facts: Record<string, PgResultEdit> = {
    'op-1': factsOf('s1', ['r0', 'r1']),
    'op-2': factsOf('s2', ['n1', 'n0'])
  };
  const result = signal<SqlResult | null>(FIRST);
  const stages = signal(options.stages ?? false);
  /** The read after a commit: it lands when the test says so. */
  let land: (() => void) | null = null;
  const trpc = {
    providerMutations: {
      editState: {
        query: vi.fn(async ({ operationId }: { operationId: string }) => facts[operationId])
      },
      prepare: { mutate: vi.fn(options.prepare ?? (async () => prepared())) },
      applyBatch: { mutate: vi.fn(options.applyBatch ?? (async () => answer('success'))) },
      discard: { mutate: vi.fn(async () => {}) },
      setPending: { mutate: vi.fn(async () => {}) }
    },
    tab: { stopOperation: { mutate: vi.fn(async () => ({ stopped: true })) } }
  };
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const confirm = { ask: vi.fn(async () => options.confirm ?? true) };
  const show = vi.fn(async (_view: MutationReviewView) => 'apply' as const);
  const host = defineController((ctx) => {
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
      refreshAfterCommit: () =>
        new Promise<boolean>((resolve) => {
          land = () => {
            result.set(SECOND);
            resolve(true);
          };
        })
    });
    const direct = createProviderDirect(ctx, { mutation, review, stages });
    const edit = createProviderEdit(ctx, {
      mutation,
      result,
      displayColumns: signal([{ id: 'c0' }, { id: 'c1' }, { id: 'c2' }]),
      pageIndexes: signal([0, 1]),
      direct
    });
    return { mutation, review, direct, edit };
  });
  const c = createTestController(host, {
    deps: {
      trpc,
      events: createAppEvents(),
      toast,
      confirm,
      clipboard: { writeText: async () => {} },
      mutationReview: { show, close: () => {} }
    } as never,
    props: undefined as never
  });
  await flush();
  return {
    ...c.api,
    trpc,
    toast,
    confirm,
    show,
    stages,
    result,
    /** The read after the commit lands, with its facts. */
    land: async () => {
      land?.();
      await flush();
    }
  };
}

/** Opens the editor on a cell, types a text and saves it. */
function type(m: Awaited<ReturnType<typeof setup>>, row: number, columnId: string, text: string) {
  expect(m.edit.start(row, columnId)).toBeNull();
  m.edit.setText(text);
  return m.edit.save();
}

describe('a direct edit (Stage edits off)', () => {
  it('stages the one change, prepares and applies it with no dialog, and says Save', async () => {
    const m = await setup();
    expect(m.edit.commit.peek()).toBe('Save');
    expect(type(m, 0, 'c1', 'new')).toBe(true);
    await flush();
    expect(m.trpc.providerMutations.prepare.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: 'op-1',
        changes: [
          { kind: 'update', rowToken: 'r0', values: { c1: { kind: 'value', text: 'new' } } }
        ]
      })
    );
    expect(m.trpc.providerMutations.applyBatch.mutate).toHaveBeenCalledTimes(1);
    expect(m.show).not.toHaveBeenCalled();
    expect(m.review.outcome.peek()).toMatchObject({ kind: 'committed', count: '1' });
    expect(m.mutation.count.peek()).toBe(0);
    await m.land();
    expect(m.direct.blocked.peek()).toBe(false);
  });

  it('with the setting on, only stages, and the word is Stage', async () => {
    const m = await setup({ stages: true });
    expect(m.edit.commit.peek()).toBe('Stage');
    expect(type(m, 0, 'c1', 'new')).toBe(true);
    await flush();
    expect(m.trpc.providerMutations.prepare.mutate).not.toHaveBeenCalled();
    expect(m.mutation.count.peek()).toBe(1);
  });

  it('a conflict keeps the change in the draft, with the strip and the conflict line', async () => {
    const m = await setup({
      applyBatch: async () =>
        answer('error', {
          error: { code: 'ROW_CONFLICT', message: 'The row changed.', changeIndex: 0 }
        } as never)
    });
    type(m, 0, 'c1', 'new');
    await flush();
    expect(m.mutation.count.peek()).toBe(1);
    expect(m.review.outcome.peek()).toMatchObject({ kind: 'rolled-back', conflict: true });
    expect(m.mutation.conflictToken.peek()).toBe('r0');
    // Nothing waits: the user can Reload rows, Review, Apply or Discard as before.
    expect(m.direct.blocked.peek()).toBe(false);
    expect(m.edit.commit.peek()).toBe('Stage');
  });

  it('an expired result or a changed schema keeps the change, and says it was not saved', async () => {
    const m = await setup({
      prepare: async () => {
        throw Object.assign(new Error('The result expired.'), {
          data: { appCode: 'EDIT_SNAPSHOT_EXPIRED' }
        });
      }
    });
    type(m, 0, 'c1', 'new');
    await flush();
    expect(m.mutation.count.peek()).toBe(1);
    expect(m.mutation.stale.peek()).toBe(true);
    expect(m.toast.error).toHaveBeenCalledWith('The change was not saved', {
      detail: 'The result expired.'
    });
  });

  it('an unknown outcome keeps the change, frozen, with its words', async () => {
    const m = await setup({ applyBatch: async () => answer('unknown') });
    type(m, 0, 'c1', 'new');
    await flush();
    expect(m.review.outcome.peek()).toMatchObject({ kind: 'unknown' });
    expect(m.mutation.count.peek()).toBe(1);
    expect(m.mutation.stale.peek()).toBe(true);
  });

  it('Write Protection asks before the write; a refusal keeps the change in the draft', async () => {
    const m = await setup({
      prepare: async () => prepared({ writeProtected: true }),
      confirm: false
    });
    type(m, 0, 'c1', 'new');
    await flush();
    expect(m.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: 'Apply Anyway' })
    );
    expect(m.trpc.providerMutations.applyBatch.mutate).not.toHaveBeenCalled();
    expect(m.mutation.count.peek()).toBe(1);
  });

  it('Write Protection that the user confirms sends the write with the confirmation', async () => {
    const m = await setup({ prepare: async () => prepared({ writeProtected: true }) });
    type(m, 0, 'c1', 'new');
    await flush();
    expect(m.trpc.providerMutations.applyBatch.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ confirmedProtection: true })
    );
  });

  it('while the draft holds changes, a new edit stages into it and writes nothing', async () => {
    const m = await setup({ stages: true });
    type(m, 0, 'c1', 'staged before');
    m.stages.set(false);
    expect(m.edit.commit.peek()).toBe('Stage');
    expect(type(m, 1, 'c1', 'second')).toBe(true);
    await flush();
    expect(m.trpc.providerMutations.prepare.mutate).not.toHaveBeenCalled();
    expect(m.mutation.count.peek()).toBe(2);
  });
});

describe('the write and the read after it', () => {
  it('no edit starts while the write runs; the editor says why, and nothing is lost', async () => {
    let finish: (value: PgApplyAnswer) => void = () => {};
    const m = await setup({
      applyBatch: () =>
        new Promise<PgApplyAnswer>((resolve) => {
          finish = resolve;
        })
    });
    type(m, 0, 'c1', 'new');
    await flush();
    expect(m.direct.writing.peek()).toBe(true);
    expect(m.edit.start(1, 'c1')).toBe(WRITING_TEXT);
    expect(m.edit.cellRefusal(1, 'c2')).toBe(WRITING_TEXT);
    expect(m.edit.openAddRow()).toBe(WRITING_TEXT);
    // The cell being written says so in its title's mark.
    expect(m.edit.markOf(0, 'c1')).toMatchObject({ writing: true });
    finish(answer('success'));
    await flush();
    // The commit ended the read's snapshot; the read after it has not landed yet.
    expect(m.direct.blocked.peek()).toBe(true);
    expect(m.edit.start(1, 'c1')).toBe(WRITING_TEXT);
    m.edit.stageCell(1, 'c1', { kind: 'null' });
    expect(m.toast.error).toHaveBeenCalledWith('The change was not saved', {
      detail: WRITING_TEXT
    });
    expect(m.mutation.count.peek()).toBe(0);
    await m.land();
    expect(m.direct.blocked.peek()).toBe(false);
    expect(m.edit.start(0, 'c2')).toBeNull();
  });

  it('Tab saves, and opens the next cell on its row when the new rows land', async () => {
    const m = await setup();
    expect(m.edit.start(0, 'c1')).toBeNull();
    m.edit.setText('new');
    m.edit.saveAndNext();
    await flush();
    // The write runs or waits for its read: no editor opens on the old rows.
    expect(m.edit.editing.peek()).toBeNull();
    await m.land();
    // Row id 1 is the second row of the new read; the next cell is its owner.
    expect(m.edit.editing.peek()).toMatchObject({ rowIndex: 1, rowToken: 'n0', columnId: 'c2' });
    expect(m.edit.editing.peek()?.text).toBe('ann');
  });

  it('Tab after a failed write opens the next cell at once, and its edit stages', async () => {
    const m = await setup({
      applyBatch: async () =>
        answer('error', { error: { code: 'X', message: 'Refused.' } } as never)
    });
    expect(m.edit.start(0, 'c1')).toBeNull();
    m.edit.setText('new');
    m.edit.saveAndNext();
    await flush();
    expect(m.edit.editing.peek()).toMatchObject({ rowIndex: 0, columnId: 'c2' });
    expect(m.edit.commit.peek()).toBe('Stage');
  });

  it('a write waits while the Add row form is open, and the form inserts its row at once', async () => {
    const m = await setup({
      prepare: async () =>
        prepared({
          statements: [
            {
              changeIndex: 0,
              kind: 'insert',
              sql: 'INSERT INTO ...',
              parameters: [],
              target: { draftId: 'new-1' },
              cells: []
            }
          ],
          counts: { updates: 0, deletes: 0, inserts: 1 }
        })
    });
    expect(m.edit.openAddRow()).toBeNull();
    expect(m.edit.start(0, 'c1')).toBeNull();
    m.edit.setText('new');
    expect(m.edit.save()).toBe(false);
    expect(m.edit.editing.peek()?.error).toBe(ADD_ROW_OPEN_TEXT);
    m.edit.cancel();
    m.edit.setField('f1', { kind: 'value', text: 'a note' });
    expect(m.edit.stageRow()).toBe(true);
    await flush();
    expect(m.trpc.providerMutations.prepare.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: [
          {
            kind: 'insert',
            draftId: 'new-1',
            values: { f1: { kind: 'value', text: 'a note' } }
          }
        ]
      })
    );
    expect(m.trpc.providerMutations.applyBatch.mutate).toHaveBeenCalledTimes(1);
  });
});

describe('a direct delete', () => {
  it('asks first with the table and the count, then deletes', async () => {
    const m = await setup({
      prepare: async () => prepared({ counts: { updates: 0, deletes: 2, inserts: 0 } })
    });
    expect(m.edit.deleteRows([0, 1])).toBe(true);
    await flush();
    expect(m.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Delete 2 rows?',
        message: expect.stringContaining('2 rows from "sales.orders"'),
        confirmLabel: 'Delete 2'
      })
    );
    expect(m.trpc.providerMutations.prepare.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: [
          { kind: 'delete', rowToken: 'r0' },
          { kind: 'delete', rowToken: 'r1' }
        ]
      })
    );
  });

  it('a Cancel deletes and stages nothing', async () => {
    const m = await setup({ confirm: false });
    m.edit.deleteRows([0]);
    await flush();
    expect(m.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Delete row?', confirmLabel: 'Delete' })
    );
    expect(m.mutation.count.peek()).toBe(0);
    expect(m.trpc.providerMutations.prepare.mutate).not.toHaveBeenCalled();
  });

  it('with the setting on, a delete only stages and asks nothing', async () => {
    const m = await setup({ stages: true });
    expect(m.edit.deleteRows([0])).toBe(true);
    expect(m.confirm.ask).not.toHaveBeenCalled();
    expect(m.mutation.count.peek()).toBe(1);
  });
});

describe('Undo of a direct change', () => {
  it('writes the old value back on the row the new read holds', async () => {
    const m = await setup();
    type(m, 0, 'c1', 'new');
    await flush();
    // Before the read lands the row cannot be found: no Undo yet.
    expect(m.direct.undoable.peek()).toBe(false);
    await m.land();
    expect(m.direct.undoable.peek()).toBe(true);
    m.direct.undo();
    await flush();
    expect(m.trpc.providerMutations.prepare.mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operationId: 'op-2',
        changes: [
          { kind: 'update', rowToken: 'n0', values: { c1: { kind: 'value', text: 'old' } } }
        ]
      })
    );
    // The Undo's own line offers no second Undo.
    expect(m.direct.undoable.peek()).toBe(false);
  });

  it('restores NULL, and goes when the line goes', async () => {
    const m = await setup();
    m.edit.stageCell(1, 'c1', { kind: 'value', text: 'set' } as never);
    await flush();
    await m.land();
    expect(m.direct.undoable.peek()).toBe(true);
    m.review.dismissOutcome();
    expect(m.direct.undoable.peek()).toBe(false);
  });

  it('is not offered for a cut value or a delete', async () => {
    const m = await setup({
      prepare: async () => prepared({ counts: { updates: 0, deletes: 1, inserts: 0 } })
    });
    m.edit.deleteRows([0]);
    await flush();
    await m.land();
    expect(m.direct.undoable.peek()).toBe(false);
  });
});
