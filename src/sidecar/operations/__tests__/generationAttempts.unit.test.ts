import { afterAll, describe, expect, it } from 'bun:test';
import { withAttemptScope } from '@sidecar/operations/attemptScope';
import { GenerationAttempts, newAttemptState } from '@sidecar/operations/generationAttempts';
import { createAttemptLog, settledWithin, stalledAttemptLog } from '@tests/helpers/app/attemptLog';
import { rejection } from '@tests/helpers/rejection';

/**
 * The rows of a profile generation: the first open is one row, a caller during it makes none, an
 * online generation makes none, and a lost client makes the next open a reconnect with its number
 * from the `system` origin, the parent kept.
 */

const log = createAttemptLog('generation-attempts');

/** A PostgreSQL refusal of the password, as `pg` gives it. */
const AUTH_FAILED = Object.assign(new Error('password authentication failed for user "shop"'), {
  code: '28P01'
});
afterAll(() => log.close());
let profiles = 0;

function setup() {
  const connectionId = `gen-${++profiles}`;
  const attempts = new GenerationAttempts(log.attempts);
  const state = newAttemptState();
  const facts = () => ({
    providerId: 'postgresql',
    connectionId,
    label: 'Shop',
    secrets: ['db.internal.example']
  });
  const start = (online: boolean, parent = 'q') =>
    withAttemptScope({ parentOperationId: parent, origin: 'user', source: 'editor' }, () =>
      attempts.start(state, online, facts, undefined)
    );
  const rows = () =>
    log
      .rowsOf('connection')
      .filter((id) => id.startsWith(`connect:${connectionId}:`))
      .map((id) => log.activity(id));
  return { attempts, state, start, rows, connectionId };
}

describe('GenerationAttempts', () => {
  it('the first open is one row; a caller during it and an online generation make none', async () => {
    const { attempts, state, start, rows } = setup();
    const row = start(false, 'q1');
    expect(row).not.toBeNull();
    expect(start(false, 'q2')).toBeNull();
    await attempts.succeed(state, row);
    expect(start(true, 'q3')).toBeNull();
    expect(rows().map((r) => [r.action, r.state, r.parentOperationId])).toEqual([
      ['open', 'success', 'q1']
    ]);
  });

  it('a lost client makes the next open a reconnect, numbered until one works', async () => {
    const { attempts, state, start, rows } = setup();
    await attempts.succeed(state, start(false, 'q1'));
    attempts.lose(state);
    await attempts.fail(state, start(true, 'q2'), new Error('connect ECONNREFUSED'));
    await attempts.succeed(state, start(true, 'q3'));
    expect(start(true, 'q4')).toBeNull();
    attempts.lose(state);
    await attempts.succeed(state, start(true, 'q5'));
    expect(
      rows().map((r) => [r.action, r.state, r.origin, r.parentOperationId, r.reason, r.attempt])
    ).toEqual([
      ['open', 'success', 'user', 'q1', undefined, undefined],
      ['reconnect', 'error', 'system', 'q2', 'connection-lost', 1],
      ['reconnect', 'success', 'system', 'q3', 'connection-lost', 2],
      ['reconnect', 'success', 'system', 'q5', 'connection-lost', 1]
    ]);
  });

  it('a loss older than lossMs makes the next open an open, not a reconnect', async () => {
    const connectionId = `gen-${++profiles}`;
    let clock = 1_000_000;
    const attempts = new GenerationAttempts(log.attempts, { lossMs: 60_000, now: () => clock });
    const state = newAttemptState();
    const facts = () => ({ providerId: 'postgresql', connectionId, label: 'Shop', secrets: [] });
    const start = (parent: string) =>
      withAttemptScope({ parentOperationId: parent, origin: 'user', source: 'editor' }, () =>
        attempts.start(state, false, facts, undefined)
      );
    attempts.succeed(state, start('q1'));
    attempts.lose(state);
    clock += 60_000;
    attempts.succeed(state, start('q2'));
    attempts.lose(state);
    clock += 60_001;
    attempts.succeed(state, start('q3'));
    expect(
      log
        .rowsOf('connection')
        .filter((id) => id.startsWith(`connect:${connectionId}:`))
        .map((id) => log.activity(id))
        .map((r) => [r.action, r.origin, r.parentOperationId, r.attempt])
    ).toEqual([
      ['open', 'user', 'q1', undefined],
      ['reconnect', 'system', 'q2', 1],
      ['open', 'user', 'q3', undefined]
    ]);
  });

  it('an open the generation closed under ends cancelled, and a non-owner ends nothing', async () => {
    const { attempts, state, start, rows } = setup();
    const row = start(false);
    await attempts.succeed(state, null);
    await attempts.fail(state, null, new Error('not the owner'));
    expect(state.row).toBe(row);
    await attempts.cancel(state, row);
    expect(state.row).toBeNull();
    expect(rows().map((r) => r.state)).toEqual(['cancelled']);
  });

  it('a second failed open under the same run writes none, also on a new generation', async () => {
    const { attempts, state, start, rows, connectionId } = setup();
    await attempts.fail(state, start(false, 'q1'), new Error('connect ECONNREFUSED'));
    // The same run opens again: no row, on this generation or on a new one.
    expect(start(false, 'q1')).toBeNull();
    const fresh = newAttemptState();
    const facts = () => ({
      providerId: 'postgresql',
      connectionId: connectionId,
      label: 'Shop',
      secrets: []
    });
    const again = withAttemptScope(
      { parentOperationId: 'q1', origin: 'user', source: 'editor' },
      () => attempts.start(fresh, false, facts, undefined)
    );
    expect(again).toBeNull();
    // A new run has its own row; an open that works clears the mark.
    await attempts.succeed(state, start(false, 'q2'));
    await attempts.fail(state, start(false, 'q1'), new Error('connect ECONNREFUSED'));
    expect(rows().map((r) => [r.state, r.parentOperationId])).toEqual([
      ['error', 'q1'],
      ['success', 'q2'],
      ['error', 'q1']
    ]);
  });

  it('open() brackets the owner with steps and ends its row; a waiter only runs', async () => {
    const { attempts, state, rows } = setup();
    const scope = { parentOperationId: 'q1', origin: 'user' as const, source: 'editor' as const };
    const facts = () => ({
      providerId: 'postgresql',
      connectionId: `gen-${profiles}`,
      label: 'Shop',
      secrets: []
    });
    let release: () => void = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const owner = withAttemptScope(scope, () =>
      attempts.open(
        state,
        false,
        facts,
        undefined,
        (steps) => steps('connect', () => gate.then(() => 'a')),
        () => false
      )
    );
    let waiterSteps = 0;
    const waiter = withAttemptScope(scope, () =>
      attempts.open(
        state,
        false,
        facts,
        undefined,
        async (steps) => steps('connect', async () => ++waiterSteps),
        () => false
      )
    );
    expect(await waiter).toBe(1);
    release();
    expect(await owner).toBe('a');
    const all = rows();
    expect(all.map((r) => r.state)).toEqual(['success']);
    expect(log.steps(all[0]?.operationId ?? '')).toEqual([
      { phase: 'connect', outcome: 'success' }
    ]);
    // A generation that closed during the open ends the row cancelled; a failure ends it error.
    const closed = newAttemptState();
    await withAttemptScope({ ...scope, parentOperationId: 'q2' }, () =>
      attempts.open(
        closed,
        false,
        facts,
        undefined,
        async () => 'b',
        () => true
      )
    );
    const failed = newAttemptState();
    const refused = withAttemptScope({ ...scope, parentOperationId: 'q3' }, () =>
      attempts.open(
        failed,
        false,
        facts,
        undefined,
        async () => {
          throw new Error('connect ECONNREFUSED');
        },
        () => false
      )
    );
    expect((await rejection(refused)).message).toContain('ECONNREFUSED');
    expect(rows().map((r) => r.state)).toEqual(['success', 'cancelled', 'error']);
  });

  it('a connection failure under a live generation is a failed reconnect; a query error is none', async () => {
    const { attempts, state, rows, connectionId } = setup();
    const scope = { parentOperationId: 'q1', origin: 'user' as const, source: 'editor' as const };
    const facts = () => ({ providerId: 'redis', connectionId, label: 'Cache', secrets: [] });
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6379'), {
      code: 'ECONNREFUSED'
    });
    // A query's own error under a healthy generation writes no row.
    await withAttemptScope({ ...scope, parentOperationId: 'q0' }, () =>
      attempts.open(
        state,
        true,
        facts,
        undefined,
        async () => {
          throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value');
        },
        () => false
      )
    ).catch(() => undefined);
    await withAttemptScope(scope, () =>
      attempts.open(
        state,
        true,
        facts,
        undefined,
        async () => {
          throw refused;
        },
        () => false
      )
    ).catch(() => undefined);
    // The next open after the loss is a reconnect that works.
    await withAttemptScope({ ...scope, parentOperationId: 'q3' }, () =>
      attempts.open(
        state,
        true,
        facts,
        undefined,
        async () => 'ok',
        () => false
      )
    );
    expect(rows().map((r) => [r.action, r.state, r.origin, r.parentOperationId])).toEqual([
      ['reconnect', 'error', 'system', 'q1'],
      ['reconnect', 'success', 'system', 'q3']
    ]);
  });

  it('open() does not wait for its row to end: a slow log store slows no caller', async () => {
    const attempts = new GenerationAttempts(stalledAttemptLog());
    const facts = () => ({
      providerId: 'postgresql',
      connectionId: 'slow',
      label: 'Shop',
      secrets: []
    });
    const opened = attempts.open(
      newAttemptState(),
      false,
      facts,
      undefined,
      async () => 'a',
      () => false
    );
    expect(await settledWithin(opened)).toEqual({ value: 'a' });
    const refused = new Error('connect ECONNREFUSED');
    const failed = attempts.open(
      newAttemptState(),
      false,
      facts,
      undefined,
      async () => {
        throw refused;
      },
      () => false
    );
    expect(await settledWithin(failed)).toEqual({ error: refused });
  });

  it('a joined caller that fails after the owner was stopped gives the row its failure', async () => {
    const { attempts, state, start, rows } = setup();
    const row = start(false, 'q1');
    const joined = withAttemptScope(
      { parentOperationId: 'q2', origin: 'user', source: 'editor' },
      () => attempts.join(state)
    );
    const stopped = Object.assign(new Error('The run was stopped.'), { name: 'AbortError' });
    attempts.fail(state, row, stopped);
    // The owner ended, so a new caller does not join its row.
    expect(state.row).toBeNull();
    expect(rows().map((r) => r.state)).toEqual(['running']);
    attempts.leave(state, joined, { error: AUTH_FAILED, signal: undefined });
    expect(
      rows().map((r) => [r.state, r.error?.phase, r.error?.code, r.parentOperationId])
    ).toEqual([['error', 'auth', 'AUTH_FAILED', 'q1']]);
    // The failure is the joined run's: that run's next open writes no second row.
    expect(start(false, 'q2')).toBeNull();
  });

  it('a joined caller that fails first, then a stopped owner, also ends the row error', async () => {
    const { attempts, state, start, rows } = setup();
    const row = start(false, 'q1');
    const joined = attempts.join(state);
    attempts.leave(state, joined, { error: AUTH_FAILED, signal: undefined });
    expect(rows().map((r) => r.state)).toEqual(['running']);
    attempts.cancel(state, row);
    expect(rows().map((r) => [r.state, r.error?.phase])).toEqual([['error', 'auth']]);
  });

  it('a joined client that opened ends the row success, though the owner failed', async () => {
    const { attempts, state, start, rows } = setup();
    const first = start(false, 'q1');
    const early = attempts.join(state);
    attempts.fail(state, first, new Error('database "gone" does not exist'));
    attempts.leave(state, early, 'opened');
    // In the other order the opened client wins too, and the owner's later failure changes nothing.
    const second = start(false, 'q3');
    const late = attempts.join(state);
    attempts.leave(state, late, 'opened');
    attempts.fail(state, second, new Error('database "gone" does not exist'));
    expect(rows().map((r) => r.state)).toEqual(['success', 'success']);
  });

  it('a stopped owner and stopped joined callers end the row cancelled; a shared failure is one row', async () => {
    const { attempts, state, start, rows } = setup();
    const stopped = Object.assign(new Error('stopped'), { name: 'AbortError' });
    const row = start(false, 'q1');
    const joined = attempts.join(state);
    attempts.fail(state, row, stopped);
    attempts.leave(state, joined, 'cancelled');
    const refused = new Error('connect ECONNREFUSED');
    const shared = start(false, 'q2');
    const waiter = attempts.join(state);
    attempts.fail(state, shared, refused);
    attempts.leave(state, waiter, { error: refused, signal: undefined });
    expect(rows().map((r) => [r.state, r.parentOperationId])).toEqual([
      ['cancelled', 'q1'],
      ['error', 'q2']
    ]);
  });

  it('open(): a waiter that fails after the owner was stopped gives the row its failure', async () => {
    const { attempts, state, rows, connectionId } = setup();
    const facts = () => ({ providerId: 'postgresql', connectionId, label: 'Shop', secrets: [] });
    const stop = new AbortController();
    let refuse: (error: Error) => void = () => {};
    const shared = new Promise<string>((_resolve, reject) => {
      refuse = reject;
    });
    const owner = attempts.open(
      state,
      false,
      facts,
      stop.signal,
      () => shared,
      () => false
    );
    const waiter = attempts.open(
      state,
      false,
      facts,
      undefined,
      () => shared,
      () => false
    );
    stop.abort(Object.assign(new Error('stopped'), { name: 'AbortError' }));
    refuse(AUTH_FAILED);
    await rejection(owner);
    await rejection(waiter);
    expect(rows().map((r) => [r.state, r.error?.phase])).toEqual([['error', 'auth']]);
  });

  it('with no recorder, nothing begins', () => {
    const attempts = new GenerationAttempts(null);
    expect(attempts.start(newAttemptState(), false, () => ({}) as never, undefined)).toBeNull();
  });
});
