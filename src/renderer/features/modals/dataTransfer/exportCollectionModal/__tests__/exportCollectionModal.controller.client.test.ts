/**
 * Controller tests for the export-collection modal, over one plain deps object. The
 * `connectionName` cases and the target-database options derive from the seeded connection tree;
 * polling and close-on-completion are covered in `longTask.client.test.ts`.
 */

import { createTestController } from '@kontsedal/olas-core/testing';
import {
  type ExportCollectionControllerProps,
  exportCollectionController
} from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.controller';
import { catalogFromTreeRoute } from '@tests/helpers/client/fakeCatalog';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { describe, expect, it, vi } from 'vitest';

type Call = { procedure: string; input: Record<string, unknown> };

/** Enough of a profile row for `connectionRead` and `adminProtection`. */
type TestConnection = {
  id: string;
  name: string;
  writeProtection?: { enabled?: boolean; protectedCollections?: string[] };
  databases?: Array<{ name: string }>;
};

function makeDeps(opts?: {
  saveFile?: () => Promise<string | null>;
  fail?: unknown;
  /** The tree `connectionRead` subscribes to. Absent by default. */
  connections?: TestConnection[];
  /** What the write-protection dialog answers. */
  confirm?: boolean;
}) {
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

  const confirmAsk = vi.fn(async (_input: unknown) => opts?.confirm ?? true);

  const deps = {
    trpc: {
      export: {
        exportToCSV: record('exportToCSV'),
        exportToJSON: record('exportToJSON'),
        exportToExcel: record('exportToExcel'),
        exportToCollection: record('exportToCollection')
      },
      sqlExport: { exportTable: record('sqlExport.exportTable') },
      redisExport: { exportKeys: record('redisExport.exportKeys') },
      providerProfiles: fakeProfileRoutes(() => opts?.connections ?? []),
      operations: {
        listOperations: { query: async () => [] },
        cancelTask: record('cancelTask')
      }
    },
    confirm: { ask: confirmAsk },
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
  // The catalog reads answer from the same tree.
  (deps['trpc'] as Record<string, unknown>)['providerCatalog'] = catalogFromTreeRoute(deps['trpc']);

  return { deps, calls, toast, modals, log, dialog, confirmAsk };
}

const baseProps: ExportCollectionControllerProps = {
  connectionId: 'conn-1',
  dbName: 'testdb',
  collectionName: 'users',
  modalId: 'modal-1'
};

const make = (deps: Record<string, unknown>, extra?: Partial<ExportCollectionControllerProps>) =>
  createTestController(exportCollectionController, {
    deps: deps as never,
    props: { ...baseProps, ...extra }
  });

/** Picks `path` through the save dialog, so the controller holds the grant for it. */
async function pickFile(
  c: { api: { handleBrowseFile: () => Promise<void> } },
  dialog: ReturnType<typeof makeDeps>['dialog'],
  path: string
): Promise<void> {
  dialog.saveFileGrant.mockResolvedValueOnce({ path, grant: `grant:${path}` });
  await c.api.handleBrowseFile();
}

describe('exportCollectionController — initial state', () => {
  it('starts on JSON with no file chosen and nothing running', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.destination.value).toBe('json');
    expect(c.api.filePath.value).toBe('');
    expect(c.api.isExporting.value).toBe(false);
    expect(c.api.exportProgress.value).toBe(null);
    expect(c.api.modalId).toBe('modal-1');
    c.dispose();
  });

  it('defaults the copy target to the source, with no collection name', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.targetConnectionId.value).toBe('conn-1');
    expect(c.api.targetDbName.value).toBe('testdb');
    expect(c.api.targetCollectionName.value).toBe('');
    expect(c.api.writeMode.value).toBe('insert');
    expect(c.api.copyIndexes.value).toBe(false);
    c.dispose();
  });

  it('opens straight into collection mode when a target was prefilled', () => {
    const { deps } = makeDeps();
    const c = make(deps, { prefillTarget: { connectionId: 'conn-2', dbName: 'otherdb' } });
    expect(c.api.destination.value).toBe('collection');
    expect(c.api.targetConnectionId.value).toBe('conn-2');
    expect(c.api.targetDbName.value).toBe('otherdb');
    // Copying keeps the source name, which is the point of "Copy Collection".
    expect(c.api.targetCollectionName.value).toBe('users');
    c.dispose();
  });

  it('exposes the documented export defaults', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.ejsonMode.value).toBe('relaxed');
    expect(c.api.jsonFormat.value).toBe('array');
    expect(c.api.prettyPrint.value).toBe(true);
    expect(c.api.compress.value).toBe(false);
    expect(c.api.csvDelimiter.value).toBe(',');
    expect(c.api.csvFlattenArrays.value).toBe(false);
    expect(c.api.limit.value).toBe('');
    expect(c.api.filter.value).toBe('');
    c.dispose();
  });
});

describe('exportCollectionController — destination', () => {
  it('switches between the file formats', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.handleDestinationChange('csv');
    expect(c.api.destination.value).toBe('csv');
    c.api.handleDestinationChange('json');
    expect(c.api.destination.value).toBe('json');
    c.dispose();
  });

  it('clears a chosen file path and its grant, since they no longer match the format', async () => {
    const { deps, dialog, calls, toast } = makeDeps();
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/data.json');

    c.api.handleDestinationChange('csv');

    expect(c.api.filePath.value).toBe('');
    // The grant went with the path: a run now has nothing to send.
    await c.api.handleExport();
    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please select a file location');
    c.dispose();
  });

  it('switches to Excel and to a MongoDB copy', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.handleDestinationChange('excel');
    expect(c.api.destination.value).toBe('excel');
    c.api.handleDestinationChange('collection');
    expect(c.api.destination.value).toBe('collection');
    c.dispose();
  });
});

describe('exportCollectionController — choosing a file', () => {
  it('fills the path, and a cancelled dialog leaves it alone', async () => {
    const { deps, dialog } = makeDeps();
    const c = make(deps);

    await c.api.handleBrowseFile();
    expect(c.api.filePath.value).toBe('/tmp/export.json');

    dialog.saveFileGrant.mockImplementationOnce(async () => null);
    await c.api.handleBrowseFile();
    expect(c.api.filePath.value).toBe('/tmp/export.json');
    c.dispose();
  });

  it('a second pick replaces the grant with the path, and a cancel keeps the pair', async () => {
    const { deps, dialog, calls } = makeDeps();
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/a.json');
    await pickFile(c, dialog, '/tmp/b.json');
    dialog.saveFileGrant.mockImplementationOnce(async () => null);
    await c.api.handleBrowseFile();

    await c.api.handleExport();
    expect(c.api.filePath.value).toBe('/tmp/b.json');
    expect(calls[0]?.input['grant']).toBe('grant:/tmp/b.json');
    c.dispose();
  });

  it('asks for the dialog that matches the destination', async () => {
    const { deps, dialog } = makeDeps();
    const c = make(deps);

    await c.api.handleBrowseFile();
    expect(dialog.saveFileGrant).toHaveBeenLastCalledWith('json', 'users');

    c.api.handleDestinationChange('csv');
    await c.api.handleBrowseFile();
    expect(dialog.saveFileGrant).toHaveBeenLastCalledWith('csv', 'users');

    c.api.handleDestinationChange('excel');
    await c.api.handleBrowseFile();
    expect(dialog.saveFileGrant).toHaveBeenLastCalledWith('excel', 'users');
    c.dispose();
  });

  it('asks for a compressed-JSON dialog once compression is on', async () => {
    const { deps, dialog } = makeDeps();
    const c = make(deps);
    c.api.setCompress(true);

    await c.api.handleBrowseFile();

    expect(dialog.saveFileGrant).toHaveBeenLastCalledWith('json.gz', 'users');
    c.dispose();
  });
});

describe('exportCollectionController — compression and the picked file', () => {
  it('clears the picked file when compression is turned on or off', async () => {
    // The grant covers the path the user picked, so the extension cannot be rewritten: the
    // pick is dropped and the user picks again.
    const { deps, dialog, calls, toast } = makeDeps();
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/data.json');

    c.api.setCompress(true);
    expect(c.api.filePath.value).toBe('');
    await c.api.handleExport();
    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please select a file location');

    await pickFile(c, dialog, '/tmp/data.json.gz');
    c.api.setCompress(false);
    expect(c.api.filePath.value).toBe('');
    c.dispose();
  });

  it('asks for the compressed-JSON dialog on the next pick after a toggle', async () => {
    const { deps, dialog } = makeDeps();
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/data.json');

    c.api.setCompress(true);
    await c.api.handleBrowseFile();
    expect(dialog.saveFileGrant).toHaveBeenLastCalledWith('json.gz', 'users');

    c.api.setCompress(false);
    await c.api.handleBrowseFile();
    expect(dialog.saveFileGrant).toHaveBeenLastCalledWith('json', 'users');
    c.dispose();
  });

  it('asks for the compressed-CSV dialog when a CSV export is compressed', async () => {
    // The CSV writer gzips the file when `compress` is on, so the pick must end in `.csv.gz`.
    const { deps, dialog } = makeDeps();
    const c = make(deps);
    c.api.handleDestinationChange('csv');
    await pickFile(c, dialog, '/tmp/data.csv');

    c.api.setCompress(true);
    await c.api.handleBrowseFile();
    expect(dialog.saveFileGrant).toHaveBeenLastCalledWith('csv.gz', 'users');

    c.api.setCompress(false);
    await c.api.handleBrowseFile();
    expect(dialog.saveFileGrant).toHaveBeenLastCalledWith('csv', 'users');
    c.dispose();
  });

  it('leaves an empty pick empty', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    c.api.setCompress(true);
    expect(c.api.filePath.value).toBe('');
    c.api.setCompress(false);
    expect(c.api.filePath.value).toBe('');
    c.dispose();
  });

  it('keeps the pick when the value has not changed', async () => {
    // The guard on a write of the value already held: a repeated toggle must not throw away a
    // pick the user just made.
    const { deps, dialog, calls } = makeDeps();
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/data.json');

    c.api.setCompress(false);

    expect(c.api.filePath.value).toBe('/tmp/data.json');
    await c.api.handleExport();
    expect(calls[0]?.input).toMatchObject({ grant: 'grant:/tmp/data.json' });
    c.dispose();
  });

  it('keeps a compressed pick when compression is set on again', async () => {
    const { deps, dialog } = makeDeps();
    const c = make(deps);
    c.api.setCompress(true);
    await pickFile(c, dialog, '/tmp/data.json.gz');

    c.api.setCompress(true);

    expect(c.api.filePath.value).toBe('/tmp/data.json.gz');
    c.dispose();
  });

  it('clears the pick on any destination, not just JSON', async () => {
    const { deps, dialog } = makeDeps();
    const c = make(deps);
    c.api.handleDestinationChange('csv');
    await pickFile(c, dialog, '/tmp/export.csv');

    c.api.setCompress(true);
    expect(c.api.filePath.value).toBe('');
    c.dispose();
  });
});

describe('exportCollectionController — canExport', () => {
  it('a file export needs a path', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.canExport.value).toBe(false);

    c.api.filePath.set('/tmp/data.json');
    expect(c.api.canExport.value).toBe(true);
    c.dispose();
  });

  it('a collection copy needs a target name instead', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.handleDestinationChange('collection');
    expect(c.api.canExport.value).toBe(false);

    c.api.targetCollectionName.set('target_coll');
    expect(c.api.canExport.value).toBe(true);
    c.dispose();
  });
});

describe('exportCollectionController — exporting to a file', () => {
  it('sends the JSON options', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/data.json');

    await c.api.handleExport();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.procedure).toBe('exportToJSON');
    expect(calls[0]?.input).toMatchObject({
      connectionId: 'conn-1',
      dbName: 'testdb',
      collectionName: 'users',
      grant: 'grant:/tmp/data.json',
      limit: undefined,
      filter: undefined,
      ejsonMode: 'relaxed',
      jsonFormat: 'array',
      prettyPrint: true,
      compress: false
    });
    expect(typeof calls[0]?.input['operationId']).toBe('string');
    expect(c.api.isExporting.value).toBe(true);
    c.dispose();
  });

  it('sends the CSV options', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    c.api.handleDestinationChange('csv');
    await pickFile(c, dialog, '/tmp/data.csv');

    await c.api.handleExport();

    expect(calls[0]?.procedure).toBe('exportToCSV');
    expect(calls[0]?.input).toMatchObject({
      grant: 'grant:/tmp/data.csv',
      csvDelimiter: ',',
      csvFlattenArrays: false,
      compress: false
    });
    c.dispose();
  });

  it('sends nothing format-specific for Excel', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    c.api.handleDestinationChange('excel');
    await pickFile(c, dialog, '/tmp/data.xlsx');

    await c.api.handleExport();

    expect(calls[0]?.procedure).toBe('exportToExcel');
    expect(Object.keys(calls[0]?.input ?? {}).sort()).toEqual([
      'collectionName',
      'connectionId',
      'dbName',
      'filter',
      'grant',
      'limit',
      'operationId'
    ]);
    c.dispose();
  });

  it('carries the compression flag through to the server', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    // The toggle comes first: it clears any earlier pick, so the user picks the `.gz` file after.
    c.api.setCompress(true);
    await pickFile(c, dialog, '/tmp/data.json.gz');

    await c.api.handleExport();

    expect(calls[0]?.input).toMatchObject({
      grant: 'grant:/tmp/data.json.gz',
      compress: true
    });
    c.dispose();
  });

  it('parses the limit and passes the filter through verbatim', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/data.json');
    c.api.limit.set('100');
    c.api.filter.set('{ "active": true }');

    await c.api.handleExport();

    expect(calls[0]?.input).toMatchObject({ limit: 100, filter: '{ "active": true }' });
    c.dispose();
  });

  it('refuses without a path', async () => {
    // Validation runs before `start()`, so a refused export never turns the progress bar on. The
    // flash itself is a render-frame effect and is not observable from here; what is asserted is
    // the outcome.
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);

    await c.api.handleExport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please select a file location');
    expect(c.api.isExporting.value).toBe(false);
    expect(c.api.exportProgress.value).toBe(null);
    c.dispose();
  });

  it('refuses a path that has no grant', async () => {
    // A path set outside the save dialog has no grant behind it, and the route takes only a grant.
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.filePath.set('/tmp/data.json');

    await c.api.handleExport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please select a file location');
    expect(c.api.isExporting.value).toBe(false);
    c.dispose();
  });
});

describe('exportCollectionController — copying into another collection', () => {
  it('sends source and target, omitting the defaults', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.handleDestinationChange('collection');
    c.api.targetCollectionName.set('target_coll');

    await c.api.handleExport();

    expect(calls[0]?.procedure).toBe('exportToCollection');
    expect(calls[0]?.input).toMatchObject({
      sourceConnectionId: 'conn-1',
      sourceDbName: 'testdb',
      sourceCollectionName: 'users',
      targetConnectionId: 'conn-1',
      targetDbName: 'testdb',
      targetCollectionName: 'target_coll',
      limit: undefined,
      filter: undefined,
      writeMode: undefined,
      copyIndexes: undefined
    });
    c.dispose();
  });

  it('sends a write mode once it differs from insert', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.handleDestinationChange('collection');
    c.api.targetCollectionName.set('target_coll');
    c.api.writeMode.set('upsert');

    await c.api.handleExport();

    expect(calls[0]?.input['writeMode']).toBe('upsert');
    c.dispose();
  });

  it('sends copyIndexes only when it is on', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.handleDestinationChange('collection');
    c.api.targetCollectionName.set('target_coll');

    c.api.toggleCopyIndexes();
    expect(c.api.copyIndexes.value).toBe(true);
    await c.api.handleExport();
    expect(calls[0]?.input['copyIndexes']).toBe(true);

    c.api.toggleCopyIndexes();
    expect(c.api.copyIndexes.value).toBe(false);
    c.dispose();
  });

  it('honours an edited target connection and database', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.handleDestinationChange('collection');
    c.api.targetConnectionId.set('conn-2');
    c.api.targetDbName.set('otherdb');
    c.api.targetCollectionName.set('target_coll');

    await c.api.handleExport();

    expect(calls[0]?.input).toMatchObject({
      targetConnectionId: 'conn-2',
      targetDbName: 'otherdb'
    });
    c.dispose();
  });

  it('refuses without a target collection name', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.handleDestinationChange('collection');

    await c.api.handleExport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please enter a target collection name');
    expect(c.api.isExporting.value).toBe(false);
    c.dispose();
  });
});

describe('exportCollectionController — failures and cancelling', () => {
  it('logs, toasts, abandons tracking, and keeps the modal open', async () => {
    const { deps, toast, modals, log, dialog } = makeDeps({ fail: new Error('Network error') });
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/data.json');

    await c.api.handleExport();

    expect(toast.error).toHaveBeenCalledWith('Export failed', { detail: 'Network error' });
    expect(log.error).toHaveBeenCalled();
    expect(c.api.isExporting.value).toBe(false);
    expect(c.api.exportProgress.value).toBe(null);
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('drops the pick after a failure, so a retry picks the file again', async () => {
    // The route may have redeemed the single-use write grant before it failed.
    const { deps, toast, dialog, calls } = makeDeps({ fail: new Error('Network error') });
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/data.json');

    await c.api.handleExport();
    expect(c.api.filePath.value).toBe('');
    expect(c.api.canExport.value).toBe(false);

    const sent = calls.length;
    await c.api.handleExport();
    expect(calls.length).toBe(sent);
    expect(toast.error).toHaveBeenLastCalledWith('Please select a file location');
    c.dispose();
  });

  it('falls back to a generic message when the rejection is not an Error', async () => {
    const { deps, toast, dialog } = makeDeps({ fail: 'string error' });
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/data.json');

    await c.api.handleExport();

    expect(toast.error).toHaveBeenCalledWith('Export failed', { detail: 'Unknown error' });
    c.dispose();
  });

  it('reports a copy failure the same way', async () => {
    const { deps, toast } = makeDeps({ fail: new Error('Target unreachable') });
    const c = make(deps);
    c.api.handleDestinationChange('collection');
    c.api.targetCollectionName.set('target_coll');

    await c.api.handleExport();

    expect(toast.error).toHaveBeenCalledWith('Export failed', { detail: 'Target unreachable' });
    expect(c.api.isExporting.value).toBe(false);
    c.dispose();
  });

  it('cancel asks the server to stop the running operation', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/data.json');
    await c.api.handleExport();

    c.api.cancel();
    await Promise.resolve();

    expect(calls.map((call) => call.procedure)).toEqual(['exportToJSON', 'cancelTask']);
    c.dispose();
  });

  it('closeModal closes whatever id the view passes', () => {
    const { deps, modals } = makeDeps();
    const c = make(deps);
    c.api.closeModal('modal-1');
    expect(modals.close).toHaveBeenCalledWith('modal-1');
    c.dispose();
  });
});

describe('exportCollectionController — the copy target', () => {
  /** Two connections whose databases genuinely differ, which one test Mongo cannot arrange. */
  const withTwoConnections = (deps: Record<string, unknown>) => {
    (deps['trpc'] as Record<string, unknown>)['providerProfiles'] = fakeProfileRoutes(() => [
      { id: 'conn-1', name: 'Source', databases: [{ name: 'testdb' }, { name: 'shared' }] },
      { id: 'conn-2', name: 'Target', databases: [{ name: 'analytics' }, { name: 'shared' }] }
    ]);
  };

  it('moves the target database onto the connection the user just picked', async () => {
    const { deps } = makeDeps();
    withTwoConnections(deps);
    const c = make(deps, { prefillTarget: { connectionId: 'conn-1', dbName: 'testdb' } });
    await vi.waitFor(() => expect(c.api.targetDatabaseOptions.value.length).toBe(2));

    // A database the target connection HAS is left alone — the reconcile is not a reset.
    expect(c.api.targetDbName.value).toBe('testdb');

    // `conn-2` has no `testdb`, so the field must not keep it: the `Select` would show a value it
    // has no option for, and the copy would create that database on the target (MongoDB creates on
    // first write).
    // The target's list is its own cached listing, read when it is picked.
    c.api.targetConnectionId.set('conn-2');
    await vi.waitFor(() =>
      expect(c.api.targetDatabaseOptions.value.map((o) => o.value)).toEqual(['analytics', 'shared'])
    );
    expect(c.api.targetDbName.value).toBe('analytics');

    // A name both connections share survives the switch back, so the reconcile only fires when
    // the current value is genuinely gone.
    c.api.targetDbName.set('shared');
    c.api.targetConnectionId.set('conn-1');
    expect(c.api.targetDbName.value).toBe('shared');
    c.dispose();
  });

  it('leaves a prefilled target alone while the connection tree has nothing to say', async () => {
    // A connection whose databases were never synced answers `[]`. Clearing the field for that
    // would throw away the target the sidebar's own "Copy to…" just put there.
    const { deps } = makeDeps();
    (deps['trpc'] as Record<string, unknown>)['providerProfiles'] = fakeProfileRoutes(() => [
      { id: 'conn-2', name: 'Target', databases: [] }
    ]);
    const c = make(deps, { prefillTarget: { connectionId: 'conn-2', dbName: 'untouched' } });
    await vi.waitFor(() => expect(c.api.connectionOptions.value.length).toBe(1));
    expect(c.api.targetDatabaseOptions.value).toEqual([]);
    expect(c.api.targetDbName.value).toBe('untouched');
    c.dispose();
  });
});

/**
 * A copy WRITES the target. It runs in a worker on the raw driver, so the sandbox's write guard
 * never sees it. The sidecar refuses a write into a write-protected database, and the confirm is
 * what makes that refusal a question rather than an error toast.
 */
describe('exportCollectionController — a write-protected copy target', () => {
  const protectedTarget: TestConnection[] = [
    { id: 'conn-1', name: 'Source', databases: [{ name: 'testdb' }] },
    {
      id: 'conn-2',
      name: 'Prod-EU',
      writeProtection: { enabled: true },
      databases: [{ name: 'testdb' }]
    }
  ];

  const armed = async (confirm: boolean) => {
    const harness = makeDeps({ connections: protectedTarget, confirm });
    const c = make(harness.deps);
    await vi.waitFor(() => expect(c.api.connectionOptions.value.length).toBe(2));
    c.api.handleDestinationChange('collection');
    c.api.targetConnectionId.set('conn-2');
    c.api.targetCollectionName.set('orders');
    return { ...harness, c };
  };

  it('asks before writing, naming the connection and what protection covers', async () => {
    const { c, confirmAsk, calls } = await armed(true);

    await c.api.handleExport();

    expect(confirmAsk).toHaveBeenCalledOnce();
    const asked = confirmAsk.mock.calls[0]?.[0] as {
      message: string;
      variant?: string;
      protection?: { connectionName: string; dbName: string; collectionName?: string };
    };
    // The scope is STRUCTURED, not a sentence. See `ConfirmProtection`.
    expect(asked.protection).toMatchObject({ connectionName: 'Prod-EU' });
    // The danger treatment, so it does not read like the ordinary "are you sure".
    expect(asked.variant).toBe('danger');
    // Confirmed, so the copy goes — carrying the flag the sidecar checks.
    expect(calls.at(-1)?.procedure).toBe('exportToCollection');
    expect(calls.at(-1)?.input['bypassWriteProtection']).toBe(true);

    c.dispose();
  });

  /** Cancelling must not start the task either — the progress bar flashing on is the giveaway. */
  it('copies nothing when the dialog is declined', async () => {
    const { c, calls } = await armed(false);

    await c.api.handleExport();

    expect(calls.some((call) => call.procedure === 'exportToCollection')).toBe(false);
    expect(c.api.isExporting.value).toBe(false);

    c.dispose();
  });

  it('asks nothing, and sends no flag, when the target is unprotected', async () => {
    const harness = makeDeps({
      connections: [
        { id: 'conn-1', name: 'Source', databases: [{ name: 'testdb' }] },
        { id: 'conn-2', name: 'Local', databases: [{ name: 'testdb' }] }
      ]
    });
    const c = make(harness.deps);
    await vi.waitFor(() => expect(c.api.connectionOptions.value.length).toBe(2));
    c.api.handleDestinationChange('collection');
    c.api.targetConnectionId.set('conn-2');
    c.api.targetCollectionName.set('orders');

    await c.api.handleExport();

    expect(harness.confirmAsk).not.toHaveBeenCalled();
    // Absent from the wire entirely, not sent as `false`.
    expect(harness.calls.at(-1)?.input).not.toHaveProperty('bypassWriteProtection');

    c.dispose();
  });

  /**
   * The SOURCE is never asked about. Copying production down to a scratch instance before doing
   * something risky is what the feature is for, and it writes nothing to production.
   */
  it('says nothing about a protected SOURCE', async () => {
    const harness = makeDeps({
      connections: [
        {
          id: 'conn-1',
          name: 'Prod-EU',
          writeProtection: { enabled: true },
          databases: [{ name: 'testdb' }]
        },
        { id: 'conn-2', name: 'Local', databases: [{ name: 'testdb' }] }
      ]
    });
    const c = make(harness.deps);
    await vi.waitFor(() => expect(c.api.connectionOptions.value.length).toBe(2));
    c.api.handleDestinationChange('collection');
    c.api.targetConnectionId.set('conn-2');
    c.api.targetCollectionName.set('orders');

    await c.api.handleExport();

    expect(harness.confirmAsk).not.toHaveBeenCalled();
    expect(harness.calls.at(-1)?.procedure).toBe('exportToCollection');

    c.dispose();
  });

  /** A FILE export writes no database, so the target protection has nothing to say about it. */
  it('does not ask when the destination is a file', async () => {
    const { deps, confirmAsk, calls } = makeDeps({ connections: protectedTarget });
    const c = make(deps);
    await vi.waitFor(() => expect(c.api.connectionOptions.value.length).toBe(2));
    c.api.targetConnectionId.set('conn-2');
    await c.api.handleBrowseFile();

    await c.api.handleExport();

    expect(confirmAsk).not.toHaveBeenCalled();
    expect(calls.at(-1)?.procedure).toBe('exportToJSON');

    c.dispose();
  });
});

describe('exportCollectionController — a SQL table', () => {
  const locator = {
    version: 1,
    providerId: 'clickhouse',
    kind: 'view',
    database: 'events',
    name: 'daily'
  } as const;

  it('names its engine, has no copy into a collection, and sends the table and the options', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps, { dbName: 'events', collectionName: 'daily', sql: { locator } });
    expect(c.api.sqlEngine).toBe('clickhouse');
    c.api.handleDestinationChange('collection');
    expect(c.api.destination.value).toBe('json');
    c.api.handleDestinationChange('csv');
    c.api.csvDelimiter.set(';');
    c.api.limit.set('25');
    c.api.filter.set("country = 'PL'");
    c.api.csvEscapeFormulas.set(true);
    await pickFile(c, dialog, '/tmp/daily.csv');

    await c.api.handleExport();

    expect(calls.at(-1)).toMatchObject({
      procedure: 'sqlExport.exportTable',
      input: {
        connectionId: 'conn-1',
        locator,
        grant: 'grant:/tmp/daily.csv',
        format: 'csv',
        limit: 25,
        filter: "country = 'PL'",
        csvDelimiter: ';',
        csvBom: true,
        csvEscapeFormulas: true
      }
    });
    c.dispose();
  });

  it('sends no limit for text that is no whole number from 1, and Excel as xlsx', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps, { collectionName: 'daily', sql: { locator } });
    c.api.handleDestinationChange('excel');
    c.api.limit.set('0');
    await pickFile(c, dialog, '/tmp/daily.xlsx');

    await c.api.handleExport();

    expect(calls.at(-1)?.input).toMatchObject({ format: 'xlsx' });
    expect(calls.at(-1)?.input).not.toHaveProperty('limit');
    c.dispose();
  });

  it("a refused export says the server's text and keeps the window open", async () => {
    const { deps, toast, modals, dialog } = makeDeps({ fail: new Error('Unknown column foo') });
    const c = make(deps, { collectionName: 'daily', sql: { locator } });
    await pickFile(c, dialog, '/tmp/daily.json');

    await c.api.handleExport();

    expect(toast.error).toHaveBeenCalledWith('Export failed', { detail: 'Unknown column foo' });
    expect(modals.close).not.toHaveBeenCalled();
    expect(c.api.filePath.value).toBe('');
    c.dispose();
  });
});

describe("a Redis database's Export keys", () => {
  const redisProps = {
    collectionName: 'db3',
    redis: { database: 3, pattern: 'user:*', type: 'hash', source: 'tab' as const }
  };

  it('offers a JSON lines file named after the profile and the database', async () => {
    const { deps, dialog } = makeDeps({ connections: [{ id: 'conn-1', name: 'Sessions/prod' }] });
    const c = make(deps, redisProps);
    await c.api.handleBrowseFile();
    expect(dialog.saveFileGrant).toHaveBeenCalledWith('jsonl', expect.stringMatching(/-db3-keys$/));
    c.dispose();
  });

  it('sends the pattern, the type, the key limit as a number, the grant and the source', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps, redisProps);
    expect(c.api.redisPattern.value).toBe('user:*');
    expect(c.api.redisType.value).toBe('hash');
    await pickFile(c, dialog, '/tmp/keys.jsonl');
    c.api.redisMaxKeys.set(' 250 ');
    expect(c.api.canExport.value).toBe(true);
    await c.api.handleExport();
    expect(calls).toEqual([
      {
        procedure: 'redisExport.exportKeys',
        input: {
          connectionId: 'conn-1',
          database: 3,
          pattern: 'user:*',
          type: 'hash',
          maxKeys: 250,
          grant: 'grant:/tmp/keys.jsonl',
          operationId: expect.any(String),
          source: 'tab'
        }
      }
    ]);
    c.dispose();
  });

  it('any type and no limit send neither; a bad pattern or limit keeps Export off', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps, redisProps);
    await pickFile(c, dialog, '/tmp/keys.jsonl');
    c.api.redisType.set('');
    c.api.redisPattern.set('x'.repeat(4097));
    expect(c.api.canExport.value).toBe(false);
    c.api.redisPattern.set('*');
    for (const bad of ['0', '1.5', 'ten', '1000001']) {
      c.api.redisMaxKeys.set(bad);
      expect(c.api.canExport.value, bad).toBe(false);
    }
    c.api.redisMaxKeys.set('');
    expect(c.api.canExport.value).toBe(true);
    await c.api.handleExport();
    expect(calls[0]?.input).not.toHaveProperty('type');
    expect(calls[0]?.input).not.toHaveProperty('maxKeys');
    c.dispose();
  });

  it("a module's type, which the export cannot write, says so and keeps Export off", async () => {
    const { deps, dialog } = makeDeps();
    const c = make(deps, { ...redisProps, redis: { ...redisProps.redis, type: 'MBbloom--' } });
    await pickFile(c, dialog, '/tmp/keys.jsonl');
    expect(c.api.redisTypeError.value).toContain('Export keys writes string, hash');
    expect(c.api.canExport.value).toBe(false);
    c.api.redisType.set('ReJSON-RL');
    expect(c.api.redisTypeError.value).toBeNull();
    expect(c.api.canExport.value).toBe(true);
    c.dispose();
  });

  it('a refused export toasts its words and clears the file pick', async () => {
    const { deps, toast, dialog } = makeDeps({
      fail: new Error('Export keys needs a Redis connection.')
    });
    const c = make(deps, redisProps);
    await pickFile(c, dialog, '/tmp/keys.jsonl');
    await c.api.handleExport();
    expect(toast.error).toHaveBeenCalledWith('Export failed', {
      detail: 'Export keys needs a Redis connection.'
    });
    expect(c.api.filePath.value).toBe('');
    c.dispose();
  });
});
