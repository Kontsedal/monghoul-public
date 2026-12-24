/**
 * The modal edits TWO fields, and the cases that matter are the ones where they disagree: a
 * description changed on its own is a save, an unchanged field is left out of the request, and a
 * cleared description goes as `null` rather than as an empty string or not at all.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import * as sidebarTree from '@renderer/data/queries/sidebarTree';
import { editFavoriteQueryModalController } from '@renderer/features/modals/query/editFavoriteQueryModal/editFavoriteQueryModal.controller';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

// `favoriteQueries.getAll` and the sidebar favorites section are olas: the modal invalidates the
// handle and refreshes the section directly.
// Both spies push into the active test's `sequence` so the toast-follows-refresh order stays
// pinned.
let currentSequence: string[] = [];
let favInvalidate: MockInstance;
let refreshSection: MockInstance;
beforeEach(() => {
  favInvalidate = vi.spyOn(favoriteQueriesQuery, 'invalidate').mockImplementation(async () => {
    currentSequence.push('invalidate:favoriteQueries.getAll');
  });
  refreshSection = vi.spyOn(sidebarTree, 'refreshSidebarSection').mockImplementation(async () => {
    currentSequence.push('refresh:sidebarTree.favorites');
  });
});
afterEach(() => {
  favInvalidate.mockRestore();
  refreshSection.mockRestore();
});

function makeDeps(update?: (input: unknown) => Promise<unknown>) {
  const calls: unknown[] = [];
  /** Ordered log, to pin that the toast still follows the cache refresh. */
  const sequence: string[] = [];
  const toast = {
    success: vi.fn((message: string) => {
      sequence.push(`toast:${message}`);
    }),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn()
  };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  // Point the module-level spies at this test's sequence.
  currentSequence = sequence;
  const legacyCache = {
    workspaceChanged: vi.fn(async () => {}),
    connectionTreeChanged: vi.fn(async () => {})
  };
  const deps = {
    trpc: {
      favoriteQueries: {
        update: {
          mutate: async (input: unknown) => {
            calls.push(input);
            sequence.push('mutate');
            return update ? await update(input) : undefined;
          }
        }
      }
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    legacyCache,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;
  return { deps, calls, sequence, toast, modals, legacyCache };
}

const props = {
  favoriteQueryId: 'f1',
  currentName: 'Recent orders',
  connectionName: 'Local',
  modalId: 'm1'
};

/** The same favourite, already carrying a description. */
const describedProps = { ...props, currentDescription: 'Orders from the last hour.' };

const make = (deps: Record<string, unknown>, p: typeof props = props) =>
  createTestController(editFavoriteQueryModalController, { deps: deps as never, props: p });

describe('editFavoriteQueryModalController', () => {
  it('seeds from the current values, which are therefore not yet submittable', () => {
    const { deps } = makeDeps();
    const c = make(deps, describedProps);
    expect(c.api.newName.value).toBe('Recent orders');
    expect(c.api.newDescription.value).toBe('Orders from the last hour.');
    expect(c.api.canSave.value).toBe(false);
    c.dispose();
  });

  it('seeds the description as empty for a favourite that has none', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.newDescription.value).toBe('');
    c.dispose();
  });

  it('compares trimmed against the current name', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.newName.set('  Recent orders  ');
    expect(c.api.canSave.value).toBe(false);
    c.api.newName.set('  Old orders  ');
    expect(c.api.canSave.value).toBe(true);
    c.dispose();
  });

  it('enforces the 200-character limit', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.newName.set('x'.repeat(200));
    expect(c.api.canSave.value).toBe(true);
    c.api.newName.set('x'.repeat(201));
    expect(c.api.canSave.value).toBe(false);
    c.dispose();
  });

  it('a changed description alone is a save, with the name left as it was', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.newDescription.set('The morning check.');
    expect(c.api.canSave.value).toBe(true);
    c.dispose();
  });

  it('enforces the 500-character description limit', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.newDescription.set('x'.repeat(500));
    expect(c.api.canSave.value).toBe(true);
    c.api.newDescription.set('x'.repeat(501));
    expect(c.api.canSave.value).toBe(false);
    c.dispose();
  });

  it('renames with a trimmed name, refreshes favorites before toasting, and closes', async () => {
    const { deps, calls, sequence, modals } = makeDeps();
    const c = make(deps);
    c.api.newName.set('  Old orders  ');

    await c.api.submit();

    // The untouched description is NOT in the request. Sending it would rewrite the column on
    // every rename, and a rename is not a statement about what the query is for.
    expect(calls).toEqual([{ id: 'f1', name: 'Old orders' }]);
    expect(favInvalidate).toHaveBeenCalledTimes(1);
    // The invalidate and section refresh are awaited before the toast, so it still lands after the
    // favorites caches have been re-read.
    expect(sequence).toEqual([
      'mutate',
      'invalidate:favoriteQueries.getAll',
      'refresh:sidebarTree.favorites',
      'toast:Favorite query saved as "Old orders"'
    ]);
    expect(modals.close).toHaveBeenCalledWith('m1');
    expect(c.api.submitting.value).toBe(false);
    c.dispose();
  });

  it('sends only the description when only the description changed', async () => {
    const { deps, calls, sequence } = makeDeps();
    const c = make(deps);
    c.api.newDescription.set('  The morning check.  ');

    await c.api.submit();

    expect(calls).toEqual([{ id: 'f1', description: 'The morning check.' }]);
    // The name did not change, so the toast does not claim it did.
    expect(sequence.at(-1)).toBe('toast:Favorite query saved');
    c.dispose();
  });

  it('clears a description with null rather than an empty string', async () => {
    // `undefined` would mean "leave it alone" at every layer down to the repository, so an
    // emptied box has to arrive as something else or clearing is impossible.
    const { deps, calls } = makeDeps();
    const c = make(deps, describedProps);
    c.api.newDescription.set('   ');

    await c.api.submit();

    expect(calls).toEqual([{ id: 'f1', description: null }]);
    c.dispose();
  });

  it('rejects an unchanged pair, and a blank name, without calling the server', async () => {
    const { deps, calls, toast, modals } = makeDeps();
    const c = make(deps);

    await c.api.submit();
    expect(toast.error).toHaveBeenCalledWith('Nothing to save');

    c.api.newName.set('   ');
    await c.api.submit();
    expect(toast.error).toHaveBeenCalledWith('Please enter a name');

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('rejects an over-long name — the input caps length, but paste and callers do not', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.newName.set('x'.repeat(201));

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Name must be 200 characters or less');
    c.dispose();
  });

  it('rejects an over-long description for the same reason', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.newDescription.set('x'.repeat(501));

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Description must be 500 characters or less');
    c.dispose();
  });

  it('on failure: prefixed toast, no cache refresh, modal stays open, submitting resets', async () => {
    const { deps, toast, modals } = makeDeps(async () => {
      throw new Error('favorite gone');
    });
    const c = make(deps);
    c.api.newName.set('Old orders');

    await c.api.submit();

    expect(toast.error).toHaveBeenCalledWith('Failed to update favorite', {
      detail: 'favorite gone'
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(favInvalidate).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    expect(c.api.submitting.value).toBe(false);
    c.dispose();
  });

  it('close() closes by the id it was opened with', () => {
    const { deps, modals } = makeDeps();
    const c = make(deps);
    c.api.close();
    expect(modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });
});
