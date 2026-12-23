import {
  addedPartsOf,
  changeText,
  createRedisInspectorEdit,
  KEEP_UNKNOWN_TEXT,
  KEPT_NONE_TEXT,
  KEPT_TEXT,
  keptText,
  LOST_REPLY_TEXT,
  lastPartText,
  nowText,
  planOf,
  type RedisDraft,
  UNCHECKED_TEXT,
  UNKNOWN_OUTCOME_TEXT
} from '@renderer/features/redis/inspector/redisInspector.edit';
import {
  BINARY_EDIT_TEXT,
  base64OfText,
  CUT_EDIT_TEXT,
  cellText,
  editTypeOf,
  keyEditRefusal,
  READ_ONLY_EDIT_TEXT,
  textOfBase64,
  UNKNOWN_WRITE_EDIT_TEXT
} from '@renderer/features/redis/inspector/redisInspector.editRules';
import type { RedisStagedChange } from '@renderer/features/redis/inspector/redisStagedChange';
import type { RedisApplyAnswer, RedisPartsCheck } from '@shared/providers/redis/redisApply';
import type { RedisChangePlan } from '@shared/providers/redis/redisChangePlans';
import type { RedisWriteReview } from '@shared/providers/redis/redisWriteReview';
import { describe, expect, it, vi } from 'vitest';

/**
 * The key inspector's draft: staging, the plan it builds, Apply with and without the review, what
 * each answer does to the draft, stale drafts, Copy draft and Discard, and the edit rules.
 */

const b = base64OfText;
const KEY = b('user:1');

function setup(answers: Array<RedisApplyAnswer | Error> = [], confirmed = true) {
  const plans: { plan: RedisChangePlan; token?: string }[] = [];
  /** The inspector's read count: a refresh starts a read at once, as the inspector's does. */
  let reads = 0;
  const deps = {
    current: vi.fn(() => ({ key: KEY, expect: 'hash', type: 'hash' as const })),
    applyPlan: vi.fn(async (plan: RedisChangePlan, token?: string) => {
      plans.push({ plan, ...(token === undefined ? {} : { token }) });
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return next ?? { state: 'committed', message: 'ok' };
    }),
    prepareApply: vi.fn(
      async (): Promise<RedisWriteReview> => ({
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
        checked: 'values' as const,
        connectionName: 'Cache',
        database: '0'
      })
    ),
    confirm: vi.fn(async () => confirmed),
    copy: vi.fn(),
    refresh: vi.fn(() => {
      reads += 1;
    }),
    reads: () => reads,
    onStage: vi.fn(),
    toastError: vi.fn(),
    openCheck: vi.fn()
  };
  return { edit: createRedisInspectorEdit({} as never, deps as never), deps, plans };
}

const setField = (field: string, before: string | null, after: string) =>
  ({
    kind: 'hash-set',
    field: b(field),
    before: before === null ? null : b(before),
    after: b(after)
  }) as const;

describe('the last part', () => {
  const draft = (type: RedisDraft['type'], changes: RedisDraft['changes'][]): RedisDraft => ({
    key: KEY,
    expect: type,
    type,
    changes: new Map(changes.flatMap((one) => [...one]))
  });
  const del = (field: string) =>
    new Map([[`f:${field}`, { kind: 'hash-delete', field: b(field), before: b('v') } as const]]);

  it('a draft that removes every field or member says Redis deletes the key', () => {
    expect(lastPartText(draft('hash', [del('a'), del('b')]), 2)).toBe(
      'Apply removes the last field, so Redis deletes the key.'
    );
    const remove = new Map([['m:x', { kind: 'set-remove', member: b('x') } as const]]);
    expect(lastPartText(draft('set', [remove]), 1)).toBe(
      'Apply removes the last member, so Redis deletes the key.'
    );
    const zrem = new Map([['m:x', { kind: 'zset-remove', member: b('x'), before: '1' } as const]]);
    expect(lastPartText(draft('zset', [zrem]), 1)).toContain('last member');
  });

  it('a part left, a part added, or a type with no remove says nothing', () => {
    expect(lastPartText(draft('hash', [del('a')]), 2)).toBeNull();
    const add = new Map([['f:c', setField('c', null, '1')]]);
    expect(lastPartText(draft('hash', [del('a'), add]), 1)).toBeNull();
    // An edit of the last field keeps it.
    expect(
      lastPartText(draft('hash', [new Map([['f:a', setField('a', '1', '2')]])]), 1)
    ).toBeNull();
    const entry = new Map([['d:1-0', { kind: 'stream-delete', id: '1-0' } as const]]);
    expect(lastPartText(draft('stream', [entry]), 1)).toBeNull();
  });

  it("the draft's line follows the size of the key on view", () => {
    let size: number | null = 1;
    const { edit, deps } = setup();
    Object.assign(deps, { size: () => size });
    const own = createRedisInspectorEdit({} as never, deps as never);
    own.stage({ kind: 'hash-delete', field: b('a'), before: b('1') });
    expect(own.lastPart.value).toBe('Apply removes the last field, so Redis deletes the key.');
    size = null;
    expect(createRedisInspectorEdit({} as never, deps as never).lastPart.value).toBeNull();
    expect(edit.lastPart.value).toBeNull();
  });
});

describe('staging', () => {
  it('stages a change a part, replaces it, and unstages a value equal to the baseline', () => {
    const { edit } = setup();
    expect(edit.stage(setField('name', 'Ada', 'Bob'))).toBeNull();
    expect(edit.stage(setField('name', 'Ada', 'Cy'))).toBeNull();
    expect(edit.stage({ kind: 'hash-delete', field: b('age'), before: b('3') })).toBeNull();
    expect(edit.count.value).toBe(2);
    expect(edit.lines.value.map((line) => line.text)).toEqual([
      'Set field "name" to "Cy"',
      'Delete field "age"'
    ]);
    edit.stage(setField('name', 'Ada', 'Ada'));
    expect(edit.count.value).toBe(1);
    edit.unstage(edit.lines.value[0]?.id ?? '');
    expect(edit.draft.value).toBeNull();
  });

  it('builds the plan of each type from its staged changes', () => {
    const draft = (type: RedisDraft['type'], changes: RedisDraft['changes']): RedisDraft => ({
      key: KEY,
      expect: type,
      type,
      changes
    });
    expect(planOf(draft('hash', new Map([['a', setField('a', null, '1')]])))).toEqual({
      key: KEY,
      expect: 'hash',
      type: 'hash',
      fields: [{ field: b('a'), before: null, after: b('1') }]
    });
    expect(
      planOf(
        draft(
          'zset',
          new Map([
            ['m', { kind: 'zset-set', member: b('m'), before: '1', after: '0.10' }],
            ['n', { kind: 'zset-remove', member: b('n'), before: '2' }]
          ])
        )
      )
    ).toMatchObject({
      members: [
        { member: b('m'), before: '1', after: '0.10' },
        { member: b('n'), before: '2', after: null }
      ]
    });
    expect(
      planOf(draft('stream', new Map([['d', { kind: 'stream-delete', id: '1-0' }]])))
    ).toMatchObject({ add: [], del: [{ id: '1-0', before: [] }] });
    expect(
      planOf(
        draft(
          'list',
          new Map([
            ['i', { kind: 'list-set', index: '2', length: '5', before: b('x'), after: b('y') }]
          ])
        )
      )
    ).toMatchObject({ length: '5', items: [{ index: '2' }] });
    expect(
      planOf(
        draft('json', new Map([['v', { kind: 'value-set', before: b('{}'), after: b('{"a":1}') }]]))
      )
    ).toMatchObject({ type: 'json', before: b('{}'), after: b('{"a":1}') });
  });

  it('a stale draft and a key that is not ready stage nothing', () => {
    const { edit, deps } = setup();
    edit.stage(setField('a', null, '1'));
    edit.noteAnswer('changed', KEY);
    expect(edit.stale.value).toBe('changed');
    expect(edit.stage(setField('b', null, '1'))).toBe('Copy or discard the changes first.');
    deps.current.mockReturnValueOnce(null as never);
    edit.discard();
    expect(edit.stage(setField('b', null, '1'))).toBe('Wait until the key is read.');
  });
});

describe('Apply and its answers', () => {
  it('a commit drops the draft, says how many changes were written, and reads the key again', async () => {
    const { edit, deps, plans } = setup([
      { state: 'committed', message: 'The changes were written.' }
    ]);
    edit.stage(setField('a', null, '1'));
    edit.stage(setField('b', null, '2'));
    await edit.apply();
    expect(plans[0]?.plan.type).toBe('hash');
    expect(edit.draft.value).toBeNull();
    // The line takes the read count after its own read, so that read does not end it (rd27 A2).
    // The added fields go with it, so the band can say when the read does not show them.
    expect(edit.outcome.value).toEqual({
      tone: 'success',
      text: '2 changes applied.',
      seq: expect.any(Number),
      afterRead: 1,
      added: { column: 'field', nouns: ['field', 'fields'], names: ['a', 'b'] },
      // The Load more count then: a Load more does not end this line.
      moreAt: 0
    });
    expect(deps.refresh).toHaveBeenCalledTimes(1);
  });

  it('the added parts of each type; an edit or a remove adds none', () => {
    const draft = (type: RedisDraft['type'], changes: RedisDraft['changes']): RedisDraft => ({
      key: KEY,
      expect: type,
      type,
      changes
    });
    expect(addedPartsOf(draft('hash', new Map([['a', setField('a', '1', '2')]])))).toBeNull();
    expect(
      addedPartsOf(
        draft(
          'zset',
          new Map([
            ['m', { kind: 'zset-set', member: b('m'), before: null, after: '1' }],
            ['n', { kind: 'zset-set', member: b('n'), before: '1', after: '2' }]
          ])
        )
      )
    ).toEqual({ column: 'member', nouns: ['member', 'members'], names: ['m'] });
    expect(
      addedPartsOf(draft('set', new Map([['m', { kind: 'set-add', member: b('x') }]])))?.names
    ).toEqual(['x']);
    // A stream entry whose ID the server picks has no name to look for.
    expect(
      addedPartsOf(
        draft(
          'stream',
          new Map([
            ['a', { kind: 'stream-add', id: '*', fields: [] }],
            ['b', { kind: 'stream-add', id: '5-0', fields: [] }]
          ])
        )
      )
    ).toEqual({ column: 'id', nouns: ['entry', 'entries'], names: [null, '5-0'] });
  });

  it('a conflict keeps the draft as stale, says so and reads the key again', async () => {
    const { edit, deps } = setup([
      {
        state: 'conflict',
        message: 'Another client changed the value you edited. Nothing was written.'
      }
    ]);
    edit.stage(setField('a', '0', '1'));
    await edit.apply();
    expect(edit.count.value).toBe(1);
    expect(edit.stale.value).toBe('conflict');
    expect(edit.outcome.value?.text).toBe(
      'Another client changed the value you edited. Nothing was written.'
    );
    expect(deps.refresh).toHaveBeenCalledTimes(1);
    // A stale draft does not apply again.
    await edit.apply();
    expect(deps.applyPlan).toHaveBeenCalledTimes(1);
    // Dismiss clears the line and keeps the draft as it is.
    edit.dismissOutcome();
    expect(edit.outcome.value).toBeNull();
    expect([edit.count.value, edit.stale.value]).toEqual([1, 'conflict']);
  });

  it('a partial commit drops the draft; changed, gone, unknown and an error keep it', async () => {
    for (const [answer, kept, stale] of [
      [{ state: 'partial', message: 'The block ran, and 1 of 2 commands failed.' }, false, null],
      [{ state: 'changed', message: 'This key is now of type string.' }, true, 'changed'],
      [{ state: 'gone', message: 'This key no longer exists.' }, true, 'gone'],
      [{ state: 'unknown', message: 'It may have run.' }, true, 'unknown'],
      [{ state: 'error', message: 'WRONGTYPE' }, true, null],
      [{ state: 'refused', message: 'This connection is read-only.' }, true, null]
    ] as const) {
      const { edit } = setup([answer]);
      edit.stage(setField('a', '0', '1'));
      await edit.apply();
      expect([answer.state, edit.draft.value !== null, edit.stale.value]).toEqual([
        answer.state,
        kept,
        stale
      ]);
      expect(edit.outcome.value?.tone).toBe('error');
    }
    const { edit, deps } = setup([{ state: 'unknown', message: 'It may have run.' }]);
    edit.stage(setField('a', '0', '1'));
    await edit.apply();
    // The renderer's words, not the sidecar's (rd27 A2).
    expect(edit.outcome.value?.text).toBe(UNKNOWN_OUTCOME_TEXT);
    // An unknown outcome is stale: a second Apply could write the changes twice.
    await edit.apply();
    expect(deps.applyPlan).toHaveBeenCalledTimes(1);
  });

  it('a protected profile asks the confirm, then applies once with the token; Cancel keeps the draft', async () => {
    const required = Object.assign(new Error('needs your confirmation'), {
      data: { reason: 'write-review-required' }
    });
    const { edit, deps, plans } = setup([required, { state: 'committed', message: 'ok' }]);
    edit.stage(setField('a', null, '1'));
    await edit.apply();
    expect(deps.confirm).toHaveBeenCalledTimes(1);
    expect(plans.map((one) => one.token)).toEqual([undefined, 'tok']);
    const declined = setup([required], false);
    declined.edit.stage(setField('a', null, '1'));
    await declined.edit.apply();
    expect(declined.plans).toHaveLength(1);
    expect(declined.edit.count.value).toBe(1);
    expect(declined.edit.busy.value).toBe(false);
  });

  it('a failed call toasts and keeps the draft', async () => {
    const { edit, deps } = setup([new Error('network down')]);
    edit.stage(setField('a', null, '1'));
    await edit.apply();
    expect(deps.toastError).toHaveBeenCalledWith('Failed to apply changes', 'network down');
    expect(edit.count.value).toBe(1);
  });
});

describe('a stale draft, Copy draft and Discard', () => {
  it('a read that finds the key changed or gone, and a Refresh with changes, make it stale', () => {
    const { edit } = setup();
    edit.stage(setField('a', null, '1'));
    edit.noteAnswer('ok', KEY);
    expect(edit.stale.value).toBeNull();
    edit.noteAnswer('gone', b('another'));
    expect(edit.stale.value).toBeNull();
    edit.noteAnswer('gone', KEY);
    expect(edit.stale.value).toBe('gone');
    const refreshed = setup();
    refreshed.edit.noteRefresh();
    expect(refreshed.edit.stale.value).toBeNull();
    refreshed.edit.stage(setField('a', null, '1'));
    refreshed.edit.noteRefresh();
    expect(refreshed.edit.stale.value).toBe('refreshed');
    // A profile edit has no read of its own: a read that matches does not take the state away.
    refreshed.edit.noteRead(true);
    expect(refreshed.edit.stale.value).toBe('refreshed');
  });

  it("a Refresh's read that shows the parts as staged keeps the draft usable", () => {
    const { edit } = setup();
    edit.stage(setField('a', '0', '1'));
    edit.noteRefresh({ recheck: true });
    expect(edit.stale.value).toBe('refreshed');
    edit.noteRead(true);
    expect(edit.stale.value).toBeNull();
    // A read that differs keeps it stale, and only the read after the Refresh decides.
    edit.noteRefresh({ recheck: true });
    edit.noteRead(false);
    expect(edit.stale.value).toBe('refreshed');
    edit.noteRead(true);
    expect(edit.stale.value).toBe('refreshed');
  });

  it('a Refresh whose read failed, then a Refresh that matches, makes the draft usable', () => {
    const { edit } = setup();
    edit.stage(setField('a', '0', '1'));
    edit.noteRefresh({ recheck: true });
    // The read failed, so it shows no part as staged.
    edit.noteRead(false);
    expect(edit.stale.value).toBe('refreshed');
    edit.noteRefresh({ recheck: true });
    edit.noteRead(true);
    expect(edit.stale.value).toBeNull();
    // A profile edit after a Refresh keeps it stale, and a later Refresh does not clear it.
    edit.noteRefresh({ recheck: true });
    edit.noteRefresh();
    edit.noteRefresh({ recheck: true });
    edit.noteRead(true);
    expect(edit.stale.value).toBe('refreshed');
  });

  it('a Refresh keeps a conflict and an unknown outcome as they are', async () => {
    for (const state of ['conflict', 'unknown'] as const) {
      const { edit } = setup([{ state, message: 'm' }]);
      edit.stage(setField('a', '0', '1'));
      await edit.apply();
      edit.noteRefresh({ recheck: true });
      edit.noteRead(true);
      expect(edit.stale.value).toBe(state);
    }
  });

  it('Copy draft writes the exact block; Discard and refresh drops it and reads again', () => {
    const { edit, deps } = setup();
    edit.stage(setField('a', null, '1'));
    edit.copyDraft();
    expect(deps.copy).toHaveBeenCalledWith('MULTI\nHSET user:1 a 1\nEXEC');
    edit.discardAndRefresh();
    expect(edit.draft.value).toBeNull();
    expect(deps.refresh).toHaveBeenCalledTimes(1);
  });
});

describe('the edit rules', () => {
  it('a key takes changes when the profile allows writes and its read is done', () => {
    const ok = { base64: KEY, phase: 'done', goTo: false, answer: 'ok', type: 'hash' } as never;
    expect(keyEditRefusal(ok, 'allowed')).toBeNull();
    expect(keyEditRefusal(ok, 'read-only')).toBe(READ_ONLY_EDIT_TEXT);
    expect(keyEditRefusal(ok, 'unknown')).toBe(UNKNOWN_WRITE_EDIT_TEXT);
    expect(keyEditRefusal({ ...(ok as object), phase: 'reading' } as never, 'allowed')).toBe(
      'Wait until the key is read.'
    );
    // A key still reading carries no access mode yet: it waits, and says nothing of the mode.
    expect(keyEditRefusal({ ...(ok as object), phase: 'reading' } as never, 'unknown')).toBe(
      'Wait until the key is read.'
    );
    expect(keyEditRefusal({ ...(ok as object), type: 'vectorset' } as never, 'allowed')).toBe(
      'This type has no edits. Use the console.'
    );
    expect([editTypeOf('ReJSON-RL'), editTypeOf('zset'), editTypeOf('vectorset')]).toEqual([
      'json',
      'zset',
      null
    ]);
  });

  it('a plain text cell is editable; a binary or a cut cell is read only, with its words', () => {
    expect(cellText('Ada')).toEqual({ text: 'Ada' });
    expect(cellText({ kind: 'bytes', hex: 'ff', originalBytes: 1 })).toEqual({
      refusal: BINARY_EDIT_TEXT
    });
    expect(cellText({ kind: 'truncated', prefix: 'A', originalBytes: 9 })).toEqual({
      refusal: CUT_EDIT_TEXT
    });
    expect(textOfBase64(b('café'))).toBe('café');
    expect(textOfBase64(btoa('\xff'))).toBe('<1 byte>');
    expect(changeText({ kind: 'zset-set', member: b('m'), before: null, after: 'inf' })).toBe(
      'Add member "m" with score inf'
    );
  });
});

describe('the draft of another key and a leading BOM', () => {
  it('a change of another key waits until the draft is applied or discarded', () => {
    const { edit, deps } = setup();
    expect(edit.stage(setField('a', null, '1'))).toBeNull();
    deps.current.mockReturnValue({ key: b('user:2'), expect: 'hash', type: 'hash' });
    expect(edit.stage(setField('b', null, '2'))).toBe(
      'Apply or discard the changes of the other key first.'
    );
    expect(edit.draft.value?.key).toBe(KEY);
    expect(edit.count.value).toBe(1);
  });

  it('a leading BOM stays in the text of a value', () => {
    expect(textOfBase64(btoa('\xEF\xBB\xBFa'))).toBe('\uFEFFa');
  });
});

describe('one write at a time on the tab', () => {
  it('Apply sends nothing while a key action runs', async () => {
    const { edit, deps } = setup();
    let blocked = true;
    const blockedEdit = createRedisInspectorEdit(
      {} as never,
      { ...deps, blocked: () => blocked } as never
    );
    blockedEdit.stage(setField('a', null, '1'));
    await blockedEdit.apply();
    expect(deps.applyPlan).not.toHaveBeenCalled();
    blocked = false;
    await blockedEdit.apply();
    expect(deps.applyPlan).toHaveBeenCalledTimes(1);
    expect(edit.count.value).toBe(0);
  });
});

const lostReply = () =>
  Object.assign(new Error('Failed to fetch'), {
    name: 'TRPCClientError',
    cause: new TypeError('Failed to fetch')
  });

describe('an Apply whose answer is lost', () => {
  it('is unknown: the draft is stale, the key is read again, and Check keys opens its reads', async () => {
    const { edit, deps } = setup([lostReply()]);
    // A profile that needs no review: the route answers so, and the call may have written.
    deps.prepareApply.mockRejectedValueOnce(new Error('This change needs no review.'));
    edit.stage(setField('a', '0', '1'));
    await edit.apply();
    expect(edit.stale.value).toBe('unknown');
    expect(edit.outcome.value?.text).toBe(`Outcome unknown. ${LOST_REPLY_TEXT}`);
    expect(deps.refresh).toHaveBeenCalledTimes(1);
    expect(deps.toastError).not.toHaveBeenCalled();
    edit.checkKeys();
    expect(deps.openCheck).toHaveBeenCalledWith([{ key: KEY, family: 'hash' }]);
    await edit.apply();
    expect(deps.applyPlan).toHaveBeenCalledTimes(1);
  });

  it('a lost reply of a first call the route refused wrote nothing: the confirm follows', async () => {
    const { edit, deps } = setup([lostReply(), { state: 'committed', message: 'done' }]);
    const review = await deps.prepareApply();
    deps.prepareApply.mockResolvedValueOnce({ ...review, firstCallRefused: true });
    edit.stage(setField('a', '0', '1'));
    await edit.apply();
    // The review names the first call's own operation.
    const first = (deps.applyPlan.mock.calls[0] as unknown[] | undefined)?.[2];
    expect(typeof first).toBe('string');
    expect((deps.prepareApply.mock.calls.at(-1) as unknown[] | undefined)?.[1]).toBe(first);
    expect(deps.confirm).toHaveBeenCalledTimes(1);
    expect(deps.applyPlan).toHaveBeenCalledTimes(2);
    expect(deps.applyPlan.mock.calls[1]?.[1]).toBe('tok');
    expect(edit.stale.value).toBeNull();
    expect(edit.outcome.value?.text).toBe('1 change applied.');
  });

  it('a profile turned protected after a first call that ran stays unknown, a stream add too', async () => {
    // The review is of a protected profile now, but the route did not refuse the first call.
    const { edit, deps } = setup([lostReply()]);
    deps.current.mockReturnValue({ key: KEY, expect: 'stream', type: 'stream' as never });
    const review = await deps.prepareApply();
    deps.prepareApply.mockResolvedValueOnce({ ...review, firstCallRefused: false });
    edit.stage({ kind: 'stream-add', id: '*', fields: [[b('f'), b('v')]] });
    await edit.apply();
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.applyPlan).toHaveBeenCalledTimes(1);
    expect(edit.stale.value).toBe('unknown');
  });

  it('a lost reply of the call with the token stays unknown', async () => {
    const needs = Object.assign(new Error('review'), { data: { reason: 'write-review-required' } });
    const { edit, deps } = setup([needs, lostReply()]);
    edit.stage(setField('a', '0', '1'));
    await edit.apply();
    expect(deps.applyPlan).toHaveBeenCalledTimes(2);
    expect(edit.stale.value).toBe('unknown');
  });
});

describe('an unknown draft when its read finds the key gone', () => {
  it('an unknown draft stays unknown when its read finds the key gone', async () => {
    const { edit } = setup([{ state: 'unknown', message: 'It may have run.' }]);
    edit.stage(setField('a', '0', '1'));
    await edit.apply();
    edit.noteAnswer('gone', KEY);
    expect(edit.stale.value).toBe('unknown');
  });
});

describe("the outcome line belongs to its key (the user's report)", () => {
  it('another key on view drops the line; the same key read again keeps it', async () => {
    const { edit } = setup([{ state: 'committed', message: 'ok' }]);
    edit.noteKey(KEY);
    edit.stage(setField('a', null, '1'));
    await edit.apply();
    expect(edit.outcome.value?.text).toBe('1 change applied.');
    // The commit reads the key again: the line stays.
    edit.noteKey(KEY);
    expect(edit.outcome.value).not.toBeNull();
    edit.noteKey(b('user:2'));
    expect(edit.outcome.value).toBeNull();
    // A cleared inspector drops it too.
    const other = setup([{ state: 'committed', message: 'ok' }]);
    other.edit.noteKey(KEY);
    other.edit.stage(setField('a', null, '1'));
    await other.edit.apply();
    other.edit.noteKey(null);
    expect(other.edit.outcome.value).toBeNull();
  });
});

describe('the outcome in the band', () => {
  it('a stage drops the line and tells the key actions; each line has a newer seq', async () => {
    const { edit, deps } = setup([
      { state: 'committed', message: 'ok' },
      { state: 'error', message: 'WRONGTYPE' }
    ]);
    edit.stage(setField('a', null, '1'));
    expect(deps.onStage).toHaveBeenCalledTimes(1);
    await edit.apply();
    const first = edit.outcome.value?.seq ?? 0;
    edit.stage(setField('b', null, '2'));
    expect(edit.outcome.value).toBeNull();
    expect(deps.onStage).toHaveBeenCalledTimes(2);
    await edit.apply();
    expect(edit.outcome.value?.seq).toBeGreaterThan(first);
  });

  it('the unknown words are the same for a lost reply and a sidecar answer', () => {
    expect(UNKNOWN_OUTCOME_TEXT).toBe(
      'Outcome unknown. The server did not reply, so the changes may have been written.'
    );
    expect(UNKNOWN_OUTCOME_TEXT).toBe(`Outcome unknown. ${LOST_REPLY_TEXT}`);
  });
});

describe('Check them', () => {
  /** A draft a Refresh made stale, with a part the read did not show. */
  async function unchecked(check: () => Promise<RedisPartsCheck>) {
    const t = setup();
    const edit = createRedisInspectorEdit(
      {} as never,
      { ...t.deps, checkParts: vi.fn(check) } as never
    );
    edit.stage(setField('a', '0', '1'));
    edit.noteRefresh({ recheck: true });
    edit.noteRead(false, true);
    return edit;
  }

  it('a read that did not show a part keeps the draft stale and offers Check them; a match makes it usable', async () => {
    const edit = await unchecked(async () => ({ state: 'same' }));
    expect([edit.stale.value, edit.unchecked.value]).toEqual(['refreshed', true]);
    expect(UNCHECKED_TEXT).toBe(
      'The read did not show every edited value. Check them reads those on the server.'
    );
    await edit.checkParts();
    expect([edit.stale.value, edit.unchecked.value]).toEqual([null, false]);
    expect(edit.count.value).toBe(1);
  });

  it('a part another client changed is a conflict; a failed check says why and runs again', async () => {
    const changed = await unchecked(async () => ({
      state: 'conflict',
      message: 'Another client changed the value you edited.'
    }));
    await changed.checkParts();
    expect(changed.stale.value).toBe('conflict');
    expect(changed.outcome.value?.text).toBe('Another client changed the value you edited.');
    let fail = true;
    const failing = await unchecked(async () => {
      if (fail) throw new Error('timeout');
      return { state: 'same' };
    });
    await failing.checkParts();
    expect(failing.checkFailed.value).toBe('The check failed: timeout');
    expect([failing.stale.value, failing.unchecked.value]).toEqual(['refreshed', true]);
    fail = false;
    await failing.checkParts();
    expect([failing.stale.value, failing.checkFailed.value]).toEqual([null, null]);
  });

  it('a Check them answer that a newer read overtook is dropped', async () => {
    let answer: (value: RedisPartsCheck) => void = () => {};
    const t = setup();
    const edit = createRedisInspectorEdit(
      {} as never,
      {
        ...t.deps,
        checkParts: vi.fn(
          () =>
            new Promise<RedisPartsCheck>((resolve) => {
              answer = resolve;
            })
        )
      } as never
    );
    edit.stage(setField('a', '0', '1'));
    edit.noteRefresh({ recheck: true });
    edit.noteRead(false, true);
    const checked = edit.checkParts();
    // The user's Refresh reads the key again, and that read shows a part that differs.
    t.deps.refresh();
    edit.noteRefresh({ recheck: true });
    edit.noteRead(false, false);
    answer({ state: 'same' });
    await checked;
    expect(edit.stale.value).toBe('refreshed');
    expect(edit.checking.value).toBe(false);
  });

  it('an add whose part is in the key now keeps the draft usable and says so', async () => {
    const message = 'A field or member you add is already in the key. Edit it instead.';
    const edit = await unchecked(async () => ({ state: 'exists', message }));
    await edit.checkParts();
    expect([edit.stale.value, edit.unchecked.value]).toEqual([null, false]);
    expect(edit.outcome.value).toMatchObject({ tone: 'error', text: message });
    expect(edit.count.value).toBe(1);
  });

  it('a read that shows every part as it was, or a part that differs, offers no Check them', async () => {
    const t = setup();
    t.edit.stage(setField('a', '0', '1'));
    t.edit.noteRefresh({ recheck: true });
    t.edit.noteRead(false, false);
    expect([t.edit.stale.value, t.edit.unchecked.value]).toEqual(['refreshed', false]);
  });
});

describe('Keep my changes', () => {
  const conflict = {
    state: 'conflict',
    message: 'Another client changed the value you edited.'
  } as const;
  function conflicted(rebase: (draft: RedisDraft) => RedisDraft | string) {
    const t = setup([conflict]);
    const edit = createRedisInspectorEdit(
      {} as never,
      { ...t.deps, rebase: vi.fn(rebase) } as never
    );
    return { ...t, edit };
  }

  it("takes the new values as each part's before, keeps the draft and writes nothing", async () => {
    const t = conflicted((draft) => ({
      ...draft,
      changes: new Map([...draft.changes].map(([id, one]) => [id, { ...one, before: b('theirs') }]))
    }));
    t.edit.stage(setField('a', '0', 'mine'));
    await t.edit.apply();
    expect(t.edit.stale.value).toBe('conflict');
    expect(t.edit.keepMine()).toBeNull();
    expect(t.edit.stale.value).toBeNull();
    expect([...(t.edit.draft.value?.changes.values() ?? [])]).toEqual([
      setField('a', 'theirs', 'mine')
    ]);
    // The one part another client changed is named, so the user knows Apply writes over it.
    expect(t.edit.outcome.value?.text).toBe(keptText(1));
    expect(keptText(1)).toBe(
      'Your changes now apply to the new values. Apply writes over 1 value another client changed.'
    );
    expect(keptText(0)).toBe(KEPT_TEXT);
    expect(t.deps.applyPlan).toHaveBeenCalledTimes(1);
  });

  it('after a conflict each changed part says its value now; Keep my changes ends it', async () => {
    const t = setup([conflict]);
    const changed = new Map<string, string | null>([
      [`f:${b('a')}`, b('theirs')],
      [`f:${b('c')}`, null]
    ]);
    const edit = createRedisInspectorEdit(
      {} as never,
      {
        ...t.deps,
        changedParts: vi.fn(() => changed),
        keepReady: vi.fn(() => true),
        rebase: (draft: RedisDraft) => draft
      } as never
    );
    edit.stage(setField('a', '0', 'mine'));
    edit.stage(setField('c', '1', '2'));
    expect(edit.lines.value.map((one) => one.text)).toEqual([
      'Set field "a" to "mine"',
      'Set field "c" to "2"'
    ]);
    expect(edit.canKeep.value).toBe(false);
    await edit.apply();
    expect(edit.lines.value.map((one) => one.text)).toEqual([
      'Set field "a" to "mine" (now "theirs")',
      'Set field "c" to "2" (now deleted)'
    ]);
    expect(edit.canKeep.value).toBe(true);
    edit.keepMine();
    expect(edit.lines.value.map((one) => one.text)).toEqual([
      'Set field "a" to "mine"',
      'Set field "c" to "2"'
    ]);
  });

  it('nowText: a score, a member, a long value and an entry', () => {
    expect(nowText({ kind: 'zset-set', member: b('m'), before: '1', after: '2' }, b('3'))).toBe(
      ' (now score 3)'
    );
    expect(nowText({ kind: 'set-add', member: b('m') }, b('m'))).toBe(' (now in the key)');
    // A removal's part that is gone already reads so, not "deleted".
    expect(nowText({ kind: 'set-remove', member: b('m') }, null)).toBe(' (already gone)');
    expect(nowText(setField('a', '1', '2'), null)).toBe(' (now deleted)');
    // The cut keeps an emoji whole.
    const emoji = `${'x'.repeat(39)}\u{1F600}tail`;
    const utf8 = String.fromCharCode(...new TextEncoder().encode(emoji));
    expect(nowText(setField('a', '1', '2'), btoa(utf8))).toBe(
      ` (now "${'x'.repeat(39)}\u{1F600}…")`
    );
    expect(nowText({ kind: 'stream-delete', id: '1-0' }, b('1-0'))).toBe('');
    expect(nowText(setField('a', '1', '2'), b('x'.repeat(50)))).toBe(` (now "${'x'.repeat(40)}…")`);
  });

  it('Keep my changes can run only on a good read of the key', async () => {
    for (const ready of [false, true]) {
      const t = setup([conflict]);
      const edit = createRedisInspectorEdit(
        {} as never,
        { ...t.deps, keepReady: () => ready } as never
      );
      edit.stage(setField('a', '0', 'mine'));
      await edit.apply();
      expect(edit.canKeep.value).toBe(ready);
    }
  });

  it('a refusal is the outcome line; an unknown outcome is refused; nothing left drops the draft', async () => {
    const t = conflicted(
      () => '1 edited value is not on view. Load more to show it, then try again.'
    );
    t.edit.stage(setField('a', '0', 'mine'));
    await t.edit.apply();
    expect(t.edit.keepMine()).toBe(
      '1 edited value is not on view. Load more to show it, then try again.'
    );
    expect(t.edit.stale.value).toBe('conflict');
    expect(t.edit.outcome.value?.text).toBe(t.edit.keepMine());
    const lost = setup([{ state: 'unknown', message: 'It may have run.' }]);
    lost.edit.stage(setField('a', '0', 'mine'));
    await lost.edit.apply();
    expect(lost.edit.keepMine()).toBe(KEEP_UNKNOWN_TEXT);
    const none = conflicted((draft) => ({ ...draft, changes: new Map() }));
    none.edit.stage(setField('a', '0', 'mine'));
    await none.edit.apply();
    none.edit.keepMine();
    expect(none.edit.draft.value).toBeNull();
    expect(none.edit.outcome.value?.text).toBe(KEPT_NONE_TEXT);
  });
});

describe('the words of each staged change, and its value now after a conflict', () => {
  const t = (text: string) => btoa(text);
  it.each<[string, RedisStagedChange, string]>([
    [
      'a new field',
      { kind: 'hash-set', field: t('f'), before: null, after: t('1') },
      'Add field "f" with "1"'
    ],
    [
      'a changed field',
      { kind: 'hash-set', field: t('f'), before: t('0'), after: t('1') },
      'Set field "f" to "1"'
    ],
    ['a deleted field', { kind: 'hash-delete', field: t('f'), before: t('0') }, 'Delete field "f"'],
    [
      'a list item',
      { kind: 'list-set', index: '2', length: '5', before: t('a'), after: t('b') },
      'Set item 2 to "b"'
    ],
    ['a set member added', { kind: 'set-add', member: t('m') }, 'Add member "m"'],
    ['a set member removed', { kind: 'set-remove', member: t('m') }, 'Remove member "m"'],
    [
      'a changed score',
      { kind: 'zset-set', member: t('m'), before: '1', after: '2.5' },
      'Set the score of "m" to 2.5'
    ],
    [
      'a sorted set member removed',
      { kind: 'zset-remove', member: t('m'), before: '1' },
      'Remove member "m"'
    ],
    [
      'a stream entry of one field',
      { kind: 'stream-add', id: '*', fields: [[t('a'), t('1')]] },
      'Add entry * with 1 field'
    ],
    [
      'a stream entry of two fields',
      {
        kind: 'stream-add',
        id: '5-0',
        fields: [
          [t('a'), t('1')],
          [t('b'), t('2')]
        ]
      },
      'Add entry 5-0 with 2 fields'
    ],
    ['a deleted entry', { kind: 'stream-delete', id: '5-0' }, 'Delete entry 5-0'],
    ['a string value', { kind: 'value-set', before: t('a'), after: t('b') }, 'Set the value']
  ])('%s', (_name, change, words) => {
    expect(changeText(change)).toBe(words);
  });

  it.each<[string, RedisStagedChange, string | null, string]>([
    [
      'a removal of a part gone already',
      { kind: 'hash-delete', field: t('f'), before: t('0') },
      null,
      ' (already gone)'
    ],
    [
      'a set of a part deleted since',
      { kind: 'hash-set', field: t('f'), before: t('0'), after: t('1') },
      null,
      ' (now deleted)'
    ],
    [
      'a member removed but there',
      { kind: 'set-remove', member: t('m') },
      t('m'),
      ' (now in the key)'
    ],
    ['a stream entry', { kind: 'stream-delete', id: '1-0' }, t('x'), ''],
    [
      'a list item with a long value now',
      { kind: 'list-set', index: '0', length: '1', before: t('a'), after: t('b') },
      t('x'.repeat(50)),
      ` (now "${'x'.repeat(40)}…")`
    ]
  ])('%s', (_name, change, now, words) => {
    expect(nowText(change, now)).toBe(words);
  });
});
