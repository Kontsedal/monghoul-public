import { computed, defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { createRedisCellEdit } from '@renderer/features/redis/inspector/redisInspector.cellEdit';
import {
  createRedisDirect,
  REDIS_WRITING_TEXT,
  removeConfirm,
  undoChangeOf
} from '@renderer/features/redis/inspector/redisInspector.direct';
import {
  createRedisInspectorEdit,
  type RedisStagedChange
} from '@renderer/features/redis/inspector/redisInspector.edit';
import {
  createRedisEditForm,
  READ_AGAIN_DELETE_TEXT
} from '@renderer/features/redis/inspector/redisInspector.editForm';
import { base64OfText } from '@renderer/features/redis/inspector/redisInspector.editRules';
import type { RedisApplyAnswer } from '@shared/providers/redis/redisApply';
import type { RedisChangePlan } from '@shared/providers/redis/redisChangePlans';
import type { RedisWriteReview } from '@shared/providers/redis/redisWriteReview';
import type { SqlCell, TabularPayload } from '@shared/providers/tabular';
import { describe, expect, it, vi } from 'vitest';

/**
 * The key inspector's edits that write at once (the Stage edits setting off): a saved value
 * applies its plan with no other step; a failed or refused write keeps the change staged; no edit
 * starts while the write and the read after it run, and Tab opens the next row when the read
 * lands; a delete asks first, and says when Redis deletes the key; a draft with changes takes new
 * edits as staged ones; Write Protection asks; and Undo writes the old value back.
 */

const b = base64OfText;
const KEY = b('user:1');

const tableOf = (rows: SqlCell[][]): TabularPayload =>
  ({
    columns: ['field', 'value'].map((name, ordinal) => ({ id: `c${ordinal}`, ordinal, name })),
    rows
  }) as never;
const FIRST = tableOf([
  ['a', '1'],
  ['b', '2']
]);
const stateOf = (payload: TabularPayload, phase: 'reading' | 'done' = 'done') =>
  ({
    base64: KEY,
    phase,
    goTo: false,
    answer: 'ok',
    type: 'hash',
    fact: { type: 'hash', size: { count: String(payload.rows.length) } },
    value: { shape: 'table', table: payload }
  }) as unknown as RedisInspectorState;

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

interface Options {
  stages?: boolean;
  answers?: Array<RedisApplyAnswer | Error>;
  confirmed?: boolean;
}

function setup(options: Options = {}) {
  const answers = [...(options.answers ?? [])];
  const plans: { plan: RedisChangePlan; token?: string }[] = [];
  const stages = signal(options.stages ?? false);
  const state = signal<RedisInspectorState | null>(stateOf(FIRST));
  const payload = signal<TabularPayload | null>(FIRST);
  const readCount = signal(0);
  /** The read after a commit: it starts at once and lands when the test says so. */
  const read = () => {
    readCount.set(readCount.peek() + 1);
    state.set(stateOf(payload.peek() ?? FIRST, 'reading'));
  };
  const land = async (table: TabularPayload) => {
    payload.set(table);
    state.set(stateOf(table));
    await flush();
  };
  const confirm = vi.fn(async () => options.confirmed ?? true);
  const toastError = vi.fn();
  const def = defineController((ctx) => {
    const edit = createRedisInspectorEdit(ctx, {
      current: () => ({ key: KEY, expect: 'hash', type: 'hash' as const }),
      applyPlan: async (plan, token) => {
        plans.push({ plan, ...(token === undefined ? {} : { token }) });
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next ?? { state: 'committed', message: 'ok' };
      },
      prepareApply: async (): Promise<RedisWriteReview> =>
        ({
          token: 'tok',
          expiresAt: 0,
          text: 'MULTI',
          command: 'MULTI',
          commands: 3,
          commandNames: ['HSET'],
          keyCount: 1,
          reasons: [],
          reasonLabels: [],
          writeProtected: true,
          checked: 'values',
          connectionName: 'Cache',
          database: '0'
        }) as RedisWriteReview,
      confirm,
      copy: () => {},
      refresh: read,
      reads: () => readCount.peek(),
      toastError
    });
    const direct = createRedisDirect(ctx, {
      edit,
      stages,
      reading: computed(() => state.value?.phase === 'reading'),
      readCount,
      current: () => ({ key: KEY, type: 'hash', size: payload.peek()?.rows.length ?? null }),
      confirm,
      toastError
    });
    const form = createRedisEditForm(ctx, {
      state,
      payload,
      resultKey: signal(`${KEY}:hash`),
      selection: signal(null),
      refusal: signal(null),
      draftBusy: edit.busy,
      stale: edit.stale,
      keyBusy: signal(false),
      stage: (change) => direct.stage(change),
      directLock: direct.locked,
      confirmStage: (change) => direct.confirmRemove(change)
    });
    const cell = createRedisCellEdit(ctx, {
      state,
      payload,
      pageIndexes: computed(() => (payload.value?.rows ?? []).map((_, at) => at)),
      draft: edit.draft,
      refusal: signal(null),
      form,
      unstage: (id) => edit.unstage(id),
      direct
    });
    return { edit, direct, form, cell };
  });
  const c = createTestController(def, {
    deps: { toast: { error: vi.fn() } } as never,
    props: undefined as never
  });
  return { ...c.api, plans, stages, state, payload, readCount, land, confirm, toastError };
}

/** Edits the value cell of a row, as a double-click and Enter do. */
function editValue(t: ReturnType<typeof setup>, row: number, text: string) {
  expect(t.cell.start(row, 'c1')).toBeNull();
  t.cell.setText(text);
  return t.cell.save();
}

describe('a direct edit of a Redis value (Stage edits off)', () => {
  it('stages the one change and applies its plan at once; the word is Save', async () => {
    const t = setup();
    expect(t.cell.commit?.peek()).toBe('Save');
    expect(editValue(t, 0, 'one')).toBe(true);
    await flush();
    expect(t.plans).toHaveLength(1);
    expect(t.plans[0]?.plan).toMatchObject({
      type: 'hash',
      fields: [{ field: b('a'), before: b('1'), after: b('one') }]
    });
    expect(t.edit.outcome.peek()).toMatchObject({ tone: 'success', text: '1 change applied.' });
    expect(t.edit.count.peek()).toBe(0);
  });

  it('with the setting on, only stages', async () => {
    const t = setup({ stages: true });
    expect(t.cell.commit?.peek()).toBe('Stage');
    editValue(t, 0, 'one');
    await flush();
    expect(t.plans).toHaveLength(0);
    expect(t.edit.count.peek()).toBe(1);
  });

  it('a conflict keeps the change staged and stale, with the server words', async () => {
    const t = setup({
      answers: [{ state: 'conflict', message: 'Another client changed the value.' }]
    });
    editValue(t, 0, 'one');
    await flush();
    expect(t.edit.count.peek()).toBe(1);
    expect(t.edit.stale.peek()).toBe('conflict');
    expect(t.edit.outcome.peek()).toMatchObject({ tone: 'error' });
  });

  it('Write Protection asks before the write; a no keeps the change staged', async () => {
    const t = setup({
      answers: [Object.assign(new Error('review'), { data: { reason: 'write-review-required' } })],
      confirmed: false
    });
    editValue(t, 0, 'one');
    await flush();
    expect(t.confirm).toHaveBeenCalledTimes(1);
    expect(t.plans).toHaveLength(1);
    expect(t.edit.count.peek()).toBe(1);
    expect(t.edit.stale.peek()).toBeNull();
  });

  it('while the draft holds changes, a new edit stages into it', async () => {
    const t = setup({ stages: true });
    editValue(t, 0, 'one');
    t.stages.set(false);
    expect(t.cell.commit?.peek()).toBe('Stage');
    editValue(t, 1, 'two');
    await flush();
    expect(t.plans).toHaveLength(0);
    expect(t.edit.count.peek()).toBe(2);
  });
});

describe('the write and the read after it', () => {
  it('no edit starts while the read runs; Tab opens the next row when it lands', async () => {
    const t = setup();
    expect(t.cell.start(0, 'c1')).toBeNull();
    t.cell.setText('one');
    t.cell.saveAndNext();
    await flush();
    // The write committed and the key is read again: nothing opens on the old rows.
    expect(t.direct.locked.peek()).toBe(REDIS_WRITING_TEXT);
    expect(t.cell.editing.peek()).toBeNull();
    expect(t.cell.start(1, 'c1')).toBe(REDIS_WRITING_TEXT);
    // The new read has the rows in another order: field b is the first row now.
    await t.land(
      tableOf([
        ['b', '2'],
        ['a', 'one']
      ])
    );
    expect(t.direct.locked.peek()).toBeNull();
    expect(t.cell.editing.peek()).toMatchObject({ rowIndex: 0, text: '2' });
  });
});

describe('a direct delete', () => {
  it('asks first, then writes the delete', async () => {
    const t = setup();
    t.form.open('delete', 0);
    await flush();
    expect(t.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Delete field?', confirmLabel: 'Delete' })
    );
    expect(t.plans[0]?.plan).toMatchObject({ fields: [{ field: b('a'), after: null }] });
  });

  it('a Cancel stages nothing', async () => {
    const t = setup({ confirmed: false });
    t.form.open('delete', 0);
    await flush();
    expect(t.edit.count.peek()).toBe(0);
    expect(t.plans).toHaveLength(0);
  });

  it('a read while the question is open deletes nothing and says why', async () => {
    let answer: (ok: boolean) => void = () => {};
    const t = setup();
    t.confirm.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        })
    );
    t.form.open('delete', 0);
    await t.land(tableOf([['z', '9']]));
    answer(true);
    await flush();
    expect(t.plans).toHaveLength(0);
    expect(t.form.refused.peek()).toBe(READ_AGAIN_DELETE_TEXT);
  });

  it('says when the delete removes the last field, so Redis deletes the key', () => {
    const change: RedisStagedChange = { kind: 'hash-delete', field: b('a'), before: b('1') };
    expect(removeConfirm(change, KEY, 'hash', 1)?.message).toContain(
      'It is the last field, so Redis deletes the key.'
    );
    expect(removeConfirm(change, KEY, 'hash', 2)?.message).not.toContain('last field');
    const member: RedisStagedChange = { kind: 'set-remove', member: b('m') };
    expect(removeConfirm(member, KEY, 'set', 1)).toMatchObject({
      title: 'Remove member?',
      confirmLabel: 'Remove'
    });
    expect(removeConfirm({ kind: 'set-add', member: b('m') }, KEY, 'set', 1)).toBeNull();
  });

  it('with the setting on, a delete stages and asks nothing', async () => {
    const t = setup({ stages: true });
    t.form.open('delete', 0);
    await flush();
    expect(t.confirm).not.toHaveBeenCalled();
    expect(t.edit.count.peek()).toBe(1);
  });
});

describe('Undo of a direct change', () => {
  it('writes the old value back, compared with the value the write set', async () => {
    const t = setup();
    editValue(t, 0, 'one');
    await flush();
    // The read after the write is on: the line waits for it.
    expect(t.direct.undoable.peek()).toBe(false);
    await t.land(
      tableOf([
        ['a', 'one'],
        ['b', '2']
      ])
    );
    expect(t.direct.undoable.peek()).toBe(true);
    t.direct.undo();
    await flush();
    expect(t.plans[1]?.plan).toMatchObject({
      fields: [{ field: b('a'), before: b('one'), after: b('1') }]
    });
    // The Undo's own line offers no second Undo.
    expect(t.direct.undoable.peek()).toBe(false);
  });

  it('has no Undo for an add or a delete, and goes with the line', async () => {
    expect(undoChangeOf({ kind: 'hash-set', field: b('n'), before: null, after: b('1') })).toBe(
      null
    );
    expect(undoChangeOf({ kind: 'hash-delete', field: b('n'), before: b('1') })).toBeNull();
    expect(undoChangeOf({ kind: 'value-set', before: b('x'), after: b('y') })).toEqual({
      kind: 'value-set',
      before: b('y'),
      after: b('x')
    });
    const t = setup();
    editValue(t, 0, 'one');
    await flush();
    await t.land(FIRST);
    t.edit.dismissOutcome();
    expect(t.direct.undoable.peek()).toBe(false);
  });
});
