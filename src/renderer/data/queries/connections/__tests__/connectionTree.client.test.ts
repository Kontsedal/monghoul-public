/**
 * Two properties of the status poll, both carried by query spec fields, so either could be
 * deleted without anything else noticing.
 *
 * 1. **The 30s cadence.** `refetchInterval: 30_000` is the only thing that notices a connection
 *    dropping without a server push. Dropping it leaves a dot that is correct until the first push
 *    and stale afterwards, which no other test can see.
 * 2. **The poll stops when the sidebar goes away.** Hiding the sidebar unmounts it, and the olas
 *    equivalent is the entry losing its last subscriber. A poll that outlived the sidebar would
 *    keep firing every 30 seconds for the life of the window, silently.
 *
 * `staleTime: 10_000` is asserted through its user-visible consequence: showing the sidebar again
 * within the window costs no request, and past it re-reads. A bare `createRoot` applies no
 * `defaultQueryOptions`, so olas's built-in `staleTime: 0` governs when the field is dropped, and
 * the inside-the-window case fails then. The 15s case gates the other direction: the window is
 * ~10s rather than the app-wide 5 minutes a reader might "tidy" it into.
 *
 * The harness models the app's lifetimes: one root per window, never disposed, with the sidebar
 * attached and detached as a *session* (`useSession` → `appController.attachFeature` →
 * `ctx.attach`). A fresh root per show would re-fetch every time whatever the `staleTime` said,
 * because each root owns its own cache, and the staleness cases would test nothing.
 */
import { createQuery, createRoot, defineController, queryEngine } from '@kontsedal/olas-core';
import {
  connectionStatusesQuery,
  pinnedCollectionsQuery
} from '@renderer/data/queries/connections/connectionTree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function makeSidecar() {
  const query = vi.fn(async () => ({ 'conn-1': 'online' as const }));
  return { query, deps: { trpc: { connectionTree: { getConnectionStatuses: { query } } } } };
}

/** The sidebar's half: one subscription to the status map. */
const statusesController = defineController((ctx) => ({
  statuses: createQuery(ctx, connectionStatusesQuery, { key: () => [] as [] })
}));

/** Stands in for `appController`: a persistent root that can attach and detach sessions. */
const hostController = defineController((ctx) => ({
  showSidebar: () => {
    const { api, dispose } = ctx.attach(statusesController, undefined);
    return [api, dispose] as const;
  }
}));

function mountWindow(deps: unknown) {
  const root = createRoot(hostController, { deps: deps as never, queries: queryEngine() });
  return {
    root,
    /** Returns the session's dispose, which is "hide the sidebar". */
    showSidebar: () => root.api.showSidebar()[1]
  };
}

let window_: ReturnType<typeof mountWindow> | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  window_ = null;
});

afterEach(() => {
  window_?.root.dispose();
  vi.useRealTimers();
});

describe('connectionStatusesQuery', () => {
  it('polls every 30 seconds while the sidebar holds it', async () => {
    const sidecar = makeSidecar();
    window_ = mountWindow(sidecar.deps);
    window_.showSidebar();

    await vi.advanceTimersByTimeAsync(0);
    expect(sidecar.query).toHaveBeenCalledTimes(1);

    // Just short of the gap, then across it: the pair fails on any other cadence.
    await vi.advanceTimersByTimeAsync(29_000);
    expect(sidecar.query).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(sidecar.query).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(sidecar.query).toHaveBeenCalledTimes(3);
  });

  it('stops polling once the sidebar is hidden', async () => {
    const sidecar = makeSidecar();
    window_ = mountWindow(sidecar.deps);
    const hide = window_.showSidebar();

    await vi.advanceTimersByTimeAsync(0);
    expect(sidecar.query).toHaveBeenCalledTimes(1);

    hide();

    await vi.advanceTimersByTimeAsync(120_000);
    expect(sidecar.query).toHaveBeenCalledTimes(1);
  });

  it('costs no request when the sidebar is re-shown inside the 10s staleTime', async () => {
    const sidecar = makeSidecar();
    window_ = mountWindow(sidecar.deps);
    const hide = window_.showSidebar();
    await vi.advanceTimersByTimeAsync(0);
    expect(sidecar.query).toHaveBeenCalledTimes(1);
    hide();

    window_.showSidebar();
    await vi.advanceTimersByTimeAsync(0);

    expect(sidecar.query).toHaveBeenCalledTimes(1);
  });

  it('re-reads statuses when the sidebar is re-shown after the 10s staleTime', async () => {
    const sidecar = makeSidecar();
    window_ = mountWindow(sidecar.deps);
    const hide = window_.showSidebar();
    await vi.advanceTimersByTimeAsync(0);
    hide();

    // 15s later — stale under this query's 10s, and still fresh under the app root's
    // 5-minute default, which is the value this case exists to rule out.
    await vi.advanceTimersByTimeAsync(15_000);
    window_.showSidebar();
    await vi.advanceTimersByTimeAsync(0);

    expect(sidecar.query).toHaveBeenCalledTimes(2);
  });
});

describe('pinnedCollectionsQuery', () => {
  it('keeps the MongoDB pins only, until the sidebar shows PostgreSQL pins', async () => {
    const mongo = {
      id: 'p1',
      connectionId: 'c1',
      dbName: 'shop',
      collectionName: 'orders',
      pinnedAt: '2026-10-21T00:00:00.000Z'
    };
    const postgresql = {
      id: 'pp:1',
      connectionId: 'pg1',
      providerId: 'postgresql',
      displayName: 'sales.orders',
      state: 'unknown'
    };
    const query = vi.fn(async () => [mongo, postgresql]);
    const reader = defineController((ctx) => ({
      pins: createQuery(ctx, pinnedCollectionsQuery, { key: () => [] as [] })
    }));
    const root = createRoot(reader, {
      deps: { trpc: { providerCatalog: { listPins: { query } } } } as never,
      queries: queryEngine()
    });
    expect(await root.api.pins.firstValue()).toEqual([mongo]);
    root.dispose();
  });
});
