/**
 * A bridge test for `exportDatabaseModal`: the layer between the controller's signals and the
 * plain-value controller the view renders.
 *
 * The collection picker is the specific part. `availableCollections` (renamed to
 * `allCollectionNames` across the bridge), `filteredCollections` for the search box and
 * `selectedCollections` as a `Set` land on the view at once. A bridge that crossed two of them
 * would show a plausible list and export the wrong collections, so the tests assert the contents,
 * not a count.
 *
 * The controller stores the selection as an exclusion set, so "everything checked" is the empty
 * set and the export omits `collections` rather than sending a snapshot of the names the client
 * saw. The two `handleExport` tests pin that from the view's side.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { useExportDatabaseBridge } from '@renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.bridge';
import {
  type ExportDatabaseControllerProps,
  exportDatabaseController
} from '@renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.controller';
import { act, renderHook, waitFor } from '@testing-library/react';
import { fakeCatalogRoutes, profilesFrom } from '@tests/helpers/client/fakeCatalog';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Call = { procedure: string; input: Record<string, unknown> };

const COLLECTIONS = ['carts', 'orders', 'users'];

/** Two servers, so the copy-target dropdown has more than one option. */
const CONNECTIONS = [
  {
    id: 'conn-1',
    name: 'Local',
    databases: [{ name: 'shop', collections: COLLECTIONS.map((name) => ({ name })) }]
  },
  { id: 'conn-2', name: 'Staging', databases: [{ name: 'stagingdb', collections: [] }] }
];

function makeDeps(opts?: { openDirectory?: () => Promise<string | null>; fail?: boolean }) {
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
      if (opts?.fail) throw new Error('Target unreachable');
      return { ok: true };
    }
  });

  const deps = {
    trpc: {
      connectionTree: {
        exportDatabase: record('exportDatabase'),
        duplicateDatabase: record('duplicateDatabase')
      },
      // The profiles carry no tree; the cached listing answers the collections.
      providerProfiles: fakeProfileRoutes(() => profilesFrom(CONNECTIONS)),
      operations: {
        listOperations: { query: async () => [] },
        cancelTask: record('cancelTask')
      },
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

const baseProps: ExportDatabaseControllerProps = {
  connectionId: 'conn-1',
  dbName: 'shop',
  modalId: 'modal-1'
};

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

/**
 * Mounts the bridge and drains the controller's in-flight queries inside `act`.
 *
 * The controller starts its reads at construction (the connection tree the collection list comes
 * from, the target-server list) and `renderHook` returns as soon as React commits, so on a case
 * that does not await, those promises resolve after the test body returns and re-render the hook
 * outside `act`. `waitForIdle()` is the drain.
 */
const mountBridge = async (
  opts?: Parameters<typeof makeDeps>[0],
  extra?: Partial<ExportDatabaseControllerProps>
) => {
  const harness = makeDeps(opts);
  const ctrl = createTestController(exportDatabaseController, {
    deps: harness.deps as never,
    props: { ...baseProps, ...extra }
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useExportDatabaseBridge(ctrl.api));
  await act(async () => {
    await ctrl.waitForIdle();
  });
  return { ...view, ...harness, ctrl };
};

/** The collection list arrives with the connection tree; everything below waits on it. */
const collectionsLoaded = async (result: { current: { allCollectionNames: string[] } }) =>
  waitFor(() => expect(result.current.allCollectionNames).toEqual(COLLECTIONS));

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

describe('useExportDatabaseBridge', () => {
  it('passes the source identity through untouched', async () => {
    const { result } = await mountBridge();

    expect(result.current.connectionId).toBe('conn-1');
    expect(result.current.dbName).toBe('shop');
    expect(result.current.modalId).toBe('modal-1');
  });

  it('starts in files mode on JSON with no directory chosen', async () => {
    const { result } = await mountBridge();

    expect(result.current.mode).toBe('files');
    expect(result.current.format).toBe('json');
    expect(result.current.dirPath).toBe('');
    expect(result.current.isExporting).toBe(false);
    expect(result.current.exportProgress).toBeNull();
  });

  it('defaults the copy target to the same server and a _copy database', async () => {
    const { result } = await mountBridge();

    expect(result.current.targetConnectionId).toBe('conn-1');
    expect(result.current.targetDbName).toBe('shop_copy');
  });

  it('opens straight into database mode when a target was prefilled', async () => {
    const { result } = await mountBridge(undefined, {
      prefillTarget: { connectionId: 'conn-2', dbName: 'stagingdb' }
    });

    expect(result.current.mode).toBe('database');
    expect(result.current.targetConnectionId).toBe('conn-2');
    expect(result.current.targetDbName).toBe('stagingdb');
  });

  it('offers every connection as a copy target once the tree lands', async () => {
    const { result } = await mountBridge();

    await waitFor(() =>
      expect(result.current.connectionOptions).toEqual([
        { value: 'conn-1', label: 'Local' },
        { value: 'conn-2', label: 'Staging' }
      ])
    );
    expect(result.current.connectionName).toBe('Local');
  });

  describe('the collection picker', () => {
    it('lists the database’s collections, sorted, all selected', async () => {
      const { result } = await mountBridge();
      await collectionsLoaded(result);

      expect(result.current.filteredCollections).toEqual(COLLECTIONS);
      expect([...result.current.selectedCollections].sort()).toEqual(COLLECTIONS);
      expect(result.current.allSelected).toBe(true);
    });

    it('unchecks one collection and checks it back', async () => {
      const { result } = await mountBridge();
      await collectionsLoaded(result);

      await act(async () => result.current.toggleCollection('orders'));

      expect([...result.current.selectedCollections].sort()).toEqual(['carts', 'users']);
      expect(result.current.allSelected).toBe(false);

      await act(async () => result.current.toggleCollection('orders'));
      expect(result.current.allSelected).toBe(true);
    });

    it('narrows the list as the search box moves', async () => {
      const { result } = await mountBridge();
      await collectionsLoaded(result);

      await act(async () => result.current.setCollectionSearch('ers'));

      expect(result.current.collectionSearch).toBe('ers');
      expect(result.current.filteredCollections).toEqual(['orders', 'users']);
      // The full list stays intact behind the filter — the checkboxes outside it
      // are still selected and still exported.
      expect(result.current.allCollectionNames).toEqual(COLLECTIONS);
    });

    it('deselects and reselects everything', async () => {
      const { result } = await mountBridge();
      await collectionsLoaded(result);

      await act(async () => result.current.deselectAll());
      expect(result.current.selectedCollections.size).toBe(0);
      expect(result.current.allSelected).toBe(false);
      expect(result.current.canExport).toBe(false);

      await act(async () => result.current.selectAll());
      expect([...result.current.selectedCollections].sort()).toEqual(COLLECTIONS);
    });
  });

  describe('exporting to files', () => {
    it('fills the directory from the picker', async () => {
      const { result, dialog } = await mountBridge({ openDirectory: async () => '/tmp/dump' });

      await act(async () => {
        await result.current.browseDirectory();
      });

      expect(dialog.openDirectoryGrant).toHaveBeenCalled();
      await waitFor(() => expect(result.current.dirPath).toBe('/tmp/dump'));
    });

    it('omits the collection list entirely when everything is selected', async () => {
      const { result, calls, dialog } = await mountBridge();
      await collectionsLoaded(result);
      await pickDirectory(result, dialog, '/tmp/dump');

      await act(async () => {
        await result.current.handleExport();
      });

      const input = calls.find((c) => c.procedure === 'exportDatabase')?.input;
      expect(input).toMatchObject({ dbName: 'shop', grant: 'grant:/tmp/dump', format: 'json' });
      // Not a snapshot of the names this client saw — the server exports the
      // database as it stands at export time.
      expect(input?.['collections']).toBeUndefined();
    });

    it('sends just the checked collections once one is unchecked', async () => {
      const { result, calls, dialog } = await mountBridge();
      await collectionsLoaded(result);
      await pickDirectory(result, dialog, '/tmp/dump');
      await act(async () => result.current.toggleCollection('orders'));

      await act(async () => {
        await result.current.handleExport();
      });

      const input = calls.find((c) => c.procedure === 'exportDatabase')?.input;
      expect((input!['collections'] as string[]).sort()).toEqual(['carts', 'users']);
    });

    it('refuses to export with no directory chosen', async () => {
      const { result, calls, toast } = await mountBridge();
      await collectionsLoaded(result);

      await act(async () => {
        await result.current.handleExport();
      });

      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith('Please select a directory to export to');
    });

    it('refuses to export a directory that has no grant', async () => {
      const { result, calls, toast } = await mountBridge();
      await collectionsLoaded(result);
      await act(async () => result.current.setDirPath('/tmp/dump'));

      await act(async () => {
        await result.current.handleExport();
      });

      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith('Please select a directory to export to');
    });
  });

  describe('copying to a database', () => {
    it('duplicates into the target the view chose', async () => {
      const { result, calls } = await mountBridge();
      await collectionsLoaded(result);
      await act(async () => result.current.setMode('database'));
      await act(async () => {
        result.current.setTargetConnectionId('conn-2');
        result.current.setTargetDbName('shop_backup');
      });

      await act(async () => {
        await result.current.handleExport();
      });

      expect(calls.find((c) => c.procedure === 'duplicateDatabase')?.input).toMatchObject({
        sourceDbName: 'shop',
        targetConnectionId: 'conn-2',
        targetDbName: 'shop_backup'
      });
    });

    it('refuses to copy with the target database name emptied', async () => {
      const { result, calls, toast } = await mountBridge();
      await collectionsLoaded(result);
      await act(async () => result.current.setMode('database'));
      await act(async () => result.current.setTargetDbName(''));

      await act(async () => {
        await result.current.handleExport();
      });

      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith('Please enter a target database name');
    });
  });

  it('keeps the modal open so the target can be corrected after a failure', async () => {
    const { result, toast, dialog } = await mountBridge({ fail: true });
    await collectionsLoaded(result);
    await pickDirectory(result, dialog, '/tmp/dump');

    await act(async () => {
      await result.current.handleExport();
    });

    expect(toast.error).toHaveBeenCalledWith('Export failed', { detail: 'Target unreachable' });
    expect(result.current.isExporting).toBe(false);
    expect(result.current.exportProgress).toBeNull();
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = await mountBridge();
    const first = result.current;

    await act(async () => result.current.setDirPath('/tmp/dump'));

    expect(result.current).not.toBe(first);
  });

  it('keeps the same object across a render that changed nothing', async () => {
    const { result, rerender } = await mountBridge();
    await collectionsLoaded(result);
    const first = result.current;

    rerender();
    expect(result.current).toBe(first);
  });
});
