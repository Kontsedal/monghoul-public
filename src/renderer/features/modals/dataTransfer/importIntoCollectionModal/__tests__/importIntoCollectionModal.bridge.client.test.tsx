/**
 * A bridge test for `importIntoCollectionModal`: the layer between the controller's signals and
 * the plain-value controller the view renders.
 *
 * The sibling of `importCollectionModal`'s bridge with one difference that matters: the target
 * collection is fixed (it is the collection the user opened this from, a prop rather than a
 * field), so `filePath` is the only thing standing between the user and a write into an existing
 * collection. Everything else is the shared import form reached through `api.form.*`, where a
 * setter can land on the wrong member of the group and change what gets written without changing
 * anything the view shows.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { useImportIntoCollectionBridge } from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.bridge';
import {
  type ImportIntoCollectionControllerProps,
  importIntoCollectionController
} from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.controller';
import { act, renderHook, waitFor } from '@testing-library/react';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Call = { procedure: string; input: Record<string, unknown> };

const CONNECTIONS = [{ id: 'conn-1', name: 'Local', databases: [{ name: 'shop' }] }];

function makeDeps(opts?: {
  openFile?: () => Promise<string | null>;
  fail?: (input: unknown) => Promise<unknown>;
}) {
  const calls: Call[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const dialog = {
    // The grant methods answer the path the test names, with a grant named after it.
    openFileGrant: vi.fn(async (_type: string) => {
      const path = opts?.openFile ? await opts.openFile() : null;
      return path === null ? null : { path, grant: `grant:${path}` };
    }),
    openDirectoryGrant: vi.fn(async () => null)
  };
  const record = (procedure: string, impl?: (input: unknown) => Promise<unknown>) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input: input as Record<string, unknown> });
      return impl ? await impl(input) : { ok: true };
    }
  });

  const deps = {
    trpc: {
      import: {
        importFromJSON: record('importFromJSON', opts?.fail),
        importFromCSV: record('importFromCSV', opts?.fail),
        importFromExcel: record('importFromExcel', opts?.fail)
      },
      operations: {
        listOperations: { query: async () => [] },
        cancelTask: record('cancelTask')
      },
      providerProfiles: fakeProfileRoutes(() => CONNECTIONS)
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog,
    log,
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, calls, toast, modals, log, dialog };
}

const baseProps: ImportIntoCollectionControllerProps = {
  connectionId: 'conn-1',
  dbName: 'shop',
  collectionName: 'orders',
  modalId: 'modal-1'
};

/**
 * Mounts the bridge and drains the controller's in-flight queries inside `act`.
 *
 * `createTestController` starts the controller's reads at construction and `renderHook` returns
 * as soon as React commits, so on a case that does not await, those promises resolve after the
 * test body returns and re-render the hook outside `act`. `waitForIdle()` is the drain.
 */
const mountBridge = async (opts?: Parameters<typeof makeDeps>[0]) => {
  const harness = makeDeps(opts);
  const ctrl = createTestController(importIntoCollectionController, {
    deps: harness.deps as never,
    props: baseProps
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useImportIntoCollectionBridge(ctrl.api));
  await act(async () => {
    await ctrl.waitForIdle();
  });
  return { ...view, ...harness, ctrl };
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

/** Picks `path` through the open dialog, so the controller holds the grant for it. */
async function pickFile(
  result: { current: { browseFile: () => void | Promise<void> } },
  dialog: ReturnType<typeof makeDeps>['dialog'],
  path: string
): Promise<void> {
  dialog.openFileGrant.mockResolvedValueOnce({ path, grant: `grant:${path}` });
  await act(async () => {
    await result.current.browseFile();
  });
}

describe('useImportIntoCollectionBridge', () => {
  it('passes the fixed target through untouched', async () => {
    const { result } = await mountBridge();

    expect(result.current.dbName).toBe('shop');
    expect(result.current.collectionName).toBe('orders');
    expect(result.current.modalId).toBe('modal-1');
  });

  it('labels the breadcrumb once the connection tree lands', async () => {
    const { result } = await mountBridge();

    await waitFor(() => expect(result.current.connectionName).toBe('Local'));
  });

  it('starts on JSON with no file chosen and import disabled', async () => {
    const { result } = await mountBridge();

    expect(result.current.format).toBe('json');
    expect(result.current.filePath).toBe('');
    expect(result.current.canImport).toBe(false);
    expect(result.current.isImporting).toBe(false);
    expect(result.current.importProgress).toBeNull();
  });

  it('surfaces the shared import-form defaults', async () => {
    const { result } = await mountBridge();

    expect(result.current.writeStrategy).toBe('insert');
    expect(result.current.stopOnError).toBe(false);
    expect(result.current.typeInference).toBe(true);
    expect(result.current.csvDelimiter).toBe(',');
    expect(result.current.csvHasHeader).toBe(true);
  });

  it('needs only a file, since the collection is already decided', async () => {
    const { result } = await mountBridge();

    await act(async () => result.current.setFilePath('/tmp/orders.json'));

    expect(result.current.canImport).toBe(true);
  });

  describe('the form group', () => {
    it('round-trips the write strategy without disturbing its neighbours', async () => {
      const { result } = await mountBridge();

      await act(async () => result.current.setWriteStrategy('upsert'));

      expect(result.current.writeStrategy).toBe('upsert');
      expect(result.current.typeInference).toBe(true);
      expect(result.current.stopOnError).toBe(false);
    });

    it('round-trips stop-on-error and type inference independently', async () => {
      const { result } = await mountBridge();

      await act(async () => result.current.setStopOnError(true));
      expect(result.current.stopOnError).toBe(true);
      expect(result.current.typeInference).toBe(true);

      await act(async () => result.current.setTypeInference(false));
      expect(result.current.typeInference).toBe(false);
      expect(result.current.stopOnError).toBe(true);
    });

    it('round-trips both CSV options independently', async () => {
      const { result } = await mountBridge();

      await act(async () => result.current.setCsvDelimiter(';'));
      expect(result.current.csvDelimiter).toBe(';');
      expect(result.current.csvHasHeader).toBe(true);

      await act(async () => result.current.setCsvHasHeader(false));
      expect(result.current.csvHasHeader).toBe(false);
      expect(result.current.csvDelimiter).toBe(';');
    });
  });

  describe('the file picker', () => {
    it('fills the path from the file dialog, filtered by format', async () => {
      const { result, dialog } = await mountBridge({ openFile: async () => '/tmp/picked.json' });

      await act(async () => {
        await result.current.browseFile();
      });

      expect(dialog.openFileGrant).toHaveBeenCalledWith('json');
      await waitFor(() => expect(result.current.filePath).toBe('/tmp/picked.json'));
    });

    it('detects the format from the file the dialog returns', async () => {
      const { result } = await mountBridge({ openFile: async () => '/tmp/orders.csv' });

      await act(async () => {
        await result.current.browseFile();
      });

      await waitFor(() => expect(result.current.format).toBe('csv'));
    });

    it('leaves the path alone when the dialog is dismissed', async () => {
      const { result } = await mountBridge({ openFile: async () => null });
      await act(async () => result.current.setFilePath('/tmp/keep.json'));

      await act(async () => {
        await result.current.browseFile();
      });

      expect(result.current.filePath).toBe('/tmp/keep.json');
    });
  });

  describe('running the import', () => {
    it('sends the file into the collection it was opened from', async () => {
      const { result, calls, dialog } = await mountBridge();
      await pickFile(result, dialog, '/tmp/orders.json');

      await act(async () => {
        await result.current.handleImport();
      });

      expect(calls.find((c) => c.procedure === 'importFromJSON')?.input).toMatchObject({
        dbName: 'shop',
        collectionName: 'orders',
        grant: 'grant:/tmp/orders.json'
      });
    });

    it('carries the form options into the call', async () => {
      const { result, calls, dialog } = await mountBridge();
      await act(async () => result.current.onFormatChange('csv'));
      await pickFile(result, dialog, '/tmp/orders.csv');
      await act(async () => {
        result.current.setCsvDelimiter(';');
        result.current.setCsvHasHeader(false);
      });

      await act(async () => {
        await result.current.handleImport();
      });

      expect(calls.find((c) => c.procedure === 'importFromCSV')?.input).toMatchObject({
        csvDelimiter: ';',
        csvHasHeader: false
      });
    });

    it('refuses to import with no file chosen', async () => {
      const { result, calls, toast } = await mountBridge();

      await act(async () => {
        await result.current.handleImport();
      });

      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith('Please select a file to import');
    });

    it('refuses to import a file that has no grant', async () => {
      const { result, calls, toast } = await mountBridge();
      await act(async () => result.current.setFilePath('/tmp/orders.json'));

      await act(async () => {
        await result.current.handleImport();
      });

      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith('Please select a file to import');
    });
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = await mountBridge();
    const first = result.current;

    await act(async () => result.current.setFilePath('/tmp/orders.json'));

    expect(result.current).not.toBe(first);
  });

  it('keeps the same object across a render that changed nothing', async () => {
    const { result, rerender } = await mountBridge();
    await waitFor(() => expect(result.current.connectionName).toBe('Local'));
    const first = result.current;

    rerender();
    expect(result.current).toBe(first);
  });
});
