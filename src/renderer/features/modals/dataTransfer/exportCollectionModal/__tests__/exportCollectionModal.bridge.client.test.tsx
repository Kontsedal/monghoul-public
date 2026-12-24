/**
 * A bridge test for `exportCollectionModal`: the layer between the controller's signals and the
 * plain-value controller the view renders.
 *
 * Three connection-tree projections (`connectionName`, `connectionOptions`,
 * `targetDatabaseOptions`) land asynchronously off the profile routes, so the tests let the query
 * fetch from the fake `trpc` instead of seeding a cache.
 *
 * Three controller behaviours are reached through the bridge, because each moves a bound field as
 * a side effect of another control:
 *
 * - changing the destination clears the chosen file path and its grant,
 * - toggling compression clears that pick, because its grant covers only the picked path,
 * - changing the target connection reconciles the target database.
 *
 * Two wiring details have no test of their own: the file path subscription and the
 * `targetDatabaseOptions` dependency. A co-moving value covers each (`canExport` is computed over
 * `filePath`, and the reconcile writes `targetDbName` in the same tick), so the tests pin the
 * behaviour, not the wiring.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { useExportCollectionBridge } from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.bridge';
import {
  type ExportCollectionControllerProps,
  exportCollectionController
} from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.controller';
import { act, renderHook, waitFor } from '@testing-library/react';
import { fakeCatalogRoutes, profilesFrom } from '@tests/helpers/client/fakeCatalog';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Call = { procedure: string; input: Record<string, unknown> };

/** Two servers, so the target-database reconcile has something to reconcile against. */
const CONNECTIONS = [
  {
    id: 'conn-1',
    name: 'Local',
    databases: [{ name: 'testdb' }, { name: 'analytics' }]
  },
  {
    id: 'conn-2',
    name: 'Staging',
    databases: [{ name: 'stagingdb' }]
  }
];

function makeDeps(opts?: { saveFile?: () => Promise<string | null>; fail?: unknown }) {
  const calls: Call[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const dialog = {
    openFile: vi.fn(async (_type: string) => null),
    openDirectory: vi.fn(async () => null),
    // The grant method answers the path the test names, with a grant named after it.
    saveFileGrant: vi.fn(async (_type: string, _name: string) => {
      const path = opts?.saveFile ? await opts.saveFile() : '/tmp/export.json';
      return path === null ? null : { path, grant: `grant:${path}` };
    })
  };
  const record = (procedure: string) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input: input as Record<string, unknown> });
      if (opts && 'fail' in opts) throw opts.fail;
      return { ok: true };
    }
  });

  const deps = {
    trpc: {
      export: {
        exportToCSV: record('exportToCSV'),
        exportToJSON: record('exportToJSON'),
        exportToExcel: record('exportToExcel'),
        exportToCollection: record('exportToCollection')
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

const baseProps: ExportCollectionControllerProps = {
  connectionId: 'conn-1',
  dbName: 'testdb',
  collectionName: 'users',
  modalId: 'modal-1'
};

/** Picks `path` through the save dialog, so the controller holds the grant for it. */
async function pickFile(
  result: { current: { handleBrowseFile: () => void | Promise<void> } },
  dialog: ReturnType<typeof makeDeps>['dialog'],
  path: string
): Promise<void> {
  dialog.saveFileGrant.mockResolvedValueOnce({ path, grant: `grant:${path}` });
  await act(async () => {
    await result.current.handleBrowseFile();
  });
}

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
  extra?: Partial<ExportCollectionControllerProps>
) => {
  const harness = makeDeps(opts);
  const ctrl = createTestController(exportCollectionController, {
    deps: harness.deps as never,
    props: { ...baseProps, ...extra }
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useExportCollectionBridge(ctrl.api));
  return { ...view, ...harness, ctrl };
};

const mountBridge = async (
  opts?: Parameters<typeof makeDeps>[0],
  extra?: Partial<ExportCollectionControllerProps>
) => {
  const mounted = mountUndrained(opts, extra);
  await act(async () => {
    await mounted.ctrl.waitForIdle();
  });
  return mounted;
};

/** The connection tree lands asynchronously; every projection off it waits on this. */
const treeLoaded = async (result: { current: { connectionName: string } }) =>
  waitFor(() => expect(result.current.connectionName).toBe('Local'));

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

describe('useExportCollectionBridge', () => {
  it('passes the source identity through untouched', async () => {
    const { result } = await mountBridge();

    expect(result.current.dbName).toBe('testdb');
    expect(result.current.collectionName).toBe('users');
    expect(result.current.modalId).toBe('modal-1');
  });

  it('starts on JSON with no file chosen and nothing running', async () => {
    const { result } = await mountBridge();

    expect(result.current.destination).toBe('json');
    expect(result.current.filePath).toBe('');
    expect(result.current.isExporting).toBe(false);
    expect(result.current.exportProgress).toBeNull();
    expect(result.current.canExport).toBe(false);
  });

  it('surfaces the documented export defaults', async () => {
    const { result } = await mountBridge();

    expect(result.current.ejsonMode).toBe('relaxed');
    expect(result.current.jsonFormat).toBe('array');
    expect(result.current.prettyPrint).toBe(true);
    expect(result.current.compress).toBe(false);
    expect(result.current.csvDelimiter).toBe(',');
    expect(result.current.csvFlattenArrays).toBe(false);
    expect(result.current.limit).toBe('');
    expect(result.current.filter).toBe('');
  });

  describe('the connection-tree projections', () => {
    it('falls back to the connection id until the tree lands, then shows the name', async () => {
      // Undrained on purpose: the first half of this case asserts the state before the tree lands.
      // `treeLoaded` below is the drain.
      const { result } = mountUndrained();

      // `connectionRead` resolves to `connection?.name || connectionId`, so the
      // breadcrumb reads as an id rather than going blank on first paint.
      expect(result.current.connectionName).toBe('conn-1');
      await treeLoaded(result);
    });

    it('offers every connection as a copy target', async () => {
      const { result } = await mountBridge();
      await treeLoaded(result);

      expect(result.current.connectionOptions).toEqual([
        { value: 'conn-1', label: 'Local' },
        { value: 'conn-2', label: 'Staging' }
      ]);
    });

    it("lists the selected target's databases", async () => {
      const { result } = await mountBridge();
      await treeLoaded(result);

      expect(result.current.targetDatabaseOptions).toEqual([
        { value: 'testdb', label: 'testdb' },
        { value: 'analytics', label: 'analytics' }
      ]);
    });

    it('reconciles the target database when the target connection changes', async () => {
      const { result } = await mountBridge();
      await treeLoaded(result);

      await act(async () => result.current.setTargetConnectionId('conn-2'));

      await waitFor(() =>
        expect(result.current.targetDatabaseOptions).toEqual([
          { value: 'stagingdb', label: 'stagingdb' }
        ])
      );
      // Leaving the previous server's db name in place would create a database
      // of that name on the target server at first write.
      expect(result.current.targetDbName).toBe('stagingdb');
    });
  });

  describe('the destination selector', () => {
    it('clears the chosen file path and its grant when the destination changes', async () => {
      const { result, dialog, calls, toast } = await mountBridge();
      await pickFile(result, dialog, '/tmp/users.json');
      expect(result.current.filePath).toBe('/tmp/users.json');

      await act(async () => result.current.handleDestinationChange('csv'));

      expect(result.current.destination).toBe('csv');
      expect(result.current.filePath).toBe('');
      // The grant went with the path: a run now has nothing to send.
      await act(async () => {
        await result.current.handleExport();
      });
      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith('Please select a file location');
    });

    it('opens straight into collection mode when a target was prefilled', async () => {
      const { result } = await mountBridge(undefined, {
        prefillTarget: { connectionId: 'conn-2', dbName: 'stagingdb' }
      });

      expect(result.current.destination).toBe('collection');
      expect(result.current.targetConnectionId).toBe('conn-2');
      expect(result.current.targetCollectionName).toBe('users');
    });
  });

  describe('the file destination', () => {
    it('round-trips the file path', async () => {
      const { result } = await mountBridge();

      await act(async () => result.current.setFilePath('/tmp/users.json'));

      expect(result.current.filePath).toBe('/tmp/users.json');
      expect(result.current.canExport).toBe(true);
    });

    it('fills the path from the save dialog', async () => {
      const { result, dialog } = await mountBridge();

      await act(async () => {
        await result.current.handleBrowseFile();
      });

      expect(dialog.saveFileGrant).toHaveBeenCalledWith('json', 'users');
      await waitFor(() => expect(result.current.filePath).toBe('/tmp/export.json'));
    });

    it('leaves the path alone when the dialog is dismissed', async () => {
      const { result } = await mountBridge({ saveFile: async () => null });
      await act(async () => result.current.setFilePath('/tmp/keep.json'));

      await act(async () => {
        await result.current.handleBrowseFile();
      });

      expect(result.current.filePath).toBe('/tmp/keep.json');
    });

    it('clears the picked file when compression is toggled', async () => {
      const { result, dialog, calls, toast } = await mountBridge();
      await pickFile(result, dialog, '/tmp/users.json');

      await act(async () => result.current.setCompress(true));

      expect(result.current.compress).toBe(true);
      expect(result.current.filePath).toBe('');
      await act(async () => {
        await result.current.handleExport();
      });
      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith('Please select a file location');
    });

    it('keeps the picked file when compression is set to the value it already has', async () => {
      const { result, dialog } = await mountBridge();
      await pickFile(result, dialog, '/tmp/users.json');

      await act(async () => result.current.setCompress(false));

      expect(result.current.compress).toBe(false);
      expect(result.current.filePath).toBe('/tmp/users.json');
    });

    it('asks for the compressed-JSON dialog on the next pick after a toggle', async () => {
      const { result, dialog } = await mountBridge();
      await act(async () => result.current.setCompress(true));

      await act(async () => {
        await result.current.handleBrowseFile();
      });

      expect(dialog.saveFileGrant).toHaveBeenCalledWith('json.gz', 'users');
    });

    it('exports JSON with the format options the view collected', async () => {
      const { result, calls, dialog } = await mountBridge();
      await pickFile(result, dialog, '/tmp/users.json');
      await act(async () => {
        result.current.setEjsonMode('canonical');
      });
      await act(async () => result.current.setJSONFormat('ndjson'));

      await act(async () => {
        await result.current.handleExport();
      });

      expect(calls.find((c) => c.procedure === 'exportToJSON')?.input).toMatchObject({
        grant: 'grant:/tmp/users.json',
        ejsonMode: 'canonical',
        jsonFormat: 'ndjson'
      });
    });

    it('exports CSV with its delimiter', async () => {
      const { result, calls, dialog } = await mountBridge();
      await act(async () => result.current.handleDestinationChange('csv'));
      await pickFile(result, dialog, '/tmp/users.csv');
      await act(async () => {
        result.current.setCsvDelimiter(';');
      });

      await act(async () => {
        await result.current.handleExport();
      });

      expect(calls.find((c) => c.procedure === 'exportToCSV')?.input).toMatchObject({
        csvDelimiter: ';'
      });
    });

    it('refuses to export a file with no path chosen', async () => {
      const { result, calls, toast } = await mountBridge();

      await act(async () => {
        await result.current.handleExport();
      });

      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith('Please select a file location');
      expect(result.current.isExporting).toBe(false);
    });

    it('refuses to export a path that has no grant', async () => {
      const { result, calls, toast } = await mountBridge();
      await act(async () => result.current.setFilePath('/tmp/users.json'));

      await act(async () => {
        await result.current.handleExport();
      });

      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith('Please select a file location');
      expect(result.current.isExporting).toBe(false);
    });

    it('parses the limit and passes the filter through', async () => {
      const { result, calls, dialog } = await mountBridge();
      await pickFile(result, dialog, '/tmp/users.json');
      await act(async () => {
        result.current.setLimit('250');
      });
      await act(async () => result.current.setFilter('{ "active": true }'));

      await act(async () => {
        await result.current.handleExport();
      });

      expect(calls[0]?.input).toMatchObject({ limit: 250, filter: '{ "active": true }' });
    });
  });

  describe('the collection destination', () => {
    it('copies into the target the view chose', async () => {
      const { result, calls } = await mountBridge();
      await treeLoaded(result);
      await act(async () => result.current.handleDestinationChange('collection'));
      await act(async () => {
        result.current.setTargetCollectionName('users_copy');
        result.current.setWriteMode('upsert');
      });
      await act(async () => result.current.handleToggleCopyIndexes());

      await act(async () => {
        await result.current.handleExport();
      });

      expect(calls.find((c) => c.procedure === 'exportToCollection')?.input).toMatchObject({
        sourceCollectionName: 'users',
        targetConnectionId: 'conn-1',
        targetCollectionName: 'users_copy',
        writeMode: 'upsert',
        copyIndexes: true
      });
    });

    it('refuses to copy with no target collection named', async () => {
      const { result, calls, toast } = await mountBridge();
      await act(async () => result.current.handleDestinationChange('collection'));

      await act(async () => {
        await result.current.handleExport();
      });

      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith('Please enter a target collection name');
    });
  });

  it('keeps the modal open so the destination can be corrected after a failure', async () => {
    const { result, toast, dialog } = await mountBridge({ fail: new Error('disk full') });
    await pickFile(result, dialog, '/tmp/users.json');

    await act(async () => {
      await result.current.handleExport();
    });

    expect(toast.error).toHaveBeenCalledWith('Export failed', { detail: 'disk full' });
    expect(result.current.isExporting).toBe(false);
    expect(result.current.exportProgress).toBeNull();
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = await mountBridge();
    const first = result.current;

    await act(async () => result.current.setFilePath('/tmp/users.json'));

    expect(result.current).not.toBe(first);
  });

  it('keeps the same object across a render that changed nothing', async () => {
    const { result, rerender } = await mountBridge();
    await treeLoaded(result);
    const first = result.current;

    rerender();
    // Every setter is an arrow over `api.<field>.set`, and `api` is stable for the
    // controller's lifetime — that is what lets the memo hold here.
    expect(result.current).toBe(first);
  });
});
