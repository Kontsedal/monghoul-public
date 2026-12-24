import { createTestController } from '@kontsedal/olas-core/testing';
import { reconcileOperations, resetOperationsFeed } from '@renderer/data/operationsFeed';
import {
  type ImportIntoCollectionControllerProps,
  importIntoCollectionController
} from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.controller';
import { publishTopModal } from '@renderer/workspace/modals/modalStack';
import type { SqlImportPreview } from '@shared/providers/sql/sqlTableImport';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The import window on a SQL table: a file pick reads the preview and the default map; a column the
 * import cannot write is not choosable; Start stays off until the map can import; Start asks the
 * review, shows MongoDB's confirm only when it has a reason, and sends the token and the preview's
 * fingerprint.
 */

const LOCATOR = {
  version: 1 as const,
  providerId: 'postgresql' as const,
  kind: 'table' as const,
  database: 'shop',
  schema: 'public',
  name: 'orders'
};

const PREVIEW: SqlImportPreview = {
  fields: ['ID', 'note', 'extra'],
  sample: [['1', 'a', 'x']],
  table: {
    columns: [
      {
        name: 'id',
        type: 'integer',
        nullable: false,
        hasDefault: false,
        inKey: true,
        refusal: null
      },
      {
        name: 'note',
        type: 'text',
        nullable: true,
        hasDefault: false,
        inKey: false,
        refusal: null
      },
      {
        name: 'total',
        type: 'numeric',
        nullable: true,
        hasDefault: false,
        inKey: false,
        refusal: 'total is a generated column.'
      }
    ],
    primaryKey: ['id'],
    fingerprint: 'fp1'
  },
  suggested: [
    { field: 'ID', column: 'id' },
    { field: 'note', column: 'note' }
  ]
};

function setup(
  opts: {
    preview?: SqlImportPreview;
    previewFails?: string;
    reasons?: string[];
    writeProtected?: boolean;
    prepareFails?: string;
    confirm?: boolean;
    /** The review answers when the test calls the returned `answerPrepare`. */
    holdPrepare?: boolean;
    pick?: string;
    /** The sidecar's operations list. */
    operations?: () => unknown[];
  } = {}
) {
  const calls: { procedure: string; input: Record<string, unknown> }[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const confirm = { ask: vi.fn(async () => opts.confirm ?? true) };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  let answerPrepare: () => void = () => {};
  const deps = {
    trpc: {
      sqlImport: {
        preview: {
          mutate: async (input: Record<string, unknown>) => {
            calls.push({ procedure: 'preview', input });
            if (opts.previewFails) throw new Error(opts.previewFails);
            return opts.preview ?? PREVIEW;
          }
        },
        prepare: {
          mutate: async (input: Record<string, unknown>, options?: { signal?: AbortSignal }) => {
            calls.push({ procedure: 'prepare', input });
            signals.push(options?.signal);
            if (opts.holdPrepare) await new Promise<void>((resolve) => (answerPrepare = resolve));
            if (opts.prepareFails) throw new Error(opts.prepareFails);
            return {
              token: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
              expiresAt: 0,
              text: 'TRUNCATE TABLE "public"."orders"',
              command: 'TRUNCATE',
              statementClass: 'ddl',
              reasons: opts.reasons ?? [],
              reasonLabels: opts.reasons ?? [],
              writeProtected: opts.writeProtected ?? false,
              connectionName: 'Shop',
              database: 'shop',
              schema: 'public'
            };
          }
        },
        start: {
          mutate: async (input: Record<string, unknown>) => {
            calls.push({ procedure: 'start', input });
          }
        }
      },
      providerProfiles: fakeProfileRoutes(() => [{ id: 'pg-1', name: 'Mongo name' }]),
      operations: {
        listOperations: { query: async () => opts.operations?.() ?? [] },
        cancelTask: { mutate: async () => {} }
      }
    },
    confirm,
    toast,
    modals,
    dialog: {
      openFileGrant: vi.fn(async () => ({
        path: opts.pick ?? 'C:/data/orders.csv',
        grant: 'grant:orders'
      })),
      openDirectoryGrant: vi.fn(async () => null)
    },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    queryClient: {} as never,
    events: {} as never,
    now: () => 0
  } as unknown as Record<string, unknown>;
  const props: ImportIntoCollectionControllerProps = {
    connectionId: 'pg-1',
    dbName: 'shop',
    collectionName: 'public.orders',
    modalId: 'm1',
    sql: { locator: LOCATOR }
  };
  const make = () =>
    createTestController(importIntoCollectionController, { deps: deps as never, props });
  const c = make();
  return { c, make, calls, signals, toast, confirm, modals, answer: () => answerPrepare() };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the import window on a SQL table', () => {
  it('a file pick reads the preview and the default map; a refused column is shown and not choosable', async () => {
    const { c, calls } = setup();
    await c.api.browseFile();
    await settle();
    const preview = calls.filter((call) => call.procedure === 'preview');
    expect(preview.at(-1)?.input).toMatchObject({
      connectionId: 'pg-1',
      locator: LOCATOR,
      grant: 'grant:orders',
      format: 'csv',
      csvDelimiter: ',',
      csvHasHeader: true,
      nullEmpty: true
    });
    const sql = c.api.sql!;
    expect(sql.rows.value).toEqual([
      { field: 'ID', column: 'id', sample: '1' },
      { field: 'note', column: 'note', sample: 'a' },
      { field: 'extra', column: '', sample: 'x' }
    ]);
    expect(sql.columnOptions.value.find((o) => o.value === 'total')).toMatchObject({
      disabled: true,
      description: 'total is a generated column.'
    });
    expect(c.api.canImport.value).toBe(true);
  });

  it('Start stays off while a required column is not mapped; Skip and a choice change the map', async () => {
    const { c } = setup();
    await c.api.browseFile();
    await settle();
    const sql = c.api.sql!;
    sql.setColumn('ID', '');
    expect(sql.problem.value).toContain('Map a field to id');
    expect(c.api.canImport.value).toBe(false);
    sql.setColumn('extra', 'id');
    expect(sql.problem.value).toBeNull();
    expect(c.api.canImport.value).toBe(true);
  });

  it('Upsert needs a primary key', async () => {
    const { c } = setup({ preview: { ...PREVIEW, table: { ...PREVIEW.table, primaryKey: [] } } });
    await c.api.browseFile();
    await settle();
    expect(c.api.sql!.upsertReason.value).toBe('The table has no primary key');
    c.api.form.writeStrategy.set('upsert');
    expect(c.api.sql!.problem.value).toBe('Upsert needs a table with a primary key.');
  });

  it('Clear table is off with its reason for a table other tables reference', async () => {
    const reason = 'Other tables have foreign keys to this table (orders).';
    const { c } = setup({
      preview: { ...PREVIEW, table: { ...PREVIEW.table, clearDisabled: reason } }
    });
    await c.api.browseFile();
    await settle();
    expect(c.api.sql!.clearReason.value).toBe(reason);
    expect(c.api.sql!.problem.value).toBeNull();
    c.api.form.writeStrategy.set('drop-insert');
    expect(c.api.sql!.problem.value).toBe(reason);
  });

  it('an insert on an open connection asks no confirm and sends the token and the fingerprint', async () => {
    const { c, calls, confirm } = setup();
    await c.api.browseFile();
    await settle();
    await c.api.handleImport();
    expect(confirm.ask).not.toHaveBeenCalled();
    const start = calls.find((call) => call.procedure === 'start')?.input;
    expect(start).toMatchObject({
      grant: 'grant:orders',
      strategy: 'insert',
      fingerprint: 'fp1',
      writeReviewToken: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
      mapping: PREVIEW.suggested
    });
    expect(typeof start?.['operationId']).toBe('string');
  });

  it('Clear table, then insert asks MongoDB’s confirm; a No starts nothing', async () => {
    const { c, calls, confirm } = setup({ reasons: ['truncate'], confirm: false });
    await c.api.browseFile();
    await settle();
    c.api.form.writeStrategy.set('drop-insert');
    await c.api.handleImport();
    expect(confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Replace Table Contents', confirmLabel: 'Replace Anyway' })
    );
    expect(calls.some((call) => call.procedure === 'start')).toBe(false);
  });

  it('a refused review and an unreadable file say why, and start nothing', async () => {
    const refused = setup({ prepareFails: 'This connection is read-only.' });
    await refused.c.api.browseFile();
    await settle();
    await refused.c.api.handleImport();
    expect(refused.toast.error).toHaveBeenCalledWith('Could not prepare the import', {
      detail: 'This connection is read-only.'
    });
    expect(refused.calls.some((call) => call.procedure === 'start')).toBe(false);
    const unreadable = setup({ previewFails: 'Record 2 is not a JSON object.' });
    await unreadable.c.api.browseFile();
    await settle();
    expect(unreadable.c.api.sql!.previewError.value).toBe('Record 2 is not a JSON object.');
    expect(unreadable.c.api.canImport.value).toBe(false);
  });

  it('a second Start while the first is open starts nothing', async () => {
    const { c, calls } = setup({ reasons: ['truncate'] });
    await c.api.browseFile();
    await settle();
    c.api.form.writeStrategy.set('drop-insert');
    const first = c.api.handleImport();
    // The review and the confirm are open: Start is off, and a click does nothing.
    expect(c.api.canImport.value).toBe(false);
    await c.api.handleImport();
    await first;
    expect(calls.filter((call) => call.procedure === 'prepare')).toHaveLength(1);
    expect(calls.filter((call) => call.procedure === 'start')).toHaveLength(1);
  });

  it('an option change keeps the user map; the NULL box reads nothing', async () => {
    const { c, calls } = setup();
    await c.api.browseFile();
    await settle();
    const sql = c.api.sql!;
    sql.setColumn('note', '');
    sql.setColumn('extra', 'note');
    const reads = calls.filter((call) => call.procedure === 'preview').length;
    sql.nullEmpty.set(false);
    await settle();
    expect(calls.filter((call) => call.procedure === 'preview')).toHaveLength(reads);
    c.api.form.csvDelimiter.set(';');
    await settle();
    expect(calls.filter((call) => call.procedure === 'preview')).toHaveLength(reads + 1);
    expect(sql.rows.value.map((row) => [row.field, row.column])).toEqual([
      ['ID', 'id'],
      ['note', ''],
      ['extra', 'note']
    ]);
  });
});

describe('the SQL import window holds its map during the review and starts nothing after Close', () => {
  it('a Close during the review aborts it, and its answer starts nothing', async () => {
    const { c, calls, signals, toast, confirm, answer } = setup({
      holdPrepare: true,
      reasons: ['truncate']
    });
    await c.api.browseFile();
    await settle();
    const started = c.api.handleImport();
    await settle();
    expect(signals[0]?.aborted).toBe(false);
    // The window's Cancel closes it: the controller is disposed.
    c.dispose();
    expect(signals[0]?.aborted).toBe(true);
    answer();
    await started;
    expect(confirm.ask).not.toHaveBeenCalled();
    expect(calls.some((call) => call.procedure === 'start')).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('the map, the NULL box and the options hold while the review runs', async () => {
    const { c, calls, answer } = setup({ holdPrepare: true });
    await c.api.browseFile();
    await settle();
    const sql = c.api.sql!;
    const reads = calls.filter((call) => call.procedure === 'preview').length;
    const started = c.api.handleImport();
    await settle();
    expect(c.api.inputsLocked.value).toBe(true);
    sql.setColumn('extra', 'note');
    sql.setColumn('note', '');
    sql.setNullEmpty(false);
    c.api.setWriteStrategy('drop-insert');
    c.api.setCsvDelimiter(';');
    c.api.onFormatChange('json');
    await c.api.browseFile();
    expect(sql.rows.value.map((row) => [row.field, row.column])).toEqual([
      ['ID', 'id'],
      ['note', 'note'],
      ['extra', '']
    ]);
    expect(sql.nullEmpty.value).toBe(true);
    expect(c.api.form.state.value).toMatchObject({
      format: 'csv',
      writeStrategy: 'insert',
      csvDelimiter: ','
    });
    answer();
    await started;
    const start = calls.find((call) => call.procedure === 'start')?.input;
    expect(start).toMatchObject({
      strategy: 'insert',
      mapping: PREVIEW.suggested,
      format: 'csv',
      csvDelimiter: ',',
      nullEmpty: true
    });
    // No file was read again after the click.
    expect(calls.filter((call) => call.procedure === 'preview')).toHaveLength(reads);
  });

  it('a file with only its header shows no sample, not NULL', async () => {
    const { c } = setup({ preview: { ...PREVIEW, sample: [] } });
    await c.api.browseFile();
    await settle();
    expect(c.api.sql!.rows.value).toEqual([
      { field: 'ID', column: 'id' },
      { field: 'note', column: 'note' },
      { field: 'extra', column: '' }
    ]);
  });
});

/**
 * A cover disposes the window's controller and the uncover builds a new one for the same stack
 * entry. The window built again keeps the form and follows the import; it never starts a second
 * one.
 */
describe('a cover and an uncover of the import window', () => {
  afterEach(() => {
    publishTopModal(null);
    resetOperationsFeed();
  });

  const entry = { id: 'm1', props: { connectionId: 'pg-1', sql: { locator: LOCATOR } } };

  it('the window built again shows the same file and map, and follows the running import', async () => {
    let running: string | null = null;
    const { c, make, calls } = setup({
      operations: () =>
        running === null
          ? []
          : [
              {
                id: running,
                kind: 'import',
                title: 'Import CSV',
                progress: 40,
                progressDescription: 'Imported 200 rows',
                status: 'running',
                createdAt: new Date(0).toISOString(),
                cancellable: true
              }
            ]
    });
    c.dispose();
    publishTopModal(entry);
    const first = make();
    await first.api.browseFile();
    await settle();
    first.api.sql!.setColumn('extra', 'note');
    first.api.sql!.setColumn('note', '');
    await first.api.handleImport();
    const operationId = String(
      calls.find((call) => call.procedure === 'start')?.input['operationId']
    );
    running = operationId;
    expect(first.api.isImporting.value).toBe(true);

    // Another modal covers the window, then closes.
    publishTopModal({ id: 'logs', props: {} });
    first.dispose();
    publishTopModal(entry);
    const second = make();
    await settle();
    expect(second.api.filePath.value).toBe('C:/data/orders.csv');
    expect(second.api.form.format.value).toBe('csv');
    expect(second.api.sql!.rows.value.map((row) => [row.field, row.column])).toEqual([
      ['ID', 'id'],
      ['note', ''],
      ['extra', 'note']
    ]);
    expect(second.api.isImporting.value).toBe(true);
    expect(second.api.inputsLocked.value).toBe(true);
    await second.api.handleImport();
    expect(calls.filter((call) => call.procedure === 'start')).toHaveLength(1);
    second.dispose();
  });

  it('an import that ended before the uncover closes the window built again at once', async () => {
    const { c, make, calls, modals } = setup();
    c.dispose();
    publishTopModal(entry);
    const first = make();
    await first.api.browseFile();
    await settle();
    await first.api.handleImport();
    const operationId = String(
      calls.find((call) => call.procedure === 'start')?.input['operationId']
    );
    reconcileOperations(
      [
        {
          id: operationId,
          kind: 'import',
          title: 'Import CSV',
          progress: 100,
          progressDescription: 'Imported 3 rows',
          status: 'completed',
          createdAt: new Date(0).toISOString(),
          cancellable: false
        } as never
      ],
      0
    );
    expect(first.api.isImporting.value).toBe(false);
    // A cover inside the close delay disposes the controller before its close fires.
    publishTopModal({ id: 'logs', props: {} });
    first.dispose();
    modals.close.mockClear();
    publishTopModal(entry);
    const second = make();
    await settle();
    expect(modals.close).toHaveBeenCalledWith('m1');
    expect(second.api.isImporting.value).toBe(false);
    second.dispose();
  });

  it('a new open of the window starts with the defaults', async () => {
    const { c, make } = setup();
    c.dispose();
    publishTopModal(entry);
    const first = make();
    await first.api.browseFile();
    await settle();
    publishTopModal({ id: 'logs', props: {} });
    first.dispose();
    // A new open publishes a new props object.
    publishTopModal({ ...entry, props: { ...entry.props } });
    const second = make();
    expect(second.api.filePath.value).toBe('');
    expect(second.api.sql!.rows.value).toEqual([]);
    second.dispose();
  });
});
