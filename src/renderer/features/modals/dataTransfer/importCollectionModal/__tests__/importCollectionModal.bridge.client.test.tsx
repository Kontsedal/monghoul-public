/**
 * A bridge test for `importCollectionModal`: the layer between the controller's signals and the
 * plain-value controller the view renders.
 *
 * Nearly all of this bridge is `use(api.form.*)`: the shared import form (format, write strategy,
 * stop-on-error, type inference and the two CSV options) lives in a nested group, so every setter
 * has to reach `api.form.<x>.set` rather than `api.<x>.set`. A setter that lands on the wrong
 * member of the group is invisible in the view's props but changes what gets written to the
 * database.
 *
 * `connectionName` is a controller computed off the profile routes, so the tree is fetched
 * through the fake `trpc` rather than seeded.
 *
 * `canImport` has no subscription test: it is computed over `filePath` and `collectionName`, and
 * the same hook holds `useField`s on both, so either one moving re-renders and refreshes the
 * stale read. Nothing a user can do moves `canImport` alone.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { useImportCollectionBridge } from '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.bridge';
import {
  type ImportCollectionControllerProps,
  importCollectionController
} from '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.controller';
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

const baseProps: ImportCollectionControllerProps = {
  connectionId: 'conn-1',
  dbName: 'shop',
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
  const ctrl = createTestController(importCollectionController, {
    deps: harness.deps as never,
    props: baseProps
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useImportCollectionBridge(ctrl.api));
  await act(async () => {
    await ctrl.waitForIdle();
  });
  return { ...view, ...harness, ctrl };
};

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

/** Both inputs the import needs before it will run: a file picked through the dialog, and a name. */
async function ready(
  result: {
    current: { browseFile: () => void | Promise<void>; setCollectionName: (v: string) => void };
  },
  dialog: ReturnType<typeof makeDeps>['dialog']
) {
  await pickFile(result, dialog, '/tmp/orders.json');
  await act(async () => {
    result.current.setCollectionName('orders');
  });
}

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

describe('useImportCollectionBridge', () => {
  it('passes the target identity through untouched', async () => {
    const { result } = await mountBridge();

    expect(result.current.dbName).toBe('shop');
    expect(result.current.modalId).toBe('modal-1');
  });

  it('labels the breadcrumb once the connection tree lands', async () => {
    const { result } = await mountBridge();

    await waitFor(() => expect(result.current.connectionName).toBe('Local'));
  });

  it('starts on JSON with nothing chosen and import disabled', async () => {
    const { result } = await mountBridge();

    expect(result.current.format).toBe('json');
    expect(result.current.filePath).toBe('');
    expect(result.current.collectionName).toBe('');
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

  it('enables import only once a file and a name are present', async () => {
    const { result } = await mountBridge();

    await act(async () => result.current.setFilePath('/tmp/orders.json'));
    expect(result.current.canImport).toBe(false);

    await act(async () => result.current.setCollectionName('orders'));
    expect(result.current.canImport).toBe(true);
  });

  describe('the form group', () => {
    it('round-trips the write strategy', async () => {
      const { result } = await mountBridge();

      await act(async () => result.current.setWriteStrategy('drop-insert'));

      expect(result.current.writeStrategy).toBe('drop-insert');
      // The neighbours in the group must not move with it.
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

    it('round-trips both CSV options', async () => {
      const { result } = await mountBridge();

      await act(async () => result.current.setCsvDelimiter(';'));
      await act(async () => result.current.setCsvHasHeader(false));

      expect(result.current.csvDelimiter).toBe(';');
      expect(result.current.csvHasHeader).toBe(false);
    });
  });

  describe('the file picker', () => {
    it('changes format without discarding the chosen file', async () => {
      const { result } = await mountBridge();
      await act(async () => result.current.setFilePath('/tmp/orders.json'));

      await act(async () => result.current.onFormatChange('csv'));

      expect(result.current.format).toBe('csv');
      // Unlike the export modal, which clears its path on a destination change because there the
      // path is a destination being created, so the extension has to follow. Here it is a file the
      // user already picked and the format was detected from: a manual override (a CSV saved as
      // `.txt`, say) must not throw the pick away.
      expect(result.current.filePath).toBe('/tmp/orders.json');
    });

    it('detects the format from the file the dialog returns', async () => {
      const { result } = await mountBridge({ openFile: async () => '/tmp/orders.csv' });

      await act(async () => {
        await result.current.browseFile();
      });

      await waitFor(() => expect(result.current.format).toBe('csv'));
    });

    it('suggests a collection name from the file, without overwriting a typed one', async () => {
      const { result } = await mountBridge({ openFile: async () => '/tmp/orders.json' });

      await act(async () => {
        await result.current.browseFile();
      });
      await waitFor(() => expect(result.current.collectionName).toBe('orders'));

      await act(async () => result.current.setCollectionName('mine'));
      await act(async () => {
        await result.current.browseFile();
      });
      expect(result.current.collectionName).toBe('mine');
    });

    it('fills the path from the file dialog, filtered by format', async () => {
      const { result, dialog } = await mountBridge({ openFile: async () => '/tmp/picked.json' });

      await act(async () => {
        await result.current.browseFile();
      });

      expect(dialog.openFileGrant).toHaveBeenCalledWith('json');
      await waitFor(() => expect(result.current.filePath).toBe('/tmp/picked.json'));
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
    it('sends the file, the target name and the form options', async () => {
      const { result, calls, dialog } = await mountBridge();
      await ready(result, dialog);
      await act(async () => result.current.setWriteStrategy('drop-insert'));

      await act(async () => {
        await result.current.handleImport();
      });

      expect(calls.find((c) => c.procedure === 'importFromJSON')?.input).toMatchObject({
        dbName: 'shop',
        collectionName: 'orders',
        grant: 'grant:/tmp/orders.json',
        writeStrategy: 'drop-insert'
      });
    });

    it('routes CSV through its own procedure, with the delimiter', async () => {
      const { result, calls, dialog } = await mountBridge();
      await act(async () => result.current.onFormatChange('csv'));
      await pickFile(result, dialog, '/tmp/orders.csv');
      await act(async () => {
        result.current.setCollectionName('orders');
        result.current.setCsvDelimiter(';');
      });

      await act(async () => {
        await result.current.handleImport();
      });

      expect(calls.find((c) => c.procedure === 'importFromCSV')?.input).toMatchObject({
        csvDelimiter: ';'
      });
    });

    it('shows the import as running once it is enqueued', async () => {
      const { result, dialog } = await mountBridge();
      await ready(result, dialog);

      await act(async () => {
        await result.current.handleImport();
      });

      expect(result.current.importProgress).not.toBeNull();
    });

    it('refuses to import a file that has no grant', async () => {
      const { result, calls, toast } = await mountBridge();
      await act(async () => {
        result.current.setFilePath('/tmp/orders.json');
        result.current.setCollectionName('orders');
      });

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

    await act(async () => result.current.setCollectionName('orders'));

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
