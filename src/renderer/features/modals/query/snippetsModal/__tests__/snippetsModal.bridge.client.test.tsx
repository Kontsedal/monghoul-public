/**
 * A bridge test for `snippetsModal`: the layer between the controller's signals and the
 * plain-value controller the view renders.
 *
 * Two things beyond the unwrap:
 *
 * - **The splitter**, which cannot live in a controller: a `useState` percentage and a DOM ref,
 *   grouped into `split` by a memo of their own.
 * - **Five void-wrapped handlers**, so the view gets `() => void` per click rather than a
 *   floating promise. They are `useCallback`s keyed on `api`, which is what lets the outer memo
 *   hold across a render that changed nothing.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { snippetsQuery } from '@renderer/data/queries/snippets';
import { useSnippetsModalBridge } from '@renderer/features/modals/query/snippetsModal/snippetsModal.bridge';
import { snippetsModalController } from '@renderer/features/modals/query/snippetsModal/snippetsModal.controller';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const SNIPPETS = [
  {
    id: 's1',
    name: 'Find All',
    description: 'Find all',
    code: 'db.find()',
    order: 0,
    isDefaultQuery: true
  },
  {
    id: 's2',
    name: 'Insert',
    description: 'Insert one',
    code: 'db.insert()',
    order: 1,
    isDefaultQuery: false
  },
  {
    id: 's3',
    name: 'Update',
    description: 'Update',
    code: 'db.update()',
    order: 2,
    isDefaultQuery: false
  }
];

function makeDeps() {
  const calls: Array<{ procedure: string; input: unknown }> = [];
  const record = (procedure: string, result: unknown = { success: true }) => ({
    mutate: vi.fn(async (input: unknown) => {
      calls.push({ procedure, input });
      return result;
    })
  });

  const deps = {
    trpc: {
      snippets: {
        getAll: { query: vi.fn(async () => SNIPPETS) },
        add: record('add', {
          id: 's4',
          name: 'New Snippet',
          description: '',
          code: "db.collection('{{collectionName}}').find({})",
          order: 3,
          isDefaultQuery: false
        }),
        update: record('update'),
        remove: record('remove'),
        reorder: record('reorder'),
        resetToDefaults: record('resetToDefaults')
      }
    },
    queryClient: {} as never,
    events: {} as never,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog: {} as never,
    formatter: { format: vi.fn(async (code: string) => code) },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, calls };
}

/**
 * Mounts the bridge and drains the controller's in-flight queries inside `act`.
 *
 * `createTestController` starts the controller's reads at construction and `renderHook` returns
 * as soon as React commits, so on a case that does not await, those promises resolve after the
 * test body returns and re-render the hook outside `act`. `waitForIdle()` is the drain.
 */
const mountBridge = async () => {
  const { deps, calls } = makeDeps();
  const ctrl = createTestController(snippetsModalController, {
    deps: deps as never,
    props: {} as never
  });
  built.push(ctrl as unknown as { dispose: () => void });
  snippetsQuery.setData(() => SNIPPETS as never);
  const view = renderHook(() => useSnippetsModalBridge(ctrl.api));
  await act(async () => {
    await ctrl.waitForIdle();
  });
  return { ...view, ctrl, calls };
};

/**
 * Every controller this file builds, disposed after each case. `createTestController` starts the
 * controller's reads at construction, so an undisposed one keeps its subscriptions and refetches
 * on any invalidate a later case triggers, which leaks its fixture into that case's failures.
 */
const built: Array<{ dispose: () => void }> = [];

afterEach(() => {
  // Inside `act`: this runs while the hook is still mounted (a file-local `afterEach` runs before
  // the global RTL cleanup), and disposing tears down subscriptions, which re-renders it.
  act(() => {
    for (const controller of built.splice(0)) controller.dispose();
  });
});

describe('useSnippetsModalBridge', () => {
  it('lists the snippets once they load', async () => {
    const { result } = await mountBridge();

    await waitFor(() => expect(result.current.snippets).toHaveLength(3));
    expect(result.current.isLoading).toBe(false);
  });

  it('selects a snippet and surfaces it alongside its edit form', async () => {
    const { result } = await mountBridge();
    await waitFor(() => expect(result.current.snippets).toHaveLength(3));

    await act(async () => result.current.handleSelect('s2'));

    await waitFor(() => expect(result.current.selectedId).toBe('s2'));
    expect(result.current.selectedSnippet).toMatchObject({ name: 'Insert' });
    expect(result.current.editForm).toMatchObject({ name: 'Insert' });
  });

  it('edits the selected snippet', async () => {
    const { result } = await mountBridge();
    await waitFor(() => expect(result.current.snippets).toHaveLength(3));
    await act(async () => result.current.handleSelect('s2'));
    await waitFor(() => expect(result.current.editForm).toBeTruthy());

    await act(async () => result.current.handleUpdateEditForm('name', 'Insert one document'));

    // A stale memo here would leave the form input showing the previous name.
    await waitFor(() => expect(result.current.editForm?.name).toBe('Insert one document'));
  });

  describe('the splitter, which cannot live in a controller', () => {
    it('starts at its default and hands the view a ref', async () => {
      const { result } = await mountBridge();

      expect(typeof result.current.split.splitPercent).toBe('number');
      expect(result.current.split.splitContainerRef).toHaveProperty('current');
    });

    it('drags the splitter', async () => {
      const { result } = await mountBridge();
      const before = result.current.split.splitPercent;

      await act(async () => result.current.split.setSplitPercent(before + 20));
      await waitFor(() => expect(result.current.split.splitPercent).toBe(before + 20));
    });

    it('keeps the ref identity across a re-render', async () => {
      const { result, rerender } = await mountBridge();
      const before = result.current.split.splitContainerRef;

      rerender();
      expect(result.current.split.splitContainerRef).toBe(before);
    });
  });

  describe('the void-wrapped handlers', () => {
    it('returns void from every one the view wires to a click', async () => {
      const { result, ctrl } = await mountBridge();
      await waitFor(() => expect(result.current.snippets).toHaveLength(3));

      // `act` around the CALLS, not the assertions: each one starts a mutation synchronously and
      // that write fans straight out to the mounted hook. The return values are still what is
      // asserted, unchanged, and the trailing drain lets the work land inside the case rather
      // than under whatever runs next.
      const returned: unknown[] = [];
      act(() => {
        returned.push(
          result.current.handleAdd(),
          result.current.handleRemove('s2'),
          result.current.handleSetDefault('s2'),
          result.current.handleDragEnd('s1', 's3'),
          result.current.handleResetToDefaults()
        );
      });
      expect(returned).toEqual([undefined, undefined, undefined, undefined, undefined]);

      await act(async () => {
        await ctrl.waitForIdle();
      });
    });

    it('adds a snippet through the controller', async () => {
      const { result, calls } = await mountBridge();
      await waitFor(() => expect(result.current.snippets).toHaveLength(3));

      await act(async () => result.current.handleAdd());
      await waitFor(() => expect(calls.some((c) => c.procedure === 'add')).toBe(true));
    });

    it('removes a snippet through the controller', async () => {
      const { result, calls } = await mountBridge();
      await waitFor(() => expect(result.current.snippets).toHaveLength(3));

      await act(async () => result.current.handleRemove('s2'));
      await waitFor(() => expect(calls.some((c) => c.procedure === 'remove')).toBe(true));
    });

    it('reorders on a drop', async () => {
      const { result, calls } = await mountBridge();
      await waitFor(() => expect(result.current.snippets).toHaveLength(3));

      await act(async () => result.current.handleDragEnd('s1', 's3'));
      await waitFor(() => expect(calls.some((c) => c.procedure === 'reorder')).toBe(true));
    });

    it('restores the built-in snippets', async () => {
      const { result, calls } = await mountBridge();
      await waitFor(() => expect(result.current.snippets).toHaveLength(3));

      await act(async () => result.current.handleResetToDefaults());
      await waitFor(() => expect(calls.some((c) => c.procedure === 'resetToDefaults')).toBe(true));
    });
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = await mountBridge();
    await waitFor(() => expect(result.current.snippets).toHaveLength(3));
    const first = result.current;

    await act(async () => result.current.handleSelect('s2'));
    await waitFor(() => expect(result.current).not.toBe(first));
  });

  it('keeps the same object across a render that changed nothing', async () => {
    const { result, rerender } = await mountBridge();
    await waitFor(() => expect(result.current.snippets).toHaveLength(3));
    const first = result.current;

    rerender();
    // The five `useCallback`s and the `split` memo are all keyed on things that do not move.
    expect(result.current).toBe(first);
  });
});
