import { signal } from '@kontsedal/olas-core';
import type { ResultViewerController } from '@renderer/results/resultViewer.view.types';
import type { EditingState } from '@renderer/results/values/documentEdit';
import { ResultType, ViewType } from '@renderer/results/values/resultTypes';
import type { QueryTab } from '@shared/types';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { fakeResultActions } from '@tests/helpers/client/fakeResultActions';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface EditInputsProbeProps {
  currentType: string;
  value: unknown;
  error?: string;
  isSmall: boolean;
  isSaving: boolean;
  enumValues?: string[];
  onTypeChange: (type: never) => void;
  onValueChange: (value: unknown) => void;
  onKeyDown: (event: { key: string }) => void;
}

interface HeaderProbeProps {
  documentCount: number;
  supportedViews: string[];
  currentView: string;
  onViewChange: (view: never) => void;
  isSmall: boolean;
  hasMore?: boolean;
  resultIsIterable?: boolean;
  [key: string]: unknown;
}

const mocks = vi.hoisted(() => ({
  resizeCallback: null as ResizeObserverCallback | null,
  resizeDisconnect: vi.fn(),
  resizeObserved: [] as Element[],
  height: 500,
  width: 800,
  headers: [] as HeaderProbeProps[],
  editInputs: [] as EditInputsProbeProps[],
  logs: [] as unknown[],
  pagination: [] as Array<Record<string, unknown>>,
  monaco: [] as Array<Record<string, unknown>>,
  tree: [] as Array<Record<string, unknown>>,
  table: [] as Array<Record<string, unknown>>,
  raw: [] as Array<Record<string, unknown>>,
  explain: [] as Array<Record<string, unknown>>,
  visual: [] as Array<Record<string, unknown>>,
  chart: [] as Array<Record<string, unknown>>
}));

vi.mock('@renderer/components/errorBoundary', () => ({
  InlineError: ({
    error,
    title,
    tone,
    icon
  }: {
    error: string;
    title: string;
    tone?: string;
    icon?: unknown;
  }) =>
    React.createElement(
      'div',
      { role: 'alert', 'data-tone': tone ?? 'error', 'data-icon': icon ? 'given' : 'default' },
      `${title}:${error}`
    )
}));

vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: (props: Record<string, unknown>) => {
    mocks.monaco.push(props);
    return React.createElement('pre', { 'data-testid': 'monaco' }, String(props['value']));
  }
}));

vi.mock('@renderer/primitives/feedback/loader', () => ({
  Loader: () => React.createElement('div', { 'data-testid': 'loader' })
}));

vi.mock('@renderer/results/components/edit/editInputs', () => ({
  EditInputs: (props: EditInputsProbeProps) => {
    mocks.editInputs.push(props);
    return React.createElement('div', { 'data-testid': 'edit-inputs' });
  }
}));

vi.mock('@renderer/results/components/logsPanel', () => ({
  LogsPanel: ({ logs }: { logs: unknown[] }) => {
    mocks.logs.push(logs);
    return React.createElement('div', { 'data-testid': 'logs-panel' });
  }
}));

vi.mock('@renderer/results/components/pagination', () => ({
  Pagination: (props: Record<string, unknown>) => {
    mocks.pagination.push(props);
    return React.createElement('div', { 'data-testid': 'pagination' });
  }
}));

vi.mock('@renderer/results/components/header/resultHeader', () => ({
  ResultHeader: (props: HeaderProbeProps) => {
    mocks.headers.push(props);
    return React.createElement('div', { 'data-testid': 'result-header' });
  }
}));

vi.mock('@renderer/results/views/chartView', () => ({
  ChartView: (props: Record<string, unknown>) => {
    mocks.chart.push(props);
    return React.createElement('div', { 'data-testid': 'chart-view' });
  }
}));

vi.mock('@renderer/results/views/explainView', () => ({
  AdvancedExplainView: (props: Record<string, unknown>) => {
    mocks.explain.push(props);
    return React.createElement('div', { 'data-testid': 'explain-view' });
  }
}));

vi.mock('@renderer/results/views/rawView', () => ({
  RawView: (props: Record<string, unknown>) => {
    mocks.raw.push(props);
    return React.createElement('div', { 'data-testid': 'raw-view' });
  }
}));

vi.mock('@renderer/results/views/tableView', async () => {
  const { CurrentResultViewer } = await import('@renderer/results/views/resultCommands');
  return {
    TableView: (props: Record<string, unknown>) => {
      mocks.table.push(props);
      // Whether the table would take the palette's `result.*` commands.
      const current = React.useContext(CurrentResultViewer);
      return React.createElement('div', {
        'data-testid': 'table-view',
        'data-current': String(current)
      });
    }
  };
});

vi.mock('@renderer/results/views/treeView', () => ({
  TreeView: (props: Record<string, unknown>) => {
    mocks.tree.push(props);
    return React.createElement('div', { 'data-testid': 'tree-view' });
  }
}));

vi.mock('@renderer/results/views/visualView', () => ({
  VisualView: (props: Record<string, unknown>) => {
    mocks.visual.push(props);
    return React.createElement('div', { 'data-testid': 'visual-view' });
  }
}));

import { ResultViewerView } from '@renderer/results/resultViewer.view';

const logs = [{ level: 'log', message: 'hello', ts: 1 }] as never;

function makeTab(resultOverrides: Record<string, unknown> = {}): QueryTab {
  return {
    id: 'query-1',
    type: 'query',
    title: 'Orders',
    order: 0,
    active: true,
    connectionId: 'connection-1',
    dbName: 'store',
    code: 'db.orders.find({})',
    pinnedColumns: ['_id'],
    tableConfig: { columns: [] } as never,
    treeConfig: { keyColWidth: 200 },
    result: {
      value: [
        { _id: '1', name: 'First' },
        { _id: '2', name: 'Second' }
      ],
      executionTimeMs: 12,
      connectionTimeMs: 3,
      collectionName: 'orders',
      hasMore: true,
      resultLimit: 100,
      chartConfig: { type: 'bar' } as never,
      logs,
      ...resultOverrides
    } as never
  };
}

const editingState = (overrides: Partial<EditingState> = {}): EditingState => ({
  path: 'doc[0].name',
  value: 'First',
  originalType: 'string',
  currentType: 'string',
  ...overrides
});

/** Real result actions over fakes. */
let fake = fakeResultActions();

/** The staged edits of a viewer with no draft: the band draws nothing. */
const NO_STAGING = {
  count: signal(0),
  stale: signal(false),
  busy: signal(false),
  copyDraft: vi.fn(),
  discard: vi.fn()
} as unknown as ResultViewerController['staging'];

/** No apply has run: no outcome line. */
const NO_APPLY = {
  flow: signal('idle'),
  outcome: signal(null),
  review: vi.fn(),
  applyNow: vi.fn(),
  stop: vi.fn(),
  dismissOutcome: vi.fn()
} as unknown as ResultViewerController['stagedApply'];

function makeController(overrides: Partial<ResultViewerController> = {}): ResultViewerController {
  const controller = makeControllerParts(overrides);
  // The views read the result with the draft over it; with no draft that is the result.
  return { ...controller, shownValue: overrides.shownValue ?? controller.tab.result?.value };
}

function makeControllerParts(
  overrides: Partial<ResultViewerController>
): Omit<ResultViewerController, 'shownValue'> {
  return {
    staging: NO_STAGING,
    stagedApply: NO_APPLY,
    draftMarks: new Map(),
    tab: makeTab(),
    resultType: ResultType.DOCUMENTS_LIST,
    supportedViews: [
      ViewType.TABLE,
      ViewType.TREE,
      ViewType.RAW,
      ViewType.VISUAL,
      ViewType.ADVANCED_EXPLAIN,
      ViewType.CHART
    ],
    showResultHeader: true,
    documentCount: 2,
    totalPages: 2,
    collectionName: 'orders',
    isEditable: true,
    currentView: ViewType.TABLE,
    viewApi: {} as never,
    exportApi: {} as never,
    onViewChange: vi.fn(),
    currentPage: 1,
    pageSize: 25,
    onPageChange: vi.fn(),
    onPageSizeChange: vi.fn(),
    isLoadingMore: false,
    onLoadMore: vi.fn(),
    onRunQuery: vi.fn(),
    resultFullscreen: null,
    onResultFullscreenChange: vi.fn(),
    isFullscreen: false,
    isWindowFullscreen: false,
    isWindowSmall: false,
    tabFullscreenTarget: null,
    editingState: null,
    isSaving: false,
    editingEnumValues: ['First', 'Second'],
    onValueEdit: vi.fn(),
    onEditTypeChange: vi.fn(),
    onEditValueChange: vi.fn(),
    onSaveAndClose: vi.fn(),
    onCancelEdit: vi.fn(),
    editLayer: {} as ResultViewerController['editLayer'],
    onEditHidden: vi.fn(),
    resultActions: fake.actions,
    resultGeneration: 'op-1',
    isCurrentTab: false,
    planHistory: null,
    onEditDocument: vi.fn(),
    onChartConfigSave: vi.fn(),
    onPinnedColumnsChange: vi.fn(),
    onTableConfigChange: vi.fn(),
    initialTreeConfig: { keyColWidth: 180 },
    onTreeConfigChange: vi.fn(),
    previewOpen: false,
    previewWidth: 300,
    previewDoc: null,
    previewDocIndex: null,
    onTogglePreview: vi.fn(),
    onPreviewWidthChange: vi.fn(),
    onFocusedDocChange: vi.fn(),
    defaultResultView: null,
    onSetDefaultResultView: vi.fn(),
    execElapsed: '',
    connectionName: 'Local',
    needsTitleBarTopPadding: false,
    isSmall: false,
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  fake = fakeResultActions();
  mocks.resizeCallback = null;
  mocks.resizeDisconnect = vi.fn();
  mocks.resizeObserved = [];
  mocks.height = 500;
  mocks.width = 800;
  mocks.headers = [];
  mocks.editInputs = [];
  mocks.logs = [];
  mocks.pagination = [];
  mocks.monaco = [];
  mocks.tree = [];
  mocks.table = [];
  mocks.raw = [];
  mocks.explain = [];
  mocks.visual = [];
  mocks.chart = [];

  class ResizeObserverMock {
    constructor(callback: ResizeObserverCallback) {
      mocks.resizeCallback = callback;
    }
    observe(node: Element) {
      mocks.resizeObserved.push(node);
    }
    disconnect() {
      mocks.resizeDisconnect();
    }
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverMock);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        x: 0,
        y: 0,
        width: mocks.width,
        height: mocks.height,
        top: 0,
        right: mocks.width,
        bottom: mocks.height,
        left: 0,
        toJSON: () => ({})
      }) as DOMRect
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ResultViewerView', () => {
  it('a stopped auto-run shows its text with a Run button, not a query error', () => {
    const text =
      'Auto-run stopped before a command that can change data. Press Run to run the query.';
    const onRunQuery = vi.fn();
    render(
      <ResultViewerView
        controller={makeController({
          tab: makeTab({ value: undefined, error: text, autoRunStopped: true }),
          onRunQuery
        })}
      />
    );
    expect(screen.getByTestId('auto-run-stopped')).toHaveTextContent(text);
    expect(screen.queryByText('Query Error')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(onRunQuery).toHaveBeenCalledTimes(1);
  });

  it('shows a run whose write may be saved as an unknown outcome, in the warning tone', () => {
    const text = 'Operation cancelled. It sent a write first, so some changes may be saved.';
    render(
      <ResultViewerView
        controller={makeController({
          tab: makeTab({ value: undefined, error: text, outcome: 'unknown' })
        })}
      />
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(`Unknown outcome:${text}`);
    expect(alert).toHaveAttribute('data-tone', 'warning');
    expect(alert).toHaveAttribute('data-icon', 'given');
  });

  it('renders executing, error, missing-result, and empty-array states', () => {
    const { rerender } = render(
      <ResultViewerView controller={makeController({ tab: makeTab({ executing: true }) })} />
    );
    expect(screen.getByTestId('loader')).toBeInTheDocument();
    expect(screen.queryByText(/s$/)).not.toBeInTheDocument();

    rerender(
      <ResultViewerView
        controller={makeController({
          tab: makeTab({ executing: true }),
          execElapsed: '2'
        })}
      />
    );
    expect(screen.getByText('2s')).toBeInTheDocument();

    rerender(
      <ResultViewerView
        controller={makeController({ tab: makeTab({ value: undefined, error: 'Bad query' }) })}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Query Error:Bad query');
    expect(screen.getByTestId('logs-panel')).toBeInTheDocument();

    rerender(
      <ResultViewerView controller={makeController({ tab: makeTab({ value: undefined }) })} />
    );
    expect(screen.getByText('Run a query to see results')).toBeInTheDocument();
    expect(screen.getByTestId('logs-panel')).toBeInTheDocument();

    rerender(
      <ResultViewerView
        controller={makeController({ tab: makeTab({ value: undefined, logs: undefined }) })}
      />
    );
    expect(screen.getByText('Run a query to see results')).toBeInTheDocument();
    expect(screen.queryByTestId('logs-panel')).not.toBeInTheDocument();

    const empty = makeController({ tab: makeTab({ value: [] }) });
    rerender(<ResultViewerView controller={empty} />);
    // The zero-result state restates the filter and says what to do. See
    // `components/emptyResult.tsx`.
    expect(screen.getByTestId('result-empty')).toHaveTextContent('No documents matched this query');
    expect(mocks.headers.at(-1)).toMatchObject({
      documentCount: 0,
      supportedViews: [],
      currentView: ViewType.TABLE
    });
    mocks.headers.at(-1)!.onViewChange(ViewType.TREE as never);

    rerender(
      <ResultViewerView
        controller={makeController({ showResultHeader: false, tab: makeTab({ value: [] }) })}
      />
    );
    expect(screen.queryByTestId('result-header')).not.toBeInTheDocument();
  });

  // Every falsy scalar a query can return is a real answer, not a missing one: a `countDocuments`
  // answering `0`, a `findOne` resolving `null`, a `$expr` coming back `false`, a projection down
  // to `''`. `detectResultType` maps these to `COUNT_RESULT` and `PRIMITIVE`, and `SUPPORTED_VIEWS`
  // gives those a `VisualView` with a `CountResultView` and a `PrimitiveResultView` inside it.
  it.each([
    ['a count of zero', 0, ResultType.COUNT_RESULT],
    ['a false scalar', false, ResultType.PRIMITIVE],
    ['an empty string', '', ResultType.PRIMITIVE],
    ['a null findOne', null, ResultType.PRIMITIVE]
  ])('renders %s rather than claiming nothing ran', (_label, value, resultType) => {
    render(
      <ResultViewerView
        controller={makeController({
          resultType,
          supportedViews: [ViewType.VISUAL],
          currentView: ViewType.VISUAL,
          tab: makeTab({ value })
        })}
      />
    );

    expect(screen.queryByText('Run a query to see results')).not.toBeInTheDocument();
    expect(screen.getByTestId('visual-view')).toBeInTheDocument();
    expect(mocks.visual.at(-1)).toMatchObject({ resultType });
  });

  it('hands the header the operation of the result shown, and null for none', () => {
    const { rerender } = render(
      <ResultViewerView controller={makeController({ tab: makeTab({ operationId: 'op-9' }) })} />
    );
    expect(mocks.headers.at(-1)?.['resultOperationId']).toBe('op-9');
    rerender(<ResultViewerView controller={makeController({ tab: makeTab() })} />);
    expect(mocks.headers.at(-1)?.['resultOperationId']).toBeNull();
  });

  it('still reports a query that has not run', () => {
    render(
      <ResultViewerView controller={makeController({ tab: makeTab({ value: undefined }) })} />
    );
    expect(screen.getByText('Run a query to see results')).toBeInTheDocument();
  });

  it('routes table, tree, raw, explain, visual, null, and unknown views', () => {
    const controller = makeController();
    const { rerender } = render(<ResultViewerView controller={controller} />);

    expect(screen.getByTestId('table-view')).toBeInTheDocument();
    expect(mocks.table.at(-1)).toMatchObject({
      api: controller.viewApi,
      isEditable: true,
      initialPinnedColumns: ['_id'],
      initialTableConfig: controller.tab.tableConfig,
      previewOpen: false,
      onEditDocument: controller.onEditDocument,
      resultActions: controller.resultActions,
      resultGeneration: 'op-1'
    });
    expect(mocks.headers.at(-1)).toMatchObject({
      documentCount: 2,
      currentView: ViewType.TABLE,
      isSmall: false,
      hasMore: true,
      resultIsIterable: true
    });
    expect(mocks.pagination.at(-1)).toMatchObject({
      currentPage: 1,
      totalPages: 2,
      pageSize: 25,
      totalItems: 2,
      isSmall: false
    });

    rerender(
      <ResultViewerView
        controller={makeController({
          currentView: ViewType.TREE,
          isSaving: true,
          collectionName: undefined
        })}
      />
    );
    // The menus run the result actions whatever the result; a row that cannot run says why.
    expect(mocks.tree.at(-1)).toMatchObject({
      isEditable: false,
      resultActions: expect.anything(),
      onEditDocument: expect.any(Function)
    });

    rerender(<ResultViewerView controller={makeController({ currentView: ViewType.RAW })} />);
    expect(mocks.raw.at(-1)).toMatchObject({ currentPage: 1, pageSize: 25 });

    const explain = makeController({
      currentView: ViewType.ADVANCED_EXPLAIN,
      resultType: ResultType.EXPLAIN_RESULT
    });
    rerender(<ResultViewerView controller={explain} />);
    expect(mocks.explain.at(-1)).toMatchObject({
      api: explain.viewApi,
      connectionId: 'connection-1',
      connectionName: 'Local',
      dbName: 'store',
      collectionName: 'orders',
      tabId: 'query-1'
    });
    expect(mocks.headers.at(-1)?.hasMore).toBe(false);

    rerender(<ResultViewerView controller={makeController({ currentView: ViewType.VISUAL })} />);
    expect(mocks.visual.at(-1)).toMatchObject({ resultType: ResultType.DOCUMENTS_LIST });

    rerender(<ResultViewerView controller={makeController({ currentView: null })} />);
    expect(screen.queryByTestId(/-view$/)).not.toBeInTheDocument();
    expect(mocks.headers.at(-1)?.currentView).toBe(ViewType.TABLE);

    rerender(
      <ResultViewerView controller={makeController({ currentView: 'unsupported' as never })} />
    );
    expect(screen.queryByTestId(/-view$/)).not.toBeInTheDocument();
  });

  it('mounts chart only when active and supported', async () => {
    const chart = makeController({ currentView: ViewType.CHART, isSmall: true });
    const { rerender } = render(<ResultViewerView controller={chart} />);
    // `ChartView` sits behind `React.lazy` (it was the only thing putting echarts in this chunk),
    // so it resolves a microtask after the first commit and the probe has to await it. Reading
    // `mocks.chart` synchronously would see the Suspense fallback and an empty array. The await
    // also keeps the `not.toBeInTheDocument()` assertion below honest: once the module has resolved
    // it renders synchronously, so the chart's absence there is the `supportedViews` gate and not a
    // pending import.
    await screen.findByTestId('chart-view');
    expect(mocks.chart.at(-1)).toMatchObject({
      api: chart.viewApi,
      chartConfig: chart.tab.result?.chartConfig,
      onConfigSave: chart.onChartConfigSave,
      isSmall: true
    });
    expect(screen.queryByTestId('pagination')).not.toBeInTheDocument();

    rerender(
      <ResultViewerView
        controller={makeController({
          currentView: ViewType.CHART,
          supportedViews: [ViewType.TABLE]
        })}
      />
    );
    expect(screen.queryByTestId('chart-view')).not.toBeInTheDocument();

    rerender(<ResultViewerView controller={makeController({ showResultHeader: false })} />);
    expect(screen.queryByTestId('result-header')).not.toBeInTheDocument();
    expect(screen.getByTestId('table-view')).toBeInTheDocument();
  });

  it('renders, edits, closes, serializes, and resizes the preview drawer', () => {
    const previewDoc = { _id: '1', name: 'First' };
    // The result holds the document at its position: Edit Document's rule finds it there.
    fake = fakeResultActions({ value: [{ _id: 'a' }, { _id: 'b' }, previewDoc] });
    const controller = makeController({
      previewOpen: true,
      previewDoc,
      previewDocIndex: 2
    });
    const { rerender, unmount } = render(<ResultViewerView controller={controller} />);

    expect(screen.getByText('Document 2')).toBeInTheDocument();
    expect(screen.getByTestId('monaco')).toHaveTextContent('"name": "First"');
    fireEvent.click(screen.getByTitle('Edit Document (Cmd/Ctrl+E)'));
    fireEvent.click(screen.getByTitle('Close (Cmd/Ctrl+I)'));
    expect(controller.onEditDocument).toHaveBeenCalledWith(2, previewDoc);
    expect(controller.onTogglePreview).toHaveBeenCalledOnce();

    // The divider is an ARIA splitter, so it is found by role.
    const resizer = screen.getByRole('separator', { name: 'Resize document preview' });
    fireEvent.pointerDown(resizer, { clientX: 500 });
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 450 }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 1000 }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: -100 }));
    window.dispatchEvent(new PointerEvent('pointerup'));
    expect(controller.onPreviewWidthChange).toHaveBeenNthCalledWith(1, 350);
    expect(controller.onPreviewWidthChange).toHaveBeenNthCalledWith(2, 200);
    expect(controller.onPreviewWidthChange).toHaveBeenNthCalledWith(3, 600);

    const noIndex = makeController({
      previewOpen: true,
      previewDoc,
      previewDocIndex: null
    });
    rerender(<ResultViewerView controller={noIndex} />);
    fireEvent.click(screen.getByTitle('Focus a row to preview'));
    expect(noIndex.onEditDocument).not.toHaveBeenCalled();
    expect(screen.getByText('Document 0')).toBeInTheDocument();

    rerender(
      <ResultViewerView controller={makeController({ previewOpen: true, previewDoc: null })} />
    );
    expect(screen.getByText('Focus a row to preview')).toBeInTheDocument();
    expect(screen.getByText(/Focus a row with the arrow keys/)).toBeInTheDocument();
    expect(screen.getByTitle('Focus a row to preview')).toBeDisabled();

    // A document with no `_id` cannot be edited, and the button says why.
    const noId = { name: 'orphan' };
    fake = fakeResultActions({ value: [noId] });
    rerender(
      <ResultViewerView
        controller={makeController({ previewOpen: true, previewDoc: noId, previewDocIndex: 0 })}
      />
    );
    expect(screen.getByTitle('This document has no _id')).toBeDisabled();

    const circular: Record<string, unknown> = { _id: 'circular' };
    circular['self'] = circular;
    rerender(
      <ResultViewerView controller={makeController({ previewOpen: true, previewDoc: circular })} />
    );
    expect(screen.getByTestId('monaco')).toHaveTextContent('[object Object]');

    rerender(
      <ResultViewerView
        controller={makeController({ currentView: ViewType.VISUAL, previewOpen: true })}
      />
    );
    expect(screen.queryByTitle('Close (Cmd/Ctrl+I)')).not.toBeInTheDocument();

    const staleDrag = makeController({ previewOpen: true, previewDoc });
    rerender(<ResultViewerView controller={staleDrag} />);
    const staleResizer = screen.getByRole('separator', { name: 'Resize document preview' });
    fireEvent.pointerDown(staleResizer, { clientX: 500 });
    unmount();
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 450 }));
    window.dispatchEvent(new PointerEvent('pointerup'));
    expect(staleDrag.onPreviewWidthChange).not.toHaveBeenCalled();
  });

  // There is no edit bar. The table and the tree take MongoDB's edit as `editLayer` and draw the
  // layer over the value; nothing edits over the result header.
  it('hands the table and the tree the edit layer, and draws no edit bar', () => {
    const table = makeController({ editingState: editingState() });
    const { rerender } = render(<ResultViewerView controller={table} />);
    expect(mocks.table.at(-1)?.['editLayer']).toBe(table.editLayer);
    expect(screen.queryByRole('group', { name: 'Edit name' })).toBeNull();
    expect(mocks.editInputs).toHaveLength(0);
    const tree = makeController({
      currentView: ViewType.TREE,
      editingState: editingState(),
      isSmall: true
    });
    rerender(<ResultViewerView controller={tree} />);
    expect(mocks.tree.at(-1)?.['editLayer']).toBe(tree.editLayer);
    // The tree's field takes the compact density too.
    expect(mocks.tree.at(-1)?.['isSmall']).toBe(true);
    expect(screen.queryByTestId('edit-bar')).toBeNull();
  });

  it('handles window and tab fullscreen portals', () => {
    const windowFullscreen = makeController({
      isWindowFullscreen: true,
      isSmall: true,
      needsTitleBarTopPadding: true,
      currentView: ViewType.TREE,
      editingState: editingState()
    });
    const { container, rerender } = render(<ResultViewerView controller={windowFullscreen} />);
    expect(container.querySelector('[data-testid="result-viewer"]')).toBeInTheDocument();
    expect(document.body.querySelector('.fixed.inset-0')).toBeInTheDocument();
    expect(document.body.querySelector('[data-tauri-drag-region]')).toBeInTheDocument();
    expect(mocks.headers.at(-1)?.isSmall).toBe(false);
    expect(mocks.pagination.at(-1)?.['isSmall']).toBe(false);

    const target = document.createElement('div');
    document.body.appendChild(target);
    const tabFullscreen = makeController({
      resultFullscreen: 'tab',
      tabFullscreenTarget: target,
      currentView: ViewType.TREE,
      editingState: editingState()
    });
    rerender(<ResultViewerView controller={tabFullscreen} />);
    expect(target.querySelector('[data-testid="tree-view"]')).toBeInTheDocument();
    expect(target.querySelector('[data-testid="result-header"]')).toBeInTheDocument();

    rerender(
      <ResultViewerView
        controller={makeController({ resultFullscreen: 'tab', tabFullscreenTarget: null })}
      />
    );
    expect(screen.getByTestId('table-view')).toBeInTheDocument();
  });

  // Window fullscreen covers the window, so a narrow window gets the compact header.
  it('takes the window width for the header and the pagination bar in window fullscreen', () => {
    render(
      <ResultViewerView
        controller={makeController({
          resultFullscreen: 'window',
          isWindowFullscreen: true,
          isWindowSmall: true,
          isSmall: false,
          currentView: ViewType.TREE
        })}
      />
    );
    expect(mocks.headers.at(-1)?.isSmall).toBe(true);
    expect(mocks.pagination.at(-1)?.['isSmall']).toBe(true);
  });

  // In fullscreen these states must not render in the panel under the tab's fullscreen overlay.
  describe('a state with no result to frame, in fullscreen', () => {
    const states: Array<[string, Record<string, unknown>, string]> = [
      ['a running query', { executing: true }, 'loader'],
      ['a failed query', { error: 'boom' }, 'result-error'],
      ['nothing run', { value: undefined }, 'logs-panel'],
      ['no documents', { value: [] }, 'result-header']
    ];

    it.each(states)('shows %s in the tab overlay, with an exit', (_name, result, testId) => {
      const target = document.createElement('div');
      document.body.appendChild(target);
      const onResultFullscreenChange = vi.fn();
      render(
        <ResultViewerView
          controller={makeController({
            tab: makeTab(result),
            resultFullscreen: 'tab',
            isFullscreen: true,
            tabFullscreenTarget: target,
            onResultFullscreenChange
          })}
        />
      );
      expect(target.querySelector(`[data-testid="${testId}"]`)).toBeInTheDocument();
      const exit = target.querySelector<HTMLButtonElement>('[data-testid="result-fullscreen-btn"]');
      expect(exit).not.toBeNull();
      fireEvent.click(exit!);
      expect(onResultFullscreenChange).toHaveBeenCalledWith(null);
      target.remove();
    });

    it('covers the window in window fullscreen', () => {
      render(
        <ResultViewerView
          controller={makeController({
            tab: makeTab({ executing: true }),
            resultFullscreen: 'window',
            isWindowFullscreen: true,
            isFullscreen: true
          })}
        />
      );
      const cover = document.body.querySelector('.fixed.inset-0');
      expect(cover?.querySelector('[data-testid="loader"]')).toBeInTheDocument();
      expect(cover?.querySelector('[title="Exit fullscreen (Esc)"]')).toBeInTheDocument();
    });

    it('shows the state as it is out of fullscreen', () => {
      render(
        <ResultViewerView controller={makeController({ tab: makeTab({ executing: true }) })} />
      );
      expect(screen.getByTestId('loader')).toBeInTheDocument();
      expect(screen.queryByTestId('result-fullscreen-btn')).toBeNull();
    });
  });

  it('reacts to collapsed, short, and normal panel heights', () => {
    const controller = makeController();
    render(<ResultViewerView controller={controller} />);
    expect(mocks.resizeObserved).toHaveLength(1);

    mocks.height = 20;
    act(() => mocks.resizeCallback?.([] as never, {} as never));
    expect(screen.getByText('2 results')).toBeInTheDocument();
    expect(screen.queryByTestId('result-header')).not.toBeInTheDocument();
    expect(screen.queryByTestId('logs-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('table-view')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pagination')).not.toBeInTheDocument();

    mocks.height = 50;
    act(() => mocks.resizeCallback?.([] as never, {} as never));
    expect(screen.getByTestId('result-header')).toBeInTheDocument();
    expect(screen.getByTestId('table-view')).toBeInTheDocument();
    expect(screen.queryByTestId('pagination')).not.toBeInTheDocument();

    mocks.height = 120;
    act(() => mocks.resizeCallback?.([] as never, {} as never));
    expect(screen.getByTestId('pagination')).toBeInTheDocument();
  });

  // The drawer divider answers the keyboard, not only the mouse. Left GROWS the drawer, matching
  // the drag: the handle sits on its left edge.
  it('resizes the preview drawer from the keyboard', () => {
    const controller = makeController({
      previewOpen: true,
      previewDoc: { _id: 'a' },
      previewWidth: 400
    });
    render(<ResultViewerView controller={controller} />);
    const handle = screen.getByRole('separator', { name: 'Resize document preview' });

    expect(handle).toHaveAttribute('aria-valuenow', '400');
    expect(handle).toHaveAttribute('aria-valuemin', '200');

    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(controller.onPreviewWidthChange).toHaveBeenLastCalledWith(416);
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(controller.onPreviewWidthChange).toHaveBeenLastCalledWith(384);
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    expect(controller.onPreviewWidthChange).toHaveBeenLastCalledWith(448);
    fireEvent.keyDown(handle, { key: 'Home' });
    expect(controller.onPreviewWidthChange).toHaveBeenLastCalledWith(200);

    vi.mocked(controller.onPreviewWidthChange).mockClear();
    fireEvent.keyDown(handle, { key: 'a' });
    expect(controller.onPreviewWidthChange).not.toHaveBeenCalled();
  });
});

describe('ResultViewerView — the current tab’s view takes the result commands', () => {
  it('tells the table whether its tab is the current one', () => {
    const { rerender } = render(
      <ResultViewerView
        controller={makeController({ currentView: ViewType.TABLE, isCurrentTab: false })}
      />
    );
    expect(screen.getByTestId('table-view')).toHaveAttribute('data-current', 'false');

    rerender(
      <ResultViewerView
        controller={makeController({ currentView: ViewType.TABLE, isCurrentTab: true })}
      />
    );
    expect(screen.getByTestId('table-view')).toHaveAttribute('data-current', 'true');
  });
});
