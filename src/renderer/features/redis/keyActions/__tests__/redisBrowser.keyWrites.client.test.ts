import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import {
  LOST_REPLY_TEXT,
  UNKNOWN_OUTCOME_TEXT
} from '@renderer/features/redis/inspector/redisInspector.edit';
import {
  createRedisKeyWrites,
  KEY_BUSY_TEXT,
  KEY_TAKEN_TEXT,
  keyActionRefusal,
  READ_FAILED_TEXT,
  READ_STOPPED_TEXT,
  ttlSecondsOf,
  UNKNOWN_CREATE_TEXT
} from '@renderer/features/redis/keyActions/redisBrowser.keyWrites';
import type { RedisApplyAnswer } from '@shared/providers/redis/redisApply';
import type { RedisKeyPlan } from '@shared/providers/redis/redisKeyPlans';
import type { RedisReviewCode } from '@shared/providers/redis/redisWriteReview';
import { describe, expect, it, vi } from 'vitest';

/**
 * The key browser's key actions: each action's plan, the review and its confirm, the rename's
 * replace confirm, the draft's guard, the list and the inspector after, and one action at a time.
 */

const b = (text: string) => btoa(text);
const KEY = b('user:1');

const REVIEW = {
  token: 'tok',
  expiresAt: 0,
  text: 'UNLINK user:1',
  command: 'UNLINK',
  commands: 1,
  commandNames: ['UNLINK'],
  keyCount: 1,
  reasons: ['delete-key'] as RedisReviewCode[],
  reasonLabels: ['UNLINK, which deletes the whole key'],
  writeProtected: false,
  checked: 'key' as const,
  connectionName: 'Cache',
  database: '0'
};
const needsReview = Object.assign(new Error('needs your confirmation'), {
  data: { reason: 'write-review-required' }
});

function setup(
  answers: Array<RedisApplyAnswer | Error> = [],
  options: {
    confirmed?: boolean;
    ask?: boolean | 'discard';
    draftBusy?: boolean;
    /** False: a no at the draft's guard keeps another key on view. */
    opens?: boolean;
    /** The answers of prepareApply in turn; REVIEW after them. */
    reviews?: Array<(typeof REVIEW & { firstCallRefused?: boolean }) | Error>;
  } = {}
) {
  const plans: { plan: RedisKeyPlan; token?: string }[] = [];
  const discard = vi.fn();
  /** The inspector's read count: a refresh and an inspect start a read at once. */
  let reads = 0;
  const read = () => {
    reads += 1;
  };
  const deps = {
    current: vi.fn((): { key: string; expect: string } | null => ({ key: KEY, expect: 'hash' })),
    draftBusy: () => options.draftBusy === true,
    ask: vi.fn(async () =>
      options.ask === 'discard' ? discard : (options.ask ?? true)
    ) as unknown as (action: string) => Promise<boolean | (() => void)>,
    applyPlan: vi.fn(async (plan: RedisKeyPlan, token?: string) => {
      plans.push({ plan, ...(token === undefined ? {} : { token }) });
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return next ?? { state: 'committed', message: 'done' };
    }),
    prepareApply: vi.fn(async (_plan: RedisKeyPlan) => {
      const next = options.reviews?.shift();
      if (next instanceof Error) throw next;
      return next ?? REVIEW;
    }),
    confirm: vi.fn(
      async (_options: { message: string; confirmLabel?: string }) => options.confirmed !== false
    ),
    refresh: vi.fn(read),
    reads: () => reads,
    inspect: vi.fn(async (_key: string) => {
      read();
      return options.opens !== false;
    }),
    clear: vi.fn(),
    listAdd: vi.fn(),
    listRemove: vi.fn(),
    listMove: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
    openCheck: vi.fn()
  };
  const keys = createRedisKeyWrites({} as never, deps as never);
  return { keys, deps, plans, discard };
}

describe('the helpers', () => {
  it('a TTL is a whole number times its unit; another text is null', () => {
    expect(ttlSecondsOf('90', 'seconds')).toBe('90');
    expect(ttlSecondsOf('2', 'hours')).toBe('7200');
    expect(ttlSecondsOf(' 3 ', 'days')).toBe('259200');
    expect(ttlSecondsOf('1.5', 'minutes')).toBeNull();
    expect(ttlSecondsOf('', 'seconds')).toBeNull();
  });

  it('any read type takes key actions; read-only, an unknown access mode and no read do not', () => {
    const ok = { answer: 'ok', phase: 'done', type: 'vectorset' } as RedisInspectorState;
    expect(keyActionRefusal(ok, 'allowed')).toBeNull();
    expect(keyActionRefusal(ok, 'read-only')).toBe('This connection is read-only.');
    expect(keyActionRefusal(ok, 'unknown')).toBe(
      "This connection's access mode is not known. Reopen the tab to read it again."
    );
    expect(
      keyActionRefusal({ ...ok, phase: 'loading' } as unknown as RedisInspectorState, 'allowed')
    ).toBe('Wait until the key is read.');
    // A key too large to read takes them, so it can be deleted; a changed key waits for Refresh,
    // and a gone or refused key says why.
    const as = (answer: string) => ({ ...ok, answer }) as RedisInspectorState;
    expect(keyActionRefusal(as('too-large'), 'allowed')).toBeNull();
    expect(keyActionRefusal(as('changed'), 'allowed')).toBe(
      'Refresh first. This key changed type.'
    );
    expect(keyActionRefusal(as('gone'), 'allowed')).toBe('This key no longer exists.');
    expect(keyActionRefusal(as('denied'), 'allowed')).toBe('No permission to read this key.');
    // A failed read takes them when its type is known, and else says so.
    expect(keyActionRefusal(as('error'), 'allowed')).toBe(READ_FAILED_TEXT);
    const typed = { ...as('error'), fact: { key: KEY, state: 'ok', type: 'hash' } };
    expect(keyActionRefusal(typed as RedisInspectorState, 'allowed')).toBeNull();
    const thrown = { phase: 'done', base64: KEY, error: 'network down' } as RedisInspectorState;
    expect(keyActionRefusal(thrown, 'allowed')).toBe(READ_FAILED_TEXT);
    const stopped = { phase: 'done', base64: KEY, stopped: true } as RedisInspectorState;
    expect(keyActionRefusal(stopped, 'allowed')).toBe(READ_STOPPED_TEXT);
    // The tab's own words come first.
    expect(keyActionRefusal(as('changed'), 'read-only')).toBe('This connection is read-only.');
  });
});

describe('Set TTL and Persist', () => {
  it('EXPIRE of the key on view; the line names the key, and the inspector reads it again', async () => {
    const { keys, deps, plans } = setup([{ state: 'committed', message: 'The TTL was set.' }]);
    expect(await keys.setTtl('3600')).toBeNull();
    expect(plans[0]?.plan).toEqual({ key: KEY, expect: 'hash', type: 'expire', seconds: '3600' });
    // The line takes the read count after its own read, so that read does not end it (rd27 A2).
    expect(keys.outcome.value).toEqual({
      tone: 'success',
      text: 'The TTL was set.',
      key: KEY,
      seq: expect.any(Number),
      afterRead: 1
    });
    expect(deps.refresh).toHaveBeenCalledTimes(1);
    // A TTL changes no value: no guard asks.
    expect(deps.ask).not.toHaveBeenCalled();
  });

  it('a gone key closes the form and reads the key again; an error stays in the form', async () => {
    const gone = setup([
      { state: 'gone', message: 'This key no longer exists. Nothing was written.' }
    ]);
    expect(await gone.keys.setTtl('60')).toBeNull();
    expect(gone.keys.outcome.value?.tone).toBe('error');
    expect(gone.deps.refresh).toHaveBeenCalled();
    const error = setup([{ state: 'error', message: 'NOPERM' }]);
    expect(await error.keys.setTtl('60')).toBe('NOPERM');
  });

  it('Persist reads the key again; its 0 says so', async () => {
    const { keys, plans } = setup([
      { state: 'committed', message: 'The key had no TTL. The server answered 0.' }
    ]);
    expect(await keys.persist()).toBe(true);
    expect(plans[0]?.plan.type).toBe('persist');
    expect(keys.outcome.value?.text).toBe('The key had no TTL. The server answered 0.');
  });

  it('Persist keeps the form on a no at the confirm and on a failed write', async () => {
    const no = setup([needsReview], { confirmed: false });
    expect(await no.keys.persist()).toBe(false);
    const failed = setup([{ state: 'error', message: 'NOPERM' }]);
    expect(await failed.keys.persist()).toBe(false);
    // The band says why.
    expect(failed.keys.outcome.value).toMatchObject({ tone: 'error', text: 'NOPERM' });
    const thrown = setup([new Error('network down')]);
    expect(await thrown.keys.persist()).toBe(false);
    expect(thrown.deps.toastError).toHaveBeenCalledWith('Failed to remove the TTL', 'network down');
    const busy = setup([], { draftBusy: true });
    expect(await busy.keys.persist()).toBe(false);
    expect(busy.deps.toastError).toHaveBeenCalledWith(KEY_BUSY_TEXT);
    // A gone key closes it, as Set TTL's does.
    const gone = setup([{ state: 'gone', message: 'gone' }]);
    expect(await gone.keys.persist()).toBe(true);
  });
});

describe('Rename', () => {
  it('RENAMENX; the list moves the key, and the inspector opens the new name', async () => {
    const { keys, deps, plans } = setup([{ state: 'committed', message: 'The key was renamed.' }]);
    expect(await keys.rename(b('user:9'))).toBeNull();
    expect(plans[0]?.plan).toMatchObject({ type: 'rename', to: b('user:9'), replace: false });
    expect(deps.listMove).toHaveBeenCalledWith(KEY, b('user:9'), 'hash');
    expect(deps.inspect).toHaveBeenCalledWith(b('user:9'));
    // The review of RENAME is read first: it names no target, so RENAMENX runs.
    expect(deps.prepareApply.mock.calls[0]?.[0]).toMatchObject({ type: 'rename', replace: true });
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  const replacing = { ...REVIEW, reasons: ['rename-existing'] as RedisReviewCode[] };
  const replaces = (plans: { plan: RedisKeyPlan; token?: string }[]) =>
    plans.map((one) => [one.plan.type === 'rename' && one.plan.replace, one.token]);

  it('a name that exists gets one confirm that names it; a yes runs RENAME with its token', async () => {
    const { keys, deps, plans } = setup([{ state: 'committed', message: 'The key was renamed.' }], {
      reviews: [replacing]
    });
    expect(await keys.rename(b('user:2'))).toBeNull();
    expect(deps.confirm).toHaveBeenCalledTimes(1);
    expect(deps.confirm.mock.calls[0]?.[0].message).toBe(
      'A key named "user:2" exists. Rename replaces it, and its value is lost. Execute it anyway?'
    );
    // The button names the key it replaces (rd27 B1).
    expect(deps.confirm.mock.calls[0]?.[0].confirmLabel).toBe('Replace user:2');
    // No line of the check under the question, as Delete.
    expect('details' in (deps.confirm.mock.calls[0]?.[0] ?? {})).toBe(false);
    expect(replaces(plans)).toEqual([[true, 'tok']]);
  });

  it('a protected profile asks once for a free name, for RENAMENX', async () => {
    const { keys, deps, plans } = setup(
      [needsReview, { state: 'committed', message: 'The key was renamed.' }],
      { reviews: [{ ...REVIEW, writeProtected: true }] }
    );
    expect(await keys.rename(b('user:9'))).toBeNull();
    expect(deps.confirm).toHaveBeenCalledTimes(1);
    expect(deps.confirm.mock.calls[0]?.[0].message).not.toContain('exists');
    expect(replaces(plans)).toEqual([
      [false, undefined],
      [false, 'tok']
    ]);
  });

  it('a target made after the review is reviewed again; RENAME never runs with no confirm', async () => {
    const { keys, deps, plans } = setup(
      [
        { state: 'exists', message: 'A key with the new name exists. Nothing was written.' },
        { state: 'committed', message: 'The key was renamed.' }
      ],
      { reviews: [REVIEW, replacing] }
    );
    expect(await keys.rename(b('user:2'))).toBeNull();
    expect(deps.confirm).toHaveBeenCalledTimes(1);
    expect(replaces(plans)).toEqual([
      [false, undefined],
      [true, 'tok']
    ]);
    // A review that cannot be read runs RENAMENX, which never replaces a key.
    const broken = setup([], { reviews: [new Error('network down')] });
    expect(await broken.keys.rename(b('user:9'))).toBeNull();
    expect(replaces(broken.plans)).toEqual([[false, undefined]]);
    // A target still taken after the second review keeps the form with the route's words.
    const taken = { state: 'exists', message: 'A key with the new name exists.' } as const;
    const still = setup([taken, taken]);
    expect(await still.keys.rename(b('user:2'))).toBe('A key with the new name exists.');
    expect(replaces(still.plans)).toEqual([
      [false, undefined],
      [false, undefined]
    ]);
  });

  it('a no at the replace confirm sends nothing and keeps the form', async () => {
    const { keys, plans, deps } = setup([], { confirmed: false, reviews: [replacing] });
    expect(await keys.rename(b('user:2'))).toBe('');
    expect(plans).toHaveLength(0);
    expect(deps.listMove).not.toHaveBeenCalled();
  });

  it('with a draft: asks first, and discards only after the commit', async () => {
    const no = setup([], { ask: false });
    expect(await no.keys.rename(b('user:2'))).toBe('');
    expect(no.plans).toHaveLength(0);
    const failed = setup([{ state: 'error', message: 'ERR' }], { ask: 'discard' });
    expect(await failed.keys.rename(b('user:2'))).toBe('ERR');
    expect(failed.discard).not.toHaveBeenCalled();
    const done = setup([{ state: 'committed', message: 'The key was renamed.' }], {
      ask: 'discard'
    });
    await done.keys.rename(b('user:2'));
    expect(done.discard).toHaveBeenCalledTimes(1);
    expect(done.deps.ask).toHaveBeenCalledWith('Renaming the key');
  });
});

describe('Delete', () => {
  it('asks the review, then UNLINK; the key leaves the list and the inspector empties', async () => {
    const { keys, deps, plans } = setup([
      needsReview,
      { state: 'committed', message: 'The key was deleted.' }
    ]);
    await keys.remove();
    expect(deps.confirm).toHaveBeenCalledTimes(1);
    expect(plans.map((one) => one.token)).toEqual([undefined, 'tok']);
    expect(deps.listRemove).toHaveBeenCalledWith(KEY);
    expect(deps.clear).toHaveBeenCalledTimes(1);
    expect(deps.toastSuccess).toHaveBeenCalledWith('The key was deleted.');
  });

  it('a no sends nothing and keeps the draft; a key already gone leaves the list too', async () => {
    const no = setup([needsReview], { confirmed: false, ask: 'discard' });
    await no.keys.remove();
    expect(no.plans).toHaveLength(1);
    expect(no.discard).not.toHaveBeenCalled();
    expect(no.deps.clear).not.toHaveBeenCalled();
    const gone = setup([{ state: 'gone', message: 'gone' }]);
    await gone.keys.remove();
    expect(gone.deps.listRemove).toHaveBeenCalledWith(KEY);
    expect(gone.deps.toastSuccess).toHaveBeenCalledWith('The key was already gone.');
  });
});

describe('New key', () => {
  it('creates the key with its type word, adds it to the list and opens it', async () => {
    const { keys, deps, plans } = setup([{ state: 'committed', message: 'The key was created.' }]);
    const content = { kind: 'zset', member: b('m'), score: '1' } as const;
    expect(await keys.create(b('rank'), content, '60')).toBeNull();
    expect(plans[0]?.plan).toEqual({
      key: b('rank'),
      expect: 'zset',
      type: 'create',
      content,
      seconds: '60'
    });
    expect(deps.listAdd).toHaveBeenCalledWith(b('rank'), 'zset');
    expect(deps.inspect).toHaveBeenCalledWith(b('rank'));
  });

  it('a name that exists keeps the form with its words; the server words stay too', async () => {
    const taken = setup([{ state: 'exists', message: 'x' }]);
    expect(await taken.keys.create(b('k'), { kind: 'string', value: b('v') })).toBe(KEY_TAKEN_TEXT);
    expect(taken.deps.inspect).not.toHaveBeenCalled();
    const unknown = setup([
      { state: 'notSent', message: 'This server does not know this command.' }
    ]);
    expect(await unknown.keys.create(b('k'), { kind: 'json', value: b('{}') })).toBe(
      'This server does not know this command.'
    );
  });
});

describe('one action at a time', () => {
  it('no action while the draft applies, and a failure ends in a toast', async () => {
    const busy = setup([], { draftBusy: true });
    expect(await busy.keys.setTtl('60')).toBe(KEY_BUSY_TEXT);
    expect(busy.plans).toHaveLength(0);
    const broken = setup([new Error('network down')]);
    await broken.keys.persist();
    expect(broken.deps.toastError).toHaveBeenCalledWith('Failed to remove the TTL', 'network down');
    expect(broken.keys.busy.value).toBe(false);
  });
});

describe('a WATCH abort of New key and the words of Delete', () => {
  it("a WATCH abort of New key is a taken name; Delete's own words; the key goes along", async () => {
    const raced = setup([{ state: 'conflict', message: 'Another client changed this key.' }]);
    expect(await raced.keys.create(b('k'), { kind: 'string', value: b('v') })).toBe(KEY_TAKEN_TEXT);
    const del = setup([needsReview, { state: 'committed', message: 'The key was deleted.' }]);
    await del.keys.remove();
    const options = del.deps.confirm.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(options).toMatchObject({
      message: 'Delete user:1?',
      confirmLabel: 'Delete Key'
    });
    expect('details' in options).toBe(false);
    expect(del.deps.clear).toHaveBeenCalledWith(KEY);
    const ttl = setup([{ state: 'committed', message: 'The TTL was set.' }]);
    await ttl.keys.setTtl('60');
    expect(ttl.deps.refresh).toHaveBeenCalledWith(KEY);
  });
});

const lostReply = () =>
  Object.assign(new Error('Failed to fetch'), {
    name: 'TRPCClientError',
    cause: new TypeError('Failed to fetch')
  });

describe('an unknown outcome', () => {
  it('a Delete or a protected profile refuses the first call, so its lost reply runs the confirm', async () => {
    // A Delete always needs the review: the route refused the call with no token.
    const del = setup([lostReply(), { state: 'committed', message: 'Deleted.' }], {
      reviews: [{ ...REVIEW, firstCallRefused: true }]
    });
    await del.keys.remove();
    // The review names the first call's own operation.
    const first = (del.deps.applyPlan.mock.calls[0] as unknown[] | undefined)?.[2];
    expect(typeof first).toBe('string');
    expect((del.deps.prepareApply.mock.calls[0] as unknown[] | undefined)?.[1]).toBe(first);
    expect(del.deps.confirm).toHaveBeenCalledTimes(1);
    expect(del.plans.map((one) => one.token)).toEqual([undefined, 'tok']);
    expect(del.keys.outcome.value).toBeNull();
    expect(del.deps.listRemove).toHaveBeenCalledWith(KEY);
    // A TTL on a write-protected profile: the same.
    const ttl = setup([lostReply(), { state: 'committed', message: 'The TTL was set.' }], {
      reviews: [{ ...REVIEW, reasons: [], writeProtected: true, firstCallRefused: true }]
    });
    expect(await ttl.keys.setTtl('60')).toBeNull();
    expect(ttl.plans.map((one) => one.token)).toEqual([undefined, 'tok']);
    expect(ttl.keys.outcome.value?.text).toBe('The TTL was set.');
    // A route that did not refuse the call, also on a profile protected now:
    // the outcome is unknown, and nothing is sent again.
    const plain = setup([lostReply()], {
      reviews: [
        {
          ...REVIEW,
          reasons: ['delete-key'] as RedisReviewCode[],
          writeProtected: true,
          firstCallRefused: false
        }
      ]
    });
    await plain.keys.setTtl('60');
    expect(plain.plans).toHaveLength(1);
    expect(plain.deps.confirm).not.toHaveBeenCalled();
    expect(plain.keys.outcome.value?.text).toBe(UNKNOWN_OUTCOME_TEXT);
  });

  it('a lost reply is unknown: the line names the key to check, the inspector reads it, nothing is sent again', async () => {
    // A TTL on a profile that needs no review: the route answers so, and the call may have run.
    const { keys, deps, plans } = setup([lostReply()], {
      reviews: [new Error('This change needs no review.')]
    });
    expect(await keys.setTtl('60')).toBeNull();
    expect(plans).toHaveLength(1);
    expect(keys.outcome.value).toEqual({
      tone: 'error',
      text: `Outcome unknown. ${LOST_REPLY_TEXT}`,
      key: KEY,
      check: [KEY],
      seq: expect.any(Number),
      afterRead: 1
    });
    expect(deps.refresh).toHaveBeenCalledWith(KEY);
    keys.checkKeys([KEY]);
    expect(deps.openCheck).toHaveBeenCalledWith([{ key: KEY, family: null }]);
  });

  it('Rename names both keys; Delete keeps the row; New key opens the key', async () => {
    const unknown = { state: 'unknown', message: 'It may have run.' } as const;
    const rename = setup([unknown]);
    await rename.keys.rename(b('user:9'));
    expect(rename.keys.outcome.value?.check).toEqual([KEY, b('user:9')]);
    expect(rename.deps.listMove).not.toHaveBeenCalled();
    const del = setup([unknown]);
    await del.keys.remove();
    expect(del.keys.outcome.value?.check).toEqual([KEY]);
    expect(del.deps.listRemove).not.toHaveBeenCalled();
    expect(del.deps.clear).not.toHaveBeenCalled();
    const create = setup([unknown]);
    expect(await create.keys.create(b('new'), { kind: 'string', value: b('v') })).toBeNull();
    expect(create.keys.outcome.value).toMatchObject({ key: b('new'), check: [b('new')] });
    // The renderer's words, not the sidecar's (rd27 A2).
    expect(create.keys.outcome.value?.text).toBe(UNKNOWN_OUTCOME_TEXT);
    expect(del.keys.outcome.value?.text).toBe(UNKNOWN_OUTCOME_TEXT);
    expect(create.deps.inspect).toHaveBeenCalledWith(b('new'));
    // New key's draft reads the value too: the plan's kind is its family.
    create.keys.checkKeys([b('new')]);
    expect(create.deps.openCheck).toHaveBeenCalledWith([{ key: b('new'), family: 'string' }]);
    // A later action starts clean: its keys take no family.
    del.keys.checkKeys([KEY]);
    expect(del.deps.openCheck).toHaveBeenCalledWith([{ key: KEY, family: null }]);
  });

  it('a no at the guard keeps New key open with the words, and no hidden line', async () => {
    const unknown = { state: 'unknown', message: 'It may have run.' } as const;
    const create = setup([unknown], { opens: false });
    expect(await create.keys.create(b('new'), { kind: 'string', value: b('v') })).toBe(
      UNKNOWN_CREATE_TEXT
    );
    expect(UNKNOWN_CREATE_TEXT).toBe(`${UNKNOWN_OUTCOME_TEXT} Go to the key to check it.`);
    expect(create.keys.outcome.value).toBeNull();
  });
});

describe('the outcome in the band', () => {
  it("a rename's success names the new key and takes the count after the new key's read", async () => {
    const { keys } = setup([{ state: 'committed', message: 'The key was renamed.' }]);
    await keys.rename(b('user:9'));
    expect(keys.outcome.value).toMatchObject({ key: b('user:9'), afterRead: 1 });
  });

  it('noteKey drops the line of another key and keeps the line of the key on view', async () => {
    const { keys } = setup([{ state: 'committed', message: 'The TTL was set.' }]);
    await keys.setTtl('60');
    keys.noteKey(KEY);
    expect(keys.outcome.value).not.toBeNull();
    keys.noteKey(b('other'));
    expect(keys.outcome.value).toBeNull();
    // A cleared inspector drops it too.
    const other = setup([{ state: 'committed', message: 'The TTL was set.' }]);
    await other.keys.setTtl('60');
    other.keys.noteKey(null);
    expect(other.keys.outcome.value).toBeNull();
  });

  it('a new key action drops the line before it runs; each line has a newer seq', async () => {
    const { keys } = setup([
      { state: 'error', message: 'NOPERM' },
      { state: 'committed', message: 'The TTL was removed.' }
    ]);
    await keys.persist();
    const first = keys.outcome.value?.seq ?? 0;
    expect(keys.outcome.value?.tone).toBe('error');
    await keys.persist();
    expect(keys.outcome.value).toMatchObject({ tone: 'success', text: 'The TTL was removed.' });
    expect(keys.outcome.value?.seq).toBeGreaterThan(first);
  });
});
