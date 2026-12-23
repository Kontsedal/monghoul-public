import { createQuery, defineController, defineQuery } from '@kontsedal/olas-core';
import { QUERY_DEFAULTS } from '@renderer/data/queries/defaults';
import { createAppEvents } from '@renderer/platform/events';
import { createAppRoot } from '@renderer/root';
import { describe, expect, it, vi } from 'vitest';

describe('olas foundation', () => {
  it('constructs a root and disposes it cleanly', () => {
    const root = createAppRoot();
    expect(root.api.ready).toBe(true);
    expect(() => root.dispose()).not.toThrow();
    // dispose is documented as idempotent: a second call must be a no-op.
    expect(() => root.dispose()).not.toThrow();
  });

  it('reports idle immediately — Phase 0 issues no queries or mutations', async () => {
    const root = createAppRoot();
    await expect(root.waitForIdle()).resolves.toBeUndefined();
    root.dispose();
  });
});

describe('QUERY_DEFAULTS', () => {
  // Pins the app's query defaults. olas's per-query built-ins are staleTime: 0 / retry: 0, so if
  // these values drift the whole app quietly refetches on every subscribe and stops retrying, a
  // behavior change that produces no type error.
  it('matches the react-query config it replaces', () => {
    expect(QUERY_DEFAULTS.staleTime).toBe(5 * 60 * 1000);
    expect(QUERY_DEFAULTS.retry).toBe(1);
    expect(QUERY_DEFAULTS.refetchOnWindowFocus).toBe(false);
  });

  /**
   * The one value that differs between a test run and a shipped build, pinned so it cannot silently
   * widen. Zeroing the backoff saves suite time (see `defaults.ts`), but it must stay scoped to
   * Vitest: a real build wants olas's `1000 * 2 ** attempt`, because a server that just failed
   * should not be hammered again in the same tick.
   *
   * `MODE` is `'test'` here by construction, so the second arm documents the production shape
   * rather than executing. If the guard in `defaults.ts` were ever dropped, the first expectation
   * fails.
   */
  it('zeroes the retry backoff under Vitest, and only under Vitest', () => {
    if (import.meta.env.MODE === 'test') {
      expect(QUERY_DEFAULTS.retryDelay).toBe(0);
    } else {
      expect(QUERY_DEFAULTS.retryDelay).toBeUndefined();
    }
    // The count is not part of the override: retries still happen, they just do not wait.
    expect(QUERY_DEFAULTS.retry).toBe(1);
  });
});

describe('app event bus', () => {
  it('gives every declared event an independent emitter', () => {
    const events = createAppEvents();
    const names = Object.keys(events);
    expect(names.length).toBeGreaterThan(0);
    // Distinct emitter identities: a shared instance would cross-wire events.
    expect(new Set(Object.values(events)).size).toBe(names.length);
    for (const [name, emitter] of Object.entries(events)) {
      expect(typeof emitter.emit, name).toBe('function');
      expect(typeof emitter.on, name).toBe('function');
    }
  });

  it('delivers a payload to a subscriber and stops after unsubscribe', () => {
    const events = createAppEvents();
    const seen: string[] = [];
    const off = events.navigateToCollection.on((t) => seen.push(t.collectionName));

    events.navigateToCollection.emit({
      connectionId: 'c1',
      dbName: 'db',
      collectionName: 'users'
    });
    expect(seen).toEqual(['users']);

    off();
    events.navigateToCollection.emit({
      connectionId: 'c1',
      dbName: 'db',
      collectionName: 'orders'
    });
    expect(seen).toEqual(['users']);
  });
});

// QUERY_DEFAULTS being correct (above) proves nothing on its own: the value has to actually reach
// the entries `createAppRoot` builds. These two queries state no staleTime and no retry, so any
// observed staleness or retry behavior can only have come from the root. That is the
// highest-risk kind of drift, because getting it wrong raises no type error.
const freshQuery = defineQuery({
  id: 'test.rootDefaults.fresh',
  key: () => [],
  fetcher: async () => 'value'
});

let attempts = 0;
const failingQuery = defineQuery({
  id: 'test.rootDefaults.retry',
  key: () => [],
  fetcher: async () => {
    attempts++;
    throw new Error('nope');
  }
});

const freshProbe = defineController((ctx) => ({ q: createQuery(ctx, freshQuery) }));
const failingProbe = defineController((ctx) => ({ q: createQuery(ctx, failingQuery) }));

describe('root defaultQueryOptions are in force', () => {
  it('a query with no staleTime inherits the root 5-minute staleTime', async () => {
    vi.useFakeTimers();
    try {
      const root = createAppRoot();
      const { api, dispose } = root.api.attachFeature(freshProbe, undefined);

      await vi.advanceTimersByTimeAsync(0);
      expect(api.q.data.value).toBe('value');
      // Would be `true` immediately under olas's built-in staleTime: 0.
      expect(api.q.isStale.value).toBe(false);

      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(api.q.isStale.value).toBe(false);
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(api.q.isStale.value).toBe(true);

      dispose();
      root.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * The invariant here is the retry **count**, which is what `QUERY_DEFAULTS` actually sets.
   * `QUERY_DEFAULTS` pins `retryDelay: 0` **under Vitest only**, so both attempts land in the same
   * tick and there is no delay for this test to observe. The count is the part this file exists to
   * prove reaches the root.
   *
   * The companion assertion below keeps the override honest: it must be test-scoped, so a
   * production build still gets olas's backoff.
   */
  it('a query with no retry inherits the root retry: 1 — two attempts, not three', async () => {
    vi.useFakeTimers();
    try {
      attempts = 0;
      const root = createAppRoot();
      const { api, dispose } = root.api.attachFeature(failingProbe, undefined);

      // `retryDelay: 0` under test, so the retry is not parked behind a timer.
      await vi.advanceTimersByTimeAsync(0);
      expect(attempts).toBe(2);

      // And it stops there: retry: 1, not 3 like TanStack's default.
      await vi.advanceTimersByTimeAsync(5000);
      expect(attempts).toBe(2);
      expect(api.q.status.value).toBe('error');

      dispose();
      root.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
