/**
 * Row selection across a remount of the whole result-viewer subtree. A cross-panel move remounts
 * the hub too, so every one of its pushes fires again (`setData`, `setCurrentPage`,
 * `setPageSize`, `setIsSmall`, the pushed commands), and the hub owns the `views` collection the
 * table member lives in. One hub session sits above the boundary; the real `ResultViewer` (with
 * the real `TableView`) is unmounted and mounted again over the same api.
 *
 * Mocks follow `resultViewer.bridge.client.test.tsx`, except the view itself, which is real here. The
 * virtualizer and `VirtualRow` are stubbed because real rows need layout.
 */
import { type CtrlApi, signal } from '@kontsedal/olas-core';
import type { QueryTab, ResultFullscreenMode } from '@shared/types';
import { act, cleanup, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ tipsShow: vi.fn() }));

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: opts.count }, (_, i) => ({ index: i, key: i, size: 26, start: i * 26 })),
    getTotalSize: () => opts.count * 26,
    scrollToIndex: () => {},
    measure: () => {}
  })
}));

vi.mock('@renderer/results/views/tableView/virtualRow', () => ({
  VirtualRow: ({ index }: { index: number }) => <div data-testid="virtual-row" data-index={index} />
}));

vi.mock('@renderer/editor/formatCode', () => ({ formatCode: async (code: string) => code }));

vi.mock('@renderer/platform/client', async () => ({
  trpcClient: {
    connectionTree: {
      getDbSchemas: { query: async () => [] }
    },
    providerProfiles: (await import('@tests/helpers/client/fakeProfiles')).fakeProfileRoutes(() => [
      { id: 'conn1', name: 'Test', writeProtection: { enabled: false } }
    ]),
    tab: {
      setViewType: { mutate: async () => ({}) },
      setPinnedColumns: { mutate: async () => ({}) },
      setTableConfig: { mutate: async () => ({}) },
      setTreeConfig: { mutate: async () => ({}) },
      setPreviewDrawer: { mutate: async () => ({}) },
      setPageSize: { mutate: async () => ({}) },
      saveChartConfig: { mutate: async () => ({}) },
      execute: { mutate: async () => ({}) },
      executeGenerated: { mutate: async () => ({ success: true }) },
      addQuery: { mutate: async () => ({ id: 'generated-tab' }) }
    },
    uiState: {
      getDefaultResultView: { query: async () => 'table' },
      setDefaultResultView: { mutate: async () => ({}) }
    }
  }
}));

vi.mock('@renderer/features/modals/prompts/confirmModal', () => ({
  useConfirm: () => async () => true
}));
vi.mock('@renderer/hooks/usePlatformInsets', () => ({
  usePlatformInsets: () => ({
    needsTitleBarTopPadding: false,
    isFullscreen: false,
    needsTrafficLightInset: false
  })
}));
vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  useModals: () => ({ openModal: vi.fn(), closeModal: vi.fn() })
}));
vi.mock('@renderer/components/toast', async (orig) => ({
  ...(await orig<typeof import('@renderer/components/toast')>()),
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() })
}));
vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({ getKeys: () => [] as string[], registerCommand: () => () => {} })
}));

import {
  __resetServicesForTest,
  registerTipsService,
  registerToastService
} from '@renderer/platform/services';
import type { DocumentSelectionState } from '@renderer/results/documentSelection';
import { ResultViewer } from '@renderer/results/index';
import { resultViewerController } from '@renderer/results/resultViewer.controller';
import { ViewType } from '@renderer/results/values/resultTypes';
import { testHarness } from '@tests/helpers/client/testing';
import { useSession } from '@tests/helpers/client/useSession';

const DOC_A = { _id: { $oid: 'a' }, name: 'alpha' };
const DOC_B = { _id: { $oid: 'b' }, name: 'beta' };
const TAB = {
  id: 'tab1',
  type: 'query',
  title: 'Selection Tab',
  connectionId: 'conn1',
  dbName: 'testdb',
  order: 0,
  active: true,
  code: 'db.collection("users").find()',
  viewType: 'table',
  result: { value: [DOC_A, DOC_B], collectionName: 'users' }
} as unknown as QueryTab;

let capturedApi: CtrlApi<typeof resultViewerController> = null as never;

/**
 * The query-tab member, in miniature: it owns the hub's session, and the subtree below it is what
 * a move unmounts and mounts again.
 */
function Harness({ mounted }: { mounted: boolean }) {
  const api = useSession(resultViewerController, {
    tab: tabSignal,
    record: recordSignal,
    resultFullscreen: fsSignal,
    onResultFullscreenChange: () => {}
  });
  if (api === null) return null;
  capturedApi = api;
  return mounted ? <ResultViewer api={api} tabFullscreenTarget={null} isSmall={false} /> : null;
}

const tabSignal = signal<QueryTab>(TAB);
const recordSignal = signal<QueryTab | null>(TAB);
const fsSignal = signal<ResultFullscreenMode | null>(null);

/** The table view's member, off the hub's own collection. */
function tableSelection(): DocumentSelectionState {
  const member = capturedApi.views.items.peek().find((m) => m.key === ViewType.TABLE)?.api as
    | { selection: DocumentSelectionState }
    | undefined;
  if (!member) throw new Error('no table member — the hub is not on the table view');
  return member.selection;
}

/**
 * The provider tree inside `StrictMode`, as the app runs it. React 19's StrictMode re-runs passive
 * effects through a disconnect/reconnect, which would turn a "clear on a page change" effect into
 * a clear on arrival in the new panel.
 */
function strictWrapper(Wrapper: React.ComponentType<{ children: React.ReactNode }>) {
  return function StrictWrapper({ children }: { children: React.ReactNode }) {
    return (
      <StrictMode>
        <Wrapper>{children}</Wrapper>
      </StrictMode>
    );
  };
}

function selectionBarText(): string | null {
  return screen.queryByTestId('selection-bar')?.textContent ?? null;
}

beforeEach(() => {
  __resetServicesForTest();
  registerToastService({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() });
  registerTipsService({ show: H.tipsShow });
  tabSignal.set(TAB);
  recordSignal.set(TAB);
  fsSignal.set(null);
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
});

afterEach(() => {
  // Unmount before resetting the module-level service signals: writing them under a mounted
  // subtree is a React update outside `act`. RTL's auto-cleanup is registered at import time
  // and vitest stacks `afterEach` in reverse, so it fires after this hook rather than before.
  cleanup();
  __resetServicesForTest();
});

describe('the result viewer — a selection survives a remount of the whole subtree', () => {
  it('keeps the table’s selected rows across the remount a panel move performs', async () => {
    const harness = testHarness();
    const view = render(<Harness mounted />, { wrapper: strictWrapper(harness.wrapper) });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    // The hub settled on the table view (the tab's persisted `viewType`), and its member exists.
    expect(capturedApi.currentView.peek()).toBe(ViewType.TABLE);
    await act(async () => {
      tableSelection().add(0);
      tableSelection().add(1);
    });
    expect(selectionBarText()).toContain('2 rows selected');

    // The move: the subtree goes…
    await act(async () => {
      view.rerender(<Harness mounted={false} />);
    });
    expect(screen.queryByTestId('selection-bar')).toBeNull();

    // …and comes back in the other panel, with every one of the hub's pushes firing again.
    await act(async () => {
      view.rerender(<Harness mounted />);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect([...tableSelection().selected.peek()]).toEqual([0, 1]);
    expect(selectionBarText()).toContain('2 rows selected');
  });

  it('keeps them when the tab RECORD is refetched, which is what a move also causes', async () => {
    const harness = testHarness();
    render(<Harness mounted />, { wrapper: strictWrapper(harness.wrapper) });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      tableSelection().add(0);
    });
    expect(selectionBarText()).toContain('1 row selected');

    // `moveTabToPanel` broadcasts `workspace:invalidate`, so the tab record comes back as a NEW
    // object with a NEW `result.value` array — equal content, fresh identity. That is what the
    // hub's view-reset effect calls a changed result.
    const refetched = {
      ...(TAB as object),
      result: { value: [{ ...DOC_A }, { ...DOC_B }], collectionName: 'users' }
    } as unknown as QueryTab;
    await act(async () => {
      tabSignal.set(refetched);
      recordSignal.set(refetched);
      await new Promise((r) => setTimeout(r, 0));
    });

    expect([...tableSelection().selected.peek()]).toEqual([0]);
    expect(selectionBarText()).toContain('1 row selected');
  });

  it('keeps them when the record is refetched WHILE the subtree is remounting', async () => {
    const harness = testHarness();
    const view = render(<Harness mounted />, { wrapper: strictWrapper(harness.wrapper) });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      tableSelection().add(1);
    });
    expect(selectionBarText()).toContain('1 row selected');

    // The two halves of a real move, in the order the app produces them: the optimistic shell
    // patch unmounts the subtree, then the invalidation's refetch lands, then the target panel
    // mounts it again.
    const refetched = {
      ...(TAB as object),
      result: { value: [{ ...DOC_A }, { ...DOC_B }], collectionName: 'users' }
    } as unknown as QueryTab;
    await act(async () => {
      view.rerender(<Harness mounted={false} />);
    });
    await act(async () => {
      tabSignal.set(refetched);
      recordSignal.set(refetched);
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      view.rerender(<Harness mounted />);
      await new Promise((r) => setTimeout(r, 0));
    });

    expect([...tableSelection().selected.peek()]).toEqual([1]);
    expect(selectionBarText()).toContain('1 row selected');
  });
});
