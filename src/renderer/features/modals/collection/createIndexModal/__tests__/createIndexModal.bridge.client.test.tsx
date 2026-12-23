/**
 * A **bridge** test for `createIndexModal`: the unwrap layer between the controller's signals and
 * the plain-value controller the view renders.
 *
 * The class it guards is memo staleness: a value that moves after the view has painted and never
 * reaches React. Every case here mutates through the returned object and asserts the NEXT read
 * shows it, which is the window a missing subscription swallows.
 *
 * What the cases guard:
 *
 * 1. `use(api.fields)`. Reading `api.fields.value` once instead grows the controller's array
 *    without the form repainting ("adds and removes key fields").
 * 2. `previewKeys` in the dependency list. Without it the preview stays `null` while the fields
 *    change beneath it ("previews the index that will be created").
 * 3. `onSubmit` is wrapped, not `api.submit` passed straight through, so the native submit is
 *    prevented ("stops the form event itself").
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { useCreateIndexBridge } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.bridge';
import {
  createIndexController,
  type MongoCreateIndexApi
} from '@renderer/features/modals/collection/createIndexModal/createIndexModal.controller';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const baseProps = {
  connectionId: 'conn-1',
  connectionName: 'Local MongoDB',
  dbName: 'shop',
  collectionName: 'orders',
  modalId: 'modal-1'
};

function makeDeps() {
  const calls: Array<Record<string, unknown>> = [];
  const deps = {
    trpc: {
      connectionTree: {
        createIndex: {
          mutate: async (input: unknown) => {
            calls.push(input as Record<string, unknown>);
            return { indexName: 'status_1' };
          }
        },
        // Never resolves: the schema list is not what this file is about.
        getDbSchemas: { query: () => new Promise<never>(() => {}) }
      }
    },
    queryClient: {} as never,
    events: {} as never,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog: {} as never,
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;
  return { deps, calls };
}

const mountBridge = () => {
  const { deps, calls } = makeDeps();
  const ctrl = createTestController(createIndexController, {
    deps: deps as never,
    props: baseProps as never
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useCreateIndexBridge(ctrl.api as MongoCreateIndexApi));
  return { ...view, ctrl, calls };
};

/**
 * Every controller this file builds, disposed after each case. An undisposed controller from case
 * N keeps its subscriptions and REFETCHES on any invalidate case N+1 triggers, which prints a
 * cache dump or an assertion carrying the previous case's fixture under the name of the current
 * one.
 */
const built: Array<{ dispose: () => void }> = [];

afterEach(() => {
  // Inside `act` because this runs while the hook is still mounted — a file-local
  // `afterEach` runs BEFORE the global RTL cleanup that unmounts it — and disposing
  // tears down subscriptions, which re-renders the mounted hook.
  act(() => {
    for (const controller of built.splice(0)) controller.dispose();
  });
});

describe('useCreateIndexBridge', () => {
  it('passes the target through as plain props', () => {
    const { result } = mountBridge();

    expect(result.current.connectionName).toBe('Local MongoDB');
    expect(result.current.dbName).toBe('shop');
    expect(result.current.collectionName).toBe('orders');
    expect(result.current.modalId).toBe('modal-1');
  });

  it('starts on one empty key field, which cannot be submitted', () => {
    const { result } = mountBridge();

    expect(result.current.fields).toHaveLength(1);
    expect(result.current.canSubmit).toBe(false);
    expect(result.current.isPending).toBe(false);
  });

  it('adds and removes key fields, keyed by row id', async () => {
    const { result } = mountBridge();

    await act(async () => result.current.addField());
    await waitFor(() => expect(result.current.fields).toHaveLength(2));

    const secondRow = result.current.fields[1]!.id;
    await act(async () => result.current.removeField(secondRow));
    await waitFor(() => expect(result.current.fields).toHaveLength(1));
  });

  it('refuses to remove the last remaining key field', async () => {
    const { result } = mountBridge();
    const onlyRow = result.current.fields[0]!.id;

    await act(async () => result.current.removeField(onlyRow));
    expect(result.current.fields).toHaveLength(1);
  });

  it('names a field and flips its direction', async () => {
    const { result } = mountBridge();
    const row = result.current.fields[0]!.id;

    await act(async () => result.current.updateFieldName(row, 'status'));
    await waitFor(() => expect(result.current.fields[0]?.field).toBe('status'));
    expect(result.current.canSubmit).toBe(true);

    const before = result.current.fields[0]?.order;
    await act(async () => result.current.toggleFieldOrder(row));
    await waitFor(() => expect(result.current.fields[0]?.order).not.toBe(before));
  });

  it('reorders the compound key, which changes what gets built', async () => {
    const { result } = mountBridge();

    await act(async () => {
      result.current.updateFieldName(result.current.fields[0]!.id, 'status');
      result.current.addField();
    });
    await act(async () =>
      result.current.updateFieldName(result.current.fields[1]!.id, 'createdAt')
    );
    await waitFor(() =>
      expect(Object.keys(result.current.previewKeys ?? {})).toEqual(['status', 'createdAt'])
    );

    await act(async () => result.current.moveFieldUp(1));
    await waitFor(() =>
      expect(Object.keys(result.current.previewKeys ?? {})).toEqual(['createdAt', 'status'])
    );

    await act(async () => result.current.moveFieldDown(0));
    await waitFor(() =>
      expect(Object.keys(result.current.previewKeys ?? {})).toEqual(['status', 'createdAt'])
    );
  });

  it('previews the index that will be created as the form is filled', async () => {
    const { result } = mountBridge();
    // Nothing typed yet, so there is no index to describe.
    expect(result.current.previewKeys).toBeNull();

    await act(async () => result.current.updateFieldName(result.current.fields[0]!.id, 'status'));
    await waitFor(() => expect(result.current.previewKeys).toEqual({ status: 1 }));
  });

  it('wraps every olas setter so a detached one cannot throw', async () => {
    const { result } = mountBridge();
    // Pulled off the object, the way a destructuring view would.
    const { setIndexName, setUnique, setSparse, setPartialFilterExpression } = result.current;

    await act(async () => setIndexName('status_idx'));
    await waitFor(() => expect(result.current.indexName).toBe('status_idx'));

    await act(async () => setUnique(true));
    await waitFor(() => expect(result.current.unique).toBe(true));

    await act(async () => setSparse(true));
    await waitFor(() => expect(result.current.sparse).toBe(true));

    await act(async () => setPartialFilterExpression('{ "qty": { "$gt": 0 } }'));
    await waitFor(() =>
      expect(result.current.partialFilterExpression).toBe('{ "qty": { "$gt": 0 } }')
    );
  });

  it('folds the option toggles into the preview', async () => {
    const { result } = mountBridge();

    await act(async () => {
      result.current.updateFieldName(result.current.fields[0]!.id, 'status');
      result.current.setUnique(true);
    });

    await waitFor(() => expect(result.current.previewOptions).toMatchObject({ unique: true }));
  });

  it('stops the form event itself, and leaves the write to the controller', async () => {
    const { result, calls } = mountBridge();
    await act(async () => result.current.updateFieldName(result.current.fields[0]!.id, 'status'));

    const preventDefault = vi.fn();
    await act(async () => {
      result.current.onSubmit({ preventDefault } as unknown as React.FormEvent);
    });

    // React's concern stops here; the mutation is the controller's.
    expect(preventDefault).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ dbName: 'shop', collectionName: 'orders' });
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = mountBridge();
    const first = result.current;

    await act(async () => result.current.setUnique(true));
    await waitFor(() => expect(result.current).not.toBe(first));
  });

  it('keeps the same object across a render that changed nothing', () => {
    const { result, rerender } = mountBridge();
    const first = result.current;

    rerender();
    expect(result.current).toBe(first);
  });

  it('passes the controller’s own close through unwrapped', () => {
    const { result, ctrl } = mountBridge();
    expect(result.current.closeModal).toBe(
      (ctrl.api as unknown as Record<string, unknown>)['closeModal']
    );
  });
});
