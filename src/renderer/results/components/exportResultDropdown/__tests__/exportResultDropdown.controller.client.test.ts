/**
 * `createTestController` + one plain `deps` object. NO `vi.mock` here: every seam is a plain fake.
 *
 * The dropdown's DOM state (`isOpen`, `onClose`, the refs, `menuPos`) is under test in
 * `exportResultDropdown.bridge.client.test.tsx`, and the default file name in
 * `exportResultDropdown.helpers.client.test.ts`. This file holds the controller: the export state,
 * `isDisabled`, the loaded and the whole-collection exports with their toasts and confirms, and
 * the `requestClose` push, which fires on an export start but NOT on a cancelled dialog. The
 * export write is a DIRECT `.mutate`, so a dispose mid-export cannot land a spurious toast.
 *
 * All fixtures are module constants (the OOM identity rule).
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  bytesExportNote,
  EXPORT_BUTTON_HIDDEN_TEXT,
  EXPORT_RUNNING_TEXT,
  exportResultDropdownController,
  NO_RESULTS_TO_EXPORT_TEXT
} from '@renderer/results/components/exportResultDropdown/exportResultDropdown.controller';
import type {
  ExportTarget,
  SqlExportSource
} from '@renderer/results/components/exportResultDropdown/exportResultDropdown.types';
import { indexExactTypes } from '@renderer/results/values/exactTypeIndex';
import type { SerializedMongoValue } from '@shared/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Module-constant fixtures (identity-stable).
const DATA = [{ _id: '1', name: 'test' }] as unknown as SerializedMongoValue;

// The commands take an `ExportTarget`: the two fields they read. A full `ExportOption` would
// need a React-typed `icon`, which a non-view caller can only fake with a cast.
const JSON_OPTION: ExportTarget = { format: 'json', label: 'JSON' };
const CSV_OPTION: ExportTarget = { format: 'csv', label: 'CSV' };
const EXCEL_OPTION: ExportTarget = { format: 'excel', label: 'Excel' };

const NON_MUTATING_CODE = "db.collection('users').find({})";
const MUTATING_CODE = "db.collection('x').updateMany({}, { $set: { y: 1 } })";

function makeDeps() {
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const confirmAsk = vi.fn(async (_o: unknown) => true);
  const openRegistry = vi.fn();
  const saveFile = vi.fn(
    async (_type: string, _name: string): Promise<{ path: string; grant: string } | null> => ({
      path: '/tmp/out',
      grant: 'grant:/tmp/out'
    })
  );
  const exportJSON = vi.fn(async (_v: unknown) => ({ success: true }));
  const exportCSV = vi.fn(async (_v: unknown) => ({ success: true }));
  const exportExcel = vi.fn(async (_v: unknown) => ({ success: true }));
  const exportSql = vi.fn(async (_v: unknown) => ({ success: true }));
  const exportRedis = vi.fn(async (_v: unknown) => ({ success: true, documentCount: 2 }));
  const exportQuery = vi.fn(async (_v: unknown) => undefined);

  const deps = {
    trpc: {
      export: {
        exportQueryResultToJSON: { mutate: exportJSON },
        exportQueryResultToCSV: { mutate: exportCSV },
        exportQueryResultToExcel: { mutate: exportExcel },
        exportSqlResult: { mutate: exportSql },
        exportRedisResult: { mutate: exportRedis }
      },
      sqlExport: { exportQuery: { mutate: exportQuery } }
    },
    dialog: { saveFileGrant: saveFile },
    toast,
    confirm: { ask: confirmAsk },
    modals: { openRegistry },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  } as unknown as Record<string, unknown>;

  return {
    deps,
    toast,
    confirmAsk,
    openRegistry,
    saveFile,
    exportJSON,
    exportCSV,
    exportExcel,
    exportSql,
    exportRedis,
    exportQuery
  };
}

interface SetupInputs {
  data?: SerializedMongoValue;
  documentCount?: number;
  disabled?: boolean;
  tabTitle?: string;
  tabId?: string | null;
  tabCode?: string;
  resultOperationId?: string | null;
  hasMore?: boolean;
  resultIsIterable?: boolean;
}

/** Construct and push the standard inputs + the requestClose command fake. */
function setup(inputs: SetupInputs = {}) {
  const h = makeDeps();
  const c = createTestController(exportResultDropdownController, {
    deps: h.deps as never,
    props: undefined
  });
  const requestClose = vi.fn();
  c.api.setRequestClose(requestClose);
  c.api.setData(inputs.data ?? DATA);
  c.api.setDocumentCount(inputs.documentCount ?? 1);
  if (inputs.disabled !== undefined) c.api.setDisabled(inputs.disabled);
  if (inputs.tabTitle !== undefined) c.api.setTabTitle(inputs.tabTitle);
  // A result viewer always has its tab; `null` leaves it unset (the loaded export names it).
  if (inputs.tabId !== null) c.api.setTabId(inputs.tabId ?? 'tab-1');
  c.api.setResultOperationId(
    'resultOperationId' in inputs ? (inputs.resultOperationId ?? null) : 'op-1'
  );
  if (inputs.tabCode !== undefined) c.api.setTabCode(inputs.tabCode);
  if (inputs.hasMore !== undefined) c.api.setHasMore(inputs.hasMore);
  if (inputs.resultIsIterable !== undefined) c.api.setResultIsIterable(inputs.resultIsIterable);
  return { c, requestClose, ...h };
}

/** The "all matching" inputs — a tab that can stream every match. */
const ALL_INPUTS: SetupInputs = {
  tabId: 'tab-1',
  tabCode: NON_MUTATING_CODE,
  hasMore: true,
  resultIsIterable: true
};

describe('exportResultDropdownController', () => {
  beforeEach(() => vi.clearAllMocks());

  it('initializes not exporting', () => {
    const { c } = setup();
    expect(c.api.isExporting.value).toBe(false);
    expect(c.api.exportingFormat.value).toBeNull();
    expect(c.api.exportingScope.value).toBeNull();
    c.dispose();
  });

  it('is not disabled when documentCount > 0', () => {
    const { c } = setup({ documentCount: 1 });
    expect(c.api.isDisabled.value).toBe(false);
    c.dispose();
  });

  it('is disabled when documentCount is 0', () => {
    const { c } = setup({ documentCount: 0 });
    expect(c.api.isDisabled.value).toBe(true);
    c.dispose();
  });

  it('is disabled when the disabled prop is true', () => {
    const { c } = setup({ documentCount: 5, disabled: true });
    expect(c.api.isDisabled.value).toBe(true);
    c.dispose();
  });

  it('passes the document count through', () => {
    const { c } = setup({ documentCount: 42 });
    expect(c.api.documentCount.value).toBe(42);
    c.dispose();
  });

  it('onExportLoaded (JSON) saves, calls the JSON mutation, and toasts success', async () => {
    const { c, saveFile, exportJSON, toast, requestClose } = setup({ documentCount: 1 });
    await c.api.onExportLoaded(JSON_OPTION);
    expect(saveFile).toHaveBeenCalledWith('json', expect.any(String));
    expect(exportJSON).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { kind: 'tab', tabId: 'tab-1', operationId: 'op-1' },
        data: DATA,
        grant: 'grant:/tmp/out',
        prettyPrint: true
      })
    );
    expect(toast.success).toHaveBeenCalledWith('Exported 1 document to JSON');
    expect(requestClose).toHaveBeenCalledTimes(1);
    expect(c.api.isExporting.value).toBe(false);
    c.dispose();
  });

  it('onExportLoaded names a result with no operation as null', async () => {
    const { c, exportJSON } = setup({ resultOperationId: null });
    await c.api.onExportLoaded(JSON_OPTION);
    expect(exportJSON).toHaveBeenCalledWith(
      expect.objectContaining({ source: { kind: 'tab', tabId: 'tab-1', operationId: null } })
    );
    c.dispose();
  });

  it('onExportLoaded sends each document with its exact types, as Copy does', async () => {
    const data = [{ _id: 1, n: 9007199254740992 }];
    indexExactTypes(data, [{ path: [0, 'n'], type: 'long', value: '9007199254740993' }]);
    const { c, exportJSON } = setup({ data: data as never });
    await c.api.onExportLoaded(JSON_OPTION);
    expect(exportJSON).toHaveBeenCalledWith(
      expect.objectContaining({ data: [{ _id: 1, n: { $numberLong: '9007199254740993' } }] })
    );
    c.dispose();
  });

  it('sends a small Long and an undefined field as the text holds them', async () => {
    const data = [{ _id: 1, n: 5, a: null }];
    indexExactTypes(data, [
      { path: [0, 'n'], type: 'long', value: '5' },
      { path: [0, 'a'], type: 'undefined' }
    ]);
    const { c, exportJSON } = setup({ data: data as never });
    await c.api.onExportLoaded(JSON_OPTION);
    expect(exportJSON).toHaveBeenCalledWith(
      expect.objectContaining({ data: [{ _id: 1, n: 5, a: null }] })
    );
    c.dispose();
  });

  it('sends the wide Long wrapped in CSV and Excel too', async () => {
    const data = [{ _id: 1, n: 9007199254740992 }];
    indexExactTypes(data, [{ path: [0, 'n'], type: 'long', value: '9007199254740993' }]);
    const wrapped = [{ _id: 1, n: { $numberLong: '9007199254740993' } }];
    const { c, exportCSV, exportExcel } = setup({ data: data as never });
    await c.api.onExportLoaded(CSV_OPTION);
    await c.api.onExportLoaded(EXCEL_OPTION);
    expect(exportCSV).toHaveBeenCalledWith(expect.objectContaining({ data: wrapped }));
    expect(exportExcel).toHaveBeenCalledWith(expect.objectContaining({ data: wrapped }));
    c.dispose();
  });

  it('refuses a result past the marks’ bound that holds an unsafe integer', async () => {
    const data = [{ _id: 1, n: 2 ** 60 }];
    indexExactTypes(data, undefined, true);
    const { c, saveFile, exportJSON, toast } = setup({ data: data as never });
    await c.api.onExportLoaded(JSON_OPTION);
    expect(saveFile).not.toHaveBeenCalled();
    expect(exportJSON).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'Export failed',
      expect.objectContaining({ detail: expect.stringContaining('All matching') })
    );
    c.dispose();
  });

  it('sends the rows read with the source, before the dialog', async () => {
    const before = [{ _id: 'before' }];
    const { c, saveFile, exportJSON } = setup({ data: before as never });
    saveFile.mockImplementationOnce(async () => {
      // A run lands while the dialog is open.
      c.api.setData([{ _id: 'after' }] as never);
      c.api.setResultOperationId('op-2');
      return { path: '/tmp/out', grant: 'grant:/tmp/out' };
    });
    await c.api.onExportLoaded(JSON_OPTION);
    expect(exportJSON).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { kind: 'tab', tabId: 'tab-1', operationId: 'op-1' },
        data: before
      })
    );
    c.dispose();
  });

  it('onExportLoaded with no tab opens no dialog and exports nothing', async () => {
    const { c, saveFile, exportJSON } = setup({ tabId: null });
    await c.api.onExportLoaded(JSON_OPTION);
    expect(saveFile).not.toHaveBeenCalled();
    expect(exportJSON).not.toHaveBeenCalled();
    c.dispose();
  });

  it('onExportLoaded (CSV) calls the CSV mutation with the delimiter', async () => {
    const { c, exportCSV } = setup();
    await c.api.onExportLoaded(CSV_OPTION);
    expect(exportCSV).toHaveBeenCalledWith(
      expect.objectContaining({
        grant: 'grant:/tmp/out',
        csvDelimiter: ',',
        csvFlattenArrays: true
      })
    );
    c.dispose();
  });

  it('onExportLoaded (Excel) calls the Excel mutation', async () => {
    const { c, exportExcel } = setup();
    await c.api.onExportLoaded(EXCEL_OPTION);
    expect(exportExcel).toHaveBeenCalledWith(
      expect.objectContaining({ grant: 'grant:/tmp/out', csvFlattenArrays: true })
    );
    c.dispose();
  });

  it('onExportLoaded does nothing when the dialog is cancelled (no export, no close)', async () => {
    const { c, saveFile, exportJSON, requestClose } = setup();
    saveFile.mockResolvedValueOnce(null);
    await c.api.onExportLoaded(JSON_OPTION);
    expect(exportJSON).not.toHaveBeenCalled();
    expect(requestClose).not.toHaveBeenCalled();
    expect(c.api.isExporting.value).toBe(false);
    c.dispose();
  });

  it('onExportLoaded toasts the error and clears the gauge on failure', async () => {
    const { c, exportJSON, toast } = setup();
    exportJSON.mockRejectedValueOnce(new Error('Disk full'));
    await c.api.onExportLoaded(JSON_OPTION);
    expect(toast.error).toHaveBeenCalledWith('Export failed', { detail: 'Disk full' });
    expect(c.api.isExporting.value).toBe(false);
    expect(c.api.exportingFormat.value).toBeNull();
    expect(c.api.exportingScope.value).toBeNull();
    c.dispose();
  });

  it('pluralizes the document count in the success message', async () => {
    const { c, toast } = setup({ documentCount: 5 });
    await c.api.onExportLoaded(JSON_OPTION);
    expect(toast.success).toHaveBeenCalledWith('Exported 5 documents to JSON');
    c.dispose();
  });

  it('canExportAll is false when tabId is missing', () => {
    const { c } = setup({ tabId: null, tabCode: 'x', resultIsIterable: true });
    expect(c.api.canExportAll.value).toBe(false);
    c.dispose();
  });

  it('canExportAll is false when tabCode is missing', () => {
    const { c } = setup({ tabId: 'tab-1', resultIsIterable: true });
    expect(c.api.canExportAll.value).toBe(false);
    c.dispose();
  });

  it('canExportAll is false and the tooltip explains when the result is not iterable', () => {
    const { c } = setup({ ...ALL_INPUTS, resultIsIterable: false });
    expect(c.api.canExportAll.value).toBe(false);
    // Exact user-visible copy — a drift must fail (review MINOR).
    expect(c.api.allTooltip.value).toBe(
      'Available after a find or aggregate query that returns documents'
    );
    c.dispose();
  });

  it('canExportAll is true when tab info is set and the result is iterable', () => {
    const { c } = setup(ALL_INPUTS);
    expect(c.api.canExportAll.value).toBe(true);
    c.dispose();
  });

  /**
   * One sentence whatever the loaded state — and specifically NOT the old `!hasMore` branch,
   * "All N matching documents are already loaded — same result, but re-runs the query".
   * `hasMore` says only that the app's result cap truncated the cursor, so `find().limit(10)`
   * over a million matches has `hasMore: false` and "same result" was off by a million.
   */
  it('allTooltip names the dropped limits, and never claims the same result', () => {
    const expected =
      'Re-runs your query ignoring .limit(), .skip() and the loaded-result cap, and streams every matching document to disk';

    const loadedEverything = setup({ ...ALL_INPUTS, hasMore: false });
    expect(loadedEverything.c.api.allTooltip.value).toBe(expected);
    loadedEverything.c.dispose();

    const capped = setup(ALL_INPUTS);
    expect(capped.c.api.allTooltip.value).toBe(expected);
    capped.c.dispose();
  });

  it('onExportAll does nothing when tab info is missing', async () => {
    const { c, openRegistry, saveFile } = setup();
    await c.api.onExportAll(JSON_OPTION);
    expect(openRegistry).not.toHaveBeenCalled();
    expect(saveFile).not.toHaveBeenCalled();
    c.dispose();
  });

  /**
   * The unbounded-read confirmation, which `FEATURES.md` §5.8 has promised since it was
   * written and which nothing implemented: this scope re-runs the query with `.limit()`,
   * `.skip()` and the result cap dropped, so an export of a collection the user only ever saw
   * 100 rows of can be every document in it. The warning was passive tooltip copy on the menu
   * row, and only a query that LOOKED mutating got asked anything.
   */
  it('a tab closed while the save dialog is open opens no export modal', async () => {
    const { c, saveFile, openRegistry } = setup(ALL_INPUTS);
    let pick: (value: unknown) => void = () => {};
    saveFile.mockImplementationOnce(() => new Promise((resolve) => (pick = resolve)) as never);
    const exporting = c.api.onExportAll(JSON_OPTION);
    await Promise.resolve();
    await Promise.resolve();
    c.dispose();
    pick({ path: '/tmp/out', grant: 'grant:/tmp/out' });
    await exporting;
    expect(openRegistry).not.toHaveBeenCalled();
  });

  it('onExportAll confirms the unbounded read even for a plainly read-only query', async () => {
    const { c, confirmAsk, saveFile, openRegistry, requestClose } = setup(ALL_INPUTS);
    await c.api.onExportAll(JSON_OPTION);
    expect(confirmAsk).toHaveBeenCalledTimes(1);
    expect(confirmAsk).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Export every matching document?',
        message: expect.stringContaining('unbounded number of documents'),
        variant: 'primary'
      })
    );
    expect(saveFile).toHaveBeenCalledWith('json', expect.any(String));
    expect(requestClose).toHaveBeenCalledTimes(1);
    expect(openRegistry).toHaveBeenCalledWith(
      'export-query-progress',
      expect.objectContaining({
        tabId: 'tab-1',
        format: 'json',
        filePath: '/tmp/out',
        grant: 'grant:/tmp/out',
        options: expect.objectContaining({ jsonFormat: 'ndjson', ejsonMode: 'relaxed' })
      })
    );
    c.dispose();
  });

  /**
   * ONE dialog, not two. A mutating query has both warnings to give, and stacking them
   * trains people to dismiss both — so the mutation sentence leads, carries the unbounded
   * read with it, and takes the danger variant.
   */
  it('onExportAll folds the mutation warning into the same single confirm', async () => {
    const { c, confirmAsk, openRegistry } = setup({ ...ALL_INPUTS, tabCode: MUTATING_CODE });
    await c.api.onExportAll(JSON_OPTION);
    expect(confirmAsk).toHaveBeenCalledTimes(1);
    expect(confirmAsk).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringMatching(/Re-run/i), variant: 'danger' })
    );
    const asked = confirmAsk.mock.calls[0]?.[0] as { message: string } | undefined;
    expect(asked?.message).toContain('may modify data');
    expect(asked?.message).toContain('unbounded number of documents');
    expect(openRegistry).toHaveBeenCalled();
    c.dispose();
  });

  it('onExportAll aborts when the unbounded-read confirm is declined', async () => {
    const { c, confirmAsk, saveFile, openRegistry } = setup(ALL_INPUTS);
    confirmAsk.mockResolvedValueOnce(false);
    await c.api.onExportAll(JSON_OPTION);
    expect(confirmAsk).toHaveBeenCalledTimes(1);
    expect(saveFile).not.toHaveBeenCalled();
    expect(openRegistry).not.toHaveBeenCalled();
    c.dispose();
  });

  /**
   * The menu sits on `--z-dropdown`, above the confirm dialog's layer. Closed only after the save
   * dialog, it drew over the confirm's dimmer for as long as the question was open.
   */
  it('onExportAll closes the menu before it asks', async () => {
    const { c, confirmAsk, requestClose } = setup(ALL_INPUTS);
    let closedWhenAsked = false;
    confirmAsk.mockImplementationOnce(async () => {
      closedWhenAsked = requestClose.mock.calls.length === 1;
      return false;
    });
    await c.api.onExportAll(JSON_OPTION);
    expect(closedWhenAsked).toBe(true);
    c.dispose();
  });

  it('onExportAll aborts when the mutation confirm is declined', async () => {
    const { c, confirmAsk, saveFile, openRegistry } = setup({
      ...ALL_INPUTS,
      tabCode: "db.collection('x').deleteMany({})"
    });
    confirmAsk.mockResolvedValueOnce(false);
    await c.api.onExportAll(JSON_OPTION);
    expect(confirmAsk).toHaveBeenCalled();
    expect(saveFile).not.toHaveBeenCalled();
    expect(openRegistry).not.toHaveBeenCalled();
    c.dispose();
  });

  it('onExportAll opens no progress window when the save dialog is cancelled', async () => {
    const { c, saveFile, openRegistry } = setup(ALL_INPUTS);
    saveFile.mockResolvedValueOnce(null);
    await c.api.onExportAll(JSON_OPTION);
    expect(openRegistry).not.toHaveBeenCalled();
    c.dispose();
  });

  it('onExportAll translates the "excel" UI format to "xlsx" for the server', async () => {
    const { c, openRegistry } = setup(ALL_INPUTS);
    await c.api.onExportAll(EXCEL_OPTION);
    expect(openRegistry).toHaveBeenCalledWith(
      'export-query-progress',
      expect.objectContaining({ format: 'xlsx' })
    );
    c.dispose();
  });

  // The scope the menu chooses, and what a row click then does.
  describe('the chosen scope', () => {
    it('starts on the loaded set and sends a row there', async () => {
      const { c, exportJSON, openRegistry } = setup(ALL_INPUTS);
      expect(c.api.scope.value).toBe('loaded');
      await c.api.onExport(JSON_OPTION);
      expect(exportJSON).toHaveBeenCalledTimes(1);
      expect(openRegistry).not.toHaveBeenCalled();
      c.dispose();
    });

    it('sends a row to the streaming export once "all matching" is chosen', async () => {
      const { c, exportJSON, openRegistry } = setup(ALL_INPUTS);
      c.api.onScopeChange('all');
      expect(c.api.scope.value).toBe('all');
      await c.api.onExport(JSON_OPTION);
      expect(exportJSON).not.toHaveBeenCalled();
      expect(openRegistry).toHaveBeenCalledWith(
        'export-query-progress',
        expect.objectContaining({ tabId: 'tab-1' })
      );
      c.dispose();
    });

    it('refuses a scope that is not available', () => {
      const { c } = setup({ ...ALL_INPUTS, resultIsIterable: false });
      c.api.onScopeChange('all');
      expect(c.api.scope.value).toBe('loaded');
      c.dispose();
    });

    /**
     * Derived, not clamped on write: a tab whose result STOPS being iterable (a write query
     * replacing a find) must not leave a chosen `'all'` behind for the next click to act on.
     */
    it('falls back to the loaded set when the chosen scope stops being available', async () => {
      const { c, exportJSON } = setup(ALL_INPUTS);
      c.api.onScopeChange('all');
      expect(c.api.scope.value).toBe('all');

      c.api.setResultIsIterable(false);
      expect(c.api.scope.value).toBe('loaded');
      await c.api.onExport(JSON_OPTION);
      expect(exportJSON).toHaveBeenCalledTimes(1);

      // And it comes back when the tab can stream again — the choice was remembered.
      c.api.setResultIsIterable(true);
      expect(c.api.scope.value).toBe('all');
      c.dispose();
    });

    it('says what each scope will write', () => {
      const { c } = setup({ ...ALL_INPUTS, documentCount: 5, hasMore: false });
      expect(c.api.scopeHint.value).toBe('Writes the 5 documents in the result panel.');

      c.api.setDocumentCount(1);
      expect(c.api.scopeHint.value).toBe('Writes the 1 document in the result panel.');

      c.api.setHasMore(true);
      expect(c.api.scopeHint.value).toBe(
        'Writes the 1 document loaded here. More match your query — switch to All matching for those.'
      );

      // On the "all" scope the hint IS the tooltip that explains that scope.
      c.api.onScopeChange('all');
      expect(c.api.scopeHint.value).toBe(c.api.allTooltip.value);
      c.dispose();
    });
  });
});

/** A SQL result: the sidecar writes its own copy. */
describe('exportResultDropdownController, a SQL result', () => {
  beforeEach(() => vi.clearAllMocks());

  function sql(hasCut = false, inputs: SetupInputs = {}) {
    const h = setup({ tabCode: 'SELECT 1', resultIsIterable: true, documentCount: 3, ...inputs });
    h.c.api.setSqlSource({ hasCut });
    return h;
  }

  it('sends the draft and its operation, never the rows, and counts rows', async () => {
    const { c, exportSql, exportCSV, toast } = sql();
    await c.api.onExport(CSV_OPTION);
    expect(exportSql).toHaveBeenCalledWith({
      tabId: 'tab-1',
      operationId: 'op-1',
      format: 'csv',
      grant: 'grant:/tmp/out',
      acceptCut: false
    });
    expect(exportCSV).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Exported 3 rows to CSV');
    expect(c.api.isExporting.value).toBe(false);
  });

  it('says how many values were bytes that are not UTF-8 in CSV, and not in JSON', async () => {
    const csv = sql();
    csv.c.api.setSqlSource({ hasCut: false, bytes: 2 });
    await csv.c.api.onExport(CSV_OPTION);
    expect(csv.toast.success).toHaveBeenCalledWith('Exported 3 rows to CSV', {
      detail: bytesExportNote(2)
    });
    expect(bytesExportNote(1)).toBe(
      '1 value is bytes that are not UTF-8 text: the file writes them as \\x and their hex. JSON keeps them apart from text.'
    );
    const json = sql();
    json.c.api.setSqlSource({ hasCut: false, bytes: 2 });
    await json.c.api.onExport(JSON_OPTION);
    expect(json.toast.success).toHaveBeenCalledWith('Exported 3 rows to JSON');
  });

  it('sends Excel as xlsx', async () => {
    const { c, exportSql } = sql();
    await c.api.onExport(EXCEL_OPTION);
    expect(exportSql.mock.calls[0]?.[0]).toMatchObject({ format: 'xlsx' });
  });

  it('asks before it exports cut values, and writes nothing when the user cancels', async () => {
    const cancelled = sql(true);
    cancelled.confirmAsk.mockResolvedValueOnce(false);
    await cancelled.c.api.onExport(JSON_OPTION);
    expect(cancelled.saveFile).not.toHaveBeenCalled();
    expect(cancelled.exportSql).not.toHaveBeenCalled();

    const { c, exportSql, confirmAsk } = sql(true);
    await c.api.onExport(JSON_OPTION);
    expect(confirmAsk).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Export cut values?' })
    );
    expect(exportSql.mock.calls[0]?.[0]).toMatchObject({ acceptCut: true });
  });

  it('has no "all matching" scope, and says what it writes in rows', () => {
    const { c } = sql(false, { hasMore: true });
    expect(c.api.canExportAll.value).toBe(false);
    c.api.onScopeChange('all');
    expect(c.api.scope.value).toBe('loaded');
    expect(c.api.allTooltip.value).toMatch(/cannot run again/);
    expect(c.api.scopeHint.value).toBe(
      'Writes the 3 rows loaded here. The result stopped at its row cap and cannot run again. In CSV and TSV, NULL and empty text are both empty fields.'
    );
    c.api.setHasMore(false);
    expect(c.api.scopeHint.value).toBe(
      'Writes the 3 rows in the result panel. In CSV and TSV, NULL and empty text are both empty fields.'
    );
  });

  it('a result with a window bar says "this window", the first window too', () => {
    const { c } = sql(false, { hasMore: true });
    c.api.setSqlSource({ hasCut: false, window: true, exportAll: { capped: true } });
    expect(c.api.scopeHint.value).toBe(
      'Writes the 3 rows of this window. Choose All rows to export every row. In CSV and TSV, NULL and empty text are both empty fields.'
    );
    // The last window has no rows after it, and is still one window of the result.
    c.api.setHasMore(false);
    c.api.setSqlSource({ hasCut: false, window: true });
    expect(c.api.scopeHint.value).toBe(
      'Writes the 3 rows of this window. In CSV and TSV, NULL and empty text are both empty fields.'
    );
  });

  it('All rows runs the result again, asks first when it was capped, and starts the export', async () => {
    const { c, exportQuery, exportSql, confirmAsk, toast } = sql();
    c.api.setSqlSource({ hasCut: false, exportAll: { capped: true } });
    expect(c.api.canExportAll.value).toBe(true);
    expect(c.api.allTooltip.value).toMatch(/no row cap/);
    c.api.onScopeChange('all');
    expect(c.api.scope.value).toBe('all');
    await c.api.onExport(CSV_OPTION);
    expect(confirmAsk).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Export every row?' })
    );
    expect(exportQuery).toHaveBeenCalledWith({
      tabId: 'tab-1',
      resultOperationId: 'op-1',
      grant: 'grant:/tmp/out',
      operationId: expect.any(String),
      format: 'csv'
    });
    expect(exportSql).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Exporting all rows to CSV', {
      detail: 'It runs in Operations, where you can stop it.'
    });
    // A result that holds every row starts with no question.
    confirmAsk.mockClear();
    c.api.setSqlSource({ hasCut: false, exportAll: { capped: false } });
    await c.api.onExport(CSV_OPTION);
    expect(confirmAsk).not.toHaveBeenCalled();
    expect(exportQuery).toHaveBeenCalledTimes(2);
  });

  it('a run that ends while the dialog is open does not change the export', async () => {
    const { c, exportSql, saveFile } = sql();
    let pick: (value: { path: string; grant: string }) => void = () => {};
    saveFile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          pick = resolve;
        })
    );
    const exported = c.api.onExport(CSV_OPTION);
    // A new result reaches the header while the save dialog waits.
    c.api.setResultOperationId('op-2');
    pick({ path: '/tmp/out', grant: 'grant:/tmp/out' });
    await exported;
    expect(exportSql.mock.calls[0]?.[0]).toMatchObject({ operationId: 'op-1' });
  });

  it('the menu closes before the cut-value question', async () => {
    const { c, confirmAsk, requestClose } = sql(true);
    // Read inside the question and asserted outside it: an expect that throws inside the mock
    // would land in the controller's promise, which may catch it.
    let closedBeforeQuestion: boolean | undefined;
    confirmAsk.mockImplementationOnce(async () => {
      closedBeforeQuestion = requestClose.mock.calls.length > 0;
      return false;
    });
    await c.api.onExport(CSV_OPTION);
    expect(confirmAsk).toHaveBeenCalledTimes(1);
    expect(closedBeforeQuestion).toBe(true);
  });

  it('exports nothing with no result operation, and toasts a refusal', async () => {
    const none = sql(false, { resultOperationId: null });
    await none.c.api.onExport(CSV_OPTION);
    expect(none.exportSql).not.toHaveBeenCalled();

    const { c, exportSql, toast } = sql();
    exportSql.mockRejectedValueOnce(new Error('The result changed'));
    await c.api.onExport(CSV_OPTION);
    expect(toast.error).toHaveBeenCalledWith('Export failed', { detail: 'The result changed' });
    expect(c.api.isExporting.value).toBe(false);
  });
});

/** TSV in both engines, and the menu that a result menu and Ctrl+K open. */
describe('exportResultDropdownController, TSV and the open request', () => {
  beforeEach(() => vi.clearAllMocks());

  const TSV_OPTION: ExportTarget = { format: 'tsv', label: 'TSV' };

  it('MongoDB loaded rows: the CSV writer with a tab, in a .tsv file', async () => {
    const { c, exportCSV, saveFile, toast } = setup();
    await c.api.onExport(TSV_OPTION);
    expect(saveFile.mock.calls[0]?.[0]).toBe('tsv');
    expect(exportCSV).toHaveBeenCalledWith(
      expect.objectContaining({ csvDelimiter: '\t', csvFlattenArrays: true })
    );
    expect(toast.success).toHaveBeenCalledWith('Exported 1 document to TSV');
  });

  it('MongoDB all matching: the progress window streams a CSV with a tab', async () => {
    const { c, openRegistry } = setup(ALL_INPUTS);
    await c.api.onExportAll(TSV_OPTION);
    expect(openRegistry).toHaveBeenCalledWith(
      'export-query-progress',
      expect.objectContaining({
        format: 'csv',
        options: expect.objectContaining({ csvDelimiter: '\t' })
      })
    );
  });

  it('a SQL result: the loaded rows as tsv, and All rows as a CSV with a tab', async () => {
    const loaded = setup({ tabCode: 'SELECT 1', documentCount: 3 });
    loaded.c.api.setSqlSource({ hasCut: false });
    await loaded.c.api.onExport(TSV_OPTION);
    expect(loaded.exportSql.mock.calls[0]?.[0]).toMatchObject({ format: 'tsv' });

    const all = setup({ tabCode: 'SELECT 1', documentCount: 3 });
    all.c.api.setSqlSource({ hasCut: false, exportAll: { capped: false } });
    all.c.api.onScopeChange('all');
    await all.c.api.onExport(TSV_OPTION);
    expect(all.exportQuery.mock.calls[0]?.[0]).toMatchObject({
      format: 'csv',
      csvDelimiter: '\t'
    });
  });

  it('opens only when its button is shown, the result has rows and no export runs', async () => {
    const { c, exportJSON, saveFile } = setup({ ...ALL_INPUTS, documentCount: 0 });
    expect(c.api.openRefusal.value).toBe(EXPORT_BUTTON_HIDDEN_TEXT);
    expect(c.api.openMenu()).toBe(EXPORT_BUTTON_HIDDEN_TEXT);
    c.api.setShown(true);
    expect(c.api.openMenu()).toBe(NO_RESULTS_TO_EXPORT_TEXT);
    expect(c.api.openRequests.value).toBe(0);
    c.api.setDocumentCount(2);
    expect(c.api.openRefusal.value).toBeNull();
    // Export Loaded Results puts the menu on its Loaded scope.
    c.api.onScopeChange('all');
    expect(c.api.openMenu('loaded')).toBeNull();
    expect(c.api.scope.value).toBe('loaded');
    expect(c.api.openRequests.value).toBe(1);
    // Ctrl+K opens it as it is.
    c.api.onScopeChange('all');
    expect(c.api.openMenu()).toBeNull();
    expect(c.api.scope.value).toBe('all');
    expect(c.api.openRequests.value).toBe(2);
    // While an export runs, the menu stays shut.
    let finish: (value: { path: string; grant: string }) => void = () => {};
    saveFile.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    c.api.onScopeChange('loaded');
    const running = c.api.onExport(JSON_OPTION);
    await Promise.resolve();
    finish({ path: '/tmp/out', grant: 'grant:/tmp/out' });
    await Promise.resolve();
    expect(c.api.isExporting.value).toBe(true);
    expect(c.api.openMenu()).toBe(EXPORT_RUNNING_TEXT);
    await running;
    expect(exportJSON).toHaveBeenCalledTimes(1);
    expect(c.api.openRefusal.value).toBeNull();
  });
});

/** A Redis console's reply: its own route and words. */
describe('exportResultDropdownController, a Redis reply', () => {
  beforeEach(() => vi.clearAllMocks());

  function redis(source: Partial<SqlExportSource> = {}, inputs: SetupInputs = {}) {
    const h = setup({ documentCount: 3, hasMore: false, ...inputs });
    h.c.api.setSqlSource({
      hasCut: false,
      engine: 'redis',
      formats: ['csv', 'tsv', 'json', 'excel'],
      unit: { one: 'entry', many: 'entries' },
      ...source
    });
    return h;
  }

  it('sends the console and its operation to the Redis route, and counts what the sidecar wrote', async () => {
    const { c, exportRedis, exportSql, toast } = redis();
    await c.api.onExport(CSV_OPTION);
    expect(exportRedis).toHaveBeenCalledWith({
      tabId: 'tab-1',
      operationId: 'op-1',
      format: 'csv',
      grant: 'grant:/tmp/out',
      acceptCut: false
    });
    expect(exportSql).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Exported 2 entries to CSV');
    exportRedis.mockResolvedValueOnce({ success: true, documentCount: 1 });
    await c.api.onExport(JSON_OPTION);
    expect(toast.success).toHaveBeenLastCalledWith('Exported 1 entry to JSON');
  });

  it('asks before a cut value, as a SQL result does', async () => {
    const { c, exportRedis, confirmAsk } = redis({ hasCut: true });
    await c.api.onExport(JSON_OPTION);
    expect(confirmAsk).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Export cut values?' })
    );
    expect(exportRedis.mock.calls[0]?.[0]).toMatchObject({ acceptCut: true });
  });

  it("has no All scope, and says what it writes in the reply's words", () => {
    const { c } = redis();
    expect(c.api.canExportAll.value).toBe(false);
    expect(c.api.allTooltip.value).toBe(
      'Redis sends the reply whole and has no next page, so the file holds the reply shown here.'
    );
    expect(c.api.scopeHint.value).toBe(
      'Writes the 3 entries in the result panel. In CSV and TSV, a (nil) is an empty field.'
    );
    // A cut reply holds fewer than the header's count.
    c.api.setSqlSource({
      hasCut: false,
      engine: 'redis',
      formats: ['json'],
      partial: true,
      kept: 2
    });
    expect(c.api.scopeHint.value).toBe(
      'Writes the 2 of 3 items the reply holds; the server cut the rest.'
    );
    c.api.setDocumentCount(1);
    c.api.setSqlSource({ hasCut: false, engine: 'redis', formats: ['json'] });
    expect(c.api.scopeHint.value).toBe('Writes the 1 item in the result panel.');
  });
});
