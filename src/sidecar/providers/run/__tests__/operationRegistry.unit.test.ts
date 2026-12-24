import { describe, expect, it } from 'bun:test';
import {
  InvalidOperationIdError,
  OperationExpiredError,
  ProviderBusyError,
  RequestConflictError
} from '@sidecar/providers/providerUnavailable';
import { estimateHeapBytes, OperationRegistry } from '@sidecar/providers/run/operationRegistry';

/**
 * The operation identities of one runtime generation. A reused ID finds its own run or is refused;
 * nothing a full registry or an eviction does can make an ID run a second time.
 */

function thrown(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

describe('OperationRegistry', () => {
  it('makes IDs that carry its generation and admits them once', () => {
    const registry = new OperationRegistry<string>();
    const id = registry.newOperationId();
    expect(id.startsWith(`${registry.generation}.`)).toBe(true);
    expect(registry.admit(id, 'd1')).toEqual({ kind: 'new' });
    expect(registry.stats().identities).toBe(1);
  });

  it('answers a duplicate of a running ID with the same promise', async () => {
    const registry = new OperationRegistry<string>();
    registry.admit('op-1', 'd1');
    const running = Promise.resolve('outcome');
    registry.attach('op-1', running);

    const again = registry.admit('op-1', 'd1');
    expect(again.kind).toBe('running');
    if (again.kind === 'running') expect(again.promise).toBe(running);
  });

  it('answers a duplicate of a kept outcome with that outcome', () => {
    const registry = new OperationRegistry<string>();
    registry.admit('op-1', 'd1');
    registry.settle('op-1', 'kept', true);
    expect(registry.admit('op-1', 'd1')).toEqual({ kind: 'settled', outcome: 'kept' });
    expect(registry.lookup('op-1')).toEqual({ kind: 'settled', outcome: 'kept' });
  });

  it('refuses the same ID with another digest (REQUEST_CONFLICT)', () => {
    const registry = new OperationRegistry<string>();
    registry.admit('op-1', 'd1');
    expect(thrown(() => registry.admit('op-1', 'd2'))).toBeInstanceOf(RequestConflictError);
    registry.settle('op-1', 'x', false);
    expect(thrown(() => registry.admit('op-1', 'd2'))).toBeInstanceOf(RequestConflictError);
  });

  it('refuses a duplicate whose outcome is not kept (a tab run), so it never runs again', () => {
    const registry = new OperationRegistry<string>();
    registry.admit('op-tab', 'd1');
    registry.settle('op-tab', 'x', false);
    expect(thrown(() => registry.admit('op-tab', 'd1'))).toBeInstanceOf(OperationExpiredError);
    expect(registry.lookup('op-tab')).toEqual({ kind: 'expired' });
  });

  it('refuses an ID another generation made, even with nothing of it remembered', () => {
    const before = new OperationRegistry<string>();
    const after = new OperationRegistry<string>();
    const old = before.newOperationId();
    expect(after.generation).not.toBe(before.generation);
    expect(thrown(() => after.admit(old, 'd1'))).toBeInstanceOf(OperationExpiredError);
    // An ID with no generation (a renderer's own UUID) belongs to the current one.
    expect(after.admit('8b0c3c1e-0000-4000-8000-000000000000', 'd1')).toEqual({ kind: 'new' });
  });

  it('evicts a kept outcome after 5 minutes and keeps its tombstone', () => {
    let now = 1_000;
    const registry = new OperationRegistry<string>({ now: () => now });
    registry.admit('op-1', 'd1');
    registry.settle('op-1', 'kept', true);
    now += 5 * 60 * 1000 - 1;
    expect(registry.lookup('op-1').kind).toBe('settled');
    now += 2;
    expect(registry.lookup('op-1')).toEqual({ kind: 'expired' });
    expect(thrown(() => registry.admit('op-1', 'd1'))).toBeInstanceOf(OperationExpiredError);
    expect(registry.stats()).toMatchObject({ identities: 1, kept: 0, keptBytes: 0 });
  });

  it('keeps at most 100 outcomes, the oldest evicted first', () => {
    const registry = new OperationRegistry<number>();
    for (let i = 0; i < 101; i++) {
      registry.admit(`op-${i}`, `d${i}`);
      registry.settle(`op-${i}`, i, true);
    }
    expect(registry.stats().kept).toBe(100);
    expect(registry.lookup('op-0')).toEqual({ kind: 'expired' });
    expect(registry.lookup('op-100')).toEqual({ kind: 'settled', outcome: 100 });
  });

  it('keeps outcomes within the byte budget, and never one larger than all of it', () => {
    const registry = new OperationRegistry<string>({
      sizeOf: (outcome) => (outcome as string).length,
      limits: { keptBytes: 10 }
    });
    registry.admit('a', 'd');
    registry.settle('a', 'xxxxxx', true);
    registry.admit('b', 'd');
    registry.settle('b', 'yyyyyy', true);
    expect(registry.lookup('a')).toEqual({ kind: 'expired' });
    expect(registry.lookup('b').kind).toBe('settled');
    expect(registry.stats().keptBytes).toBe(6);

    registry.admit('huge', 'd');
    registry.settle('huge', 'z'.repeat(11), true);
    expect(registry.lookup('huge')).toEqual({ kind: 'expired' });
    expect(registry.lookup('b').kind).toBe('settled');
  });

  it('refuses a new ID when full (PROVIDER_BUSY), and still serves the ones it has', () => {
    const registry = new OperationRegistry<string>({ limits: { identities: 2 } });
    registry.admit('op-1', 'd1');
    registry.admit('op-2', 'd2');
    registry.settle('op-2', 'two', true);

    expect(thrown(() => registry.admit('op-3', 'd3'))).toBeInstanceOf(ProviderBusyError);
    // Nothing was evicted to make room, and the known IDs still answer.
    expect(registry.stats().identities).toBe(2);
    expect(registry.admit('op-2', 'd2')).toEqual({ kind: 'settled', outcome: 'two' });
    expect(registry.lookup('op-1')).toEqual({ kind: 'active' });
  });

  it('counts identity bytes against their own budget', () => {
    const registry = new OperationRegistry<string>({ limits: { identityBytes: 300 } });
    registry.admit('op-1', 'd'.repeat(64));
    expect(registry.stats().identityBytes).toBeGreaterThan(0);
    expect(thrown(() => registry.admit('op-2', 'e'.repeat(64)))).toBeInstanceOf(ProviderBusyError);
  });

  it('settles an ID once', () => {
    const registry = new OperationRegistry<string>();
    registry.admit('op-1', 'd1');
    registry.settle('op-1', 'first', true);
    registry.settle('op-1', 'second', true);
    expect(registry.lookup('op-1')).toEqual({ kind: 'settled', outcome: 'first' });
    expect(registry.stats().kept).toBe(1);
  });

  it('a full registry with nothing active starts a new generation', () => {
    const registry = new OperationRegistry<string>({ limits: { identities: 2 } });
    const old = registry.newOperationId();
    const before = registry.generation;
    registry.admit(old, 'd1');
    registry.settle(old, 'kept', true);
    registry.admit('op-2', 'd2');
    registry.settle('op-2', 'x', false);

    // A long session: the next run is admitted, not refused for ever.
    expect(registry.admit('op-3', 'd3')).toEqual({ kind: 'new' });
    expect(registry.generation).not.toBe(before);
    expect(registry.stats()).toMatchObject({ identities: 1, kept: 0, keptBytes: 0, rotations: 1 });
    // What the old generation made can never run again.
    expect(thrown(() => registry.admit(old, 'd1'))).toBeInstanceOf(OperationExpiredError);
    expect(registry.newOperationId().startsWith(`${registry.generation}.`)).toBe(true);
  });

  it('never rotates while an entry is active', () => {
    const registry = new OperationRegistry<string>({ limits: { identities: 2 } });
    registry.admit('op-1', 'd1');
    registry.admit('op-2', 'd2');
    registry.settle('op-2', 'x', false);
    const generation = registry.generation;

    expect(thrown(() => registry.admit('op-3', 'd3'))).toBeInstanceOf(ProviderBusyError);
    expect(registry.generation).toBe(generation);
    expect(registry.stats().rotations).toBe(0);
  });

  it('estimates the heap of a kept outcome at 2.5 times its JSON', () => {
    expect(estimateHeapBytes({ a: 'xx' })).toBe(Math.ceil('{"a":"xx"}'.length * 2.5));
    expect(estimateHeapBytes('é')).toBe(Math.ceil(4 * 2.5));
  });

  it('a review reserves its ID; its claim admits it once', () => {
    const registry = new OperationRegistry<string>();
    const id = registry.newOperationId();
    registry.reserveReview(id);
    expect(registry.lookup(id)).toEqual({ kind: 'pending' });

    expect(registry.admit(id, 'claimed', { claim: true })).toEqual({ kind: 'new' });
    registry.attach(id, Promise.resolve('run'));
    expect(registry.admit(id, 'claimed').kind).toBe('running');
    expect(thrown(() => registry.admit(id, 'other'))).toBeInstanceOf(RequestConflictError);
    // An ID cannot be reserved twice.
    expect(thrown(() => registry.reserveReview(id))).toBeInstanceOf(RequestConflictError);
  });

  it('a released review is a tombstone: it can never run', () => {
    const registry = new OperationRegistry<string>();
    const id = registry.newOperationId();
    registry.reserveReview(id);
    registry.release(id);
    expect(registry.lookup(id)).toEqual({ kind: 'expired' });
    expect(thrown(() => registry.admit(id, 'd'))).toBeInstanceOf(OperationExpiredError);
  });

  it('a pending review blocks a rotation like active work', () => {
    const registry = new OperationRegistry<string>({ limits: { identities: 2 } });
    registry.reserveReview(registry.newOperationId());
    registry.admit('op-2', 'd2');
    registry.settle('op-2', 'x', false);
    expect(thrown(() => registry.admit('op-3', 'd3'))).toBeInstanceOf(ProviderBusyError);
    expect(registry.stats().rotations).toBe(0);
  });

  it('answers unknown for an ID it never admitted', () => {
    expect(new OperationRegistry<string>().lookup('nope')).toEqual({ kind: 'unknown' });
  });
});

describe('client operation IDs', () => {
  it('accepts this generation, a dot and a part of 1-64 letters, digits, _ or -', () => {
    const registry = new OperationRegistry<string>();
    for (const part of ['a', 'run_1-B', 'x'.repeat(64)]) {
      expect(() => registry.checkClientId(`${registry.generation}.${part}`)).not.toThrow();
    }
  });

  it('refuses another form before any work, and does not repeat the ID', () => {
    const registry = new OperationRegistry<string>();
    const g = registry.generation;
    for (const id of [
      'op-1',
      `.${g}`,
      `${g}.`,
      `${g}.has space`,
      `${g}.${'x'.repeat(65)}`,
      `${g}.a.b`,
      ''
    ]) {
      const error = thrown(() => registry.checkClientId(id));
      expect(error, id).toBeInstanceOf(InvalidOperationIdError);
      if (id !== '') expect((error as Error).message).not.toContain(id);
    }
    expect(registry.stats().identities).toBe(0);
  });

  it('refuses an ID of another generation as expired', () => {
    const registry = new OperationRegistry<string>();
    expect(thrown(() => registry.checkClientId('earlier_10.op-1'))).toBeInstanceOf(
      OperationExpiredError
    );
  });

  it('a review reserved under a client ID answers existing for the same submission', () => {
    const registry = new OperationRegistry<string>();
    const id = `${registry.generation}.op-1`;
    expect(registry.reserveReview(id, 'sub-1')).toBe('reserved');
    expect(registry.reserveReview(id, 'sub-1')).toBe('existing');
    expect(registry.stats().identities).toBe(1);
  });

  it('a review ID with another submission, or with none, is REQUEST_CONFLICT', () => {
    const registry = new OperationRegistry<string>();
    const id = `${registry.generation}.op-1`;
    registry.reserveReview(id, 'sub-1');
    expect(thrown(() => registry.reserveReview(id, 'sub-2'))).toBeInstanceOf(RequestConflictError);
    expect(thrown(() => registry.reserveReview(id))).toBeInstanceOf(RequestConflictError);
  });

  it('a spent review answers expired for its submission, and its ID never runs', () => {
    const registry = new OperationRegistry<string>();
    const id = `${registry.generation}.op-1`;
    registry.reserveReview(id, 'sub-1');
    registry.release(id);
    expect(thrown(() => registry.reserveReview(id, 'sub-1'))).toBeInstanceOf(OperationExpiredError);
    // Another submission is still a conflict first: the order is conflict, then expired.
    expect(thrown(() => registry.reserveReview(id, 'sub-2'))).toBeInstanceOf(RequestConflictError);
    expect(thrown(() => registry.admit(id, 'd1'))).toBeInstanceOf(OperationExpiredError);
  });

  it('an ID a run holds is a conflict for a review, whatever the submission', () => {
    const registry = new OperationRegistry<string>();
    const id = `${registry.generation}.op-1`;
    registry.admit(id, 'd1');
    expect(thrown(() => registry.reserveReview(id, 'sub-1'))).toBeInstanceOf(RequestConflictError);
  });
});

describe('client operation IDs: claims, generation parts and gated-call IDs', () => {
  it('lets only the claim take a waiting review’s ID', () => {
    const registry = new OperationRegistry<string>();
    const id = `${registry.generation}.op-1`;
    registry.reserveReview(id, 'sub-1');
    expect(thrown(() => registry.admit(id, 'other code'))).toBeInstanceOf(RequestConflictError);
    expect(registry.lookup(id)).toEqual({ kind: 'pending' });
    expect(registry.admit(id, 'approved code', { claim: true })).toEqual({ kind: 'new' });
    expect(registry.lookup(id)).toEqual({ kind: 'active' });
  });

  it('refuses a client ID whose generation part is not a generation, and does not repeat it', () => {
    const registry = new OperationRegistry<string>();
    const long = `${'x'.repeat(500)}.op-1`;
    const error = thrown(() => registry.checkClientId(long));
    expect(error).toBeInstanceOf(InvalidOperationIdError);
    expect((error as Error).message).not.toContain('xxxx');
    expect(thrown(() => registry.checkClientId('short.op-1'))).toBeInstanceOf(
      InvalidOperationIdError
    );
    // A well-formed generation of another runtime is expired, not malformed.
    expect(thrown(() => registry.checkClientId('ABCDEFGHIJ.op-1'))).toBeInstanceOf(
      OperationExpiredError
    );
  });

  it('makes gated-call IDs that no client ID can take', () => {
    const registry = new OperationRegistry<string>();
    const tool = registry.newToolOperationId();
    expect(tool.startsWith(`${registry.generation}~`)).toBe(true);
    expect(thrown(() => registry.checkClientId(tool))).toBeInstanceOf(InvalidOperationIdError);
  });
});

describe('kept outcomes: eviction and dropping', () => {
  it('evicts an outcome another place still holds before one that is its result’s only holder', () => {
    const registry = new OperationRegistry<string>({ limits: { kept: 2 }, sizeOf: () => 1 });
    for (const id of ['headless', 'tab-1', 'tab-2']) registry.admit(id, 'd');
    registry.settle('headless', 'h', true, false);
    registry.settle('tab-1', 't1', true, true);
    registry.settle('tab-2', 't2', true, true);
    expect(registry.lookup('headless')).toEqual({ kind: 'settled', outcome: 'h' });
    expect(registry.lookup('tab-1')).toEqual({ kind: 'expired' });
    expect(registry.lookup('tab-2')).toEqual({ kind: 'settled', outcome: 't2' });
  });

  it('drops the kept outcomes a match names, keeps their identities and counts them', () => {
    const registry = new OperationRegistry<string>();
    for (const id of ['a', 'b', 'c']) {
      registry.admit(id, 'd');
      registry.settle(id, id, true);
    }
    expect(registry.dropKept((outcome) => outcome !== 'b')).toBe(2);
    expect(registry.lookup('a')).toEqual({ kind: 'expired' });
    expect(registry.lookup('b')).toEqual({ kind: 'settled', outcome: 'b' });
    expect(registry.stats().kept).toBe(1);
    expect(thrown(() => registry.admit('a', 'd'))).toBeInstanceOf(OperationExpiredError);
  });
});
