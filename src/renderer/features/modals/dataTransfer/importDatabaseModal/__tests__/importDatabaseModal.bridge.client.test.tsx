/**
 * A bridge test for `importDatabaseModal`: the layer between the controller's signals and the
 * plain-value controller the view renders.
 *
 * This is the only bridge in `dataTransfer/` that still composes rather than only unwraps:
 * `breadcrumbSegments` is a `useMemo` over `breadcrumbFor(label, dbName.value)`, joining a
 * controller computed to a live field. The helper itself is covered in
 * `importDatabaseModal.helpers.client.test.ts`; these tests add that the bridge feeds it the
 * current database name, not a stale one.
 *
 * The other thing worth reaching through the bridge is `dirScan`. The scan is keyed on
 * `[grant, format]`, so changing either re-queries, and `canImport` stays false until the scan
 * reports a non-zero file count: a directory with nothing importable in it must not offer an
 * enabled Import button.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { useImportDatabaseBridge } from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.bridge';
import {
  type ImportDatabaseControllerProps,
  importDatabaseController
} from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.controller';
import { act, renderHook, waitFor } from '@testing-library/react';
import { fakeCatalogRoutes, profilesFrom } from '@tests/helpers/client/fakeCatalog';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Call = { procedure: string; input: Record<string, unknown> };

const CONNECTIONS = [
  {
    id: 'conn-1',
    name: 'Local',
    databases: [{ name: 'shop' }, { name: 'analytics' }]
  }
];

function makeDeps(opts?: {
  openDirectory?: () => Promise<string | null>;
  scan?: (input: { grant: string; format: string }) => Promise<unknown>;
  fail?: boolean;
}) {
  const calls: Call[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const dialog = {
    openFileGrant: vi.fn(async (_type: string) => null),
    // The grant method answers the path the test names, with a grant named after it.
    openDirectoryGrant: vi.fn(async () => {
      const path = opts?.openDirectory ? await opts.openDirectory() : null;
      return path === null ? null : { path, grant: `grant:${path}` };
    })
  };
  const record = (procedure: string) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input: input as Record<string, unknown> });
      if (opts?.fail) throw new Error('Import rejected');
      return { ok: true };
    }
  });

  const deps = {
    trpc: {
      import: {
        importDatabase: record('importDatabase'),
        scanDirectory: {
          query: async (input: { grant: string; format: string }) =>
            opts?.scan ? await opts.scan(input) : { count: 3, files: ['a', 'b', 'c'] }
        }
      },
      operations: {
        listOperations: { query: async () => [] },
        cancelTask: record('cancelTask')
      },
      // The profiles carry no tree; the cached listings answer the databases.
      providerProfiles: fakeProfileRoutes(() => profilesFrom(CONNECTIONS)),
      providerCatalog: fakeCatalogRoutes(() => CONNECTIONS)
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

const baseProps: ImportDatabaseControllerProps = {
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
 *
 * `mountUndrained` is for the one case that asserts the state before resolution: the breadcrumb
 * falling back to the connection id before the tree lands. It must be synchronous, because an
 * `await` on an async helper already yields enough time for the tree to resolve.
 */
const mountUndrained = (
  opts?: Parameters<typeof makeDeps>[0],
  extra?: Partial<ImportDatabaseControllerProps>
) => {
  const harness = makeDeps(opts);
  const ctrl = createTestController(importDatabaseController, {
    deps: harness.deps as never,
    props: { ...baseProps, ...extra }
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useImportDatabaseBridge(ctrl.api));
  return { ...view, ...harness, ctrl };
};

const mountBridge = async (
  opts?: Parameters<typeof makeDeps>[0],
  extra?: Partial<ImportDatabaseControllerProps>
) => {
  const mounted = mountUndrained(opts, extra);
  await act(async () => {
    await mounted.ctrl.waitForIdle();
  });
  return mounted;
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

/** Picks `path` through the directory dialog, so the controller holds the grant for it. */
async function pickDirectory(
  result: { current: { browseDirectory: () => void | Promise<void> } },
  dialog: ReturnType<typeof makeDeps>['dialog'],
  path: string
): Promise<void> {
  dialog.openDirectoryGrant.mockResolvedValueOnce({ path, grant: `grant:${path}` });
  await act(async () => {
    await result.current.browseDirectory();
  });
}

describe('useImportDatabaseBridge', () => {
  it('passes the modal identity through untouched', async () => {
    const { result } = await mountBridge();

    expect(result.current.modalId).toBe('modal-1');
    expect(result.current.dbName).toBe('shop');
  });

  it('starts with no directory chosen and import disabled', async () => {
    const { result } = await mountBridge();

    expect(result.current.dirPath).toBe('');
    expect(result.current.dirScan).toBeUndefined();
    expect(result.current.canImport).toBe(false);
    expect(result.current.isImporting).toBe(false);
    expect(result.current.importProgress).toBeNull();
  });

  it('surfaces the shared import-form defaults', async () => {
    const { result } = await mountBridge();

    expect(result.current.format).toBe('json');
    expect(result.current.writeStrategy).toBe('insert');
    expect(result.current.stopOnError).toBe(false);
    expect(result.current.typeInference).toBe(true);
    expect(result.current.csvDelimiter).toBe(',');
    expect(result.current.csvHasHeader).toBe(true);
  });

  describe('the database selector', () => {
    it('stays hidden when the modal was opened from a database', async () => {
      const { result } = await mountBridge();

      expect(result.current.showDbSelector).toBe(false);
    });

    it('shows, with the connection’s databases, when opened from the connection menu', async () => {
      const { result } = await mountBridge(undefined, { dbName: '' });

      expect(result.current.showDbSelector).toBe(true);
      await waitFor(() => expect(result.current.availableDatabases).toEqual(['shop', 'analytics']));
    });
  });

  describe('the breadcrumb, the one thing this bridge composes', () => {
    it('is just the connection until a database is named', async () => {
      const { result } = await mountBridge(undefined, { dbName: '' });

      await waitFor(() => expect(result.current.breadcrumbSegments).toEqual([{ label: 'Local' }]));
    });

    it('extends the breadcrumb as soon as a database name is typed', async () => {
      const { result } = await mountBridge(undefined, { dbName: '' });
      await waitFor(() => expect(result.current.breadcrumbSegments).toHaveLength(1));

      await act(async () => result.current.setDbName('restored'));

      expect(result.current.breadcrumbSegments).toEqual([
        { label: 'Local' },
        { label: 'restored', highlight: true }
      ]);
    });

    it('falls back to the connection id until the tree lands', async () => {
      // Undrained on purpose: this case asserts the state before the tree lands.
      const { result, ctrl } = mountUndrained();

      expect(result.current.breadcrumbSegments[0]).toEqual({ label: 'conn-1' });

      // …and now let the tree land inside the case, so its arrival is not an un-`act`ed
      // re-render charged to whatever runs next.
      await act(async () => {
        await ctrl.waitForIdle();
      });
    });
  });

  describe('the directory scan', () => {
    it('reports what the scan found', async () => {
      const { result, dialog } = await mountBridge();

      await pickDirectory(result, dialog, '/tmp/dump');

      await waitFor(() => expect(result.current.dirScan).toMatchObject({ count: 3 }));
      expect(result.current.canImport).toBe(true);
    });

    it('scans with the grant the dialog issued, not the path', async () => {
      const inputs: Array<{ grant: string; format: string }> = [];
      const { result, dialog } = await mountBridge({
        scan: async (input) => {
          inputs.push(input);
          return { count: 1, files: ['a'] };
        }
      });

      await pickDirectory(result, dialog, '/tmp/dump');

      await waitFor(() => expect(inputs).toEqual([{ grant: 'grant:/tmp/dump', format: 'json' }]));
    });

    it('does not scan a path that has no grant', async () => {
      const seen: unknown[] = [];
      const { result } = await mountBridge({
        scan: async (input) => {
          seen.push(input);
          return { count: 1, files: ['a'] };
        }
      });

      await act(async () => result.current.setDirPath('/tmp/dump'));

      expect(seen).toEqual([]);
      expect(result.current.canImport).toBe(false);
    });

    it('keeps import disabled for a directory with nothing importable in it', async () => {
      const { result, dialog } = await mountBridge({
        scan: async () => ({ count: 0, files: [] })
      });

      await pickDirectory(result, dialog, '/tmp/empty');

      await waitFor(() => expect(result.current.dirScan).toMatchObject({ count: 0 }));
      expect(result.current.canImport).toBe(false);
    });

    it('re-scans when the format changes', async () => {
      const seen: string[] = [];
      const { result, dialog } = await mountBridge({
        scan: async ({ format }) => {
          seen.push(format);
          return { count: 1, files: ['a'] };
        }
      });
      await pickDirectory(result, dialog, '/tmp/dump');
      await waitFor(() => expect(seen).toContain('json'));

      await act(async () => result.current.setFormat('csv'));

      await waitFor(() => expect(seen).toContain('csv'));
    });

    it('fills the directory from the picker', async () => {
      const { result, dialog } = await mountBridge({ openDirectory: async () => '/tmp/picked' });

      await act(async () => {
        await result.current.browseDirectory();
      });

      expect(dialog.openDirectoryGrant).toHaveBeenCalled();
      await waitFor(() => expect(result.current.dirPath).toBe('/tmp/picked'));
    });
  });

  describe('running the import', () => {
    it('sends the directory, the database and the form options', async () => {
      const { result, calls, dialog } = await mountBridge();
      await pickDirectory(result, dialog, '/tmp/dump');
      await waitFor(() => expect(result.current.canImport).toBe(true));
      await act(async () => result.current.setWriteStrategy('drop-insert'));

      await act(async () => {
        await result.current.handleImport();
      });

      expect(calls.find((c) => c.procedure === 'importDatabase')?.input).toMatchObject({
        connectionId: 'conn-1',
        dbName: 'shop',
        grant: 'grant:/tmp/dump',
        format: 'json',
        writeStrategy: 'drop-insert'
      });
    });

    it('refuses to import with no directory chosen', async () => {
      const { result, calls, toast } = await mountBridge();

      await act(async () => {
        await result.current.handleImport();
      });

      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith(
        'Please select a directory containing files to import'
      );
    });

    it('refuses to import a directory that has no grant', async () => {
      const { result, calls, toast } = await mountBridge();
      await act(async () => result.current.setDirPath('/tmp/dump'));

      await act(async () => {
        await result.current.handleImport();
      });

      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith(
        'Please select a directory containing files to import'
      );
    });

    it('refuses to import with no database named', async () => {
      const { result, calls, toast, dialog } = await mountBridge(undefined, { dbName: '' });
      await pickDirectory(result, dialog, '/tmp/dump');

      await act(async () => {
        await result.current.handleImport();
      });

      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith('Please enter or select a database name');
    });
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = await mountBridge();
    const first = result.current;

    await act(async () => result.current.setDbName('restored'));

    expect(result.current).not.toBe(first);
  });

  it('keeps the same object across a render that changed nothing', async () => {
    const { result, rerender } = await mountBridge();
    await waitFor(() => expect(result.current.breadcrumbSegments[0]?.label).toBe('Local'));
    const first = result.current;

    rerender();
    // `breadcrumbSegments` has its own memo keyed on `[label, dbName.value]`, so it does
    // not re-mint an array on a render that changed neither.
    expect(result.current).toBe(first);
  });
});
