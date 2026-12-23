/**
 * The search-index composable: the seam TableView and TreeView share, so its edge cases are
 * pinned once here rather than in each controller's test.
 *
 * The `deps.searchWorker` capability is a **plain recording fake**, so a test controls exactly
 * when, and whether, a build "finishes" by calling the captured `onReady`, and asserts a build
 * was `released` on cleanup. No real Worker, no `vi.mock`.
 *
 * The host controller wraps the composable and exposes `setDocs` / `setEnabled`, so a case drives
 * the tracked thunks by writing signals: the reactive path the real controller uses, not a
 * plain-var closure.
 */
import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { buildSearchIndex, type SearchIndex } from '@renderer/results/values/searchUtils';
import { searchIndex } from '@renderer/workspace/searchIndex';
import { describe, expect, it } from 'vitest';

interface BuildRecord {
  docs: unknown[];
  released: boolean;
  /**
   * Simulate the worker replying: a no-op after release, like the real capability's guard (the
   * handler checks `released` / has removed its listener).
   */
  reply: (index: SearchIndex) => void;
}

function makeFakeSearchWorker() {
  const builds: BuildRecord[] = [];
  const searchWorker = {
    build: (docs: unknown[], onReady: (index: SearchIndex) => void) => {
      const rec: BuildRecord = {
        docs,
        released: false,
        reply: (index) => {
          if (!rec.released) onReady(index);
        }
      };
      builds.push(rec);
      return () => {
        rec.released = true;
      };
    }
  };
  return { searchWorker, builds };
}

const hostController = defineController(
  (ctx) => {
    const docs = signal<unknown[] | undefined>(undefined);
    const enabled = signal(false);
    const idx = searchIndex(ctx, {
      docs: () => docs.value,
      enabled: () => enabled.value
    });
    return {
      idx,
      setDocs: (d: unknown[] | undefined) => docs.set(d),
      setEnabled: (e: boolean) => enabled.set(e)
    };
  },
  { name: 'searchIndexHost' }
);

// Module-constant fixtures (identity-stable).
const DOCS = [{ name: 'Alice' }, { name: 'Bob' }];
const DOCS_2 = [{ name: 'Charlie' }, { name: 'Dave' }, { name: 'Eve' }];

function setup() {
  const { searchWorker, builds } = makeFakeSearchWorker();
  const c = createTestController(hostController, {
    deps: { searchWorker } as never,
    props: undefined
  });
  return { c, builds };
}

describe('searchIndex composable', () => {
  it('is undefined and never builds while disabled', () => {
    const { c, builds } = setup();
    c.api.setDocs(DOCS);
    expect(c.api.idx.value).toBeUndefined();
    expect(builds).toHaveLength(0);
    c.dispose();
  });

  it('does not build for an empty docs array', () => {
    const { c, builds } = setup();
    c.api.setEnabled(true);
    c.api.setDocs([]);
    expect(c.api.idx.value).toBeUndefined();
    expect(builds).toHaveLength(0);
    c.dispose();
  });

  it('is undefined while building, then holds the index once the worker replies', () => {
    const { c, builds } = setup();
    c.api.setDocs(DOCS);
    c.api.setEnabled(true);

    // One build in flight, still undefined (the undefined-while-building contract).
    expect(builds).toHaveLength(1);
    expect(builds[0]!.docs).toBe(DOCS);
    expect(c.api.idx.value).toBeUndefined();

    // Worker replies.
    const built = buildSearchIndex(DOCS);
    builds[0]!.reply(built);
    expect(c.api.idx.value).toBe(built);
    c.dispose();
  });

  it('releases the worker slot and clears the index when enabled flips false', () => {
    const { c, builds } = setup();
    c.api.setDocs(DOCS);
    c.api.setEnabled(true);
    builds[0]!.reply(buildSearchIndex(DOCS));
    expect(c.api.idx.value).toBeDefined();

    c.api.setEnabled(false);
    expect(builds[0]!.released).toBe(true);
    expect(c.api.idx.value).toBeUndefined();
    c.dispose();
  });

  it('discards a reply that arrives after release (staleness)', () => {
    const { c, builds } = setup();
    c.api.setDocs(DOCS);
    c.api.setEnabled(true);

    // The composable released this build (enabled off) before the worker replied.
    c.api.setEnabled(false);
    expect(builds[0]!.released).toBe(true);

    // A late reply for the released build must NOT resurrect the index. The capability
    // guards this in production (removed listener + `released` flag); the composable's
    // contract is that `release` means "ignore any pending result".
    builds[0]!.reply(buildSearchIndex(DOCS));
    // The composable itself set index to undefined on the disable; nothing re-set it.
    // (A real capability never calls onReady post-release; the fake lets us prove the
    //  composable does not depend on that reply landing.)
    expect(c.api.idx.value).toBeUndefined();
    c.dispose();
  });

  it('rebuilds on a docs change, releasing the old build and keeping the old index until the new arrives', () => {
    const { c, builds } = setup();
    c.api.setDocs(DOCS);
    c.api.setEnabled(true);
    const firstIndex = buildSearchIndex(DOCS);
    builds[0]!.reply(firstIndex);
    expect(c.api.idx.value).toBe(firstIndex);

    // Docs change → old build released, new build started, but the OLD index is RETAINED until the
    // new one arrives. Resetting to undefined on rebuild would empty the palette for the length of
    // every rebuild.
    c.api.setDocs(DOCS_2);
    expect(builds).toHaveLength(2);
    expect(builds[0]!.released).toBe(true);
    expect(builds[1]!.docs).toBe(DOCS_2);
    expect(c.api.idx.value).toBe(firstIndex);

    const secondIndex = buildSearchIndex(DOCS_2);
    builds[1]!.reply(secondIndex);
    expect(c.api.idx.value).toBe(secondIndex);
    c.dispose();
  });

  it('releases the live build on dispose', () => {
    const { c, builds } = setup();
    c.api.setDocs(DOCS);
    c.api.setEnabled(true);
    expect(builds[0]!.released).toBe(false);

    c.dispose();
    expect(builds[0]!.released).toBe(true);
  });
});
