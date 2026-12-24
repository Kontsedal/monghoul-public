/**
 * The rename is a tracked background operation, so this controller validates the name, asks
 * about write protection, starts the task and hands the operation id to the server. The success
 * toast, the tree refresh and the close are the operation's, and `longTask.client.test.ts` owns
 * the polling and the close-on-terminal-status behaviour. The assertions below say which side
 * owns what.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { renameDatabaseModalController } from '@renderer/features/modals/database/renameDatabaseModal/renameDatabaseModal.controller';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

type Call = { procedure: string; input: Record<string, unknown> };

function makeDeps(rename?: (input: unknown) => Promise<unknown>) {
  const calls: Call[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const record = (procedure: string) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input: input as Record<string, unknown> });
      return procedure === 'renameDatabase' && rename ? await rename(input) : undefined;
    }
  });
  const deps = {
    trpc: {
      connectionTree: {
        renameDatabase: record('renameDatabase')
      },
      // `longTask`'s own two procedures: the gated poll it binds while a run is live, and the
      // cancel it fires for the run's own id.
      operations: {
        listOperations: { query: async () => [] },
        cancelTask: record('cancelTask')
      }
    },
    queryClient: {} as never,
    events: {} as never,
    confirm: { ask: vi.fn(async () => true) },
    toast,
    modals,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;
  return { deps, calls, toast, modals };
}

/** Only the rename's input, so a `cancelTask` call never answers an assertion about it. */
const renameCalls = (calls: Call[]) =>
  calls.filter((c) => c.procedure === 'renameDatabase').map((c) => c.input);

const props = {
  connectionId: 'c1',
  connectionName: 'Local',
  currentDbName: 'shop',
  modalId: 'm1'
};

const make = (deps: Record<string, unknown>) =>
  createTestController(renameDatabaseModalController, { deps: deps as never, props });

/**
 * The tree refresh, which this controller does not fire. `connectionTree.get` is olas-owned, so
 * the seam is the query handle itself, spied at module scope with a per-test reset (a spy
 * created inside the deps factory would accumulate calls across tests). It is asserted NOT to be
 * called: the rename's own `connectionTree:invalidate` event arrives when the operation
 * completes, which is the only moment that knows the copy finished.
 */
let invalidateTree: MockInstance;
beforeEach(() => {
  invalidateTree = vi.spyOn(profilesQuery, 'invalidate').mockResolvedValue(undefined);
});
afterEach(() => {
  invalidateTree.mockRestore();
});

describe('renameDatabaseModalController', () => {
  it('seeds from the current name, which is therefore not yet submittable', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.newDbName.value).toBe('shop');
    expect(c.api.canRename.value).toBe(false);
    expect(c.api.renaming.value).toBe(false);
    expect(c.api.renameProgress.value).toBeNull();
    c.dispose();
  });

  it('becomes submittable once the name actually differs', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.newDbName.set('   ');
    expect(c.api.canRename.value).toBe(false);
    c.api.newDbName.set('shop_v2');
    expect(c.api.canRename.value).toBe(true);
    c.dispose();
  });

  it('judges the trimmed name, which is the one it sends', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.newDbName.set(' shop ');
    expect(c.api.canRename.value).toBe(false);
    c.dispose();
  });

  it('starts a tracked operation and hands the server its id', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.newDbName.set('shop_v2');

    await c.api.submit();

    expect(renameCalls(calls)).toHaveLength(1);
    expect(renameCalls(calls)[0]).toMatchObject({
      connectionId: 'c1',
      oldDbName: 'shop',
      newDbName: 'shop_v2'
    });
    // The id the run generated, not one the caller chose — `longTask.start()` returns it.
    expect(typeof renameCalls(calls)[0]?.['operationId']).toBe('string');
    c.dispose();
  });

  it('follows the run rather than closing itself, and leaves the toast to the operation', async () => {
    const { deps, toast, modals } = makeDeps();
    const c = make(deps);
    c.api.newDbName.set('shop_v2');

    await c.api.submit();

    // The mutation returns as soon as the operation is registered, so the dialog is now WATCHING
    // a copy rather than reporting a finished one.
    expect(c.api.renaming.value).toBe(true);
    expect(c.api.renameProgress.value).toEqual({ progress: 0, description: 'Starting rename...' });
    expect(toast.success).not.toHaveBeenCalled();
    expect(invalidateTree).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('cancel stops the run it started, through the operations procedure', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.newDbName.set('shop_v2');
    await c.api.submit();

    const operationId = renameCalls(calls)[0]?.['operationId'];
    c.api.cancel();
    await Promise.resolve();

    expect(calls.filter((call) => call.procedure === 'cancelTask')).toEqual([
      { procedure: 'cancelTask', input: { operationId } }
    ]);
    c.dispose();
  });

  it('rejects an unchanged name without calling the server', async () => {
    const { deps, calls, toast, modals } = makeDeps();
    const c = make(deps);

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please enter a different database name');
    expect(modals.close).not.toHaveBeenCalled();
    expect(c.api.renaming.value).toBe(false);
    c.dispose();
  });

  it('rejects an empty name without calling the server', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.newDbName.set('');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please enter a different database name');
    c.dispose();
  });

  it('rejects invalid characters, and trims the padding around a valid name', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.newDbName.set('shop.v2');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith(
      'Database name can only contain letters, numbers, underscores, and hyphens'
    );

    // The button is live for " shop_v2" (`canRename` trims), and submit trims too: sending the raw
    // value would fail the character rule on the space.
    c.api.newDbName.set(' shop_v2');
    expect(c.api.canRename.value).toBe(true);
    await c.api.submit();
    expect(renameCalls(calls)[0]).toMatchObject({ newDbName: 'shop_v2' });
    c.dispose();
  });

  /**
   * A rejected rename is a name the user can correct, which is why the taken-name check stays on
   * the request path rather than becoming a failed operation. So the dialog has to come all the
   * way back: no progress bar, and Rename Database live again.
   */
  it('on failure: prefixed toast, tracking abandoned, modal stays open', async () => {
    const { deps, toast, modals } = makeDeps(async () => {
      throw new Error('target exists');
    });
    const c = make(deps);
    c.api.newDbName.set('shop_v2');

    await c.api.submit();

    expect(toast.error).toHaveBeenCalledWith('Failed to rename database', {
      detail: 'target exists'
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(invalidateTree).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    expect(c.api.renaming.value).toBe(false);
    expect(c.api.renameProgress.value).toBeNull();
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
