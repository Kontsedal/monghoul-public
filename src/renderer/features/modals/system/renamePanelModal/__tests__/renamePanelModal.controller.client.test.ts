import { createTestController } from '@kontsedal/olas-core/testing';
import { getShellQuery } from '@renderer/data/queries/workspace';
import { renamePanelModalController } from '@renderer/features/modals/system/renamePanelModal/renamePanelModal.controller';
import { afterEach, describe, expect, it, vi } from 'vitest';

function makeDeps(rename?: (input: unknown) => Promise<unknown>) {
  const calls: unknown[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  /**
   * The structure refresh is `getShellQuery.invalidateAll()` in the controller, so the seam is the
   * module query handle and the fake is a spy on it. `spyOn` returns the SAME spy when the method
   * is already spied, so its counts would otherwise accumulate across cases (this file has no
   * global restore).
   */
  const shellInvalidateAll = vi
    .spyOn(getShellQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
  shellInvalidateAll.mockClear();
  const deps = {
    trpc: {
      panel: {
        rename: {
          mutate: async (input: unknown) => {
            calls.push(input);
            return rename ? await rename(input) : undefined;
          }
        }
      }
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;
  return { deps, calls, toast, modals, shellInvalidateAll };
}

const make = (deps: Record<string, unknown>, currentName?: string) =>
  createTestController(renamePanelModalController, {
    deps: deps as never,
    props: { panelId: 'p1', currentName, modalId: 'm1' }
  });

afterEach(() => vi.restoreAllMocks());

describe('renamePanelModalController', () => {
  it('seeds from the current name when there is one', () => {
    const { deps } = makeDeps();
    const c = make(deps, 'Left panel');
    expect(c.api.name.value).toBe('Left panel');
    expect(c.api.canRename.value).toBe(true);
    c.dispose();
  });

  it('starts empty and unsubmittable with no current name', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.name.value).toBe('');
    expect(c.api.canRename.value).toBe(false);
    c.dispose();
  });

  it('enforces the 100-character limit', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.name.set('x'.repeat(100));
    expect(c.api.canRename.value).toBe(true);
    c.api.name.set('x'.repeat(101));
    expect(c.api.canRename.value).toBe(false);
    c.dispose();
  });

  it('renames with a trimmed name, refreshes the workspace, and closes', async () => {
    const { deps, calls, shellInvalidateAll, modals } = makeDeps();
    const c = make(deps);
    c.api.name.set('  Results  ');

    await c.api.submit();

    expect(calls).toEqual([{ panelId: 'p1', name: 'Results' }]);
    expect(shellInvalidateAll).toHaveBeenCalledTimes(1);
    expect(modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });

  it('rejects a blank name without calling the server', async () => {
    const { deps, calls, toast, modals } = makeDeps();
    const c = make(deps);
    c.api.name.set('   ');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please enter a panel name');
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('on failure: prefixed toast, no refresh, modal stays open', async () => {
    const { deps, toast, modals, shellInvalidateAll } = makeDeps(async () => {
      throw new Error('panel gone');
    });
    const c = make(deps, 'Left');

    await c.api.submit();

    expect(toast.error).toHaveBeenCalledWith('Failed to rename panel', { detail: 'panel gone' });
    expect(shellInvalidateAll).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    expect(c.api.submitting.value).toBe(false);
    c.dispose();
  });

  it('submitting spans the whole submit, including the cache refresh', async () => {
    // A dedicated signal spans the whole submit. The mutation's own `isPending` would drop to false
    // between the mutate and the invalidate and let the button re-enable for a frame.
    let releaseRefresh: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      releaseRefresh = r;
    });
    const { deps, shellInvalidateAll } = makeDeps();
    shellInvalidateAll.mockImplementation(async () => {
      await gate;
    });

    const c = make(deps, 'Left');
    const inFlight = c.api.submit();
    expect(c.api.submitting.value).toBe(true);

    releaseRefresh?.();
    await inFlight;
    expect(c.api.submitting.value).toBe(false);
    c.dispose();
  });
});
