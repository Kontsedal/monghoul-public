import { describe, expect, it } from 'bun:test';
import type { RedisChangePlan } from '@shared/providers/redis/redisChangePlans';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { createCommandProviders } from '@sidecar/providers/command/commandProviders';
import { redisCommandAdaptersOf } from '@sidecar/providers/command/redisCommandAdapter';
import { providerRegistry } from '@sidecar/providers/providerRegistry';
import { WriteReviews } from '@sidecar/providers/writes/writeReviews';
import { applyAnswerOf } from '@sidecar/query/redisTabs/redisApplyAnswer';
import {
  ApplyRefusals,
  NO_APPLY_REVIEW_TEXT,
  redisApplyRoutes
} from '@sidecar/query/redisTabs/redisTabsApply';
import { createCallerFactory, router } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';
import type { TRPCError } from '@trpc/server';

/**
 * The key inspector's Apply route with fakes: a protected profile needs a token bound to the plan,
 * the sidecar rebuilds the block, a read-only profile and a build without writes are refused before
 * anything runs, and each stored result maps to its answer. The live suite proves the same route on
 * the three servers.
 */

const b64 = (value: string) => Buffer.from(value).toString('base64');
const reasonOf = (error: TRPCError) => (error.cause as { reason?: string } | undefined)?.reason;
const PLAN: RedisChangePlan = {
  key: b64('k'),
  expect: 'string',
  type: 'string',
  before: b64('a'),
  after: b64('b')
};

function setup(opts: { protect?: boolean; readOnly?: boolean } = {}) {
  /** The profile's write protection, read at each call, so a test can turn it on in between. */
  const profileNow = { protect: opts.protect === true };
  const runs: { request: { text: string }; policy: { plan?: unknown } }[] = [];
  /** The type word the server's keys answer to the review's TYPE reads. */
  const keys = { type: 'string' };
  const [adapter] = redisCommandAdaptersOf(providerRegistry, {
    read: async (_profile, request) =>
      request.commands.map(() => ({
        kind: 'simple' as const,
        bytes: new TextEncoder().encode(keys.type)
      })),
    profile: async () =>
      ({
        id: 'c1',
        providerId: 'redis',
        name: 'Cache',
        target: {
          connectionId: 'c1',
          revision: 1,
          config: {
            accessMode: opts.readOnly ? 'read-only' : 'read-write',
            queryTimeoutMs: 30_000
          }
        },
        writeProtection: profileNow.protect,
        storeResultDocs: 'on'
      }) as never,
    run: async (input) => {
      runs.push(input as never);
      return {
        state: 'completed',
        operationId: input.operationId,
        status: 'success',
        result: { operationId: input.operationId, writeOutcome: 'committed' }
      } as never;
    }
  });
  const tab = { id: 't1', type: 'redis', view: 'keys', connectionId: 'c1', database: '0' };
  const deps = {
    workspaceModel: { getTab: async () => tab as never, isTabOpen: async () => true },
    commandProviders: createCommandProviders(adapter ? [adapter] : []),
    writeReviews: new WriteReviews()
  };
  // The router's own pair, so the test covers its one ApplyRefusals.
  const routes = redisApplyRoutes(deps);
  const caller = createCallerFactory(
    router({ prepare: routes.prepareApply, applyPlan: routes.applyPlan })
  )({});
  let n = 0;
  return {
    runs,
    keys,
    profileNow,
    /** The operation ID of the last Apply. */
    last: () => `op-${n}`,
    prepare: (plan: unknown = PLAN, refusedOperationId?: string) =>
      caller.prepare({
        tabId: 't1',
        plan,
        ...(refusedOperationId === undefined ? {} : { refusedOperationId })
      }),
    apply: (plan: unknown = PLAN, writeReviewToken?: string) =>
      caller.applyPlan({
        tabId: 't1',
        plan,
        operationId: `op-${++n}`,
        ...(writeReviewToken === undefined ? {} : { writeReviewToken })
      })
  };
}

describe('the review of a plan', () => {
  it('a protected profile needs a token, which works once and for its own plan only', async () => {
    const t = setup({ protect: true });
    expect(reasonOf(await rejection<TRPCError>(t.apply()))).toBe('write-review-required');
    const review = await t.prepare();
    expect(review).toMatchObject({
      writeProtected: true,
      checked: 'values',
      commandNames: ['SET'],
      text: 'MULTI\nSET k b KEEPTTL\nEXEC'
    });
    const other = { ...PLAN, after: b64('c') };
    expect(reasonOf(await rejection<TRPCError>(t.apply(other, review.token)))).toBe(
      'write-review-invalid'
    );
    const again = await t.prepare();
    expect((await t.apply(PLAN, again.token)).state).toBe('committed');
    expect(reasonOf(await rejection<TRPCError>(t.apply(PLAN, again.token)))).toBe(
      'write-review-invalid'
    );
    expect(t.runs).toHaveLength(1);
  });

  it('the review says whether the route refused a named call, not what the profile is now', async () => {
    const t = setup({ protect: true });
    await rejection<TRPCError>(t.apply());
    const refused = t.last();
    expect((await t.prepare(PLAN, refused)).firstCallRefused).toBe(true);
    // A review that names no call says nothing of one.
    expect((await t.prepare()).firstCallRefused).toBeUndefined();
    // A call that ran on an unprotected profile, then the profile turned protected: the review
    // asks, and says the call was not refused, so the window keeps the outcome unknown.
    const later = setup();
    expect((await later.apply()).state).toBe('committed');
    const ran = later.last();
    later.profileNow.protect = true;
    const review = await later.prepare(PLAN, ran);
    expect([review.writeProtected, review.firstCallRefused]).toEqual([true, false]);
    // An ID no call had is not refused either.
    expect((await later.prepare(PLAN, 'op-none')).firstCallRefused).toBe(false);
  });

  it('ApplyRefusals keeps the newest calls of each tab only', () => {
    const refusals = new ApplyRefusals();
    refusals.add('op-0', 't1');
    expect([refusals.refused('op-0', 't1'), refusals.refused('op-0', 't2')]).toEqual([true, false]);
    for (let i = 1; i <= 256; i++) refusals.add(`op-${i}`, 't1');
    expect([refusals.refused('op-0', 't1'), refusals.refused('op-256', 't1')]).toEqual([
      false,
      true
    ]);
  });

  it('an unprotected profile needs no review, and says so with its reason', async () => {
    const t = setup();
    const none = await rejection<TRPCError>(t.prepare());
    expect([none.message, reasonOf(none)]).toEqual([
      NO_APPLY_REVIEW_TEXT,
      'write-review-not-needed'
    ]);
    expect((await t.apply()).state).toBe('committed');
  });
});

describe('what runs, and what is refused before anything runs', () => {
  it('the sidecar rebuilds the block and passes the plan to the run', async () => {
    const t = setup();
    await t.apply();
    expect(t.runs[0]?.request.text).toBe('MULTI\nSET k b KEEPTTL\nEXEC');
    expect(t.runs[0]?.policy.plan).toEqual(PLAN);
  });

  it('a bad plan, a plan over the rules, a read-only profile and a build without writes', async () => {
    const t = setup();
    const bad = await rejection<TRPCError>(t.apply({ ...PLAN, extra: 1 }));
    expect([bad.code, bad.message]).toEqual(['BAD_REQUEST', 'The changes are not a valid plan.']);
    const nan = await rejection<TRPCError>(
      t.apply({
        key: b64('z'),
        expect: 'zset',
        type: 'zset',
        members: [{ member: b64('m'), before: '1', after: 'nan' }]
      })
    );
    expect(nan.message).toBe('A score is a number, such as 3.5 or -inf.');
    expect(await setup({ readOnly: true }).apply()).toEqual({
      state: 'refused',
      message: 'This connection is read-only. Change its access mode to run a write.'
    });
    expect(t.runs).toEqual([]);
  });
});

describe('applyAnswerOf', () => {
  const of = (patch: Partial<RedisResult>) =>
    applyAnswerOf({ operationId: 'op', ...patch } as RedisResult, PLAN);

  it('maps each stored result to the answer the draft reads', () => {
    expect(of({ writeOutcome: 'committed' }).state).toBe('committed');
    expect(
      of({
        writeOutcome: 'committed',
        reply: {
          kind: 'array',
          items: [
            { kind: 'simple', bytes: { base64: btoa('OK'), size: 2 } },
            { kind: 'error', bytes: { base64: btoa('WRONGTYPE no'), size: 12 } }
          ]
        },
        notices: [{ code: 'block-failed', text: 'x' }]
      })
    ).toEqual({
      state: 'partial',
      message: 'The block ran, and 1 of 2 commands failed: WRONGTYPE no. The others were written.',
      operationId: 'op'
    });
    // Every command failed: no "others".
    expect(
      of({
        writeOutcome: 'committed',
        reply: {
          kind: 'array',
          items: [{ kind: 'error', bytes: { base64: btoa('ERR x'), size: 5 } }]
        },
        notices: [{ code: 'block-failed', text: 'x' }]
      }).message
    ).toBe('The block ran, and 1 of 1 commands failed: ERR x.');
    const error = (code: string) => ({ error: { code, message: 'words', retryable: false } });
    expect(of({ status: 'error', ...error('WRITE_CONFLICT') }).state).toBe('conflict');
    expect(of({ status: 'error', ...error('KEY_CHANGED') }).state).toBe('changed');
    expect(of({ status: 'error', ...error('KEY_GONE') }).state).toBe('gone');
    // An add of a part that exists keeps the draft with no stale state.
    expect(
      of({ status: 'error', writeOutcome: 'not-dispatched', ...error('PART_EXISTS') })
    ).toEqual({
      state: 'error',
      message: 'words',
      operationId: 'op'
    });
    expect(of({ status: 'unknown', ...error('WRITE_OUTCOME_UNKNOWN') }).state).toBe('unknown');
    expect(
      of({ status: 'error', writeOutcome: 'not-dispatched', ...error('CONNECTION_LOST') })
    ).toEqual({
      state: 'notSent',
      message: 'words Nothing was written.',
      operationId: 'op'
    });
    expect(of({ status: 'cancelled', writeOutcome: 'not-dispatched', ...error('X') }).message).toBe(
      'Stopped. words Nothing was written.'
    );
    expect(of({ status: 'error', ...error('QUERY_FAILED') }).state).toBe('error');
  });
});

describe('the review of a key plan', () => {
  const KEY = { key: b64('k'), expect: 'hash' };
  const DELETE = { ...KEY, type: 'delete' };
  const RENAME = { ...KEY, type: 'rename', to: b64('n'), replace: true };
  const RENAMENX = { ...KEY, type: 'rename', to: b64('n'), replace: false };
  const EXPIRE = { ...KEY, type: 'expire', seconds: '60' };
  const CREATE = {
    ...KEY,
    type: 'create',
    seconds: '60',
    content: { kind: 'hash', field: b64('f'), value: b64('v') }
  };

  it('a Delete asks on any profile, with its own reason, and runs UNLINK once reviewed', async () => {
    const t = setup();
    expect(reasonOf(await rejection(t.apply(DELETE)))).toBe('write-review-required');
    const review = await t.prepare(DELETE);
    expect(review).toMatchObject({
      reasons: ['delete-key'],
      reasonLabels: ['UNLINK, which deletes the whole key'],
      writeProtected: false,
      checked: 'key',
      text: 'UNLINK k'
    });
    // A token of the Delete reviews no other plan of the key.
    expect(reasonOf(await rejection(t.apply(RENAME, review.token)))).toBe('write-review-invalid');
    const done = await t.prepare(DELETE);
    expect(await t.apply(DELETE, done.token)).toMatchObject({ state: 'committed' });
    expect(t.runs.at(-1)?.request.text).toBe('UNLINK k');
    expect(t.runs.at(-1)?.policy).toMatchObject({ reviewed: true, destructive: true });
  });

  it('RENAME onto a key that exists asks; RENAMENX, EXPIRE and New key need no review', async () => {
    const t = setup();
    expect(reasonOf(await rejection(t.apply(RENAME)))).toBe('write-review-required');
    expect((await t.prepare(RENAME)).reasons).toEqual(['rename-existing']);
    for (const plan of [RENAMENX, EXPIRE, CREATE]) {
      expect(reasonOf(await rejection(t.prepare(plan)))).toBe('write-review-not-needed');
      expect((await t.apply(plan)).state).toBe('committed');
    }
    expect(t.runs.map((run) => run.request.text.split('\n')[0])).toEqual([
      'RENAMENX k n',
      'EXPIRE k 60',
      'MULTI'
    ]);
  });

  it('a protected profile asks for every key plan; a reason that came after the review needs a new one', async () => {
    const t = setup({ protect: true });
    t.keys.type = 'none';
    const review = await t.prepare(RENAME);
    expect(review).toMatchObject({ reasons: [], writeProtected: true, checked: 'key' });
    expect((await t.prepare(CREATE)).checked).toBe('absent');
    // The new name now holds a key: RENAME would overwrite it, which the review did not show.
    t.keys.type = 'string';
    expect(reasonOf(await rejection(t.apply(RENAME, review.token)))).toBe('write-review-invalid');
    expect(t.runs).toHaveLength(0);
  });

  it('a read-only profile refuses every key plan', async () => {
    for (const t of [setup({ readOnly: true })]) {
      for (const plan of [DELETE, EXPIRE, CREATE]) {
        expect((await t.apply(plan)).state).toBe('refused');
      }
      expect(t.runs).toHaveLength(0);
    }
  });
});

describe("a key plan's answer", () => {
  const plan = (type: string, extra: Record<string, unknown> = {}) =>
    ({ key: b64('k'), expect: 'hash', type, ...extra }) as never;
  const committed = (reply: unknown) =>
    ({ operationId: 'op', writeOutcome: 'committed', reply }) as unknown as RedisResult;
  const zero = { kind: 'integer', text: '0' };
  const one = { kind: 'integer', text: '1' };

  it('reads a 0 reply by the action, and says what each action did', () => {
    expect(applyAnswerOf(committed(zero), plan('rename', { replace: false }))).toMatchObject({
      state: 'exists',
      message: 'A key with the new name exists. Nothing was written.'
    });
    expect(applyAnswerOf(committed(one), plan('rename', { replace: false })).message).toBe(
      'The key was renamed.'
    );
    expect(applyAnswerOf(committed(zero), plan('expire')).state).toBe('gone');
    expect(applyAnswerOf(committed(one), plan('expire')).message).toBe('The TTL was set.');
    expect(applyAnswerOf(committed(zero), plan('persist'))).toMatchObject({
      state: 'committed',
      message: 'The key had no TTL. The server answered 0.'
    });
    expect(applyAnswerOf(committed(one), plan('persist')).message).toBe('The TTL was removed.');
    expect(applyAnswerOf(committed(zero), plan('delete'))).toMatchObject({
      state: 'committed',
      message: 'The key was already gone.'
    });
    expect(applyAnswerOf(committed(one), plan('delete')).message).toBe('The key was deleted.');
  });

  it("New key: SET NX's null item is a name that exists; the check's stops are exists too", () => {
    const create = plan('create', { content: { kind: 'string', value: b64('v') } });
    expect(
      applyAnswerOf(committed({ kind: 'array', items: [{ kind: 'null' }] }), create)
    ).toMatchObject({ state: 'exists' });
    expect(
      applyAnswerOf(
        committed({
          kind: 'array',
          items: [{ kind: 'simple', bytes: { base64: btoa('OK'), size: 2 } }]
        }),
        create
      ).message
    ).toBe('The key was created.');
    for (const code of ['KEY_EXISTS', 'TARGET_EXISTS']) {
      const stopped = {
        operationId: 'op',
        status: 'error',
        writeOutcome: 'not-dispatched',
        error: { code, message: 'words', retryable: false }
      } as unknown as RedisResult;
      expect(applyAnswerOf(stopped, create).state).toBe('exists');
    }
  });
});

describe('the message when nothing was sent', () => {
  it('a message that says nothing was sent gets no second sentence', () => {
    const result = {
      operationId: 'op',
      status: 'error',
      writeOutcome: 'not-dispatched',
      error: {
        code: 'STATEMENT_NOT_SUPPORTED',
        message: 'This server does not know this command. Nothing was sent.',
        retryable: false
      }
    } as unknown as RedisResult;
    expect(applyAnswerOf(result, PLAN).message).toBe(
      'This server does not know this command. Nothing was sent.'
    );
  });
});
