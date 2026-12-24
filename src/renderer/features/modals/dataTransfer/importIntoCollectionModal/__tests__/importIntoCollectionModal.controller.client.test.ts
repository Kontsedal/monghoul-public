/**
 * Controller tests for the import-into-collection modal, over one plain deps object.
 *
 * Covered elsewhere: the two `connectionName` cases derive from a read in the bridge (see
 * `importIntoCollectionModal.bridge.ts`), the same one-liner covered by
 * `importDatabaseModal.helpers.client.test.ts`. Polling and close-on-completion live in
 * `longTask.client.test.ts`.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  type ImportIntoCollectionControllerProps,
  importIntoCollectionController
} from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.controller';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { describe, expect, it, vi } from 'vitest';

type Call = { procedure: string; input: Record<string, unknown> };

function makeDeps(opts?: {
  openFile?: () => Promise<string | null>;
  fail?: (input: unknown) => Promise<unknown>;
  /** Write-protection scope for `conn-1`, fed through the profile routes. */
  writeProtection?: unknown;
  confirmAnswer?: boolean;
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

  const confirm = { ask: vi.fn(async () => opts?.confirmAnswer ?? true) };
  const deps = {
    trpc: {
      import: {
        importFromJSON: record('importFromJSON', opts?.fail),
        importFromCSV: record('importFromCSV', opts?.fail),
        importFromExcel: record('importFromExcel', opts?.fail)
      },
      providerProfiles: fakeProfileRoutes(() => [
        { id: 'conn-1', name: 'Local', writeProtection: opts?.writeProtection }
      ]),
      operations: {
        listOperations: { query: async () => [] },
        cancelTask: record('cancelTask')
      }
    },
    confirm,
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

  return { deps, calls, toast, modals, log, dialog, confirm };
}

/** Let the profiles read land before a case reads its write protection. */
const settleConnections = () => new Promise((resolve) => setTimeout(resolve, 0));

const baseProps: ImportIntoCollectionControllerProps = {
  connectionId: 'conn-1',
  dbName: 'shop',
  collectionName: 'orders',
  modalId: 'modal-1'
};

const make = (deps: Record<string, unknown>) =>
  createTestController(importIntoCollectionController, {
    deps: deps as never,
    props: baseProps
  });

/** Picks `path` through the open dialog, so the controller holds the grant for it. */
async function pickFile(
  c: { api: { browseFile: () => Promise<void> } },
  dialog: ReturnType<typeof makeDeps>['dialog'],
  path: string
): Promise<void> {
  dialog.openFileGrant.mockResolvedValueOnce({ path, grant: `grant:${path}` });
  await c.api.browseFile();
}

describe('importIntoCollectionController — initial state', () => {
  it('starts on JSON with no file and nothing running', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.form.format.value).toBe('json');
    expect(c.api.filePath.value).toBe('');
    expect(c.api.canImport.value).toBe(false);
    expect(c.api.isImporting.value).toBe(false);
    expect(c.api.importProgress.value).toBe(null);
    c.dispose();
  });

  it('passes the target through for the breadcrumb', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.dbName).toBe('shop');
    expect(c.api.collectionName).toBe('orders');
    expect(c.api.modalId).toBe('modal-1');
    c.dispose();
  });

  it('exposes the documented import defaults', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.form.writeStrategy.value).toBe('insert');
    expect(c.api.form.stopOnError.value).toBe(false);
    expect(c.api.form.typeInference.value).toBe(true);
    expect(c.api.form.csvDelimiter.value).toBe(',');
    expect(c.api.form.csvHasHeader.value).toBe(true);
    c.dispose();
  });

  it('canImport follows the file path', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.filePath.set('/tmp/orders.json');
    expect(c.api.canImport.value).toBe(true);
    c.api.filePath.set('');
    expect(c.api.canImport.value).toBe(false);
    c.dispose();
  });
});

describe('importIntoCollectionController — the format', () => {
  it('switches to Excel and to the other formats', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    c.api.onFormatChange('excel');
    expect(c.api.form.format.value).toBe('excel');

    c.api.onFormatChange('csv');
    expect(c.api.form.format.value).toBe('csv');
    c.dispose();
  });
});

describe('importIntoCollectionController — browseFile', () => {
  it('opens a picker filtered by the current format', async () => {
    const { deps, dialog } = makeDeps({ openFile: async () => null });
    const c = make(deps);
    c.api.form.format.set('csv');

    await c.api.browseFile();

    expect(dialog.openFileGrant).toHaveBeenCalledWith('csv');
    c.dispose();
  });

  it('a cancelled picker leaves the path alone', async () => {
    const { deps } = makeDeps({ openFile: async () => null });
    const c = make(deps);
    c.api.filePath.set('/tmp/keep.json');

    await c.api.browseFile();

    expect(c.api.filePath.value).toBe('/tmp/keep.json');
    c.dispose();
  });

  it('re-derives the format from the chosen file extension', async () => {
    for (const [file, expected] of [
      ['/tmp/data.json', 'json'],
      ['/tmp/data.csv', 'csv'],
      ['/tmp/data.xlsx', 'excel']
    ] as const) {
      const { deps } = makeDeps({ openFile: async () => file });
      const c = make(deps);
      await c.api.browseFile();
      expect(c.api.filePath.value).toBe(file);
      expect(c.api.form.format.value).toBe(expected);
      c.dispose();
    }
  });

  it('switches the delimiter to a tab for .tsv', async () => {
    const { deps } = makeDeps({ openFile: async () => '/tmp/data.tsv' });
    const c = make(deps);

    await c.api.browseFile();

    expect(c.api.form.format.value).toBe('csv');
    expect(c.api.form.csvDelimiter.value).toBe('\t');
    c.dispose();
  });

  it('leaves the format alone for an unrecognised extension', async () => {
    const { deps } = makeDeps({ openFile: async () => '/tmp/data.bson' });
    const c = make(deps);

    await c.api.browseFile();

    expect(c.api.filePath.value).toBe('/tmp/data.bson');
    expect(c.api.form.format.value).toBe('json');
    c.dispose();
  });
});

describe('importIntoCollectionController — handleImport', () => {
  const base = {
    connectionId: 'conn-1',
    dbName: 'shop',
    collectionName: 'orders',
    grant: 'grant:/tmp/orders.json',
    writeStrategy: 'insert',
    stopOnError: false,
    typeInference: true
  };

  it('refuses without a file', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);

    await c.api.handleImport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please select a file to import');
    expect(c.api.isImporting.value).toBe(false);
    c.dispose();
  });

  it('refuses a file that has no grant', async () => {
    // A path set outside the open dialog has no grant behind it, and the route takes only a grant.
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.filePath.set('/tmp/orders.json');

    await c.api.handleImport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please select a file to import');
    expect(c.api.isImporting.value).toBe(false);
    c.dispose();
  });

  it('routes JSON to importFromJSON with no csv options', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/orders.json');

    await c.api.handleImport();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.procedure).toBe('importFromJSON');
    expect(calls[0]?.input).toMatchObject(base);
    expect(calls[0]?.input).not.toHaveProperty('csvDelimiter');
    expect(typeof calls[0]?.input['operationId']).toBe('string');
    expect(c.api.isImporting.value).toBe(true);
    c.dispose();
  });

  it('routes CSV to importFromCSV with the csv options attached', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/orders.csv');
    c.api.form.format.set('csv');
    c.api.form.csvDelimiter.set(';');
    c.api.form.csvHasHeader.set(false);

    await c.api.handleImport();

    expect(calls[0]?.procedure).toBe('importFromCSV');
    expect(calls[0]?.input).toMatchObject({
      ...base,
      grant: 'grant:/tmp/orders.csv',
      csvDelimiter: ';',
      csvHasHeader: false
    });
    c.dispose();
  });

  it('routes Excel to importFromExcel', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/orders.xlsx');
    c.api.onFormatChange('excel');

    await c.api.handleImport();

    expect(calls[0]?.procedure).toBe('importFromExcel');
    expect(calls[0]?.input).toMatchObject({ ...base, grant: 'grant:/tmp/orders.xlsx' });
    c.dispose();
  });

  it('carries edited write options through', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/orders.json');
    c.api.form.writeStrategy.set('upsert');
    c.api.form.stopOnError.set(true);
    c.api.form.typeInference.set(false);

    await c.api.handleImport();

    expect(calls[0]?.input).toMatchObject({
      writeStrategy: 'upsert',
      stopOnError: true,
      typeInference: false
    });
    c.dispose();
  });

  it('a drop-insert into unprotected scope asks nothing and sends no bypass', async () => {
    const { deps, calls, confirm, dialog } = makeDeps();
    const c = make(deps);
    await settleConnections();
    await pickFile(c, dialog, '/tmp/orders.json');
    c.api.form.writeStrategy.set('drop-insert');

    await c.api.handleImport();

    expect(confirm.ask).not.toHaveBeenCalled();
    expect(calls[0]?.input['bypassWriteProtection']).toBeUndefined();
    c.dispose();
  });

  it('a drop-insert into protected scope confirms first, then sends the bypass', async () => {
    const { deps, calls, confirm, dialog } = makeDeps({ writeProtection: { enabled: true } });
    const c = make(deps);
    await settleConnections();
    await pickFile(c, dialog, '/tmp/orders.json');
    c.api.form.writeStrategy.set('drop-insert');

    await c.api.handleImport();

    expect(confirm.ask).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input['bypassWriteProtection']).toBe(true);
    c.dispose();
  });

  it('a declined confirmation imports nothing and starts no task', async () => {
    const { deps, calls, confirm, dialog } = makeDeps({
      writeProtection: { enabled: true },
      confirmAnswer: false
    });
    const c = make(deps);
    await settleConnections();
    await pickFile(c, dialog, '/tmp/orders.json');
    c.api.form.writeStrategy.set('drop-insert');

    await c.api.handleImport();

    expect(confirm.ask).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
    expect(c.api.isImporting.value).toBe(false);
    c.dispose();
  });

  it('insert and upsert never ask, even in protected scope', async () => {
    const { deps, calls, confirm, dialog } = makeDeps({ writeProtection: { enabled: true } });
    const c = make(deps);
    await settleConnections();
    await pickFile(c, dialog, '/tmp/orders.json');
    c.api.form.writeStrategy.set('upsert');

    await c.api.handleImport();

    expect(confirm.ask).not.toHaveBeenCalled();
    expect(calls[0]?.input['bypassWriteProtection']).toBeUndefined();
    c.dispose();
  });

  it('on failure: logs, toasts, abandons tracking, keeps the modal open', async () => {
    const { deps, toast, modals, log, dialog } = makeDeps({
      fail: async () => {
        throw new Error('Connection timeout');
      }
    });
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/orders.json');

    await c.api.handleImport();

    expect(toast.error).toHaveBeenCalledWith('Import failed', { detail: 'Connection timeout' });
    expect(log.error).toHaveBeenCalled();
    expect(c.api.isImporting.value).toBe(false);
    expect(c.api.importProgress.value).toBe(null);
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('falls back to a generic message for a rejection with none', async () => {
    const { deps, toast, dialog } = makeDeps({
      fail: async () => {
        throw new Error('');
      }
    });
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/orders.json');

    await c.api.handleImport();

    expect(toast.error).toHaveBeenCalledWith('Import failed', { detail: 'Unknown error' });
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
