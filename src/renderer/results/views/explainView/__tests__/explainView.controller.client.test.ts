/**
 * The Explain view's controller over a MongoDB explain: the plan model, the index offers its
 * findings make less the ones a collection's indexes cover, Create index, Compare candidates and
 * its cache. `createTestController` with one plain `deps` object, and no `vi.mock`.
 *
 * The rules and the ESR builder are under test in `src/shared/providers/plan/__tests__/`; this file
 * pins the controller's wiring: the `getIndexes` reads, the per-target members, the commands and
 * the override-over-derived profile cache. The profile write is a DIRECT `.mutate`, so a dispose
 * mid-profile cannot land a spurious `Profile failed` toast.
 *
 * All fixtures are module constants (the OOM identity rule).
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { indexesQuery } from '@renderer/data/queries/connections/connectionTree';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import {
  publishReviewedTabs,
  UNDER_REVIEW_RUN_HINT
} from '@renderer/features/aiActivity/reviewedTabs';
import { explainViewController } from '@renderer/results/views/explainView/explainView.controller';
import type { PlanIndexProposal } from '@shared/providers/plan/planFindings';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Module-constant fixtures (identity-stable).

/** Simple find with IXSCAN — efficient, has a rejected plan. */
const IXSCAN_EXPLAIN: Record<string, unknown> = {
  queryPlanner: {
    namespace: 'testdb.users',
    plannerVersion: '1',
    winningPlan: { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'email_1' } },
    rejectedPlans: [{ stage: 'COLLSCAN' }]
  },
  executionStats: {
    nReturned: 10,
    totalDocsExamined: 10,
    totalKeysExamined: 10,
    executionTimeMillis: 2,
    executionStages: { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'email_1' } }
  }
};

/** Full collection scan with an equality filter — yields an index suggestion. */
const COLLSCAN_EXPLAIN: Record<string, unknown> = {
  queryPlanner: {
    namespace: 'testdb.users',
    plannerVersion: '1',
    winningPlan: { stage: 'COLLSCAN', filter: { status: { $eq: 'active' } } },
    rejectedPlans: []
  },
  executionStats: {
    nReturned: 5,
    totalDocsExamined: 10000,
    totalKeysExamined: 0,
    executionTimeMillis: 120,
    executionStages: { stage: 'COLLSCAN', filter: { status: { $eq: 'active' } } }
  }
};

/** The richer allPlansExecution payload a profile run returns. */
const PROFILE_RESULT: Record<string, unknown> = {
  queryPlanner: {
    namespace: 'testdb.users',
    winningPlan: { stage: 'COLLSCAN' },
    rejectedPlans: []
  },
  executionStats: { allPlansExecution: [] }
};

/**
 * The `$cursor` stage of an aggregation explain: a COLLSCAN with an equality filter, so the
 * suggestion generator reaches its `$lookup` block at all. The filter is needed:
 * `generateIndexSuggestions` (`helpers.ts`) returns early when the base query has neither a filter
 * nor a sort, so a `$lookup` suggestion is unreachable for an otherwise-indexed pipeline.
 */
const AGG_CURSOR_STAGE = {
  $cursor: {
    queryPlanner: {
      namespace: 'testdb.users',
      winningPlan: { stage: 'COLLSCAN', filter: { status: { $eq: 'active' } } },
      rejectedPlans: []
    },
    executionStats: {
      nReturned: 5,
      totalDocsExamined: 10000,
      totalKeysExamined: 0,
      executionTimeMillis: 120,
      executionStages: { stage: 'COLLSCAN', filter: { status: { $eq: 'active' } } }
    }
  }
};

/**
 * An aggregation explain yielding TWO suggestions: `users.status` (the current collection) and
 * `orders.userId` (a CROSS-COLLECTION `$lookup` target). This is the fixture the cross-collection
 * filter exists for: the target's own indexes decide whether its row shows. Two suggestions on two
 * collections also keep the halves separable: covering one must not hide the other.
 */
const LOOKUP_EXPLAIN: Record<string, unknown> = {
  explainVersion: '1',
  stages: [
    AGG_CURSOR_STAGE,
    { $lookup: { from: 'orders', localField: '_id', foreignField: 'userId', as: 'orders' } }
  ]
};

/** Two `$lookup`s onto the SAME collection — one target, one subscription (the dedup claim). */
const DOUBLE_LOOKUP_EXPLAIN: Record<string, unknown> = {
  explainVersion: '1',
  stages: [
    AGG_CURSOR_STAGE,
    { $lookup: { from: 'orders', localField: '_id', foreignField: 'userId', as: 'a' } },
    { $lookup: { from: 'orders', localField: 'ref', foreignField: 'refId', as: 'b' } }
  ]
};

function makeDeps() {
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const openRegistry = vi.fn();
  const executePreview = vi.fn(
    async (_vars: unknown): Promise<{ success: boolean; result?: unknown; error?: string }> => ({
      success: true,
      result: PROFILE_RESULT
    })
  );
  /**
   * `connectionTree.getIndexes`, olas-owned, so it is a FETCHER here. It answers per collection, so
   * a case can give the current collection and a `$lookup` target different index lists (the whole
   * point of the stage). Each `createTestController` builds an isolated root, so one case's cached
   * answer cannot leak into the next.
   */
  const indexesByCollection: Record<string, unknown[]> = {};
  const getIndexes = vi.fn(
    async (input: { connectionId: string; dbName: string; collectionName: string }) =>
      indexesByCollection[input.collectionName] ?? []
  );
  const deps = {
    trpc: {
      tab: { executePreview: { mutate: executePreview } },
      connectionTree: { getIndexes: { query: getIndexes } }
    },
    toast,
    modals: { openRegistry },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  } as unknown as Record<string, unknown>;
  return { deps, toast, openRegistry, executePreview, getIndexes, indexesByCollection };
}

interface SetupInputs {
  data?: Record<string, unknown>;
  connectionId?: string;
  connectionName?: string;
  dbName?: string;
  collectionName?: string;
  tabId?: string;
  code?: string;
  /** Seeded BEFORE the input pushes, so the first `getIndexes` fetch already answers it. */
  indexes?: Record<string, unknown[]>;
}

const BASE: SetupInputs = {
  connectionId: 'conn-1',
  connectionName: 'Local',
  dbName: 'testdb',
  collectionName: 'users'
};

/** Construct and push the standard inputs. Pass `undefined` fields explicitly to omit. */
function setup(inputs: SetupInputs = {}) {
  const h = makeDeps();
  Object.assign(h.indexesByCollection, inputs.indexes ?? {});
  const c = createTestController(explainViewController, {
    deps: h.deps as never,
    props: undefined
  });
  const merged = { ...BASE, ...inputs };
  c.api.setData(merged.data ?? {});
  c.api.setConnectionId(merged.connectionId);
  c.api.setConnectionName(merged.connectionName);
  c.api.setDbName(merged.dbName);
  c.api.setCollectionName(merged.collectionName);
  if (merged.tabId !== undefined) c.api.setTabId(merged.tabId);
  if (merged.code !== undefined) c.api.setCode(merged.code);
  return { c, ...h };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** The indexes the plan's findings offer, one for each command, in the strip's order. */
function offersOf(c: {
  api: { planView: { findings: { value: Array<{ actions: unknown[] }> } } };
}) {
  const seen = new Set<string>();
  const out: PlanIndexProposal[] = [];
  for (const finding of c.api.planView.findings.value) {
    for (const action of finding.actions as Array<{
      sql?: string;
      createIndex?: PlanIndexProposal;
    }>) {
      if (!action.createIndex || !action.sql || seen.has(action.sql)) continue;
      seen.add(action.sql);
      out.push(action.createIndex);
    }
  }
  return out;
}

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

describe('explainViewController', () => {
  beforeEach(() => vi.clearAllMocks());

  describe('the plan model', () => {
    it('reads a MongoDB explain as a plan model, with its findings on the plan view', () => {
      const { c } = setup({ data: COLLSCAN_EXPLAIN });
      expect(c.api.planModel.value?.summary.engine).toBe('mongodb');
      expect(c.api.planView.findings.value.map((f) => f.ruleId)).toContain('mg.collscan');
      expect(c.api.planView.columns.value.mongodb).toEqual({ examined: false, keys: false });
      c.dispose();
    });

    it('exposes the rejected plans', () => {
      const { c } = setup({ data: IXSCAN_EXPLAIN });
      expect(c.api.planView.rejected.value.map((p) => p.root.kind)).toEqual(['COLLSCAN']);
      c.dispose();
    });
  });

  // The index offers: the getIndexes subscription feeds the filter.
  describe('the index offers', () => {
    it('suggests an index for a COLLSCAN and hides it once the collection‘s indexes cover it', async () => {
      const { c } = setup({ data: COLLSCAN_EXPLAIN });
      // Before the fetch settles the filter runs on its `_id_` fallback, so the suggestion
      // shows — the state the panel paints on the first frame.
      expect(offersOf(c).length).toBeGreaterThan(0);
      expect(offersOf(c)[0]!.keys).toHaveProperty('status');
      await flush();
      expect(offersOf(c).length).toBeGreaterThan(0); // the empty list changes nothing
      c.dispose();

      // Same explain against a collection that already has `{ status: 1 }` — the suggestion
      // is gone once the subscription resolves. Red if the `createQuery` is dropped (this read is
      // not on the bridge push, and nothing else supplies it).
      const covered = setup({
        data: COLLSCAN_EXPLAIN,
        indexes: { users: [{ key: { status: 1 }, name: 'status_1' }] }
      });
      await flush();
      expect(offersOf(covered.c)).toEqual([]);
      expect(covered.getIndexes).toHaveBeenCalledWith(
        { connectionId: 'conn-1', dbName: 'testdb', collectionName: 'users' },
        expect.anything()
      );
      covered.c.dispose();
    });

    it('does not read indexes at all until a connection, database AND collection are known', () => {
      // `enabled: Boolean(connectionId && dbName && collectionName)`. Also
      // the reason the key thunk can assert non-null: olas only evaluates it while enabled.
      const { c, getIndexes } = setup({ data: COLLSCAN_EXPLAIN, collectionName: undefined });
      expect(getIndexes).not.toHaveBeenCalled();
      c.dispose();
    });
  });

  // The cross-collection ($lookup) filter. The row is a presenter and `indexSuggestions` arrives
  // filtered.
  //
  // `target === current` in the target filter is not forced by a test: without it the current
  // collection also becomes a member, but the member keys to the same triple as the controller's
  // own subscription, so it shares the one cache entry and fetches nothing extra, and the filter
  // short-circuits `suggestion.collection === current` before it consults the map. It stays because
  // it says what the loop means.
  describe('cross-collection suggestions', () => {
    it('shows a $lookup suggestion until its TARGET collection turns out to cover it', async () => {
      // Uncovered target: both suggestions stay after the fetches settle.
      const open = setup({ data: LOOKUP_EXPLAIN });
      expect(offersOf(open.c).map((s) => s.collection)).toEqual(['users', 'orders']);
      await flush();
      expect(offersOf(open.c).map((s) => s.collection)).toEqual(['users', 'orders']);
      expect(open.getIndexes).toHaveBeenCalledWith(
        { connectionId: 'conn-1', dbName: 'testdb', collectionName: 'orders' },
        expect.anything()
      );
      open.c.dispose();

      // Covered target: shown on the first frame (nothing resolved yet — the row's
      // `if (!targetIndexes) return false`), gone once the member's fetch lands. The
      // current collection's own suggestion is untouched, which is the halves staying
      // separate: `users` indexes cannot hide an `orders` suggestion and vice versa.
      const covered = setup({
        data: LOOKUP_EXPLAIN,
        indexes: { orders: [{ key: { userId: 1 }, name: 'userId_1' }] }
      });
      expect(offersOf(covered.c).map((s) => s.collection)).toEqual(['users', 'orders']);
      await flush();
      expect(offersOf(covered.c).map((s) => s.collection)).toEqual(['users']);
      covered.c.dispose();

      // The mirror: covering the CURRENT collection drops only its own suggestion.
      const currentCovered = setup({
        data: LOOKUP_EXPLAIN,
        indexes: { users: [{ key: { status: 1 }, name: 'status_1' }] }
      });
      await flush();
      expect(offersOf(currentCovered.c).map((s) => s.collection)).toEqual(['orders']);
      currentCovered.c.dispose();
    });

    it('subscribes ONE target per distinct collection, not one per suggestion', async () => {
      // Two `$lookup`s onto `orders` → three suggestions, one member, one fetch. react-query
      // deduped identical keys across rows; the collection dedupes by key instead.
      const { c, getIndexes } = setup({ data: DOUBLE_LOOKUP_EXPLAIN });
      await flush();
      expect(offersOf(c)).toHaveLength(3);
      const orderFetches = getIndexes.mock.calls.filter(
        (call) => (call[0] as { collectionName: string }).collectionName === 'orders'
      );
      expect(orderFetches).toHaveLength(1);
      c.dispose();
    });

    it('keys targets on the connection + database, not the collection name alone', async () => {
      // The trap a name-only key would fall into: the same collection name on another
      // database must NOT reuse the first answer. `orders` is covered in `testdb` only, so
      // moving the tab to `otherdb` brings the suggestion back.
      const { c, getIndexes } = setup({
        data: LOOKUP_EXPLAIN,
        indexes: { orders: [{ key: { userId: 1 }, name: 'userId_1' }] }
      });
      await flush();
      expect(offersOf(c).map((s) => s.collection)).toEqual(['users']);

      // Answer for the new database: no covering index there.
      getIndexes.mockImplementation(async (input) =>
        input.dbName === 'testdb' && input.collectionName === 'orders'
          ? [{ key: { userId: 1 }, name: 'userId_1' }]
          : []
      );
      c.api.setDbName('otherdb');
      await flush();
      expect(getIndexes).toHaveBeenCalledWith(
        { connectionId: 'conn-1', dbName: 'otherdb', collectionName: 'orders' },
        expect.anything()
      );
      expect(offersOf(c).map((s) => s.collection)).toEqual(['users', 'orders']);
      c.dispose();
    });

    it('keeps a $lookup target the CURRENT collection happens to index, and releases it with the lookup', async () => {
      // Stage one judges suggestions against the current collection's index list, so it may only
      // judge suggestions ABOUT that collection. If it filtered every one of them, an unrelated
      // index on `users.userId` would hide the `orders.userId` suggestion (a different collection's
      // index list answering "already covered") and take the target's subscription with it.
      // `orders` is judged by its OWN indexes, at stage two.
      const { c, getIndexes } = setup({
        data: LOOKUP_EXPLAIN,
        indexes: { users: [{ key: { userId: 1 }, name: 'userId_1' }] }
      });
      await flush();
      expect(offersOf(c).map((s) => s.collection)).toContain('orders');
      const fetched = getIndexes.mock.calls.map(
        (call) => (call[0] as { collectionName: string }).collectionName
      );
      expect(fetched).toContain('orders');

      // It stays subscribed while its row is on screen — an index push for the TARGET is what
      // makes the row disappear, so it has to be listening for one.
      getIndexes.mockClear();
      indexesQuery.invalidate('conn-1', 'testdb', 'orders');
      await flush();
      expect(getIndexes).toHaveBeenCalled();

      // And the release: a result with no `$lookup` in it has no target, so the subscription
      // goes. Deriving targets from `allIndexSuggestions` would have kept it for ever,
      // refetching on every index push for a row nobody can see.
      getIndexes.mockClear();
      c.api.setData({});
      await flush();
      expect(offersOf(c).some((s) => s.collection === 'orders')).toBe(false);
      indexesQuery.invalidate('conn-1', 'testdb', 'orders');
      await flush();
      expect(getIndexes).not.toHaveBeenCalled();
      c.dispose();
    });

    it('subscribes no target while the current collection is unknown', async () => {
      // `isCrossCollection = currentCollection !== undefined && …`: with no current
      // collection no row filtered itself, so no target is fetched here either — and the
      // suggestion shows regardless of what `orders` contains.
      const { c, getIndexes } = setup({
        data: LOOKUP_EXPLAIN,
        collectionName: undefined,
        indexes: { orders: [{ key: { userId: 1 }, name: 'userId_1' }] }
      });
      await flush();
      expect(getIndexes).not.toHaveBeenCalled();
      expect(offersOf(c).map((s) => s.collection)).toEqual(['users', 'orders']);
      c.dispose();
    });

    it('drops a target subscription when its suggestion disappears', async () => {
      // The member's lifetime is the target's presence in the source: a fresh explain with no
      // `$lookup` disposes it. Observed through a refetch that does not happen: with the member
      // gone, invalidating the entry cannot fetch (nothing subscribes it).
      const { c, getIndexes } = setup({ data: LOOKUP_EXPLAIN });
      await flush();
      expect(getIndexes).toHaveBeenCalledTimes(2); // users + orders
      c.api.setData(COLLSCAN_EXPLAIN);
      await flush();
      getIndexes.mockClear();
      indexesQuery.invalidate('conn-1', 'testdb', 'orders');
      await flush();
      expect(getIndexes).not.toHaveBeenCalled();
      c.dispose();
    });
  });

  describe('onCreateIndex', () => {
    it('opens the create-index registry modal with the suggestion props', () => {
      const { c, openRegistry } = setup({ data: COLLSCAN_EXPLAIN });
      c.api.onCreateIndex({ collection: 'users', keys: { status: 1 } });
      expect(openRegistry).toHaveBeenCalledTimes(1);
      expect(openRegistry).toHaveBeenCalledWith('create-index', {
        connectionId: 'conn-1',
        connectionName: 'Local',
        dbName: 'testdb',
        collectionName: 'users',
        initialKeys: { status: 1 }
      });
      c.dispose();
    });

    it('does not open the modal when connectionId is missing', () => {
      const { c, openRegistry } = setup({ data: COLLSCAN_EXPLAIN, connectionId: undefined });
      c.api.onCreateIndex({ collection: 'users', keys: { status: 1 } });
      expect(openRegistry).not.toHaveBeenCalled();
      c.dispose();
    });

    it('does not open the modal when dbName is missing', () => {
      const { c, openRegistry } = setup({ data: COLLSCAN_EXPLAIN, dbName: undefined });
      c.api.onCreateIndex({ collection: 'users', keys: { status: 1 } });
      expect(openRegistry).not.toHaveBeenCalled();
      c.dispose();
    });

    it('does not open the modal when connectionName is missing', () => {
      const { c, openRegistry } = setup({ data: COLLSCAN_EXPLAIN, connectionName: undefined });
      c.api.onCreateIndex({ collection: 'users', keys: { status: 1 } });
      expect(openRegistry).not.toHaveBeenCalled();
      c.dispose();
    });
  });

  describe('canCreateIndex', () => {
    it('is true when connectionId, dbName and connectionName are all set', () => {
      const { c } = setup({ data: IXSCAN_EXPLAIN });
      expect(c.api.canCreateIndex.value).toBe(true);
      c.dispose();
    });

    it('is false when connectionId is missing', () => {
      const { c } = setup({ data: IXSCAN_EXPLAIN, connectionId: undefined });
      expect(c.api.canCreateIndex.value).toBe(false);
      c.dispose();
    });
  });

  // Compare candidates (allPlansExecution on demand).
  describe('compare candidates', () => {
    it('canProfileCandidates is true, hasProfiledCandidates false, when tab + code + connection present', () => {
      const { c } = setup({ data: IXSCAN_EXPLAIN, tabId: 'tab-1', code: 'db.users.find()' });
      expect(c.api.canProfileCandidates.value).toBe(true);
      expect(c.api.hasProfiledCandidates.value).toBe(false);
      c.dispose();
    });

    it('canProfileCandidates is false when tabId or code is missing', () => {
      const { c } = setup({ data: IXSCAN_EXPLAIN, code: 'db.users.find()' });
      expect(c.api.canProfileCandidates.value).toBe(false);
      c.dispose();
    });

    it('canProfileCandidates is false and isProfiling true while a profile is in flight', async () => {
      const { c, executePreview } = setup({
        data: IXSCAN_EXPLAIN,
        tabId: 'tab-1',
        code: 'db.users.find()'
      });
      const gate = deferred<{ success: boolean; result?: unknown }>();
      executePreview.mockReturnValueOnce(gate.promise);
      const p = c.api.onProfileCandidates();
      expect(c.api.isProfiling.value).toBe(true);
      expect(c.api.canProfileCandidates.value).toBe(false);
      gate.resolve({ success: true, result: PROFILE_RESULT });
      await p;
      expect(c.api.isProfiling.value).toBe(false);
      c.dispose();
    });

    it('onProfileCandidates fetches allPlansExecution, caches, and a second call is a cache hit', async () => {
      const { c, executePreview } = setup({
        data: IXSCAN_EXPLAIN,
        tabId: 'tab-1',
        code: 'db.users.find()'
      });
      await c.api.onProfileCandidates();
      expect(executePreview).toHaveBeenCalledTimes(1);
      expect(executePreview.mock.calls[0]![0]).toMatchObject({
        explain: true,
        explainVerbosity: 'allPlansExecution'
      });
      expect(c.api.hasProfiledCandidates.value).toBe(true);

      await c.api.onProfileCandidates();
      expect(executePreview).toHaveBeenCalledTimes(1); // cache hit — no second fetch
      c.dispose();
    });

    it('toasts an error when the profile mutation throws', async () => {
      const { c, executePreview, toast } = setup({
        data: IXSCAN_EXPLAIN,
        tabId: 'tab-1',
        code: 'db.users.find()'
      });
      executePreview.mockRejectedValueOnce(new Error('network down'));
      await c.api.onProfileCandidates();
      expect(toast.error).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ detail: expect.stringContaining('network down') })
      );
      c.dispose();
    });

    it('toasts an error when the profile result carries a server error', async () => {
      const { c, executePreview, toast } = setup({
        data: IXSCAN_EXPLAIN,
        tabId: 'tab-1',
        code: 'db.users.find()'
      });
      executePreview.mockResolvedValueOnce({ success: false, error: 'bad pipeline' });
      await c.api.onProfileCandidates();
      expect(toast.error).toHaveBeenCalledWith('Profile failed', { detail: 'bad pipeline' });
      expect(c.api.hasProfiledCandidates.value).toBe(false);
      c.dispose();
    });

    // Profiling runs the code, so a write in it ran before the approval.
    it('onProfileCandidates sends nothing for a tab under review, and shows the Run hint', async () => {
      const { c, executePreview, toast } = setup({
        data: IXSCAN_EXPLAIN,
        tabId: 'tab-1',
        code: 'db.users.find()'
      });
      publishReviewedTabs(new Set(['tab-1']));
      try {
        await c.api.onProfileCandidates();
        expect(executePreview).not.toHaveBeenCalled();
        expect(toast.info).toHaveBeenCalledWith(UNDER_REVIEW_RUN_HINT);
      } finally {
        publishReviewedTabs(new Set());
      }
      await c.api.onProfileCandidates();
      expect(executePreview).toHaveBeenCalledTimes(1);
      expect(executePreview.mock.calls[0]![0]).toMatchObject({ tabId: 'tab-1' });
      c.dispose();
    });

    it('onProfileCandidates is a no-op when tabId or code is missing', async () => {
      const { c, executePreview } = setup({ data: IXSCAN_EXPLAIN });
      await c.api.onProfileCandidates();
      expect(executePreview).not.toHaveBeenCalled();
      c.dispose();
    });
  });

  describe('the allPlansData cache', () => {
    it('a fresh data prop invalidates the stale profile; the same data keeps it', async () => {
      const { c } = setup({ data: IXSCAN_EXPLAIN, tabId: 'tab-1', code: 'db.users.find()' });
      await c.api.onProfileCandidates();
      expect(c.api.hasProfiledCandidates.value).toBe(true);

      // Re-push the SAME data object — the profile is still valid.
      c.api.setData(IXSCAN_EXPLAIN);
      expect(c.api.hasProfiledCandidates.value).toBe(true);

      // A toolbar re-explain hands a NEW data object — the profile auto-invalidates.
      c.api.setData(COLLSCAN_EXPLAIN);
      expect(c.api.hasProfiledCandidates.value).toBe(false);
      c.dispose();
    });
  });

  // The reported decision: direct .mutate, no spurious toast on dispose.
  describe('dispose mid-profile (direct .mutate)', () => {
    it('does not toast when the controller disposes before the profile settles', async () => {
      const { c, executePreview, toast } = setup({
        data: IXSCAN_EXPLAIN,
        tabId: 'tab-1',
        code: 'db.users.find()'
      });
      const gate = deferred<{ success: boolean; result?: unknown }>();
      executePreview.mockReturnValueOnce(gate.promise);
      const p = c.api.onProfileCandidates();
      // Switch result views mid-profile — the controller disposes.
      c.dispose();
      // The real request still settles (a direct .mutate is not aborted by dispose).
      gate.resolve({ success: true, result: PROFILE_RESULT });
      await p;
      // A `mutateAsync` does not toast on unmount; neither do we — and
      // crucially there is NO `Profile failed: Superseded` abort toast (which a
      // mutation `run()` dispose-reject would have produced).
      expect(toast.error).not.toHaveBeenCalled();
    });
  });
});

describe('explainViewController — a tab whose profile is gone', () => {
  it('reads no index, and offers neither Compare candidates nor Create index', async () => {
    const h = makeDeps();
    const c = createTestController(explainViewController, {
      deps: h.deps as never,
      props: undefined
    });
    // The loaded profile list lacks `conn-1`: it was deleted.
    profilesQuery.setData(() => []);
    c.api.setData(COLLSCAN_EXPLAIN);
    c.api.setConnectionId('conn-1');
    c.api.setConnectionName('Local');
    c.api.setDbName('testdb');
    c.api.setCollectionName('users');
    c.api.setTabId('tab-1');
    c.api.setCode('db.users.find({ age: 1 })');
    await flush();

    expect(h.getIndexes).not.toHaveBeenCalled();
    expect(c.api.canProfileCandidates.value).toBe(false);
    expect(c.api.canCreateIndex.value).toBe(false);
    await c.api.onProfileCandidates();
    expect(h.executePreview).not.toHaveBeenCalled();

    // The profile is there again (a retarget): the reads come back.
    profilesQuery.setData(() => [{ id: 'conn-1', name: 'Local' }] as never);
    await flush();
    expect(h.getIndexes).toHaveBeenCalled();
    expect(c.api.canProfileCandidates.value).toBe(true);
    c.dispose();
  });
});
