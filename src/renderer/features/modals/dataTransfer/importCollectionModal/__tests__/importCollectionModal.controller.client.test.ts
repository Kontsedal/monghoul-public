/**
 * Controller tests for the import-collection modal, over one plain deps object.
 *
 * Covered elsewhere: the two `connectionName` cases derive from a read that stays in the bridge
 * (the same one-liner tested in `importDatabaseModal.helpers.client.test.ts`), and polling and
 * close-on-completion live in `longTask.client.test.ts`.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { resetOperationsFeed } from '@renderer/data/operationsFeed';
import {
  type ImportCollectionControllerProps,
  importCollectionController
} from '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.controller';
import { publishTopModal } from '@renderer/workspace/modals/modalStack';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Call = { procedure: string; input: Record<string, unknown> };

function makeDeps(opts?: {
  openFile?: () => Promise<string | null>;
  fail?: (input: unknown) => Promise<unknown>;
  operations?: () => unknown[];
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
        listOperations: { query: async () => opts?.operations?.() ?? [] },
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

  return { deps, calls, toast, modals, log, dialog };
}

const baseProps: ImportCollectionControllerProps = {
  connectionId: 'conn-1',
  dbName: 'shop',
  modalId: 'modal-1'
};

const make = (deps: Record<string, unknown>) =>
  createTestController(importCollectionController, {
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

describe('importCollectionController — initial state', () => {
  it('starts on JSON with no file, no name, nothing running', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.form.format.value).toBe('json');
    expect(c.api.filePath.value).toBe('');
    expect(c.api.collectionName.value).toBe('');
    expect(c.api.isImporting.value).toBe(false);
    expect(c.api.importProgress.value).toBe(null);
    expect(c.api.dbName).toBe('shop');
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
});

describe('importCollectionController — canImport', () => {
  it('needs both a file and a collection name', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.canImport.value).toBe(false);

    c.api.filePath.set('/tmp/orders.json');
    expect(c.api.canImport.value).toBe(false);

    c.api.filePath.set('');
    c.api.collectionName.set('orders');
    expect(c.api.canImport.value).toBe(false);

    c.api.filePath.set('/tmp/orders.json');
    expect(c.api.canImport.value).toBe(true);
    c.dispose();
  });
});

describe('importCollectionController — browseFile', () => {
  it('opens a picker filtered by the current format', async () => {
    const { deps, dialog } = makeDeps({ openFile: async () => null });
    const c = make(deps);
    c.api.form.format.set('excel');

    await c.api.browseFile();

    expect(dialog.openFileGrant).toHaveBeenCalledWith('excel');
    c.dispose();
  });

  it('a cancelled picker changes nothing', async () => {
    const { deps } = makeDeps({ openFile: async () => null });
    const c = make(deps);

    await c.api.browseFile();

    expect(c.api.filePath.value).toBe('');
    expect(c.api.collectionName.value).toBe('');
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
      expect(c.api.form.format.value).toBe(expected);
      c.dispose();
    }
  });

  it('switches the delimiter to a tab for .tsv', async () => {
    const { deps } = makeDeps({ openFile: async () => '/data/orders.tsv' });
    const c = make(deps);

    await c.api.browseFile();

    expect(c.api.form.format.value).toBe('csv');
    expect(c.api.form.csvDelimiter.value).toBe('\t');
    c.dispose();
  });

  it('suggests the collection name from the file name', async () => {
    const { deps } = makeDeps({ openFile: async () => '/data/orders.json' });
    const c = make(deps);

    await c.api.browseFile();

    expect(c.api.filePath.value).toBe('/data/orders.json');
    expect(c.api.collectionName.value).toBe('orders');
    c.dispose();
  });

  it('never overwrites a name the user typed', async () => {
    const { deps } = makeDeps({ openFile: async () => '/data/orders.json' });
    const c = make(deps);
    c.api.collectionName.set('my_orders');

    await c.api.browseFile();

    expect(c.api.collectionName.value).toBe('my_orders');
    c.dispose();
  });
});

describe('importCollectionController — the format', () => {
  it('switches to Excel and to CSV', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.onFormatChange('excel');
    expect(c.api.form.format.value).toBe('excel');
    c.api.onFormatChange('csv');
    expect(c.api.form.format.value).toBe('csv');
    c.dispose();
  });

  it('an upper-case .XLSX or .TSV picked sets its format', async () => {
    const { deps } = makeDeps({ openFile: async () => '/tmp/Orders.XLSX' });
    const c = make(deps);
    await c.api.browseFile();
    expect(c.api.filePath.value).toBe('/tmp/Orders.XLSX');
    expect(c.api.form.format.value).toBe('excel');
    c.dispose();
    const tsv = make(makeDeps({ openFile: async () => '/tmp/Orders.TSV' }).deps);
    await tsv.api.browseFile();
    expect(tsv.api.form.format.value).toBe('csv');
    expect(tsv.api.form.csvDelimiter.value).toBe('\t');
    tsv.dispose();
  });
});

describe('importCollectionController — handleImport', () => {
  const base = {
    connectionId: 'conn-1',
    dbName: 'shop',
    collectionName: 'orders',
    grant: 'grant:/tmp/orders.json',
    writeStrategy: 'insert',
    stopOnError: false,
    typeInference: true
  };

  /** Both preconditions satisfied: a file picked through the dialog, and a collection name. */
  const ready = async (
    c: ReturnType<typeof make>,
    dialog: ReturnType<typeof makeDeps>['dialog'],
    file = '/tmp/orders.json'
  ) => {
    await pickFile(c, dialog, file);
    c.api.collectionName.set('orders');
  };

  it('refuses without a file', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.collectionName.set('orders');

    await c.api.handleImport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please select a file to import');
    c.dispose();
  });

  it('refuses a file that has no grant', async () => {
    // A path set outside the open dialog has no grant behind it, and the route takes only a grant.
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.filePath.set('/tmp/orders.json');
    c.api.collectionName.set('orders');

    await c.api.handleImport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please select a file to import');
    c.dispose();
  });

  it('refuses without a collection name', async () => {
    const { deps, calls, toast, dialog } = makeDeps();
    const c = make(deps);
    await pickFile(c, dialog, '/tmp/orders.json');
    // The pick suggests a name from the file, so clear it to test the guard.
    c.api.collectionName.set('');

    await c.api.handleImport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please enter a collection name');
    c.dispose();
  });

  it('routes JSON to importFromJSON with no csv options', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await ready(c, dialog);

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
    await ready(c, dialog, '/tmp/orders.csv');
    c.api.form.format.set('csv');
    c.api.form.csvDelimiter.set('|');
    c.api.form.csvHasHeader.set(false);

    await c.api.handleImport();

    expect(calls[0]?.procedure).toBe('importFromCSV');
    expect(calls[0]?.input).toMatchObject({
      ...base,
      grant: 'grant:/tmp/orders.csv',
      csvDelimiter: '|',
      csvHasHeader: false
    });
    c.dispose();
  });

  it('routes Excel to importFromExcel', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await ready(c, dialog, '/tmp/orders.xlsx');
    c.api.onFormatChange('excel');

    await c.api.handleImport();

    expect(calls[0]?.procedure).toBe('importFromExcel');
    expect(calls[0]?.input).toMatchObject({ ...base, grant: 'grant:/tmp/orders.xlsx' });
    c.dispose();
  });

  it('carries edited write options through', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await ready(c, dialog);
    c.api.form.writeStrategy.set('drop-insert');
    c.api.form.stopOnError.set(true);
    c.api.form.typeInference.set(false);

    await c.api.handleImport();

    expect(calls[0]?.input).toMatchObject({
      writeStrategy: 'drop-insert',
      stopOnError: true,
      typeInference: false
    });
    c.dispose();
  });

  it('on failure: logs, toasts, abandons tracking, keeps the modal open', async () => {
    const { deps, toast, modals, log, dialog } = makeDeps({
      fail: async () => {
        throw new Error('Invalid JSON at line 3');
      }
    });
    const c = make(deps);
    await ready(c, dialog);

    await c.api.handleImport();

    expect(toast.error).toHaveBeenCalledWith('Import failed', { detail: 'Invalid JSON at line 3' });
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
    await ready(c, dialog);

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

/** A cover and an uncover of the modal: the form and the run stay, no second import. */
describe('importCollectionController — a cover and an uncover', () => {
  afterEach(() => {
    publishTopModal(null);
    resetOperationsFeed();
  });

  it('keeps the file, the name and the options, follows the import, and starts no second one', async () => {
    let running: string | null = null;
    const { deps, calls, dialog } = makeDeps({
      operations: () =>
        running === null
          ? []
          : [
              {
                id: running,
                kind: 'import',
                title: 'Import',
                progress: 10,
                progressDescription: 'Working',
                status: 'running',
                createdAt: new Date(0).toISOString(),
                cancellable: true
              }
            ]
    });
    const entry = { id: 'modal-1', props: { connectionId: 'conn-1', dbName: 'shop' } };
    publishTopModal(entry);
    const first = make(deps);
    await pickFile(first, dialog, 'C:/data/people.csv');
    first.api.collectionName.set('people_2026');
    first.api.form.writeStrategy.set('upsert');
    await first.api.handleImport();
    running = String(
      calls.find((call) => call.procedure === 'importFromCSV')?.input['operationId']
    );

    publishTopModal({ id: 'logs', props: {} });
    first.dispose();
    publishTopModal(entry);
    const second = make(deps);
    await Promise.resolve();
    expect(second.api.filePath.value).toBe('C:/data/people.csv');
    expect(second.api.collectionName.value).toBe('people_2026');
    expect(second.api.form.format.value).toBe('csv');
    expect(second.api.form.writeStrategy.value).toBe('upsert');
    expect(second.api.isImporting.value).toBe(true);
    await second.api.handleImport();
    expect(calls.filter((call) => call.procedure === 'importFromCSV')).toHaveLength(1);
    second.dispose();
  });

  /**
   * A cover while Start waits for the sidecar's answer: the sidecar holds the operation only once
   * it answers, so the window built again waits for the answer.
   */
  async function coveredBeforeTheAnswer() {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    let running: string | null = null;
    let answer!: { accept: () => void; refuse: (error: Error) => void };
    const made = makeDeps({
      fail: (input) =>
        new Promise((resolve, reject) => {
          answer = {
            accept: () => {
              running = String((input as { operationId: string }).operationId);
              resolve({ ok: true });
            },
            refuse: reject
          };
        }),
      operations: () =>
        running === null
          ? []
          : [
              {
                id: running,
                kind: 'import',
                title: 'Import',
                progress: 10,
                progressDescription: 'Working',
                status: 'running',
                createdAt: new Date(0).toISOString(),
                cancellable: true
              }
            ]
    });
    const entry = { id: 'modal-1', props: { connectionId: 'conn-1', dbName: 'shop' } };
    publishTopModal(entry);
    const first = make(made.deps);
    await pickFile(first, made.dialog, 'C:/data/people.csv');
    first.api.collectionName.set('people');
    const pending = first.api.handleImport();
    await settle();
    publishTopModal({ id: 'logs', props: {} });
    first.dispose();
    publishTopModal(entry);
    const second = make(made.deps);
    await settle();
    expect(second.api.isImporting.value).toBe(true);
    return { ...made, second, settle, pending, answer: () => answer };
  }

  it('a cover before the start is answered keeps the window open and follows the run', async () => {
    const { second, settle, pending, answer, modals } = await coveredBeforeTheAnswer();
    answer().accept();
    await pending;
    await settle();
    expect(second.api.isImporting.value).toBe(true);
    expect(modals.close).not.toHaveBeenCalled();
    second.dispose();
  });

  it('a cover before a refused start shows the form again and says why', async () => {
    const { second, settle, pending, answer, modals, toast } = await coveredBeforeTheAnswer();
    answer().refuse(new Error('The file is not readable.'));
    await pending;
    await settle();
    expect(second.api.isImporting.value).toBe(false);
    expect(modals.close).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Import failed', {
      detail: 'The file is not readable.'
    });
    second.dispose();
  });

  it('an idle window covered after a pick keeps the grant, so Start imports the file', async () => {
    const { deps, calls, dialog, toast } = makeDeps();
    const entry = { id: 'modal-1', props: { connectionId: 'conn-1', dbName: 'shop' } };
    publishTopModal(entry);
    const first = make(deps);
    await pickFile(first, dialog, 'C:/data/people.csv');

    publishTopModal({ id: 'logs', props: {} });
    first.dispose();
    publishTopModal(entry);
    const second = make(deps);
    expect(second.api.filePath.value).toBe('C:/data/people.csv');
    await second.api.handleImport();
    expect(toast.error).not.toHaveBeenCalled();
    const started = calls.find((call) => call.procedure === 'importFromCSV');
    expect(started?.input['grant']).toBe('grant:C:/data/people.csv');
    second.dispose();
  });
});
