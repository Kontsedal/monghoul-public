/**
 * Controller tests for the import-database modal, over one plain deps object.
 *
 * Covered elsewhere:
 * - breadcrumb and available-database assertions → `importDatabaseModal.helpers.client.test.ts`,
 *   because those derive from `connectionTree.get`, which stays on the bridge side.
 * - polling, terminal statuses and the close delay → `longTask.client.test.ts`, where the shared
 *   composable is covered once for all seven data-transfer modals.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { resetOperationsFeed } from '@renderer/data/operationsFeed';
import {
  type ImportDatabaseControllerProps,
  importDatabaseController
} from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.controller';
import { publishTopModal } from '@renderer/workspace/modals/modalStack';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Task = {
  id: string;
  kind: string;
  title: string;
  progress: number;
  progressDescription: string;
  status: string;
  createdAt: string;
  cancellable: boolean;
};

/** An `OperationInfo` as the sidecar reports it, with only the id and verdict varying. */
const anOperation = (over: Partial<Task> & { id: string }): Task => ({
  kind: 'import',
  title: 'Import database',
  progress: 0,
  progressDescription: 'working',
  createdAt: new Date(0).toISOString(),
  cancellable: true,
  status: 'running',
  ...over
});
type Call = { procedure: string; input: Record<string, unknown> };

function makeDeps(opts?: {
  scanCount?: number;
  tasks?: () => Task[];
  importDatabase?: (input: unknown) => Promise<unknown>;
  openDirectory?: () => Promise<string | null>;
}) {
  const calls: Call[] = [];
  const scans: unknown[] = [];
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
  const record = (procedure: string, impl?: (input: unknown) => Promise<unknown>) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input: input as Record<string, unknown> });
      return impl ? await impl(input) : { ok: true };
    }
  });

  const deps = {
    trpc: {
      import: {
        scanDirectory: {
          query: async (input: unknown) => {
            scans.push(input);
            return { count: opts?.scanCount ?? 3, files: [] };
          }
        },
        importDatabase: record('importDatabase', opts?.importDatabase)
      },
      operations: {
        listOperations: { query: async () => opts?.tasks?.() ?? [] },
        cancelTask: record('cancelTask')
      }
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

  return { deps, calls, scans, toast, modals, log, dialog };
}

const baseProps: ImportDatabaseControllerProps = {
  connectionId: 'conn-1',
  dbName: 'testdb',
  modalId: 'modal-1'
};

const make = (deps: Record<string, unknown>, extra?: Partial<ImportDatabaseControllerProps>) =>
  createTestController(importDatabaseController, {
    deps: deps as never,
    props: { ...baseProps, ...extra }
  });

/** Picks `path` through the directory dialog, so the controller holds the grant for it. */
async function pickDirectory(
  c: { api: { browseDirectory: () => Promise<void> } },
  dialog: ReturnType<typeof makeDeps>['dialog'],
  path: string
): Promise<void> {
  dialog.openDirectoryGrant.mockResolvedValueOnce({ path, grant: `grant:${path}` });
  await c.api.browseDirectory();
}

/** Let the directory scan resolve. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('importDatabaseController — initial state', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('seeds the database name from props and hides the selector', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.dbName.value).toBe('testdb');
    expect(c.api.showDbSelector).toBe(false);
    expect(c.api.dirPath.value).toBe('');
    expect(c.api.isImporting.value).toBe(false);
    expect(c.api.importProgress.value).toBe(null);
    c.dispose();
  });

  it('shows the database selector when opened without one', () => {
    const { deps } = makeDeps();
    const c = make(deps, { dbName: '' });
    expect(c.api.showDbSelector).toBe(true);
    expect(c.api.dbName.value).toBe('');
    c.dispose();
  });

  it('starts from the documented import defaults', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.form.format.value).toBe('json');
    expect(c.api.form.writeStrategy.value).toBe('insert');
    expect(c.api.form.stopOnError.value).toBe(false);
    expect(c.api.form.typeInference.value).toBe(true);
    expect(c.api.form.csvDelimiter.value).toBe(',');
    expect(c.api.form.csvHasHeader.value).toBe(true);
    c.dispose();
  });
});

describe('importDatabaseController — directory scan', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('does not scan until a directory is chosen', async () => {
    const { deps, scans } = makeDeps();
    const c = make(deps);
    await settle();
    expect(scans).toEqual([]);
    c.dispose();
  });

  it('scans with the chosen grant and format, and rescans when the format changes', async () => {
    const { deps, scans, dialog } = makeDeps();
    const c = make(deps);

    await pickDirectory(c, dialog, '/tmp/import');
    await settle();
    expect(scans).toEqual([{ grant: 'grant:/tmp/import', format: 'json' }]);

    c.api.form.format.set('csv');
    await settle();
    expect(scans).toContainEqual({ grant: 'grant:/tmp/import', format: 'csv' });
    c.dispose();
  });

  it('does not scan a path that has no grant', async () => {
    // The scan redeems the grant, so a path set outside the directory dialog cannot be scanned.
    const { deps, scans } = makeDeps();
    const c = make(deps);

    c.api.dirPath.set('/tmp/import');
    await settle();

    expect(scans).toEqual([]);
    c.dispose();
  });

  it('browseDirectory fills the path, and a cancelled dialog leaves it alone', async () => {
    const { deps, dialog } = makeDeps({ openDirectory: async () => '/picked/dir' });
    const c = make(deps);

    await c.api.browseDirectory();
    expect(dialog.openDirectoryGrant).toHaveBeenCalledTimes(1);
    expect(c.api.dirPath.value).toBe('/picked/dir');

    dialog.openDirectoryGrant.mockImplementationOnce(async () => null);
    await c.api.browseDirectory();
    expect(c.api.dirPath.value).toBe('/picked/dir');
    c.dispose();
  });

  it('a second pick moves the scan and the import to its grant, and a cancel keeps it', async () => {
    const { deps, scans, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickDirectory(c, dialog, '/tmp/a');
    await settle();
    await pickDirectory(c, dialog, '/tmp/b');
    await settle();
    dialog.openDirectoryGrant.mockImplementationOnce(async () => null);
    await c.api.browseDirectory();
    await settle();

    expect(scans.at(-1)).toEqual({ grant: 'grant:/tmp/b', format: 'json' });
    await c.api.handleImport();
    expect(c.api.dirPath.value).toBe('/tmp/b');
    expect(calls[0]?.input['grant']).toBe('grant:/tmp/b');
    c.dispose();
  });
});

describe('importDatabaseController — canImport', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('needs a directory, a database name, and at least one matching file', async () => {
    const { deps, dialog } = makeDeps({ scanCount: 5 });
    const c = make(deps);

    // No directory yet.
    expect(c.api.canImport.value).toBe(false);

    await pickDirectory(c, dialog, '/tmp/import');
    await settle();
    expect(c.api.canImport.value).toBe(true);

    c.api.dbName.set('');
    expect(c.api.canImport.value).toBe(false);
    c.dispose();
  });

  it('is false when the directory holds no matching files', async () => {
    const { deps, dialog } = makeDeps({ scanCount: 0 });
    const c = make(deps);
    await pickDirectory(c, dialog, '/tmp/empty');
    await settle();
    expect(c.api.canImport.value).toBe(false);
    c.dispose();
  });
});

describe('importDatabaseController — handleImport', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('refuses without a directory', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);

    await c.api.handleImport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith(
      'Please select a directory containing files to import'
    );
    expect(c.api.isImporting.value).toBe(false);
    c.dispose();
  });

  it('refuses a directory that has no grant', async () => {
    // A path set outside the directory dialog has no grant behind it, and the route takes only a
    // grant.
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.dirPath.set('/tmp/import');

    await c.api.handleImport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith(
      'Please select a directory containing files to import'
    );
    expect(c.api.isImporting.value).toBe(false);
    c.dispose();
  });

  it('refuses without a database name', async () => {
    const { deps, calls, toast, dialog } = makeDeps();
    const c = make(deps, { dbName: '' });
    await pickDirectory(c, dialog, '/tmp/import');

    await c.api.handleImport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please enter or select a database name');
    c.dispose();
  });

  it('sends the JSON defaults with csv options omitted, and starts tracking', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickDirectory(c, dialog, '/tmp/import');
    await settle();

    await c.api.handleImport();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.procedure).toBe('importDatabase');
    const input = calls[0]?.input ?? {};
    expect(input).toMatchObject({
      connectionId: 'conn-1',
      dbName: 'testdb',
      grant: 'grant:/tmp/import',
      format: 'json',
      writeStrategy: 'insert',
      stopOnError: false,
      typeInference: true,
      csvDelimiter: undefined,
      csvHasHeader: undefined
    });
    expect(typeof input['operationId']).toBe('string');
    expect(c.api.isImporting.value).toBe(true);
    expect(c.api.importProgress.value).toEqual({ progress: 0, description: 'Starting import...' });
    c.dispose();
  });

  it('includes the csv options only when the format is csv', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickDirectory(c, dialog, '/tmp/import');
    c.api.form.format.set('csv');
    c.api.form.csvDelimiter.set(';');
    c.api.form.csvHasHeader.set(false);
    await settle();

    await c.api.handleImport();

    expect(calls[0]?.input).toMatchObject({
      format: 'csv',
      csvDelimiter: ';',
      csvHasHeader: false
    });
    c.dispose();
  });

  it('carries edited write options through', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickDirectory(c, dialog, '/tmp/import');
    c.api.form.writeStrategy.set('upsert');
    c.api.form.stopOnError.set(true);
    c.api.form.typeInference.set(false);
    await settle();

    await c.api.handleImport();

    expect(calls[0]?.input).toMatchObject({
      writeStrategy: 'upsert',
      stopOnError: true,
      typeInference: false
    });
    c.dispose();
  });

  it('on failure: logs, toasts, abandons tracking, and keeps the modal open', async () => {
    const { deps, toast, modals, log, dialog } = makeDeps({
      importDatabase: async () => {
        throw new Error('Disk full');
      }
    });
    const c = make(deps);
    await pickDirectory(c, dialog, '/tmp/import');
    await settle();

    await c.api.handleImport();

    expect(toast.error).toHaveBeenCalledWith('Import failed', { detail: 'Disk full' });
    expect(log.error).toHaveBeenCalled();
    expect(c.api.isImporting.value).toBe(false);
    expect(c.api.importProgress.value).toBe(null);
    // The user can fix the input and retry, so the dialog stays.
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('falls back to a generic message for a rejection with none', async () => {
    const { deps, toast, dialog } = makeDeps({
      importDatabase: async () => {
        throw new Error('');
      }
    });
    const c = make(deps);
    await pickDirectory(c, dialog, '/tmp/import');
    await settle();

    await c.api.handleImport();

    expect(toast.error).toHaveBeenCalledWith('Import failed', { detail: 'Unknown error' });
    c.dispose();
  });
});

describe('importDatabaseController — progress and closing', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('follows server progress and closes once the import completes', async () => {
    let tasks: Task[] = [];
    const { deps, calls, modals, dialog } = makeDeps({ tasks: () => tasks });
    const c = make(deps);
    await pickDirectory(c, dialog, '/tmp/import');
    await settle();
    await c.api.handleImport();

    const operationId = String(
      calls.find((call) => call.procedure === 'importDatabase')?.input['operationId'] ?? ''
    );

    tasks = [
      anOperation({ id: operationId, progress: 75, progressDescription: 'Importing 75%...' })
    ];
    // One reconciliation gap — the poll is the degraded path the modal still completes on.
    await vi.advanceTimersByTimeAsync(5000);
    expect(c.api.importProgress.value).toEqual({ progress: 75, description: 'Importing 75%...' });

    tasks = [
      anOperation({
        id: operationId,
        progress: 100,
        progressDescription: 'done',
        status: 'completed'
      })
    ];
    await vi.advanceTimersByTimeAsync(5000);
    expect(c.api.isImporting.value).toBe(false);

    await vi.advanceTimersByTimeAsync(500);
    expect(modals.close).toHaveBeenCalledWith('modal-1');
    c.dispose();
  });

  it('cancel() asks the server to stop the running import', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickDirectory(c, dialog, '/tmp/import');
    await settle();
    await c.api.handleImport();

    const operationId = calls.find((call) => call.procedure === 'importDatabase')?.input[
      'operationId'
    ];
    c.api.cancel();

    expect(calls).toContainEqual({ procedure: 'cancelTask', input: { operationId } });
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

/** A cover and an uncover of the modal: the form and the run stay, no second import. */
describe('importDatabaseController — a cover and an uncover', () => {
  afterEach(() => {
    publishTopModal(null);
    resetOperationsFeed();
  });

  it('keeps the folder, the database and the options, follows the import, and starts no second one', async () => {
    let running: string | null = null;
    const { deps, calls } = makeDeps({
      tasks: () => (running === null ? [] : [anOperation({ id: running })]),
      openDirectory: async () => 'C:/dumps/shop'
    });
    const entry = { id: 'modal-1', props: { connectionId: 'conn-1', dbName: '' } };
    publishTopModal(entry);
    const first = make(deps, { dbName: '' });
    await first.api.browseDirectory();
    first.api.dbName.set('shop_copy');
    first.api.form.format.set('csv');
    await vi.waitFor(() => expect(first.api.canImport.value).toBe(true));
    await first.api.handleImport();
    running = String(
      calls.find((call) => call.procedure === 'importDatabase')?.input['operationId']
    );

    publishTopModal({ id: 'logs', props: {} });
    first.dispose();
    publishTopModal(entry);
    const second = make(deps, { dbName: '' });
    await Promise.resolve();
    expect(second.api.dirPath.value).toBe('C:/dumps/shop');
    expect(second.api.dbName.value).toBe('shop_copy');
    expect(second.api.form.format.value).toBe('csv');
    expect(second.api.isImporting.value).toBe(true);
    await second.api.handleImport();
    expect(calls.filter((call) => call.procedure === 'importDatabase')).toHaveLength(1);
    second.dispose();
  });
});
