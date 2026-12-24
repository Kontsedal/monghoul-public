/**
 * The refresh mechanism the whole inverse bridge rests on. Many call sites go through
 * `refreshSidebarSection`, and most of them **await** it: a success toast, a modal close or a
 * state write happens next. If the awaited promise resolved before the data landed, every one of
 * those would silently run early.
 *
 * The helper is a plain `sidebarTreeQuery.invalidate(section)`, so the three things pinned here
 * are `invalidate`'s own contract, and the three that can break quietly:
 *
 * 1. **The await is real.** `invalidate` resolves after the triggered refetch has produced data,
 *    not immediately.
 * 2. **It is one fetch, not two.** For a subscribed entry `invalidate` issues exactly the one
 *    refetch; nothing joins or supersedes it.
 * 3. **It never rejects.** A sidecar hiccup must not turn a successful write into a failed one
 *    (the read error goes to the root `onError`). Before any root has subscribed, as in the app
 *    before the sidebar has ever been shown, it marks the entry stale and resolves immediately
 *    without fetching.
 *
 * The keyed sections are exercised too: a scoped refresh must not refetch its neighbours, since
 * the query is keyed per section so that one section can refresh alone.
 */

import { createQuery, createRoot, defineController, queryEngine } from '@kontsedal/olas-core';
import {
  refreshSidebarSection,
  SIDEBAR_SECTIONS,
  type SidebarSection,
  sidebarTreeQuery
} from '@renderer/data/queries/sidebarTree';
import type { TrpcClient } from '@renderer/platform/deps';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Per-section fetch counter. Each payload carries the call number, so a test can tell *which*
 * fetch's data a subscriber is holding, which is how the await is checked. `delayMs` keeps a
 * fetch in flight across a few microtasks.
 */
function makeSidecar(delayMs = 0) {
  const calls: SidebarSection[] = [];
  const getBySection = vi.fn(async (input: { section: SidebarSection }) => {
    const seq = calls.push(input.section);
    if (delayMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    return [{ id: `${input.section}-node`, seq }];
  });
  return {
    calls,
    getBySection,
    deps: { trpc: { sidebarTree: { getBySection: { query: getBySection } } } }
  };
}

/**
 * Errors the mounted root's sink saw, newest last. Reset per mount.
 *
 * Without an `onError` the root falls back to olas's own console dump, so the one case that makes
 * the read reject would print an `[olas] { kind: 'cache', … }` block plus a stack on a green run.
 * The app wires this same hook to `logger.error`; collecting it here is both quieter and
 * stronger, since the case can then assert the rejection actually reached a sink rather than
 * vanishing.
 */
let rootErrors: unknown[] = [];

/** A client no root registered: `bindFor` falls back to the query's own helpers, one root. */
const UNREGISTERED = {} as TrpcClient;

function mountSections(deps: unknown, sections: readonly SidebarSection[]) {
  rootErrors = [];
  const def = defineController((ctx) => ({
    subs: sections.map((section) =>
      createQuery(ctx, sidebarTreeQuery, { key: (): [SidebarSection] => [section] })
    )
  }));
  return createRoot(def, {
    deps: deps as never,
    onError: (err) => {
      rootErrors.push(err);
    },
    queries: queryEngine()
  });
}

let root: (ReturnType<typeof mountSections> & { dispose: () => void }) | null = null;

beforeEach(() => {
  root = null;
});

afterEach(() => {
  root?.dispose();
});

describe('sidebarTreeQuery — the keyed sections', () => {
  it('fetches each section independently', async () => {
    const sidecar = makeSidecar();
    root = mountSections(sidecar.deps, SIDEBAR_SECTIONS);

    await vi.waitFor(() => expect(sidecar.calls.length).toBe(3));

    expect([...sidecar.calls].sort()).toEqual(['connections', 'favorites', 'pinned']);
  });

  it('a scoped refresh leaves the other two sections alone', async () => {
    const sidecar = makeSidecar();
    root = mountSections(sidecar.deps, SIDEBAR_SECTIONS);
    await vi.waitFor(() => expect(sidecar.calls.length).toBe(3));
    sidecar.calls.length = 0;

    await refreshSidebarSection(UNREGISTERED, 'pinned');

    expect(sidecar.calls).toEqual(['pinned']);
  });
});

describe('refreshSidebarSection — the await the call sites rely on', () => {
  it('resolves only after the new data has reached the subscriber', async () => {
    // The assertion that matters: at the moment the promise resolves, the *subscriber* is already
    // holding the second fetch's payload. Asserting only that the promise settles proves nothing: a
    // `Promise.resolve()` would pass that. `invalidate` resolves only after the refetch it
    // triggered has settled, which is exactly this.
    const sidecar = makeSidecar(5);
    root = mountSections(sidecar.deps, ['favorites']);
    const sub = root.api.subs[0]!;
    await vi.waitFor(() => expect(sub.data.value).toEqual([{ id: 'favorites-node', seq: 1 }]));

    let seqAtResolution: unknown;
    await refreshSidebarSection(UNREGISTERED, 'favorites').then(() => {
      seqAtResolution = sub.data.value;
    });

    expect(seqAtResolution).toEqual([{ id: 'favorites-node', seq: 2 }]);
    expect(sidecar.calls).toEqual(['favorites', 'favorites']);
  });

  it('issues exactly one fetch per refresh — the subscriber refetch, not two', async () => {
    // `invalidate` issues exactly the subscribed entry's one refetch. Two fetches per refresh would
    // mean two round trips per unpin, per rename, per cascade, and the second response potentially
    // winning.
    const sidecar = makeSidecar();
    root = mountSections(sidecar.deps, ['pinned']);
    await vi.waitFor(() => expect(sidecar.calls.length).toBe(1));

    await refreshSidebarSection(UNREGISTERED, 'pinned');
    await refreshSidebarSection(UNREGISTERED, 'pinned');

    expect(sidecar.calls).toEqual(['pinned', 'pinned', 'pinned']);
  });

  it('resolves rather than rejects when the read fails', async () => {
    const failing = {
      trpc: {
        sidebarTree: {
          getBySection: { query: vi.fn(async () => Promise.reject(new Error('sidecar down'))) }
        }
      }
    };
    root = mountSections(failing, ['connections']);

    // No `.rejects`: the point is that awaiting this never throws, so a caller's success toast
    // still fires after a failed refresh.
    await expect(refreshSidebarSection(UNREGISTERED, 'connections')).resolves.toBeUndefined();

    // Resolving must not mean the failure was *lost*: it still reaches the root's error sink,
    // which is what the app logs from.
    expect((rootErrors[0] as Error | undefined)?.message).toBe('sidecar down');
  });

  it('resolves before any root has subscribed', async () => {
    // The app's state before the sidebar has ever been shown. `prefetch` (a different API) really
    // does reject here, and the first assertion keeps that documented. The helper is `invalidate`,
    // which marks the entry stale and resolves immediately without fetching, so the awaiting call
    // sites never see a rejection.
    await expect(sidebarTreeQuery.prefetch('favorites')).rejects.toThrow(
      /before any root has subscribed/
    );

    await expect(refreshSidebarSection(UNREGISTERED, 'favorites')).resolves.toBeUndefined();
  });
});
