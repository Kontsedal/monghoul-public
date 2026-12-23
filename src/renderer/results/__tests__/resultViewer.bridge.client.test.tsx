/**
 * A bridge test (`.wiki/pitfalls/bridge-seam-testing.md`): the real `ResultViewer` mount point
 * rendered through the real `useResultViewerBridge`, `createAppRoot` and `useSession`. The full
 * memo-dep enumeration and solo-mover taxonomy live in the header of `resultViewer.bridge.ts`;
 * this file owns the reactivity gates and the push and command wiring only the real bridge
 * exercises.
 *
 * The view is heavy (ResultHeader + Monaco + five child olas features), so it is stubbed with a
 * `memo()`'d prop-echo that captures the controller and counts renders. The memo mirrors the
 * real view's `memo()`, so a render is observed ONLY when the controller identity moves: that is
 * the memo-completeness gate. The tRPC client is mocked (the root's `deps.trpc` is the
 * module-level vanilla client) and the React providers the bridge reads (`useConfirm`,
 * `usePlatformInsets`) are stubbed. All fixtures are module constants so identity never churns.
 *
 * Gates:
 * - Push seam `tab` (layout) and identity dedupe: a new tab re-renders the memo'd view; the
 *   SAME tab does not (Object.is dedupe).
 * - Solo `currentView`: `onViewChange` moves it alone and fires `setViewType`.
 * - The codegen write `addQueryTab`: `onEditDocument` reaches `tab.addQuery` on the vanilla
 *   client (the shared write) and passes no `allowAutorun`.
 * - Command `confirmDelete`: `onDeleteDocument` calls React `useConfirm` with JSX `details`,
 *   then `utils.tab.get.setData` (optimistic) and `executeGenerated`.
 * - `defaultResultView`: the olas query resolves into the controller; the write goes to the
 *   vanilla client.
 * - Escape exits fullscreen: the bridge's window keydown listener fires the parent callback.
 * - Tips dispatch: construction shows `result-table-view`.
 * - `needsTitleBarTopPadding` passthrough: it reaches the view contract.
 * - Push phase (source scan): value pushes are `useLayoutEffect`, command pushes `useEffect`.
 */

import { signal } from '@kontsedal/olas-core';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { resultViewFeatureId } from '@renderer/featureVisibility/featureRegistry';
import {
  __resetServicesForTest,
  publishFeatureVisibility,
  registerTipsService,
  registerToastService
} from '@renderer/platform/services';
import { resultViewerController } from '@renderer/results/resultViewer.controller';
import type { ResultViewerController } from '@renderer/results/resultViewer.view.types';
import { ViewType } from '@renderer/results/values/resultTypes';
import type { QueryTab, ResultFullscreenMode } from '@shared/types';
import { act, cleanup, render } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { useSession } from '@tests/helpers/client/useSession';
import { isValidElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Hoisted so the `vi.mock` factories (lifted to top of file) can reference them.
const H = vi.hoisted(() => ({
  captured: { controller: null as ResultViewerController | null, renders: 0 },
  setDataCalls: [] as Array<{ input: unknown }>,
  addTabMutate: vi.fn(async (_input: Record<string, unknown>) => ({ id: 'generated-tab' })),
  confirmSpy: vi.fn(async (_opts: { details: unknown }) => true),
  setViewTypeMutate: vi.fn(async () => ({})),
  setDefaultResultViewMutate: vi.fn(async () => ({})),
  executeGeneratedMutate: vi.fn(async () => ({ success: true })),
  tipsShow: vi.fn()
}));

/**
 * The shared `addQueryTab` write formats the generated code before sending it.
 * Prettier is a dynamic import whose first call spans several ticks; stubbed to identity so
 * one `setTimeout(0)` is enough to observe the procedure call.
 */
vi.mock('@renderer/editor/formatCode', () => ({ formatCode: async (code: string) => code }));

vi.mock('@renderer/platform/client', async () => ({
  trpcClient: {
    // The controller reads `getDbSchemas` via `createQuery` — its fetcher is this
    // vanilla client. The bridge tests don't assert enum suggestions, so an empty list is fine.
    connectionTree: {
      getDbSchemas: { query: async () => [] }
    },
    // The controller derives `writeProtection` and `connectionName` off `profilesQuery`.
    providerProfiles: (await import('@tests/helpers/client/fakeProfiles')).fakeProfileRoutes(() => [
      { id: 'conn1', name: 'Test', writeProtection: { enabled: false } }
    ]),
    tab: {
      setViewType: { mutate: H.setViewTypeMutate },
      setPinnedColumns: { mutate: async () => ({}) },
      setTableConfig: { mutate: async () => ({}) },
      setTreeConfig: { mutate: async () => ({}) },
      setPreviewDrawer: { mutate: async () => ({}) },
      setPageSize: { mutate: async () => ({}) },
      saveChartConfig: { mutate: async () => ({}) },
      execute: { mutate: async () => ({}) },
      executeGenerated: { mutate: H.executeGeneratedMutate },
      // The codegen tabs go through the shared `data/writes/tabs.ts` write on `ctx.deps.trpc`,
      // which is this client.
      addQuery: { mutate: H.addTabMutate }
    },
    uiState: {
      getDefaultResultView: { query: async () => 'table' },
      setDefaultResultView: { mutate: H.setDefaultResultViewMutate }
    }
  }
}));

vi.mock('@renderer/features/modals/prompts/confirmModal', () => ({
  useConfirm: () => H.confirmSpy
}));
vi.mock('@renderer/hooks/usePlatformInsets', () => ({
  usePlatformInsets: () => ({
    needsTitleBarTopPadding: true,
    isFullscreen: false,
    needsTrafficLightInset: false
  })
}));

// The view is a memo'd prop-echo stub that mirrors the real view's memo.
vi.mock('@renderer/results/resultViewer.view', async () => {
  const { memo } = await import('react');
  return {
    ResultViewerView: memo(function Stub({ controller }: { controller: ResultViewerController }) {
      H.captured.controller = controller;
      H.captured.renders++;
      return <div data-testid="rv-stub" />;
    })
  };
});

import { ResultViewer } from '@renderer/results/index';
import { pushPhaseOf, readRendererFile } from '@tests/helpers/client/sourceText';

// A single-root test whose spies sit on the query objects: bind through the query's own helpers
// so those spies see the calls. The two-root behaviour of `bindFor` is proven in
// `rootQueries.client.test.ts` and the client-integration suite.
vi.mock('@renderer/data/queries/rootQueries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/data/queries/rootQueries')>()),
  bindFor: (_trpc: unknown, query: unknown) => query
}));

const captured = H.captured;
const {
  setDataCalls,
  addTabMutate,
  confirmSpy,
  setViewTypeMutate,
  setDefaultResultViewMutate,
  executeGeneratedMutate,
  tipsShow
} = H;

const DOC_A = { _id: { $oid: 'aaa' }, name: 'Alice' };
const DOC_B = { _id: { $oid: 'bbb' }, name: 'Bob' };
const SOURCE = {
  connectionId: 'conn1',
  database: 'testdb',
  operationId: 'op-1',
  configRevision: 1,
  documents: true
};
const TAB = {
  id: 'tab1',
  type: 'query',
  title: 'Bridge Tab',
  connectionId: 'conn1',
  dbName: 'testdb',
  order: 0,
  active: true,
  code: 'db.collection("users").find()',
  // The run's source stamp: a document write goes to `conn1`'s `testdb`.
  result: { value: [DOC_A, DOC_B], collectionName: 'users', source: SOURCE }
} as never;
const TAB_2 = {
  ...(TAB as object),
  result: { value: [DOC_A], collectionName: 'users', source: { ...SOURCE, operationId: 'op-2' } }
} as never;
const EXECUTING_TAB = {
  ...(TAB as object),
  result: {
    value: [DOC_A],
    collectionName: 'users',
    executing: true,
    startedAt: new Date(0).toISOString()
  }
} as never;

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Mounts the harness and DRAINS the root's in-flight queries inside `act`.
 *
 * `render` returns as soon as React commits, but the root has queries in flight from
 * construction and the controller adds its own. Their promises resolve after the test body has
 * returned and re-render the mounted tree outside `act`.
 *
 * The `isFakeTimers` branch keeps `execElapsed` working. That case has to fake the clock
 * *before* mounting (its tab's `startedAt` is epoch 0, so the elapsed readout is only '0.0' if
 * the system time is 0 at construction), and under a frozen clock a bare `waitForIdle()` never
 * returns, because olas arms a timer to start a fetch and the timer cannot fire. Pumping the
 * queue by **0ms** alongside the wait releases those without moving the clock. Draining first
 * and faking after, as `app.controller.client.test.ts` does, is not available here for that reason.
 */
async function renderBridge(
  props: {
    tab?: QueryTab;
    resultFullscreen?: ResultFullscreenMode | null;
    onResultFullscreenChange?: (mode: ResultFullscreenMode | null) => void;
    tabFullscreenTarget?: HTMLDivElement | null;
    isSmall?: boolean;
  } = {}
) {
  const harness = testHarness();
  registerToastService({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() });
  registerTipsService({ show: tipsShow });

  const {
    tab = TAB,
    resultFullscreen = null,
    onResultFullscreenChange = vi.fn(),
    tabFullscreenTarget = null,
    isSmall = false
  } = props;

  // The record and fullscreen reach the controller as HANDED-DOWN SIGNALS from the query member.
  // The bridge test PLAYS the query member: it builds the controller via `useSession` with signal
  // props, then attaches the real `ResultViewer` view to that `api`. Driving `tabSignal.set(...)`
  // is how a `tabGetQuery` change reaches it.
  const tabSignal = signal<QueryTab>(tab);
  const recordSignal = signal<QueryTab | null>(tab);
  const fsSignal = signal<ResultFullscreenMode | null>(resultFullscreen);

  function Harness() {
    const api = useSession(resultViewerController, {
      tab: tabSignal,
      record: recordSignal,
      resultFullscreen: fsSignal,
      onResultFullscreenChange
    });
    if (api === null) return null;
    return <ResultViewer api={api} tabFullscreenTarget={tabFullscreenTarget} isSmall={isSmall} />;
  }

  const utils = render(<Harness />, { wrapper: harness.wrapper });
  await act(async () => {
    const idle = harness.root.waitForIdle();
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
    await idle;
  });
  return { harness, tabSignal, recordSignal, fsSignal, ...utils };
}

beforeEach(() => {
  __resetServicesForTest();
  captured.controller = null;
  captured.renders = 0;
  setDataCalls.length = 0;
  vi.clearAllMocks();
  // The optimistic patch writes the olas `tabGetQuery` handle, a canonical `write` (already-settled
  // result state, nothing to roll back). The CONTROLLER makes that call, so the spy is only a
  // liveness check on the delete flow; the assertion on the write itself lives in
  // `resultViewer.controller.client.test.ts`. `input` is the tab id key.
  vi.spyOn(tabGetQuery, 'write').mockImplementation(((...args: unknown[]) => {
    setDataCalls.push({ input: args[0] });
  }) as never);
});

afterEach(() => {
  // Unmount BEFORE resetting the module-level signals: `__resetServicesForTest()` writes
  // `featureVisibility` (and the theme slots), which this tree subscribes to, so
  // resetting under a mounted view is a React update outside `act`. RTL's auto-cleanup is
  // registered at import time and vitest runs `afterEach` in reverse order, so it would
  // otherwise fire after this hook rather than before it.
  cleanup();
  __resetServicesForTest();
  vi.restoreAllMocks();
});

describe('useResultViewerBridge', () => {
  it('reads the handed-down record and reaches the view contract', async () => {
    await renderBridge();
    expect(captured.controller).not.toBeNull();
    expect(captured.controller!.tab).toBe(TAB);
    // Passthrough.
    expect(captured.controller!.needsTitleBarTopPadding).toBe(true);
  });

  it('re-renders the memo view on a NEW record but NOT on the same record (identity dedupe)', async () => {
    const { tabSignal } = await renderBridge();
    const afterMount = captured.renders;
    // A same-identity record dedupes (olas `use` Object.is), so there is no controller move and the
    // memo'd view does not re-render. Driving the handed-down signal replaces a `tab` prop
    // rerender.
    act(() => tabSignal.set(TAB));
    expect(captured.renders).toBe(afterMount);
    act(() => tabSignal.set(TAB_2));
    expect(captured.renders).toBeGreaterThan(afterMount);
    expect(captured.controller!.tab).toBe(TAB_2);
  });

  it('solo `currentView`: onViewChange moves it and fires setViewType', async () => {
    await renderBridge();
    const before = captured.renders;
    act(() => captured.controller!.onViewChange('tree' as never));
    expect(captured.controller!.currentView).toBe('tree');
    expect(captured.renders).toBeGreaterThan(before);
    expect(setViewTypeMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'tab1', viewType: 'tree' }),
      expect.anything()
    );
  });

  it('the codegen write: onEditDocument reaches tab.addQuery (no allowAutorun)', async () => {
    await renderBridge();
    await act(async () => {
      captured.controller!.onEditDocument(0, DOC_A);
      // The write formats the code first, so the procedure lands a microtask later.
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(addTabMutate).toHaveBeenCalledTimes(1);
    const input = addTabMutate.mock.calls[0]![0];
    expect(input['title']).toBe('Edit Document');
    expect(input).not.toHaveProperty('allowAutorun');
  });

  it('command `confirmDelete` (JSX details) + executeGenerated', async () => {
    await renderBridge();
    // Delete Document as the menu runs it: the row of the result actions.
    const actions = captured.controller!.resultActions;
    const target = actions.target('row', { row: { index: 0, document: DOC_A } });
    const row = actions
      .sections(target)
      .flatMap((section) => section.items)
      .find((item) => item.id === 'delete-document')!;
    await act(async () => {
      await row.onClick?.();
    });
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    const opts = confirmSpy.mock.calls[0]![0];
    expect(isValidElement(opts.details)).toBe(true); // DeleteConfirmDetails JSX
    // A liveness check on the flow, not the bridge's own contract: the controller owns this write.
    expect(setDataCalls.length).toBeGreaterThan(0);
    expect(executeGeneratedMutate).toHaveBeenCalled();
  });

  it('THE FLIP: defaultResultView resolves from the olas query; the write hits the client', async () => {
    await renderBridge();
    await act(async () => {
      await flush();
    });
    expect(captured.controller!.defaultResultView).toBe('table');
    act(() => captured.controller!.onSetDefaultResultView('tree'));
    expect(setDefaultResultViewMutate).toHaveBeenCalledWith({ view: 'tree' }, expect.anything());
  });

  it('escape-exit-fullscreen: the bridge window listener fires the parent callback', async () => {
    const onFs = vi.fn();
    await renderBridge({ resultFullscreen: 'window', onResultFullscreenChange: onFs });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onFs).toHaveBeenCalledWith(null);
  });

  it('does NOT exit fullscreen on Escape when not window-fullscreen', async () => {
    const onFs = vi.fn();
    await renderBridge({ resultFullscreen: 'tab', onResultFullscreenChange: onFs });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onFs).not.toHaveBeenCalled();
  });

  it('tips: construction shows the table-view tip', async () => {
    await renderBridge();
    expect(tipsShow).toHaveBeenCalledWith('result-table-view');
  });

  it('settlement solo `isLoadingMore`: onLoadMore flips it true, then false on settle', async () => {
    await renderBridge();
    act(() => captured.controller!.onLoadMore(500));
    expect(captured.controller!.isLoadingMore).toBe(true);
    await act(async () => {
      await flush();
    });
    expect(captured.controller!.isLoadingMore).toBe(false);
  });

  it('settlement solo `isSaving`: true while executeGenerated is in flight, false on settle', async () => {
    let release: (() => void) | undefined;
    executeGeneratedMutate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ success: true });
        })
    );
    await renderBridge();
    await act(async () => {
      captured.controller!.onValueEdit('doc[0].name', 'Alice');
      captured.controller!.onEditValueChange('New');
      void captured.controller!.onSaveAndClose(); // hangs on executeGenerated
      await Promise.resolve();
    });
    expect(captured.controller!.isSaving).toBe(true);
    await act(async () => {
      release?.();
      await flush();
    });
    expect(captured.controller!.isSaving).toBe(false);
  });

  it('conditional solo `execElapsed` (executing): the ticker MOVES it through the memo', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      await renderBridge({ tab: EXECUTING_TAB });
      expect(captured.controller!.execElapsed).toBe('0.0');
      // A later tick moving execElapsed ALONE must propagate: the initial memo compute reads the
      // seed regardless of deps, and dropping the dep freezes this SUBSEQUENT move.
      act(() => vi.advanceTimersByTime(500));
      expect(captured.controller!.execElapsed).toBe('0.5');
    } finally {
      vi.useRealTimers();
    }
  });

  it('feature-visibility reaches the view (showResultHeader + supportedViews co-mover cluster)', async () => {
    // NOT a dep-isolation gate: any `featureVisibility.set` re-mints `supportedViews` (a fresh
    // filtered array) AND can flip `showResultHeader`, so the two ALWAYS co-move on a toggle, and
    // dropping either stays green because the other re-mints the memo. This pins the push-through:
    // the feature signal reaches the view contract reactively.
    await renderBridge();
    expect(captured.controller!.showResultHeader).toBe(true);
    expect(captured.controller!.supportedViews).toContain(ViewType.TABLE);
    act(() => publishFeatureVisibility({ resultHeader: false }));
    expect(captured.controller!.showResultHeader).toBe(false);
    act(() => publishFeatureVisibility({ [resultViewFeatureId(ViewType.TABLE)]: false }));
    expect(captured.controller!.supportedViews).not.toContain(ViewType.TABLE);
  });

  it('pushes the size gauge before paint and the delete command after it, and nothing else', () => {
    const file = readRendererFile('results/resultViewer.bridge.ts');
    // The record, fullscreen, schemas, connection name and write protection are computeds the
    // controller reads itself, so no push carries them. A push that comes back is a new entry
    // here, with its phase: `isSmall` seeds `TableView`'s member, so it lands before paint.
    const pushes = file.calls.filter((name) => /^api\.set\w+$/.test(name)).sort();
    expect(pushes).toEqual(['api.setConfirmDelete', 'api.setIsSmall']);
    expect(pushPhaseOf(file, 'api.setIsSmall(')).toBe('layout');
    expect(pushPhaseOf(file, 'api.setConfirmDelete(')).toBe('passive');
  });
});
