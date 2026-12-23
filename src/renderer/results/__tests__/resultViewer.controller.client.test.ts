/**
 * `createTestController` + one plain deps object, with no `vi.mock`. The state is signals and
 * commands, driven directly.
 *
 * ## The seams
 *
 * - `applyResultPatch(updater)` is a spy on `tabGetQuery.write`, the controller's own call, and
 *   applies each updater to a plain `cache`.
 * - `addTab` is `deps.trpc.tab.addQuery.mutate`. Each write gets its own mock; the codegen
 *   assertions read that procedure and the setter assertions read theirs. The write formats the
 *   code before calling, so the four codegen cases below `await flush()`.
 * - The delete confirm is the pushed `confirmDelete` command (JSX built bridge-side); the
 *   write-protection confirm is `deps.confirm.ask` (strings only).
 * - The inline-edit state machine is IN this controller: its cases (startEdit type detection,
 *   updateEditType conversions, getCurrentEditInfo, the no-`_id` guard) live here under "Inline
 *   edit machine".
 *
 * All fixtures are module constants (the OOM identity rule: the view-reset effect writes state on
 * a data-identity change, so a rebuilt fixture could ignite a loop).
 */
import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { getShellQuery } from '@renderer/data/queries/workspace';
import { createAppEvents } from '@renderer/platform/events';
import { createPendingWrites } from '@renderer/platform/services/pendingWrites';
import { EXPORT_BUTTON_HIDDEN_TEXT } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.controller';
import { NO_RESULT_TO_EXPORT_TEXT } from '@renderer/results/resultViewer.exportAction';
import { exactTypesTruncatedFor } from '@renderer/results/values/exactTypeIndex';
import { ResultType, ViewType } from '@renderer/results/values/resultTypes';
import type { QueryTab } from '@shared/types';
import { fakeCommands } from '@tests/helpers/client/fakeCommands';
import { highlightEveryRow, mockCallsOf } from '@tests/helpers/client/menuInertness';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The shared `addQueryTab` write formats the generated code before sending it. Prettier is a
 * dynamic import whose first call spans several ticks, so it is
 * stubbed to identity here — what these cases care about is the code the controller
 * *generated*. The formatting pass is covered in `data/writes/__tests__/tabs.client.test.ts`.
 */
vi.mock('@renderer/editor/formatCode', () => ({ formatCode: async (code: string) => code }));

import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import {
  type ConfirmDeleteRequest,
  type ResultTabCacheUpdater,
  type ResultViewerAddQueryTabInput,
  resultViewerController
} from '@renderer/results/resultViewer.controller';
import { headerMenu, viewTabMenu } from '@renderer/results/resultViewer.headerActions';
import { RESULT_NOT_EDITABLE } from '@renderer/results/resultViewer.inlineEdit';
import {
  CONNECTION_UNAVAILABLE,
  NO_COLLECTION,
  NO_DOCUMENT_ID,
  RERUN_TO_EDIT,
  RESULT_CHANGED,
  SELECTION_WITHOUT_ID
} from '@renderer/results/resultViewer.source';
import { writeConfirmationDigest } from '@shared/writeConfirmation';

const DOC_A = { _id: { $oid: 'aaa' }, name: 'Alice' };
const DOC_B = { _id: { $oid: 'bbb' }, name: 'Bob' };
const DOC_C = { _id: { $oid: 'ccc' }, name: 'Carol' };

/** The run's source stamp: the documents of `users` in `conn1`'s `testdb`. */
const SOURCE = {
  connectionId: 'conn1',
  database: 'testdb',
  operationId: 'op-1',
  configRevision: 1,
  documents: true
};

const makeTab = (overrides?: Partial<QueryTab>): QueryTab =>
  ({
    id: 'tab1',
    type: 'query',
    title: 'Test',
    connectionId: 'conn1',
    dbName: 'testdb',
    order: 0,
    active: true,
    code: 'db.collection("users").find()',
    result: {
      value: [DOC_A, DOC_B],
      collectionName: 'users',
      source: SOURCE,
      executionTimeMs: 12,
      connectionTimeMs: 3
    },
    ...overrides
  }) as QueryTab;

const BASE_TAB = makeTab();
const SINGLE_DOC_TAB = makeTab({ result: { value: DOC_A } as never });
const NO_COLLECTION_TAB = makeTab({ result: { value: [{ _id: 'a' }] } as never });
const NO_RESULT_TAB = makeTab({ result: undefined as never });
const STRING_RESULT_TAB = makeTab({ result: { value: 'plain string result' } as never });
const MANY_DOCS = Array.from({ length: 100 }, (_, i) => ({
  _id: { $oid: `id${i}` },
  name: `d${i}`
}));
const MANY_TAB = makeTab({
  result: { value: MANY_DOCS, collectionName: 'users', source: SOURCE } as never
});
/**
 * Chart selected and PERSISTED, which is what picking it in the app does (`handleViewChange`
 * writes `viewType` and the record carries it back) and what the view-reset effect reads to keep
 * the choice across results. Then a failed run, then the fixed one.
 */
const CHART_TAB = makeTab({ viewType: 'chart' } as never);
const CHART_ERROR_TAB = makeTab({
  viewType: 'chart',
  result: { error: 'E11000 duplicate key' }
} as never);
const CHART_RERUN_TAB = makeTab({
  viewType: 'chart',
  result: { value: [DOC_C], collectionName: 'users', source: { ...SOURCE, operationId: 'op-2' } }
} as never);

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Seed `profilesQuery` with the tab's connection (`conn1`). `writeProtection` defaults to
 * absent — the tests that need the confirm pass one in, which is what "a write-protected
 * connection" means now that the flag is read from the tree rather than pushed.
 */
function seedConnections(writeProtection?: unknown, name = 'Test') {
  profilesQuery.setData(
    () => [{ id: 'conn1', name, ...(writeProtection ? { writeProtection } : {}) }] as never
  );
}

function makeDeps(defaultView: string | null = null) {
  const events = createAppEvents();
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const clipboard = { writeText: vi.fn(async () => {}) };
  const tips = { show: vi.fn() };
  const confirm = { ask: vi.fn(async () => true) };
  /**
   * Backed by a SIGNAL, not a bare `vi.fn`. The real service reads a module-level
   * signal the bridge publishes into, which is what makes `isVisible` inside a `computed`
   * track a debloater change; a plain function let the gate computeds cache forever, so
   * "hide the export button" moved nothing. Still a `vi.fn`, so the cases that count calls
   * keep working.
   */
  const hiddenFeatures = signal<ReadonlySet<string>>(new Set<string>());
  const features = { isVisible: vi.fn((id: string) => !hiddenFeatures.value.has(id)) };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  const executeResult = { current: { success: true } as { success: boolean; error?: string } };
  const executeThrows = { current: null as Error | null };

  const mk = () => ({ mutate: vi.fn(async () => ({})) });
  const trpc = {
    tab: {
      setViewType: mk(),
      setPinnedColumns: mk(),
      setTableConfig: mk(),
      setTreeConfig: mk(),
      setPreviewDrawer: mk(),
      setPageSize: mk(),
      saveChartConfig: mk(),
      execute: mk(),
      // The window's Run action reads the record through this.
      get: { query: vi.fn(async () => BASE_TAB) },
      // The four codegen handlers call the shared
      // `data/writes/tabs.ts` write with `ctx.deps.trpc` (was the pushed `addQueryTab`
      // command over the deleted `useAddQueryTab` wrapper).
      addQuery: { mutate: vi.fn(async (_vars: unknown) => ({ id: 'generated-tab' })) },
      executeGenerated: {
        mutate: vi.fn(async () => {
          if (executeThrows.current) throw executeThrows.current;
          return executeResult.current;
        })
      }
    },
    uiState: {
      getDefaultResultView: { query: vi.fn(async () => defaultView) },
      setDefaultResultView: { mutate: vi.fn(async () => {}) }
    },
    // `profilesQuery` and `getDbSchemas` are olas-owned and subscribed here. Both never-resolve:
    // `seedConnections` drives the profiles synchronously through `setData`, so a landing fetch
    // must not clobber it.
    providerProfiles: {
      list: { query: () => new Promise<never>(() => {}) },
      get: { query: () => new Promise<never>(() => {}) }
    },
    connectionTree: {
      getDbSchemas: { query: vi.fn((_v: unknown) => new Promise<never>(() => {})) }
    },
    // The map's hints, which rank the reference links.
    databaseMap: { getHints: { query: vi.fn((_v: unknown) => new Promise<never>(() => {})) } }
  };

  const deps = {
    trpc,
    queryClient: {} as never,
    events,
    toast,
    clipboard,
    tips,
    confirm,
    features,
    log,
    now: () => Date.now(),
    /**
     * The hub OWNS the four view children now, so building one runs its
     * controller against this same deps object. `treeViewController` reads `deps.kv` for
     * sticky headers at construction and `deps.searchWorker` through `searchIndex`;
     * `explainViewController` reads `deps.modals`. Without them the construction throws,
     * the collection routes it to `onError` and SKIPS the item — a member silently missing
     * rather than a failing assertion, which is exactly how it presented.
     */
    kv: { get: () => null, set: () => {} },
    searchWorker: { build: () => () => {} },
    pendingWrites: createPendingWrites(),
    modals: { openRegistry: vi.fn(), close: vi.fn(), closeAll: vi.fn() },
    // The Run action reads the editor's selection: none here.
    editorBuffer: { getCode: () => undefined, querySelection: () => undefined },
    // Load more and the Run prompt go through the window's Run action.
    commands: fakeCommands(() => deps)
  } as unknown as Record<string, unknown>;

  return {
    deps,
    trpc,
    toast,
    clipboard,
    tips,
    confirm,
    features,
    /** Hide a feature the way the debloater does — reactively. */
    hideFeature: (id: string) => hiddenFeatures.set(new Set([...hiddenFeatures.peek(), id])),
    log,
    executeResult,
    executeThrows
  };
}

function setup(
  opts: {
    tab?: QueryTab;
    resultFullscreen?: 'window' | 'tab' | null;
    defaultView?: string | null;
  } = {}
) {
  const h = makeDeps(opts.defaultView ?? null);
  // The record / fullscreen reach the controller as HANDED-DOWN SIGNALS
  // (a `ctx.child` reads props once, so the record must be reactive, never a frozen
  // value). `tabSignal` is the projection the view reads; `recordSignal` is the nullable
  // seed source; `onFullscreenChange` is the parent handler (was `setOnResultFullscreenChange`).
  const tabSignal = signal<QueryTab>(opts.tab ?? BASE_TAB);
  const recordSignal = signal<QueryTab | null>(opts.tab ?? BASE_TAB);
  const fullscreenSignal = signal<'window' | 'tab' | null>(opts.resultFullscreen ?? null);
  const onFullscreenChange = vi.fn((_mode: 'window' | 'tab' | null) => {});

  const c = createTestController(resultViewerController, {
    deps: h.deps as never,
    props: {
      tab: tabSignal,
      record: recordSignal,
      resultFullscreen: fullscreenSignal,
      onResultFullscreenChange: onFullscreenChange
    } as never
  });

  // A `setTab` shim keeps the pre-2c-1b test call sites (`c.setTab(newTab)`) driving a result
  // change: it moves BOTH the projection and the record signal, exactly as the query member's
  // `resultTabData` + `record` move together on a real `tabGetQuery` change.
  const cc = c as typeof c & {
    api: typeof c.api & {
      setTab: (t: QueryTab) => void;
      setResultFullscreen: (m: 'window' | 'tab' | null) => void;
    };
  };
  cc.api.setTab = (t: QueryTab) => {
    tabSignal.set(t);
    recordSignal.set(t);
  };
  cc.api.setResultFullscreen = (m: 'window' | 'tab' | null) => fullscreenSignal.set(m);

  // Cache + the optimistic patch sink. The controller calls `tabGetQuery.write` itself, so the
  // seam is a spy on the handle, and each assertion below covers the real call path.
  const cache = { current: undefined as unknown };
  const applyResultPatch = vi.fn((_updater: ResultTabCacheUpdater) => {});
  vi.spyOn(tabGetQuery, 'write').mockImplementation(((...args: unknown[]) => {
    const updater = args[1] as (old: unknown) => unknown;
    applyResultPatch(updater as ResultTabCacheUpdater);
    cache.current = updater(cache.current);
  }) as never);

  const confirmDelete = vi.fn(async (_req: ConfirmDeleteRequest) => true);
  cc.api.setConfirmDelete(confirmDelete);

  // The connection-derived inputs (`writeProtection` for the destructive-edit confirm,
  // `connectionName` for its message + the ExplainView header) are computeds over this
  // controller's own `profilesQuery` subscription — seeded here
  // through the shared cache, after construction (a module-scope `setData` fans out to bound
  // clients only).
  seedConnections();

  return {
    c: cc,
    ...h,
    cache,
    applyResultPatch,
    /** The procedure the shared write calls — was the pushed `addQueryTab` command's spy. */
    addTab: h.trpc.tab.addQuery.mutate,
    confirmDelete,
    onFullscreenChange,
    tabSignal,
    recordSignal,
    fullscreenSignal
  };
}

const addTabCall = (addTab: ReturnType<typeof vi.fn>, title: string) =>
  addTab.mock.calls.find((call) => (call[0] as ResultViewerAddQueryTabInput)?.title === title);

afterEach(() => {
  vi.useRealTimers();
  // The `tabGetQuery.write` spy is installed per `setup()` and closes over that call's
  // `cache`, so it must not outlive the case that made it.
  vi.restoreAllMocks();
});

describe('resultViewerController', () => {
  it('detects result type from data', () => {
    const { c } = setup();
    expect(c.api.resultType.value).toBe(ResultType.DOCUMENTS_LIST);
  });

  it('detects EXPLAIN_RESULT for explain data', () => {
    const { c } = setup({
      tab: makeTab({
        result: {
          value: { queryPlanner: { winningPlan: { stage: 'COLLSCAN' } }, executionStats: {} }
        } as never
      })
    });
    expect(c.api.resultType.value).toBe(ResultType.EXPLAIN_RESULT);
  });

  it("counts an explain with no stats by the plan's own returned count", () => {
    const { c } = setup({
      tab: makeTab({
        result: {
          value: {
            queryPlanner: { winningPlan: { stage: 'COLLSCAN' } },
            executionStats: { nReturned: 0 }
          }
        } as never
      })
    });
    expect(c.api.documentCount.value).toBe(0);
  });

  it('sets default view based on result type', () => {
    const { c } = setup();
    expect(c.api.currentView.value).toBe(ViewType.TABLE);
  });

  it('computes document count', () => {
    const { c } = setup();
    expect(c.api.documentCount.value).toBe(2);
  });

  it('computes pagination', () => {
    const { c } = setup();
    expect(c.api.currentPage.value).toBe(1);
    expect(c.api.totalPages.value).toBe(1);
  });

  it('documentCount is 1 for non-array result', () => {
    const { c } = setup({ tab: SINGLE_DOC_TAB });
    expect(c.api.documentCount.value).toBe(1);
    expect(c.api.totalPages.value).toBe(1);
  });

  it('handles no result state', () => {
    const { c } = setup({ tab: NO_RESULT_TAB });
    expect(c.api.documentCount.value).toBe(0);
  });

  it('detects editable state', () => {
    const { c } = setup();
    expect(c.api.isEditable.value).toBe(true);
  });

  it('is not editable without collection name', () => {
    const { c } = setup({ tab: NO_COLLECTION_TAB });
    expect(c.api.isEditable.value).toBe(false);
  });

  it('changes view and calls persist mutation', () => {
    const { c, trpc } = setup();
    c.api.onViewChange(ViewType.TREE);
    expect(c.api.currentView.value).toBe(ViewType.TREE);
    expect(trpc.tab.setViewType.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'tab1', viewType: 'tree' }),
      expect.anything()
    );
  });

  it('changes page', () => {
    const { c } = setup({ tab: MANY_TAB });
    expect(c.api.totalPages.value).toBe(2);
    c.api.onPageChange(2);
    expect(c.api.currentPage.value).toBe(2);
  });

  it('changes page size and resets to page 1', () => {
    const { c, trpc } = setup();
    c.api.onPageSizeChange(10);
    expect(c.api.pageSize.value).toBe(10);
    expect(c.api.currentPage.value).toBe(1);
    expect(trpc.tab.setPageSize.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'tab1', pageSize: 10 }),
      expect.anything()
    );
  });

  it('exposes window fullscreen state', () => {
    const { c } = setup({ resultFullscreen: 'window' });
    expect(c.api.isWindowFullscreen.value).toBe(true);
    expect(c.api.isFullscreen.value).toBe(true);
  });

  it('isFullscreen is true when resultFullscreen is tab', () => {
    const { c } = setup({ resultFullscreen: 'tab' });
    expect(c.api.isFullscreen.value).toBe(true);
    expect(c.api.isWindowFullscreen.value).toBe(false);
  });

  it('onLoadMore sets isLoadingMore and runs the tab through the Run action', async () => {
    const { c, trpc } = setup();
    c.api.onLoadMore(500);
    expect(c.api.isLoadingMore.value).toBe(true);
    await flush();
    expect(trpc.tab.execute.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'tab1', resultLimit: 500 })
    );
  });

  it('onLoadMore with limit 0 uses a very large limit', async () => {
    const { c, trpc } = setup();
    c.api.onLoadMore(0);
    expect(c.api.isLoadingMore.value).toBe(true);
    await flush();
    expect(trpc.tab.execute.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ resultLimit: 10_000_000 })
    );
  });

  it('the Run prompt of a stopped auto-run is an ordinary Run: no auto-run origin', async () => {
    const { c, trpc } = setup();
    c.api.onRunQuery();
    await flush();
    expect(trpc.tab.execute.mutate).toHaveBeenCalledTimes(1);
    const vars = (trpc.tab.execute.mutate as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(vars).toMatchObject({ id: 'tab1' });
    expect(vars).not.toHaveProperty('origin');
    expect(vars).not.toHaveProperty('resultLimit');
  });

  it('onLoadMore clears isLoadingMore on settle', async () => {
    const { c } = setup();
    c.api.onLoadMore(500);
    expect(c.api.isLoadingMore.value).toBe(true);
    await flush();
    expect(c.api.isLoadingMore.value).toBe(false);
  });

  it('onPinnedColumnsChange calls mutation with columns', () => {
    const { c, trpc } = setup();
    c.api.onPinnedColumnsChange(['_id', 'name']);
    expect(trpc.tab.setPinnedColumns.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'tab1', pinnedColumns: ['_id', 'name'] }),
      expect.anything()
    );
  });

  it('onTableConfigChange calls mutation with config', () => {
    const { c, trpc } = setup();
    const config = { columnOrder: ['_id', 'name'], columnWidths: { _id: 100 } };
    c.api.onTableConfigChange(config as never);
    expect(trpc.tab.setTableConfig.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'tab1', tableConfig: config }),
      expect.anything()
    );
  });

  it('onTreeConfigChange calls mutation with config', () => {
    const { c, trpc } = setup();
    const config = { keyColumnWidth: 200 };
    c.api.onTreeConfigChange(config as never);
    expect(trpc.tab.setTreeConfig.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'tab1', treeConfig: config }),
      expect.anything()
    );
  });

  it('exposes initialTreeConfig from the tab', () => {
    const cfg = { keyColumnWidth: 321 };
    const { c } = setup({ tab: makeTab({ treeConfig: cfg as never }) });
    expect(c.api.initialTreeConfig.value).toEqual(cfg);
  });

  it('handles chart config save and shows the chart tip', () => {
    const { c, trpc, tips } = setup();
    c.api.onChartConfigSave({
      chartType: 'bar',
      xAxisField: 'name',
      yAxisField: 'age',
      aggregation: 'count'
    } as never);
    expect(trpc.tab.saveChartConfig.mutate).toHaveBeenCalled();
    expect(tips.show).toHaveBeenCalledWith('chart-created');
  });

  it('switches to chart view when chartConfig is added without a result change', () => {
    const { c } = setup();
    expect(c.api.currentView.value).toBe(ViewType.TABLE);
    c.api.setTab(
      makeTab({
        result: {
          value: [DOC_A, DOC_B],
          collectionName: 'users',
          chartConfig: {
            chartType: 'bar',
            xAxisField: 'name',
            yAxisField: 'age',
            aggregation: 'count'
          }
        } as never
      })
    );
    expect(c.api.currentView.value).toBe(ViewType.CHART);
  });

  it('onCopyKey copies key and shows toast', async () => {
    const { c, clipboard, toast } = setup();
    await c.api.onCopyKey('name');
    expect(clipboard.writeText).toHaveBeenCalledWith('name');
    expect(toast.success).toHaveBeenCalledWith('Key copied to clipboard');
  });

  it('onCopyValue copies value and shows toast', async () => {
    const { c, clipboard, toast } = setup();
    await c.api.onCopyValue('Alice');
    expect(clipboard.writeText).toHaveBeenCalledWith('Alice');
    expect(toast.success).toHaveBeenCalledWith('Value copied to clipboard');
  });

  it('onCopyKey shows error toast when clipboard fails', async () => {
    const { c, clipboard, toast } = setup();
    clipboard.writeText.mockRejectedValueOnce(new Error('nope'));
    await c.api.onCopyKey('name');
    expect(toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');
  });

  // Codegen context-menu handlers (via the pushed addQueryTab command).
  it('onEditDocument generates update code and adds a tab', async () => {
    const { c, addTab } = setup();
    c.api.onEditDocument(0, DOC_A);
    // The write formats the code first, so the procedure lands a microtask later.
    await flush();
    expect(addTabCall(addTab, 'Edit Document')).toBeDefined();
  });

  it('onEditDocument without collectionName shows a warning', async () => {
    const { c, addTab, toast } = setup({ tab: NO_COLLECTION_TAB });
    c.api.onEditDocument(0, { _id: 'a' });
    expect(toast.warning).toHaveBeenCalledWith('Cannot edit', { detail: NO_COLLECTION });
    // The write formats the code first, so the procedure lands a microtask later.
    await flush();
    expect(addTabCall(addTab, 'Edit Document')).toBeUndefined();
  });

  it('onEditField generates field edit code and adds a tab', async () => {
    const { c, addTab } = setup();
    c.api.onEditField(DOC_A, 'name', 'Alice');
    // The write formats the code first, so the procedure lands a microtask later.
    await flush();
    expect(addTabCall(addTab, 'Edit name')).toBeDefined();
  });

  it('onEditField without collectionName shows a warning', () => {
    const { c, toast } = setup({ tab: NO_COLLECTION_TAB });
    c.api.onEditField({ _id: 'a' }, 'name', 'Alice');
    expect(toast.warning).toHaveBeenCalledWith('Cannot edit', { detail: NO_COLLECTION });
  });

  it('onInsertDocument generates insert code and adds a tab', async () => {
    const { c, addTab } = setup();
    c.api.onInsertDocument(0, DOC_A);
    // The write formats the code first, so the procedure lands a microtask later.
    await flush();
    expect(addTabCall(addTab, 'Insert Document')).toBeDefined();
  });

  it('onInsertDocument without collectionName shows a warning', () => {
    const { c, toast } = setup({ tab: NO_COLLECTION_TAB });
    c.api.onInsertDocument(0, { _id: 'a' });
    expect(toast.warning).toHaveBeenCalledWith('Cannot insert', { detail: NO_COLLECTION });
  });

  it('onFilterByValue generates filter code and adds a tab', async () => {
    const { c, addTab } = setup();
    c.api.onFilterByValue('name', 'Alice');
    // The write formats the code first, so the procedure lands a microtask later.
    await flush();
    expect(addTabCall(addTab, 'Filter by name')).toBeDefined();
  });

  it('onFilterByValue without collectionName does nothing', async () => {
    const { c, addTab } = setup({ tab: NO_COLLECTION_TAB });
    c.api.onFilterByValue('name', 'Alice');
    // The write formats the code first, so the procedure lands a microtask later.
    await flush();
    expect(addTab).not.toHaveBeenCalled();
  });

  it('onUnsetField generates unset code and adds a tab', async () => {
    const { c, addTab } = setup();
    c.api.onUnsetField(DOC_A, 'name');
    // The write formats the code first, so the procedure lands a microtask later.
    await flush();
    expect(addTabCall(addTab, 'Unset name')).toBeDefined();
  });

  it('onUnsetField without collectionName does nothing', async () => {
    const { c, addTab } = setup({ tab: NO_COLLECTION_TAB });
    c.api.onUnsetField({ _id: 'a' }, 'name');
    // The write formats the code first, so the procedure lands a microtask later.
    await flush();
    expect(addTab).not.toHaveBeenCalled();
  });

  it('onUnsetFieldAll generates unsetAll code and adds a tab', async () => {
    const { c, addTab } = setup();
    c.api.onUnsetFieldAll('name');
    // The write formats the code first, so the procedure lands a microtask later.
    await flush();
    expect(addTabCall(addTab, 'Unset name (all docs)')).toBeDefined();
  });

  it('onUnsetFieldAll without collectionName does nothing', async () => {
    const { c, addTab } = setup({ tab: NO_COLLECTION_TAB });
    c.api.onUnsetFieldAll('name');
    // The write formats the code first, so the procedure lands a microtask later.
    await flush();
    expect(addTab).not.toHaveBeenCalled();
  });

  it('onCloneDocument generates clone code and adds a tab', async () => {
    const { c, addTab } = setup();
    c.api.onCloneDocument(0, DOC_A);
    // The write formats the code first, so the procedure lands a microtask later.
    await flush();
    expect(addTabCall(addTab, 'Clone Document')).toBeDefined();
  });

  it('onCloneDocument without collectionName does nothing', async () => {
    const { c, addTab } = setup({ tab: NO_COLLECTION_TAB });
    c.api.onCloneDocument(0, { _id: 'a' });
    // The write formats the code first, so the procedure lands a microtask later.
    await flush();
    expect(addTab).not.toHaveBeenCalled();
  });

  // Delete flow (confirmDelete pushed command + applyResultPatch).
  it('onDeleteDocument confirms and executes deleteOne', async () => {
    const { c, confirmDelete, trpc, toast } = setup();
    const outcome = await c.api.onDeleteDocument(0, DOC_A);
    expect(confirmDelete).toHaveBeenCalledTimes(1);
    const req = confirmDelete.mock.calls[0]![0] as ConfirmDeleteRequest;
    expect(req.title).toBe('Delete document?');
    expect(req.confirmLabel).toBe('Delete');
    expect(req.tertiaryLabel).toBe('Edit as query');
    expect(trpc.tab.executeGenerated.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ code: expect.stringContaining('.deleteOne(') }),
      expect.anything()
    );
    // The digest of exactly the delete the user confirmed.
    const sent = (trpc.tab.executeGenerated.mutate.mock.calls as unknown[][])[0]![0] as {
      connectionId: string;
      dbName: string;
      code: string;
      confirmedWrite?: { digest: string };
    };
    expect(sent.confirmedWrite?.digest).toBe(
      await writeConfirmationDigest({
        connectionId: sent.connectionId,
        configRevision: 1,
        database: sent.dbName,
        code: sent.code
      })
    );
    expect(toast.success).toHaveBeenCalledWith('Deleted document');
    expect(outcome).toEqual({ deleted: true });
  });

  it("a delete moves the kept documents' exact types with them", async () => {
    const { c, applyResultPatch } = setup();
    await c.api.onDeleteDocument(0, DOC_A);
    const patch = applyResultPatch.mock.calls[0]![0] as ResultTabCacheUpdater;
    const before = {
      ...BASE_TAB,
      result: {
        value: [DOC_A, DOC_B],
        exactTypes: [
          { path: [0, 'name'], type: 'undefined' },
          { path: [1, 'n'], type: 'long', value: '5' }
        ]
      }
    } as unknown as QueryTab;
    const after = patch(before as never) as unknown as QueryTab;
    expect(after.result?.value).toEqual([DOC_B]);
    expect(after.result?.exactTypes).toEqual([{ path: [0, 'n'], type: 'long', value: '5' }]);
  });

  it('indexes whether the result dropped its marks, for the chart rule', () => {
    const docs = [{ _id: 't', n: 2 ** 60 }];
    const { c } = setup({
      tab: { ...BASE_TAB, result: { value: docs, exactTypesTruncated: true } } as QueryTab
    });
    expect(c.api.documentCount.value).toBe(1);
    expect(exactTypesTruncatedFor(docs[0])).toBe(true);
  });

  it('a failed delete puts the exact types back with the documents', async () => {
    const { c, cache, trpc } = setup();
    (trpc.tab.executeGenerated.mutate as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      success: false,
      error: 'refused'
    });
    const marks = [{ path: [0, 'name'], type: 'undefined' }];
    // The cache the patches run on holds the marked result.
    cache.current = {
      ...BASE_TAB,
      result: { value: [DOC_A, DOC_B], exactTypes: marks, source: SOURCE }
    };
    await c.api.onDeleteDocument(0, DOC_A);
    const restored = cache.current as unknown as QueryTab;
    expect(restored.result?.value).toEqual([DOC_A, DOC_B]);
    expect(restored.result?.exactTypes).toEqual(marks);
  });

  it('onDeleteDocuments confirms bulk and executes deleteMany', async () => {
    const { c, confirmDelete, trpc, toast } = setup();
    await c.api.onDeleteDocuments([DOC_A, DOC_B]);
    const req = confirmDelete.mock.calls[0]![0] as ConfirmDeleteRequest;
    expect(req.title).toBe('Delete 2 documents?');
    expect(req.confirmLabel).toBe('Delete 2');
    expect(trpc.tab.executeGenerated.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ code: expect.stringContaining('.deleteMany(') }),
      expect.anything()
    );
    expect(toast.success).toHaveBeenCalledWith('Deleted 2 documents');
  });

  it('onDeleteDocument does nothing when confirmation is cancelled', async () => {
    const { c, confirmDelete, trpc, toast } = setup();
    confirmDelete.mockResolvedValueOnce(false);
    const outcome = await c.api.onDeleteDocument(0, DOC_A);
    expect(outcome).toEqual({ deleted: false });
    expect(trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('onDeleteDocument tertiary "Edit as query" opens the delete code in a tab', async () => {
    const { c, confirmDelete, addTab, trpc } = setup();
    confirmDelete.mockImplementationOnce(async (req) => {
      req.onTertiary();
      return false;
    });
    await c.api.onDeleteDocument(0, DOC_A);
    expect(trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
    const call = addTabCall(addTab, 'Delete Document');
    expect(call).toBeDefined();
    expect((call![0] as ResultViewerAddQueryTabInput).code).toContain('.deleteOne(');
  });

  it('onDeleteDocument shows error toast when execution fails', async () => {
    const { c, executeResult, toast } = setup();
    executeResult.current = { success: false, error: 'boom' };
    await c.api.onDeleteDocument(0, DOC_A);
    expect(toast.error).toHaveBeenCalledWith('Failed to delete', { detail: 'boom' });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('onDeleteDocuments resolves deleted:false when execution fails', async () => {
    const { c, executeResult } = setup();
    executeResult.current = { success: false, error: 'boom' };
    const outcome = await c.api.onDeleteDocuments([DOC_A]);
    expect(outcome).toEqual({ deleted: false });
  });

  it('onDeleteDocuments is a no-op for an empty array', async () => {
    const { c, confirmDelete, trpc } = setup();
    await c.api.onDeleteDocuments([]);
    expect(confirmDelete).not.toHaveBeenCalled();
    expect(trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
  });

  it('onDeleteDocument without collectionName shows a warning', async () => {
    const { c, confirmDelete, toast } = setup({ tab: NO_COLLECTION_TAB });
    await c.api.onDeleteDocument(0, { _id: 'a' });
    expect(toast.warning).toHaveBeenCalledWith('Cannot delete', { detail: NO_COLLECTION });
    expect(confirmDelete).not.toHaveBeenCalled();
  });

  it('optimistically removes matching docs from the pushed cache', async () => {
    const { c, cache } = setup();
    cache.current = {
      id: 'tab1',
      type: 'query',
      result: { value: [DOC_A, DOC_B, DOC_C], collectionName: 'users' }
    };
    await c.api.onDeleteDocuments([DOC_A, DOC_B]);
    const next = cache.current as { result: { value: unknown[] } };
    expect(next.result.value).toHaveLength(1);
    expect(next.result.value[0]).toBe(DOC_C);
  });

  it('restores the cache when delete execution fails (patch → mutate → rollback ordering)', async () => {
    const { c, cache, executeResult, toast, applyResultPatch } = setup();
    const original = [DOC_A, DOC_B];
    cache.current = {
      id: 'tab1',
      type: 'query',
      result: { value: original, collectionName: 'users', source: SOURCE }
    };
    executeResult.current = { success: false, error: 'boom' };
    await c.api.onDeleteDocuments([DOC_A]);
    // Two patches applied: the optimistic remove, then the rollback.
    expect(applyResultPatch).toHaveBeenCalledTimes(2);
    expect((cache.current as { result: { value: unknown[] } }).result.value).toEqual(original);
    expect(toast.error).toHaveBeenCalledWith('Failed to delete', { detail: 'boom' });
  });

  // Inline edit machine (migrated from documentEdit.client.test.ts).
  describe('Inline edit machine', () => {
    it('onValueEdit starts editing (string)', () => {
      const { c } = setup();
      c.api.onValueEdit('doc[0].name', 'Alice');
      expect(c.api.editingState.value).not.toBeNull();
      expect(c.api.editingState.value!.path).toBe('doc[0].name');
      expect(c.api.editingState.value!.currentType).toBe('string');
    });

    it('onValueEdit detects int32 / objectId / date / long / decimal128 / null / boolean', () => {
      const { c } = setup();
      c.api.onValueEdit('doc[0].age', 30);
      expect(c.api.editingState.value!.currentType).toBe('int32');
      c.api.onCancelEdit();
      c.api.onValueEdit('doc[0]._id', { $oid: 'aaa' });
      expect(c.api.editingState.value!.currentType).toBe('objectId');
      c.api.onCancelEdit();
      c.api.onValueEdit('doc[0].created', { $date: '2024-01-01T00:00:00Z' });
      expect(c.api.editingState.value!.currentType).toBe('date');
      c.api.onCancelEdit();
      c.api.onValueEdit('doc[0].count', { $numberLong: '12345' });
      expect(c.api.editingState.value!.currentType).toBe('long');
      c.api.onCancelEdit();
      c.api.onValueEdit('doc[0].amount', { $numberDecimal: '3.14' });
      expect(c.api.editingState.value!.currentType).toBe('decimal128');
      c.api.onCancelEdit();
      c.api.onValueEdit('doc[0].name', null);
      expect(c.api.editingState.value!.currentType).toBe('null');
      c.api.onCancelEdit();
      c.api.onValueEdit('doc[0].active', true);
      expect(c.api.editingState.value!.currentType).toBe('boolean');
    });

    it('onEditValueChange updates the value', () => {
      const { c } = setup();
      c.api.onValueEdit('doc[0].name', 'Alice');
      c.api.onEditValueChange('Bob');
      expect(c.api.editingState.value!.value).toBe('Bob');
    });

    it('onEditTypeChange to null / boolean / date / objectId / numeric converts the value', () => {
      const { c } = setup();
      c.api.onValueEdit('doc[0].name', 'true');
      c.api.onEditTypeChange('boolean');
      expect(c.api.editingState.value!.value).toBe(true);
      c.api.onEditTypeChange('null');
      expect(c.api.editingState.value!.value).toBeNull();
      c.api.onCancelEdit();
      c.api.onValueEdit('doc[0].name', '2024-01-01');
      c.api.onEditTypeChange('date');
      expect(String(c.api.editingState.value!.value)).toContain('2024-01-01');
      c.api.onCancelEdit();
      c.api.onValueEdit('doc[0].name', '507f1f77bcf86cd799439011');
      c.api.onEditTypeChange('objectId');
      expect(c.api.editingState.value!.value).toBe('507f1f77bcf86cd799439011');
      c.api.onCancelEdit();
      c.api.onValueEdit('doc[0].age', 30);
      c.api.onEditTypeChange('double');
      expect(c.api.editingState.value!.value).toBe('30');
    });

    it('onValueEdit refuses a document without _id, and says why', () => {
      // Index 5 has no document, so there is no `_id` to address.
      const { c, toast } = setup();
      c.api.onValueEdit('doc[5].name', 'x');
      expect(c.api.editingState.value).toBeNull();
      expect(toast.info).toHaveBeenCalledWith('Editing unavailable', { detail: NO_DOCUMENT_ID });
    });

    it('onValueEdit shows an info toast when there is no collection name', () => {
      const { c, toast } = setup({ tab: NO_COLLECTION_TAB });
      c.api.onValueEdit('doc[0].name', 'Alice');
      expect(toast.info).toHaveBeenCalledWith('Editing unavailable', { detail: NO_COLLECTION });
      expect(c.api.editingState.value).toBeNull();
    });

    it('onValueEdit refuses a result type that cannot be edited, and says why', () => {
      const { c, toast } = setup({ tab: STRING_RESULT_TAB });
      c.api.onValueEdit('doc[0].name', 'Alice');
      expect(c.api.editingState.value).toBeNull();
      expect(toast.info).toHaveBeenCalledWith('Editing unavailable', {
        detail: RESULT_NOT_EDITABLE
      });
    });
  });

  it('onSaveAndClose cancels when there is no editing state', async () => {
    const { c } = setup();
    await c.api.onSaveAndClose();
    expect(c.api.editingState.value).toBeNull();
  });

  it('a new result closes an open editor and says so', async () => {
    const { c, toast, trpc } = setup();
    c.api.onValueEdit('doc[0].name', 'Alice'); // opens (BASE_TAB has collection + _id)
    c.api.onEditValueChange('New');
    expect(c.api.editingState.value).not.toBeNull();
    c.api.setTab(makeTab({ result: { value: [DOC_A] } as never })); // another run's result
    expect(c.api.editingState.value).toBeNull();
    expect(toast.info).toHaveBeenCalledWith('The edit was not saved', { detail: RESULT_CHANGED });
    await c.api.onSaveAndClose();
    expect(trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
  });

  it('onSaveAndClose executes the mutation and toasts success', async () => {
    const { c, trpc, toast } = setup();
    c.api.onValueEdit('doc[0].name', 'Alice');
    c.api.onEditValueChange('New');
    await c.api.onSaveAndClose();
    expect(trpc.tab.executeGenerated.mutate).toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Saved');
    expect(c.api.editingState.value).toBeNull();
  });

  it('onSaveAndClose refuses a conversion error and keeps the editor open', async () => {
    // `validateValue` has nothing to say about an empty date, so the editor carries no error and
    // the save runs, and `convertToType` is where '' becomes `{value: null, error: 'Date is
    // required'}`. That refusal lands on `editingState.error`, where the input already shows the
    // live validation errors, and nothing is generated, patched or sent. A null written under a
    // "Saved" toast would be the failure.
    const { c, trpc, toast, applyResultPatch } = setup();
    c.api.onValueEdit('doc[0].name', 'Alice');
    c.api.onEditTypeChange('date');
    c.api.onEditValueChange('');
    expect(c.api.editingState.value!.error).toBeUndefined();
    await c.api.onSaveAndClose();
    expect(c.api.editingState.value).toMatchObject({ value: '', error: 'Date is required' });
    expect(trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
    expect(applyResultPatch).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  // A refused write keeps the anchored editor open with the reason under the field. The reason is
  // on `writeError`: `error` is a value refusal, which turns Save off, and a refused write may be
  // saved again.
  it('onSaveAndClose reverts optimistically and keeps the editor open with the reason on rejection', async () => {
    const { c, executeThrows, toast, applyResultPatch } = setup();
    executeThrows.current = new Error('Network error');
    c.api.onValueEdit('doc[0].name', 'Alice');
    c.api.onEditValueChange('New');
    await c.api.onSaveAndClose();
    expect(c.api.editingState.value).toMatchObject({ value: 'New', writeError: 'Network error' });
    expect(c.api.editingState.value?.error).toBeUndefined();
    expect(toast.error).not.toHaveBeenCalled();
    // optimistic patch + revert patch
    expect(applyResultPatch).toHaveBeenCalledTimes(2);
  });

  it('onSaveAndClose shows the reason in place when the mutation returns success:false', async () => {
    const { c, executeResult, toast } = setup();
    executeResult.current = { success: false, error: 'Validation failed' };
    c.api.onValueEdit('doc[0].name', 'Alice');
    c.api.onEditValueChange('New');
    await c.api.onSaveAndClose();
    expect(c.api.editingState.value?.writeError).toBe('Validation failed');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('onSaveAndClose confirms on a write-protected connection before saving', async () => {
    const { c, confirm } = setup();
    seedConnections({ enabled: true });
    c.api.onValueEdit('doc[0].name', 'Alice');
    c.api.onEditValueChange('New');
    await c.api.onSaveAndClose();
    expect(confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Write-Protected Connection', variant: 'danger' })
    );
  });

  it('onSaveAndClose aborts when the write-protection confirm is declined', async () => {
    const { c, confirm, trpc } = setup();
    seedConnections({ enabled: true });
    confirm.ask.mockResolvedValueOnce(false);
    c.api.onValueEdit('doc[0].name', 'Alice');
    c.api.onEditValueChange('New');
    await c.api.onSaveAndClose();
    expect(trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
    expect(c.api.editingState.value).toBeNull();
  });

  it('exposes defaultResultView from the olas query and writes + toasts on change', async () => {
    const { c, trpc, toast } = setup({ defaultView: 'table' });
    await flush();
    expect(c.api.defaultResultView.value).toBe('table');
    c.api.onSetDefaultResultView('tree');
    expect(trpc.uiState.setDefaultResultView.mutate).toHaveBeenCalledWith(
      { view: 'tree' },
      expect.anything()
    );
    expect(toast.success).toHaveBeenCalledWith('Default view set to Tree');
  });

  it('can clear the default view preference', () => {
    const { c, trpc, toast } = setup();
    c.api.onSetDefaultResultView(null);
    expect(trpc.uiState.setDefaultResultView.mutate).toHaveBeenCalledWith(
      { view: null },
      expect.anything()
    );
    expect(toast.success).toHaveBeenCalledWith('Default view reset to auto-detect');
  });

  it('applies the default-view preference to a result that arrives after it loaded', async () => {
    // In production the preference applies to results that arrive once the query is warm.
    // Load it, THEN push a new result.
    const { c } = setup({ defaultView: 'tree' });
    await flush();
    c.api.setTab(makeTab({ result: { value: [DOC_C], collectionName: 'users' } as never }));
    expect(c.api.currentView.value).toBe(ViewType.TREE);
  });

  it('persisted tab viewType takes priority over the default preference', async () => {
    const { c } = setup({ defaultView: 'tree', tab: makeTab({ viewType: 'table' as never }) });
    await flush();
    c.api.setTab(
      makeTab({
        viewType: 'table' as never,
        result: { value: [DOC_C], collectionName: 'users' } as never
      })
    );
    expect(c.api.currentView.value).toBe(ViewType.TABLE);
  });

  it('THE TRAP: changing the default view after a result is displayed does NOT move the current view', async () => {
    const { c, trpc } = setup({ defaultView: null });
    await flush();
    expect(c.api.currentView.value).toBe(ViewType.TABLE); // fallback
    // Simulate the write + refetch resolving to 'tree'.
    (trpc.uiState.getDefaultResultView.query as ReturnType<typeof vi.fn>).mockResolvedValue('tree');
    c.api.onSetDefaultResultView('tree');
    await flush();
    expect(c.api.defaultResultView.value).toBe('tree'); // the signal moved…
    expect(c.api.currentView.value).toBe(ViewType.TABLE); // …but the current view did NOT (peek).
  });

  it('THE TRAP (mechanism): a default-view move inside the suppress window must not consume the one-shot', async () => {
    // The discriminating peek-vs-track test (built with the reviewer). Under the shipped
    // `.peek()` the view-reset effect does NOT re-run when the default-view signal moves, so
    // the `suppressViewReset` one-shot set by an optimistic edit survives until the real patch
    // lands. Under a tracked `.value` read the effect re-runs on the default move (resultChanged
    // is false, so it CONSUMES the flag), and the subsequent real patch then resets the view/page.
    // RED-VERIFIED by flipping the controller's `defaultViewSub.data.peek()` to `.value`.
    const { c, trpc } = setup({ defaultView: null });
    await flush(); // initial query resolved (null)

    // 1. Prime a genuine result push whose reset falls through to the DEFAULT-VIEW read (no
    //    persisted viewType, no chartConfig) — this is the run that SUBSCRIBES the effect to the
    //    default-view signal under a tracked `.value`. Under `.peek()` it never subscribes.
    c.api.setTab(
      makeTab({ result: { value: [DOC_C], collectionName: 'users', source: SOURCE } as never })
    );
    // Now a distinguishable displayed state (view/page writes do NOT re-run the view-reset effect,
    // so the default-view subscription established above stays intact).
    c.api.onPageChange(2);
    c.api.onViewChange(ViewType.TREE);
    expect(c.api.currentView.value).toBe(ViewType.TREE);
    expect(c.api.currentPage.value).toBe(2);

    // 2. An optimistic edit sets suppressViewReset=true; the fake applyResultPatch does NOT push
    //    the tab back, so the flag stays pending (no view-reset re-run yet).
    c.api.onValueEdit('doc[0].name', 'Alice');
    c.api.onEditValueChange('New');
    await c.api.onSaveAndClose();

    // 3. Move the default-view signal INSIDE the suppress window (the write's refetch → 'table').
    (trpc.uiState.getDefaultResultView.query as ReturnType<typeof vi.fn>).mockResolvedValue(
      'table'
    );
    c.api.onSetDefaultResultView('table');
    await flush(); // under `.value` this re-runs the subscribed effect and consumes the one-shot

    // 4. Land the real patch: push the edited tab (a NEW result identity).
    c.api.setTab(
      makeTab({
        result: {
          value: [{ ...DOC_C, name: 'New' }],
          collectionName: 'users',
          source: SOURCE
        } as never
      })
    );

    // Shipped `.peek()`: the one-shot survived → view/page stay put.
    // Under `.value`: step 3 consumed the flag, so step 4 resets to the moved default ('table')
    // on page 1 → both assertions go RED.
    expect(c.api.currentView.value).toBe(ViewType.TREE);
    expect(c.api.currentPage.value).toBe(2);
  });

  it('SUPPRESS: an optimistic edit patch does not reset the view/page', async () => {
    const { c } = setup();
    c.api.onPageChange(2);
    c.api.onViewChange(ViewType.TREE);
    // Optimistic edit → suppressViewReset set before the patched tab lands back.
    c.api.onValueEdit('doc[0].name', 'Alice');
    c.api.onEditValueChange('New');
    await c.api.onSaveAndClose();
    // The bridge would push the patched tab back; simulate that (a result identity change).
    c.api.setTab(
      makeTab({
        result: { value: [{ ...DOC_A, name: 'New' }, DOC_B], collectionName: 'users' } as never
      })
    );
    // suppressed → the current view/page must NOT snap back.
    expect(c.api.currentView.value).toBe(ViewType.TREE);
    expect(c.api.currentPage.value).toBe(2);
  });

  it('NOT SUPPRESSED: a genuine new result resets the view/page', () => {
    const { c } = setup();
    c.api.onPageChange(2);
    c.api.onViewChange(ViewType.TREE);
    c.api.setTab(makeTab({ result: { value: [DOC_C], collectionName: 'users' } as never }));
    expect(c.api.currentPage.value).toBe(1);
    expect(c.api.currentView.value).toBe(ViewType.TABLE); // reset to the type default
  });

  it('falls back to a visible view when the active view is hidden', () => {
    const { c, features } = setup();
    c.api.onViewChange(ViewType.TREE);
    expect(c.api.currentView.value).toBe(ViewType.TREE);
    // Hide TREE; re-evaluate supportedViews by pushing a schemas-independent recompute.
    features.isVisible.mockImplementation((id: string) => !String(id).includes('tree'));
    c.api.setTab(makeTab({ result: { value: [DOC_C], collectionName: 'users' } as never }));
    expect(c.api.currentView.value).not.toBe(ViewType.TREE);
  });

  it('shows the table tip on a table view with a result', () => {
    const { tips } = setup();
    // construction already picked TABLE with a result → the table tip fired.
    expect(tips.show).toHaveBeenCalledWith('result-table-view');
  });

  it('shows the tree tip when switching to tree', () => {
    const { c, tips } = setup();
    c.api.onViewChange(ViewType.TREE);
    expect(tips.show).toHaveBeenCalledWith('result-tree-view');
  });

  it('shows the capped tip when the result has more', () => {
    const { tips } = setup({
      tab: makeTab({ result: { value: [DOC_A], collectionName: 'users', hasMore: true } as never })
    });
    expect(tips.show).toHaveBeenCalledWith('query-result-capped');
  });

  it('shows the fullscreen tip when fullscreen', () => {
    const { tips } = setup({ resultFullscreen: 'window' });
    expect(tips.show).toHaveBeenCalledWith('fullscreen-mode');
  });

  it('execElapsed is empty when not executing', () => {
    const { c } = setup();
    expect(c.api.execElapsed.value).toBe('');
  });

  it('execElapsed ticks while executing and clears when done', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { c } = setup({
      tab: makeTab({
        result: {
          value: [DOC_A],
          collectionName: 'users',
          executing: true,
          startedAt: new Date(0).toISOString()
        } as never
      })
    });
    expect(c.api.execElapsed.value).toBe('0.0');
    vi.advanceTimersByTime(500);
    expect(c.api.execElapsed.value).toBe('0.5');
    c.api.setTab(
      makeTab({ result: { value: [DOC_A], collectionName: 'users', executing: false } as never })
    );
    expect(c.api.execElapsed.value).toBe('');
  });

  it('toggles the preview drawer and persists', () => {
    const { c, trpc } = setup();
    expect(c.api.previewOpen.value).toBe(false);
    c.api.onTogglePreview();
    expect(c.api.previewOpen.value).toBe(true);
    expect(trpc.tab.setPreviewDrawer.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'tab1', previewDrawer: { open: true, width: 300 } }),
      expect.anything()
    );
  });

  it('debounces the preview width persist (300ms)', () => {
    vi.useFakeTimers();
    const { c, trpc } = setup();
    c.api.onPreviewWidthChange(420);
    expect(c.api.previewWidth.value).toBe(420);
    expect(trpc.tab.setPreviewDrawer.mutate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(trpc.tab.setPreviewDrawer.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ previewDrawer: { open: false, width: 420 } }),
      expect.anything()
    );
  });

  it('seeds preview drawer state from the initial tab', () => {
    const { c } = setup({ tab: makeTab({ previewDrawer: { open: true, width: 250 } as never }) });
    expect(c.api.previewOpen.value).toBe(true);
    expect(c.api.previewWidth.value).toBe(250);
  });

  it('flushes a pending preview-width persist on dispose via the direct procedure', () => {
    vi.useFakeTimers();
    const { c, trpc } = setup();
    c.api.onPreviewWidthChange(500);
    expect(trpc.tab.setPreviewDrawer.mutate).not.toHaveBeenCalled();
    c.dispose();
    // FLUSH not cancel — the DIRECT procedure is called (one arg, no signal) with the size.
    expect(trpc.tab.setPreviewDrawer.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ previewDrawer: { open: false, width: 500 } })
    );
  });

  it('onFocusedDocChange updates preview doc + index', () => {
    const { c } = setup();
    c.api.onFocusedDocChange(DOC_A, 3);
    expect(c.api.previewDoc.value).toBe(DOC_A);
    expect(c.api.previewDocIndex.value).toBe(3);
  });

  it('handleEscapeExitFullscreen exits when not editing and no input focused', () => {
    const { c, onFullscreenChange } = setup({ resultFullscreen: 'window' });
    c.api.handleEscapeExitFullscreen(false);
    expect(onFullscreenChange).toHaveBeenCalledWith(null);
  });

  it('handleEscapeExitFullscreen is a no-op while editing', () => {
    const { c, onFullscreenChange } = setup({ resultFullscreen: 'window' });
    c.api.onValueEdit('doc[0].name', 'Alice');
    c.api.handleEscapeExitFullscreen(false);
    expect(onFullscreenChange).not.toHaveBeenCalled();
  });

  it('handleEscapeExitFullscreen is a no-op when an input is focused', () => {
    const { c, onFullscreenChange } = setup({ resultFullscreen: 'window' });
    c.api.handleEscapeExitFullscreen(true);
    expect(onFullscreenChange).not.toHaveBeenCalled();
  });

  it('handleEscapeExitFullscreen is a no-op when not window-fullscreen', () => {
    const { c, onFullscreenChange } = setup({ resultFullscreen: 'tab' });
    c.api.handleEscapeExitFullscreen(false);
    expect(onFullscreenChange).not.toHaveBeenCalled();
  });
});

/**
 * The hub owns the four view children.
 *
 * `TreeView` / `TableView` / `AdvancedExplainView` / `ChartView` were each a
 * `useSession` their own mount point built. They are members of the hub's `views`
 * collection now, keyed by view type, and the source reproduces the hub view's own switch.
 * These cases pin that the construct/dispose points did not move — the claim that makes 7a
 * an ownership change rather than a behavior change.
 *
 * Mutation-verified: key the collection on a constant instead of the view type, and
 * "mints a FRESH controller when the user comes back" goes red — the stale Tree state
 * survives a round trip it has always lost.
 */
describe('resultViewerController — the view children (Phase 7a)', () => {
  it('holds one member, for the current view', async () => {
    const { c } = setup();
    await flush();

    // A documents list starts on Table (the persisted / default pick).
    expect(c.api.currentView.value).toBe(ViewType.TABLE);
    const items = c.api.views.items.value;
    expect(items).toHaveLength(1);
    expect(items[0]?.key).toBe(ViewType.TABLE);
  });

  it('disposes the old view and builds the new one on a switch', async () => {
    const { c } = setup();
    await flush();
    const table = c.api.views.items.value[0]?.api;

    c.api.onViewChange(ViewType.TREE);
    await flush();

    const items = c.api.views.items.value;
    expect(items).toHaveLength(1);
    expect(items[0]?.key).toBe(ViewType.TREE);
    expect(items[0]?.api).not.toBe(table);
  });

  it('mints a FRESH controller when the user comes back', async () => {
    const { c } = setup();
    await flush();
    const firstTable = c.api.views.items.value[0]?.api;

    c.api.onViewChange(ViewType.TREE);
    await flush();
    c.api.onViewChange(ViewType.TABLE);
    await flush();

    // Not the same instance: switching away disposed it, so sort, widths and pins reset, as tearing
    // the session down does.
    expect(c.api.views.items.value[0]?.api).not.toBe(firstTable);
  });

  it('holds no member for a view type that has no controller', async () => {
    const { c } = setup();
    await flush();

    c.api.onViewChange(ViewType.RAW);
    await flush();

    // RAW (and VISUAL) are plain React views — nothing to own.
    expect(c.api.views.items.value).toHaveLength(0);
  });

  it('does not churn the member on an unrelated write', async () => {
    const { c } = setup();
    await flush();
    const before = c.api.views.items.value[0]?.api;

    c.api.onPageChange(2);
    c.api.onTogglePreview();
    await flush();

    expect(c.api.views.items.value[0]?.api).toBe(before);
  });

  it('seeds the member from the hub state the mount point used to read from props', async () => {
    const { c } = setup();
    await flush();

    c.api.onViewChange(ViewType.TREE);
    await flush();

    // `TreeView` seeds `expandedPaths` from `(data, currentPage, pageSize)` at construction.
    // Non-empty proves the collection factory peeked the hub's live result rather than
    // constructing the member against nothing. Red with `data: undefined` in the factory's TREE
    // branch.
    const tree = c.api.views.items.value[0]?.api as { expandedPaths: { peek: () => Set<string> } };
    expect(tree.expandedPaths.peek().size).toBeGreaterThan(0);
  });
});

/**
 * A FAILED run must not re-pick the view, and must not dispose the member holding the state of
 * the one the user chose.
 *
 * An error carries no value, so `resultType` reads as `PRIMITIVE` and `supportedViews` collapses
 * to `[VISUAL]`. Three places guard against acting on that: the view-reset effect, the debloater
 * fallback, and `viewMembers`' CHART arm. The panel renders the error instead of any view, so
 * nothing on screen justifies a change, and the cost would be the chart draft the user was holding
 * (and the table's widths, and the tree's expanded paths). Drop any one of the three
 * `resultError` guards and a case here goes red.
 */
describe('resultViewerController — a failed run holds the view and its member', () => {
  /**
   * The chart's member, once the chart's chunk (`chartView.load.ts`) loaded. The chart loads on
   * first use, and a cold import takes more than one `flush()`, so a case waits for the member and
   * does not compare two `undefined`s.
   */
  const chartMemberOf = async (c: ReturnType<typeof setup>['c']) => {
    await vi.waitFor(() => expect(c.api.views.items.value[0]?.api).toBeTruthy(), {
      timeout: 5000
    });
    return c.api.views.items.value[0]?.api;
  };

  it('keeps `currentView` on Chart and holds the SAME member', async () => {
    const { c } = setup({ tab: CHART_TAB });
    await flush();
    expect(c.api.currentView.value).toBe(ViewType.CHART);
    const chart = await chartMemberOf(c);
    expect(chart).toBeTruthy();

    c.api.setTab(CHART_ERROR_TAB);
    await flush();

    // `supportedViews` says VISUAL only, and none of that reaches the view or the collection.
    expect(c.api.supportedViews.value).toEqual([ViewType.VISUAL]);
    expect(c.api.currentView.value).toBe(ViewType.CHART);
    expect(c.api.views.items.value).toHaveLength(1);
    expect(c.api.views.items.value[0]?.api).toBe(chart);
  });

  it('carries that member through to the run that succeeds', async () => {
    const { c } = setup({ tab: CHART_TAB });
    await flush();
    const chart = await chartMemberOf(c);

    c.api.setTab(CHART_ERROR_TAB); // typo in the query
    await flush();
    c.api.setTab(CHART_RERUN_TAB); // fixed, and it runs
    await flush();

    expect(c.api.currentView.value).toBe(ViewType.CHART);
    expect(c.api.views.items.value[0]?.api).toBe(chart);
  });

  it('still resets the view when a run SUCCEEDS with a type the view cannot show', async () => {
    // The guard is about errors, not about every narrowing. A real `deleteMany` result supports
    // neither Chart nor Table, and re-picking is right there.
    const { c } = setup({ tab: CHART_TAB });
    await flush();

    c.api.setTab(
      makeTab({
        viewType: 'chart',
        result: { value: { deletedCount: 3, acknowledged: true } }
      } as never)
    );
    await flush();

    expect(c.api.currentView.value).toBe(ViewType.VISUAL);
    expect(c.api.views.items.value).toHaveLength(0);
  });
});

/**
 * The header's export dropdown.
 *
 * The button was a `useSession` of its own; the hub owns it as an `attachWhen` child
 * whose predicate has to reproduce a four-conjunct JSX gate. The generic mechanism is pinned
 * in `attachWhen.client.test.ts`; what belongs here is the transcription — each conjunct driven
 * alone, because a missed one is invisible until the button either lingers or never appears.
 */
describe('resultViewerController — the export dropdown child (Phase 7a)', () => {
  it('exists while the button would render', async () => {
    const { c } = setup();
    await flush();

    expect(c.api.exportDropdown.value).not.toBeNull();
    c.dispose();
  });

  it('stays when the panel is small, where the button is an icon', async () => {
    const { c } = setup();
    await flush();
    const before = c.api.exportDropdown.value;

    c.api.setIsSmall(true);
    await flush();

    expect(c.api.exportDropdown.value).not.toBeNull();
    expect(c.api.exportDropdown.value).toBe(before);
    c.dispose();
  });

  it('goes away when the debloater hides the export button', async () => {
    const { c, hideFeature } = setup();
    await flush();

    hideFeature('resultHeader.export');
    await flush();

    expect(c.api.exportDropdown.value).toBeNull();
    c.dispose();
  });

  it('goes away when there is no result to export', async () => {
    const { c } = setup({ tab: NO_RESULT_TAB });
    await flush();

    expect(c.api.exportDropdown.value).toBeNull();
    c.dispose();
  });
});

describe('resultViewerController — a tab whose profile is gone', () => {
  it('writes nothing and opens no tab on it, and says why', async () => {
    const { c, trpc, toast, addTab } = setup();
    profilesQuery.setData(() => []);

    c.api.onEditDocument(0, DOC_A);
    await flush();
    expect(addTab).not.toHaveBeenCalled();
    // The write's profile is the result's source, and it is gone.
    expect(toast.warning).toHaveBeenCalledWith('Cannot edit', { detail: CONNECTION_UNAVAILABLE });

    await c.api.onDeleteDocument(0, DOC_A);
    expect(trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('reads no schema and no map hints for it, and reads both once the tab names a profile that is there', async () => {
    // The result of each tab came from the tab's own profile: the map hints are read where the
    // rows came from.
    const onProfile = (id: string) =>
      makeTab({
        connectionId: id,
        result: {
          value: [DOC_A, DOC_B],
          collectionName: 'users',
          source: { ...SOURCE, connectionId: id }
        } as never
      });
    const { c, trpc } = setup({ tab: onProfile('') });
    await flush();
    const schemas = trpc.connectionTree.getDbSchemas.query as ReturnType<typeof vi.fn>;
    const hints = trpc.databaseMap.getHints.query as ReturnType<typeof vi.fn>;
    expect(schemas).not.toHaveBeenCalled();

    // `seedConnections` loaded `conn1` only: `gone` is not in the list.
    c.api.setTab(onProfile('gone'));
    await flush();
    expect(schemas).not.toHaveBeenCalled();
    expect(hints).not.toHaveBeenCalled();

    c.api.setTab(onProfile('conn1'));
    await flush();
    expect(schemas).toHaveBeenCalled();
    expect(hints).toHaveBeenCalled();
    c.dispose();
  });
});

describe('resultViewerController — a delete binds its result', () => {
  const seeded = (value: unknown[]) => ({
    id: 'tab1',
    type: 'query',
    result: { value, collectionName: 'users', source: SOURCE }
  });

  it('refuses a document with no _id before the confirm, single and bulk', async () => {
    const { c, confirmDelete, toast } = setup();
    expect(await c.api.onDeleteDocument(0, { name: 'x' })).toEqual({ deleted: false });
    expect(toast.warning).toHaveBeenCalledWith('Cannot delete', { detail: NO_DOCUMENT_ID });
    expect(await c.api.onDeleteDocuments([DOC_A, { name: 'x' }])).toEqual({ deleted: false });
    expect(toast.warning).toHaveBeenCalledWith('Cannot delete', { detail: SELECTION_WITHOUT_ID });
    expect(confirmDelete).not.toHaveBeenCalled();
  });

  it('deletes nothing when a run landed while the confirm was open', async () => {
    const { c, confirmDelete, trpc, toast } = setup();
    confirmDelete.mockImplementationOnce(async () => {
      c.api.setTab(
        makeTab({
          result: {
            value: [DOC_C],
            collectionName: 'users',
            source: { ...SOURCE, operationId: 'op-2' }
          } as never
        })
      );
      return true;
    });
    expect(await c.api.onDeleteDocument(0, DOC_A)).toEqual({ deleted: false });
    expect(trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith('Nothing was deleted', { detail: RESULT_CHANGED });
  });

  it('keeps the selected rows that stay selected, at their new positions', async () => {
    const { c, cache } = setup();
    cache.current = seeded([DOC_A, DOC_B, DOC_C]);
    c.api.selection.replace([1, 2]);
    await c.api.onDeleteDocument(0, DOC_A);
    expect([...c.api.selection.selected.peek()]).toEqual([0, 1]);
  });

  it('clears the selection when the delete is rolled back', async () => {
    const { c, cache, executeResult } = setup();
    cache.current = seeded([DOC_A, DOC_B, DOC_C]);
    c.api.selection.replace([1]);
    executeResult.current = { success: false, error: 'boom' };
    await c.api.onDeleteDocument(0, DOC_A);
    expect(c.api.selection.count.peek()).toBe(0);
  });

  it('confirms the delete for the revision the result was read at', async () => {
    const tab = makeTab({
      result: {
        value: [DOC_A, DOC_B],
        collectionName: 'users',
        source: { ...SOURCE, configRevision: 5 }
      } as never
    });
    const { c, trpc } = setup({ tab });
    profilesQuery.setData(() => [{ id: 'conn1', name: 'Test', configRevision: 5 }] as never);
    await c.api.onDeleteDocument(0, DOC_A);
    const sent = (trpc.tab.executeGenerated.mutate as ReturnType<typeof vi.fn>).mock
      .calls[0]![0] as {
      code: string;
      confirmedWrite?: { digest: string };
    };
    const expected = await writeConfirmationDigest({
      connectionId: 'conn1',
      configRevision: 5,
      database: 'testdb',
      code: sent.code
    });
    expect(sent.confirmedWrite?.digest).toBe(expected);
  });

  it('a new result clears the selection', () => {
    const { c } = setup();
    c.api.selection.replace([0, 1]);
    c.api.setTab(BASE_TAB);
    expect(c.api.selection.count.peek()).toBe(2);
    c.api.setTab(
      makeTab({
        result: {
          value: [DOC_A],
          collectionName: 'users',
          source: { ...SOURCE, operationId: 'op-2' }
        } as never
      })
    );
    expect(c.api.selection.count.peek()).toBe(0);
  });

  it('reads the map hints where the rows came from, not the tab target', async () => {
    // The tab moved to a profile that is gone; its rows still came from `conn1`.
    const { trpc } = setup({ tab: makeTab({ connectionId: 'gone' }) });
    await flush();
    const calls = (trpc.databaseMap.getHints.query as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.map((call) => (call[0] as { connectionId: string }).connectionId)).toEqual([
      'conn1'
    ]);
  });

  it('a failed delete leaves alone the rows of a run that landed during it', async () => {
    const { c, cache, trpc } = setup();
    cache.current = {
      ...BASE_TAB,
      result: { value: [DOC_A, DOC_B], collectionName: 'users', source: SOURCE }
    };
    const landed = {
      ...BASE_TAB,
      result: {
        value: [DOC_C],
        collectionName: 'users',
        source: { ...SOURCE, database: 'otherdb', operationId: 'op-2' }
      }
    };
    (trpc.tab.executeGenerated.mutate as ReturnType<typeof vi.fn>).mockImplementationOnce(
      async () => {
        cache.current = landed;
        c.api.setTab(landed as never);
        c.api.selection.replace([0]);
        return { success: false, error: 'boom' };
      }
    );
    await c.api.onDeleteDocument(0, DOC_A);
    expect(cache.current).toBe(landed);
    // The selection belongs to the new result now.
    expect(c.api.selection.count.peek()).toBe(1);
  });

  it('a profile change while the confirm is open refuses the delete, and says so', async () => {
    const { c, confirmDelete, trpc, toast } = setup();
    confirmDelete.mockImplementationOnce(async () => {
      profilesQuery.setData(() => [{ id: 'conn1', name: 'Test', configRevision: 2 }] as never);
      return true;
    });
    expect(await c.api.onDeleteDocument(0, DOC_A)).toEqual({ deleted: false });
    expect(trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith('Nothing was deleted', {
      detail: 'The connection changed. Run the query again to edit'
    });
  });

  it('sends the revision the result was read at to the server', async () => {
    const { c, trpc } = setup();
    await c.api.onDeleteDocument(0, DOC_A);
    expect(trpc.tab.executeGenerated.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ configRevision: 1 }),
      expect.anything()
    );
  });

  it('a switch between the table and the tree drops the Shift anchor', async () => {
    const { c } = setup();
    c.api.onViewChange(ViewType.TABLE);
    await flush();
    c.api.selection.setAnchor(3);
    c.api.onViewChange(ViewType.TREE);
    await flush();
    expect(c.api.views.items.peek().map((member) => member.key)).toEqual([ViewType.TREE]);
    expect(c.api.selection.anchor.peek()).toBeNull();
  });
});

describe('resultViewerController — the current tab', () => {
  const shell = (activeTabId: string) =>
    ({
      windows: [],
      panels: { p1: { id: 'p1', tabIds: ['tab1', 'tab2'], activeTabId } },
      activePanelId: 'p1',
      version: 1,
      tabMeta: {}
    }) as never;

  it('is the current tab while its panel is active and it is the panel’s active tab', () => {
    const { c } = setup();
    getShellQuery.setData(() => shell('tab1'));
    expect(c.api.isCurrentTab.peek()).toBe(true);

    getShellQuery.setData(() => shell('tab2'));
    expect(c.api.isCurrentTab.peek()).toBe(false);
  });
});

// A menu that opens is inert.

describe('resultViewerController — opening a result menu is inert', () => {
  /**
   * Each result menu is built from the real controller's actions, and the highlight reads every
   * row: the table's cell, row and header menus, the tree's field and document menus, the nested
   * viewer's menu, the bulk menu and the view tab menu. The right-click selection rule runs too. No
   * tRPC call, write, confirm, toast or copy may follow.
   */
  it('builds every result menu and reads every row with no tRPC call or write', async () => {
    const h = setup();
    await flush();
    const { c } = h;
    const table = c.api.views.items.value[0]?.api as
      | {
          togglePinColumn: (column: string) => void;
          setSort: (column: string, direction: 'asc' | 'desc' | null) => void;
        }
      | undefined;
    expect(table).toBeDefined();
    const fitWidth = vi.fn((_column: string) => {});
    const watched = () =>
      mockCallsOf({
        trpc: h.trpc,
        toast: h.toast,
        clipboard: h.clipboard,
        confirm: h.confirm,
        confirmDelete: h.confirmDelete,
        applyResultPatch: h.applyResultPatch,
        modals: h.deps['modals'],
        fitWidth
      });
    const before = watched();

    const actions = c.api.resultActions;
    const row = { index: 0, document: DOC_A };
    const field = (editPath: string) => ({
      path: 'name',
      editPath,
      key: 'name',
      value: 'Alice',
      complex: false
    });
    // The right-click rule moves the selection to the row under the menu: view state only.
    c.api.selection.replace([1]);
    actions.selectForMenu(0);
    expect([...c.api.selection.selected.peek()]).toEqual([0]);
    const menus = [
      actions.sections(actions.target('cell', { row, field: field('doc[0].name') })),
      actions.sections(actions.target('row', { row })),
      actions.sections(actions.target('field', { row, field: field('doc[0].name') })),
      actions.sections(actions.target('document', { row })),
      // The nested viewer's field.
      actions.sections(actions.target('node', { row, field: field('.name') })),
      actions.sections(actions.target('bulk', { documents: [DOC_A, DOC_B] })),
      headerMenu(
        { column: 'name', pinned: false, sort: null },
        {
          copyName: actions.copyColumnName,
          togglePin: table!.togglePinColumn,
          fitWidth,
          sort: table!.setSort
        }
      ),
      headerMenu(
        { column: 'name', pinned: true, sort: 'asc' },
        {
          copyName: actions.copyColumnName,
          togglePin: table!.togglePinColumn,
          fitWidth,
          sort: table!.setSort
        }
      ),
      viewTabMenu(
        { view: 'table', viewLabel: 'Table', defaultView: null },
        c.api.onSetDefaultResultView
      ),
      viewTabMenu(
        { view: 'tree', viewLabel: 'Tree', defaultView: 'table' },
        c.api.onSetDefaultResultView
      )
    ];
    let rows = 0;
    for (const sections of menus) {
      expect(sections.length).toBeGreaterThan(0);
      rows += highlightEveryRow(sections);
    }
    // The reference row of a cell reads the links the map hints give.
    void c.api.referenceLinks.references.value;
    void c.api.referenceLinks.likely.value;
    await flush();

    expect(rows).toBeGreaterThan(30);
    expect(watched()).toEqual(before);
  });
});

/** The result's own menu and Ctrl+K open the header's export menu, as a SQL draft's. */
describe('resultViewerController — Export Loaded Results and Ctrl+K', () => {
  type Events = ReturnType<typeof createAppEvents>;
  const exportRow = (c: ReturnType<typeof setup>['c']) =>
    c.api.resultActions
      .sections(c.api.resultActions.target('background'))
      .flatMap((section) => section.items)
      .find((item) => item.id === 'export-loaded');

  it("the background menu's row opens the export menu on Loaded, once its button is shown", async () => {
    const { c } = setup();
    await flush();
    const menu = c.api.exportDropdown.value!;
    // The row reads the menu's own refusal: no button on screen yet.
    expect(exportRow(c)).toMatchObject({
      label: 'Export Loaded Results',
      featureId: 'resultHeader.export',
      disabled: true,
      disabledReason: EXPORT_BUTTON_HIDDEN_TEXT
    });
    menu.setShown(true);
    menu.setDocumentCount(2);
    menu.onScopeChange('all');
    expect(exportRow(c)?.disabled).toBeUndefined();
    exportRow(c)?.onClick?.();
    expect(menu.openRequests.peek()).toBe(1);
    expect(menu.scope.peek()).toBe('loaded');
    c.dispose();
  });

  it('a tab with no result says so; Ctrl+K of another tab does nothing', async () => {
    const { c, deps, toast } = setup({ tab: NO_RESULT_TAB });
    await flush();
    expect(exportRow(c)?.disabledReason).toBe(NO_RESULT_TO_EXPORT_TEXT);
    const events = deps['events'] as Events;
    events.exportResultHotkey.emit({ tabId: 'other' });
    expect(toast.info).not.toHaveBeenCalled();
    events.exportResultHotkey.emit({ tabId: 'tab1' });
    expect(toast.info).toHaveBeenCalledWith('Export unavailable', {
      detail: NO_RESULT_TO_EXPORT_TEXT
    });
    c.dispose();
  });

  it("Ctrl+K opens this tab's export menu as it is", async () => {
    const { c, deps, toast } = setup();
    await flush();
    const menu = c.api.exportDropdown.value!;
    menu.setShown(true);
    menu.setDocumentCount(2);
    (deps['events'] as Events).exportResultHotkey.emit({ tabId: 'tab1' });
    expect(menu.openRequests.peek()).toBe(1);
    expect(toast.info).not.toHaveBeenCalled();
    // A small panel keeps the button as an icon, so Ctrl+K still opens the menu.
    c.api.setIsSmall(true);
    await flush();
    (deps['events'] as Events).exportResultHotkey.emit({ tabId: 'tab1' });
    expect(menu.openRequests.peek()).toBe(2);
    expect(toast.info).not.toHaveBeenCalled();
    // With no button on screen, Ctrl+K says why nothing opens.
    menu.setShown(false);
    (deps['events'] as Events).exportResultHotkey.emit({ tabId: 'tab1' });
    expect(toast.info).toHaveBeenCalledWith('Export unavailable', {
      detail: EXPORT_BUTTON_HIDDEN_TEXT
    });
    c.dispose();
  });
});

/**
 * A result stored before 2.0 has no source stamp, so no write may go anywhere from it. Each entry
 * point is checked: the row, cell and bulk menus, the selection bar's Delete, the delete handlers
 * and the inline editor. Each refuses with "Run the query again to edit" and writes nothing.
 */
describe('resultViewerController — a result with no source stamp', () => {
  const STALE_TAB = makeTab({
    result: { value: [DOC_A, DOC_B], collectionName: 'users' } as never
  });
  type Row = { id: string; disabled?: boolean; disabledReason?: string; children?: Row[] };
  const rowsOf = (sections: { items: Row[] }[]): Row[] =>
    sections.flatMap((section) => section.items.flatMap((row) => [row, ...(row.children ?? [])]));

  it('offers each write row off, with the reason', async () => {
    const { c } = setup({ tab: STALE_TAB });
    await flush();
    const actions = c.api.resultActions;
    const row = { index: 0, document: DOC_A };
    const field = {
      path: 'name',
      editPath: 'doc[0].name',
      key: 'name',
      value: 'Alice',
      complex: false
    };
    const rows = [
      ...rowsOf(actions.sections(actions.target('cell', { row, field })) as never),
      ...rowsOf(actions.sections(actions.target('row', { row })) as never),
      ...rowsOf(actions.sections(actions.target('bulk', { documents: [DOC_A, DOC_B] })) as never)
    ];
    const writes = [
      'edit-value',
      'unset-this',
      'unset-all',
      'clone-document',
      'insert-document',
      'edit-document',
      'delete-document',
      'delete-documents'
    ];
    for (const id of writes) {
      const found = rows.filter((candidate) => candidate.id === id);
      expect(found.length, id).toBeGreaterThan(0);
      for (const write of found) {
        expect(write, id).toMatchObject({ disabled: true, disabledReason: RERUN_TO_EDIT });
      }
    }
    expect(actions.deleteAvailability([DOC_A, DOC_B])).toEqual({
      ok: false,
      reason: RERUN_TO_EDIT
    });
  });

  it('refuses a delete, single or bulk, and an inline edit, and writes nothing', async () => {
    const { c, confirmDelete, toast, trpc } = setup({ tab: STALE_TAB });
    await flush();
    expect(await c.api.onDeleteDocument(0, DOC_A)).toEqual({ deleted: false });
    expect(await c.api.resultActions.deleteSelection([DOC_A, DOC_B])).toEqual({ deleted: false });
    expect(toast.warning).toHaveBeenCalledWith('Cannot delete', { detail: RERUN_TO_EDIT });
    c.api.onValueEdit('doc[0].name', 'Alice');
    expect(c.api.editingState.value).toBeNull();
    expect(toast.info).toHaveBeenCalledWith('Editing unavailable', { detail: RERUN_TO_EDIT });
    expect(confirmDelete).not.toHaveBeenCalled();
    expect(trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
  });
});
