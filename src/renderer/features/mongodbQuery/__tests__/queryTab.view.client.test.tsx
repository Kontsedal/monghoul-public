import type {
  QueryTabController,
  SchemaBannerState
} from '@renderer/features/mongodbQuery/queryTab.types';
import type { QueryTab } from '@shared/types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface EditorProbeProps {
  tabId: string;
  code: string;
  dbSchemas: unknown[];
  onChange: (code: string) => void;
  onCollectionsDetected?: (names: string[]) => void;
}

interface GroupProbeProps {
  orientation: string;
  style: React.CSSProperties;
  groupRef: unknown;
  onLayoutChanged: (layout: Record<string, number>, meta: { isUserInteraction: boolean }) => void;
  children: React.ReactNode;
}

interface PanelProbeProps {
  id: string;
  panelRef?: unknown;
  defaultSize?: string;
  minSize: string;
  maxSize: string;
  children: React.ReactNode;
}

const mocks = vi.hoisted(() => ({
  editorCode: '',
  editorProps: [] as EditorProbeProps[],
  builderProps: [] as Array<Record<string, unknown>>,
  resultProps: [] as Array<Record<string, unknown>>,
  groupRef: {
    current: { setLayout: vi.fn() } as null | { setLayout: ReturnType<typeof vi.fn> }
  },
  panelRef: { current: null as unknown },
  groupProps: null as GroupProbeProps | null,
  panelProps: [] as PanelProbeProps[],
  separatorProps: null as React.HTMLAttributes<HTMLDivElement> | null
}));

// Two mocks, because the view takes these from two modules rather than from the
// `@renderer/editor` barrel (the barrel would put Monaco on the path to a rendered result; see
// `src/renderer/editor/lazy.tsx`). The editor stub has to be `LazyEditor`, since that is the
// name the view renders; stubbing the real `Editor` would leave the lazy wrapper in place and the
// probe below would never see a prop.
vi.mock('@renderer/editor/lazy', () => ({
  LazyEditor: (props: EditorProbeProps) => {
    mocks.editorProps.push(props);
    return React.createElement('div', { 'data-testid': 'editor' });
  },
  LazyMonacoViewer: (props: { value: string }) =>
    React.createElement('pre', { 'data-testid': 'viewer' }, props.value)
}));

// Spread-then-override rather than a bare object: `codeStore` also exports the setters, and other
// modules in this render tree call them.
vi.mock('@renderer/editor/codeStore', async () => ({
  ...(await vi.importActual<object>('@renderer/editor/codeStore')),
  getEditorCode: () => mocks.editorCode
}));

vi.mock('@renderer/primitives/feedback/loader', () => ({
  Loader: () => React.createElement('div', { 'data-testid': 'loader' })
}));

vi.mock('react-resizable-panels', () => ({
  useGroupRef: () => mocks.groupRef,
  usePanelRef: () => mocks.panelRef,
  Group: (props: GroupProbeProps) => {
    mocks.groupProps = props;
    return React.createElement('div', { 'data-testid': 'panel-group' }, props.children);
  },
  Panel: (props: PanelProbeProps) => {
    mocks.panelProps.push(props);
    return React.createElement('section', { 'data-testid': props.id }, props.children);
  },
  Separator: (props: React.HTMLAttributes<HTMLDivElement>) => {
    mocks.separatorProps = props;
    return React.createElement('div', { ...props, 'data-testid': 'separator' });
  }
}));

vi.mock('@renderer/features/mongodbQuery/aggregationBuilder', () => ({
  AggregationBuilder: (props: Record<string, unknown>) => {
    mocks.builderProps.push(props);
    return React.createElement('div', { 'data-testid': 'aggregation-builder' });
  }
}));

vi.mock('@renderer/results', () => ({
  ResultViewer: (props: Record<string, unknown>) => {
    mocks.resultProps.push(props);
    return React.createElement('div', { 'data-testid': 'result-viewer' });
  }
}));

// The review banner attaches to the olas root, which this view test has no tree for. Its own
// tests own what it renders; what matters here is that the view mounts it above the split.
// The conflict banner attaches to the tab's member, which needs a root.
vi.mock('@renderer/features/mongodbQuery/components/codeConflictBanner', () => ({
  CodeConflictBanner: () => null
}));
vi.mock('@renderer/features/mongodbQuery/components/connectionUnavailableBanner', () => ({
  ConnectionUnavailableBanner: () => null
}));
vi.mock('@renderer/features/mongodbQuery/reviewBanner', () => ({
  ReviewBanner: (props: Record<string, unknown>) =>
    React.createElement('div', { 'data-testid': 'review-banner-stub', 'data-tab': props['tabId'] })
}));

import { QueryTabView } from '@renderer/features/mongodbQuery/queryTab.view';

function makeTab(overrides: Partial<QueryTab> = {}): QueryTab {
  return {
    id: 'query-1',
    type: 'query',
    title: 'Orders',
    order: 0,
    active: true,
    connectionId: 'connection-1',
    dbName: 'store',
    code: 'db.orders.find({})',
    result: { value: [], collectionName: 'orders' },
    builderStages: [
      { id: 'stage-1', operator: '$match', body: '{}', enabled: true, collapsed: false }
    ],
    builderCollectionName: 'orders',
    ...overrides
  };
}

function makeBanner(overrides: Partial<SchemaBannerState> = {}): SchemaBannerState {
  return {
    show: false,
    running: [],
    elapsedSeconds: 0,
    missing: [],
    failures: {},
    stale: [],
    empty: [],
    onAnalyze: vi.fn(),
    onOpenSchema: vi.fn(),
    onDismiss: vi.fn(),
    onCancel: vi.fn(),
    ...overrides
  };
}

const NO_HINTS: QueryTabController['relationshipHints'] = [];

function makeController(overrides: Partial<QueryTabController> = {}): QueryTabController {
  return {
    isLoading: false,
    isError: false,
    queryTab: makeTab(),
    code: 'db.orders.find({})',
    editorMode: 'code',
    aggregationBuilderApi: null,
    onEditorModeChange: vi.fn(),
    onCodeChange: vi.fn(),
    onCopyQuery: vi.fn(),
    onCollectionsDetected: vi.fn(),
    dbSchemas: [],
    // One array, as the controller's `NO_HINTS` is: a new one each call would defeat the memo.
    relationshipHints: NO_HINTS,
    schemaBanner: makeBanner(),
    resultFullscreen: null,
    isResultSmall: false,
    isTooNarrowForContent: false,
    executorRef: vi.fn(),
    overlayEl: null,
    overlayRef: vi.fn(),
    savedSplitSize: undefined,
    onLayoutChange: vi.fn(),
    resultViewer: {} as never,
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.editorCode = '';
  mocks.editorProps = [];
  mocks.builderProps = [];
  mocks.resultProps = [];
  mocks.groupRef.current = { setLayout: vi.fn() };
  mocks.panelRef.current = null;
  mocks.groupProps = null;
  mocks.panelProps = [];
  mocks.separatorProps = null;
});

describe('QueryTabView', () => {
  it('shows a tab a newer version saved as the notice and its code, with no editor', () => {
    const controller = makeController({
      queryTab: makeTab({ payloadUnavailable: true, code: 'db.x.find()', connectionId: '' })
    });
    render(<QueryTabView controller={controller} tabId="query-1" />);

    expect(screen.getByRole('status')).toHaveTextContent('saved by a newer version of Monghoul');
    expect(screen.getByTestId('viewer')).toHaveTextContent('db.x.find()');
    expect(screen.queryByTestId('editor')).toBeNull();
    fireEvent.click(screen.getByTestId('unavailable-copy'));
    expect(controller.onCopyQuery).toHaveBeenCalledTimes(1);
  });

  it('renders loading and missing-tab states with the executor ref', () => {
    const loading = makeController({ isLoading: true });
    const { rerender } = render(<QueryTabView controller={loading} tabId="query-1" />);
    expect(screen.getByTestId('loader')).toBeInTheDocument();
    expect(loading.executorRef).toHaveBeenCalledWith(expect.any(HTMLDivElement));

    const failed = makeController({ isError: true });
    rerender(<QueryTabView controller={failed} tabId="query-1" />);
    expect(screen.getByText('Tab not found')).toBeInTheDocument();

    rerender(<QueryTabView controller={makeController({ queryTab: null })} tabId="query-1" />);
    expect(screen.getByText('Tab not found')).toBeInTheDocument();
  });

  it('wires code mode, panel layout and memoized editor props', () => {
    const schemas: QueryTabController['dbSchemas'] = [];
    const controller = makeController({ savedSplitSize: 40, dbSchemas: schemas });
    const { rerender } = render(<QueryTabView controller={controller} tabId="query-1" />);

    expect(mocks.groupRef.current?.setLayout).toHaveBeenCalledWith({
      'editor-panel': 40,
      'result-panel': 60
    });
    expect(mocks.groupProps).toMatchObject({ orientation: 'vertical' });
    // Only a drag is the user's height; a fit or a restore is not saved.
    mocks.groupProps!.onLayoutChanged(
      { 'editor-panel': 30, 'result-panel': 70 },
      { isUserInteraction: false }
    );
    expect(controller.onLayoutChange).not.toHaveBeenCalled();
    mocks.groupProps!.onLayoutChanged(
      { 'editor-panel': 35, 'result-panel': 65 },
      { isUserInteraction: true }
    );
    expect(controller.onLayoutChange).toHaveBeenCalledWith({
      'editor-panel': 35,
      'result-panel': 65
    });
    expect(mocks.panelProps[0]).toMatchObject({
      id: 'editor-panel',
      defaultSize: '40%',
      minSize: '0%',
      maxSize: '100%'
    });
    expect(mocks.editorProps[0]).toMatchObject({
      tabId: 'query-1',
      code: 'db.orders.find({})',
      dbSchemas: schemas
    });
    mocks.editorProps[0]!.onChange('db.users.find({})');
    mocks.editorProps[0]!.onCollectionsDetected?.(['users']);
    expect(controller.onCodeChange).toHaveBeenCalledWith('db.users.find({})');
    expect(controller.onCollectionsDetected).toHaveBeenCalledWith(['users']);
    expect(mocks.resultProps[0]).toMatchObject({
      api: controller.resultViewer,
      tabFullscreenTarget: null,
      isSmall: false
    });

    // The separator's hover feedback is a `hover:bg-primary` utility, so there is no handler to
    // call. A class is the styling mechanism, which this file's other cases deliberately do not
    // pin.
    expect(mocks.separatorProps?.onMouseEnter).toBeUndefined();
    expect(mocks.separatorProps?.onMouseLeave).toBeUndefined();

    rerender(
      <QueryTabView
        controller={makeController({ code: 'changed', savedSplitSize: 40, dbSchemas: schemas })}
        tabId="query-1"
      />
    );
    expect(mocks.editorProps).toHaveLength(1);

    mocks.editorCode = 'buffered code';
    const nextSchemas: QueryTabController['dbSchemas'] = [];
    rerender(
      <QueryTabView
        controller={makeController({ savedSplitSize: 40, dbSchemas: nextSchemas })}
        tabId="query-1"
      />
    );
    expect(mocks.editorProps.at(-1)).toMatchObject({
      code: 'buffered code',
      dbSchemas: nextSchemas
    });

    rerender(
      <QueryTabView
        controller={makeController({ savedSplitSize: 40, dbSchemas: nextSchemas })}
        tabId="query-2"
      />
    );
    expect(mocks.editorProps.at(-1)).toMatchObject({ tabId: 'query-2' });
  });

  it('handles missing layout handles and tab fullscreen result placement', () => {
    mocks.groupRef.current = null;
    const withoutHandle = makeController({ savedSplitSize: 30 });
    const { rerender } = render(<QueryTabView controller={withoutHandle} tabId="query-1" />);
    expect(screen.getByTestId('separator')).toBeInTheDocument();

    const setLayout = vi.fn();
    mocks.groupRef.current = { setLayout };
    const overlayTarget = document.createElement('div');
    const fullscreen = makeController({
      resultFullscreen: 'tab',
      savedSplitSize: 30,
      overlayEl: overlayTarget,
      isResultSmall: true
    });
    rerender(<QueryTabView controller={fullscreen} tabId="query-1" />);

    expect(setLayout).not.toHaveBeenCalled();
    expect(screen.queryByTestId('separator')).not.toBeInTheDocument();
    expect(mocks.resultProps.at(-1)).toMatchObject({
      tabFullscreenTarget: overlayTarget,
      isSmall: true
    });
    expect(fullscreen.overlayRef).toHaveBeenCalledWith(expect.any(HTMLDivElement));

    const windowFullscreen = makeController({ resultFullscreen: 'window' });
    rerender(<QueryTabView controller={windowFullscreen} tabId="query-1" />);
    expect(screen.getByTestId('separator')).toBeInTheDocument();
    // 35%, not 60: a tab with nothing persisted opens with the editor at a third of the height,
    // because the query it holds is usually one line. The builder gets 55% — a stack of stage
    // cards genuinely needs the room. A tab with a saved `editorSplitSize` still wins over both.
    expect(mocks.panelProps.at(-2)).toMatchObject({ defaultSize: '35%' });
  });

  it('forwards aggregation-builder inputs and fallbacks', () => {
    mocks.editorCode = 'buffered aggregation';
    const controller = makeController({
      editorMode: 'builder',
      aggregationBuilderApi: {} as never
    });
    const { rerender } = render(<QueryTabView controller={controller} tabId="query-1" />);

    expect(screen.getByTestId('aggregation-builder')).toBeInTheDocument();
    expect(mocks.builderProps[0]).toMatchObject({
      api: controller.aggregationBuilderApi,
      tabId: 'query-1',
      code: 'buffered aggregation',
      connectionId: 'connection-1',
      dbName: 'store',
      defaultCollection: 'orders',
      initialBuilderStages: controller.queryTab?.builderStages,
      initialBuilderCollectionName: 'orders'
    });
    (mocks.builderProps[0]!['onChange'] as (code: string) => void)('pipeline');
    expect(controller.onCodeChange).toHaveBeenCalledWith('pipeline');
    // The builder has no route of its own into code mode; the toolbar's switch is the one.
    expect(mocks.builderProps[0]).not.toHaveProperty('onSwitchToEditor');

    mocks.editorCode = '';
    const fallback = makeController({
      editorMode: 'builder',
      queryTab: makeTab({
        connectionId: '',
        dbName: '',
        code: 'fallback code',
        result: undefined,
        builderStages: undefined,
        builderCollectionName: undefined
      }),
      code: 'fallback code'
    });
    rerender(<QueryTabView controller={fallback} tabId="query-1" />);
    expect(mocks.builderProps.at(-1)).toMatchObject({
      code: 'fallback code',
      connectionId: '',
      dbName: '',
      defaultCollection: undefined,
      initialBuilderStages: undefined,
      initialBuilderCollectionName: undefined
    });
  });

  /**
   * The banner is not gated on `editorMode === 'code'`. The builder's stage editors read the same
   * `dbSchemas` (field pickers, `$group` keys, `$project` paths), so a missing schema limits it
   * identically, and the banner's Generate button is the only way to ask for one from the editor
   * panel. The collection detection behind it covers the builder too: its generated code goes
   * through the same `onCodeChange`.
   */
  it('shows the schema strip in builder mode, not only in code mode', () => {
    const banner = makeBanner({ show: true, missing: ['orders'] });
    const controller = makeController({
      editorMode: 'builder',
      aggregationBuilderApi: {} as never,
      schemaBanner: banner
    });
    render(<QueryTabView controller={controller} tabId="query-1" />);

    expect(screen.getByTestId('aggregation-builder')).toBeInTheDocument();
    expect(screen.getByText(/No schema for "orders" yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    expect(banner.onAnalyze).toHaveBeenCalledWith(['orders']);
  });

  it('sits in the layout under the editor rather than over it', () => {
    render(
      <QueryTabView
        controller={makeController({
          schemaBanner: makeBanner({ show: true, missing: ['orders'] })
        })}
        tabId="query-1"
      />
    );
    const strip = screen.getByTestId('schema-strip');
    expect(strip.style.position).toBe('');
    expect(screen.getByTestId('query-editor')).toContainElement(strip);
  });

  it('renders a manual run with its time and a Cancel', () => {
    const banner = makeBanner({ show: true, running: ['orders'], elapsedSeconds: 3 });
    render(<QueryTabView controller={makeController({ schemaBanner: banner })} tabId="query-1" />);
    expect(screen.getByText(/Analyzing "orders"/)).toBeInTheDocument();
    expect(screen.getByText('3s')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(banner.onCancel).toHaveBeenCalledOnce();
  });

  it('renders a missing schema with Analyze, Open schema, a dismiss, and the last failure', () => {
    const banner = makeBanner({
      show: true,
      missing: ['orders'],
      failures: { orders: 'cursor timeout' }
    });
    const { rerender } = render(
      <QueryTabView controller={makeController({ schemaBanner: banner })} tabId="query-1" />
    );
    expect(screen.getByText(/The last try failed: cursor timeout/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open schema' }));
    expect(banner.onOpenSchema).toHaveBeenCalledWith('orders');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(banner.onDismiss).toHaveBeenCalledWith(['orders']);

    rerender(
      <QueryTabView
        controller={makeController({
          schemaBanner: makeBanner({ show: true, missing: ['one', 'two', 'three', 'four'] })
        })}
        tabId="query-1"
      />
    );
    expect(screen.getByText(/No schema for 4 collections yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open schema' })).not.toBeInTheDocument();
  });

  it('renders a schema that may have changed, with its reason and Re-analyze', () => {
    const banner = makeBanner({ show: true, stale: [{ name: 'orders', reason: 'written' }] });
    render(<QueryTabView controller={makeController({ schemaBanner: banner })} tabId="query-1" />);
    expect(screen.getByText(/may have changed: Monghoul wrote to it/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Re-analyze' }));
    expect(banner.onAnalyze).toHaveBeenCalledWith(['orders']);
  });

  it('renders an empty collection with only a dismiss', () => {
    const banner = makeBanner({ show: true, empty: ['audit'] });
    const { rerender } = render(
      <QueryTabView controller={makeController({ schemaBanner: banner })} tabId="query-1" />
    );
    expect(screen.getByText(/"audit" has no documents/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Analyze' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(banner.onDismiss).toHaveBeenCalledWith(['audit']);

    rerender(
      <QueryTabView
        controller={makeController({
          schemaBanner: makeBanner({ show: true, empty: ['empty-a', 'empty-b'] })
        })}
        tabId="query-1"
      />
    );
    expect(screen.getByText(/have no documents/)).toHaveTextContent('"empty-a", "empty-b"');
  });
});
/**
 * The summary state a panel falls into when it is narrower than its content can use.
 *
 * The pattern is the sidebar's (`features/sidebar/index.tsx` drops its whole tree for a chevron under
 * 120px), and the reason is that squeezing this content does not degrade it, it destroys it:
 * measured at 130px the editor renders one token per line and the result grid gives its key
 * column the whole panel.
 */
describe('QueryTabView when the panel is too narrow for its content', () => {
  it('shows the collection and the row count instead of the editor', () => {
    const controller = makeController({
      isTooNarrowForContent: true,
      queryTab: makeTab({
        result: { collectionName: 'airtime-widget-order', value: [{ a: 1 }, { a: 2 }] }
      })
    });

    render(<QueryTabView controller={controller} tabId="query-1" />);

    expect(screen.getByTestId('query-tab-too-narrow')).toBeInTheDocument();
    expect(screen.getByText('airtime-widget-order')).toBeInTheDocument();
    expect(screen.getByText('2 results')).toBeInTheDocument();
  });

  it('singularises one result', () => {
    const controller = makeController({
      isTooNarrowForContent: true,
      queryTab: makeTab({ result: { value: [{ a: 1 }] } })
    });

    render(<QueryTabView controller={controller} tabId="query-1" />);
    expect(screen.getByText('1 result')).toBeInTheDocument();
  });

  /**
   * The one that makes this a trapdoor rather than a state. The ref is what measures the
   * container, so if this branch dropped it the width would never update again and the panel
   * could not widen its way back out — it would show the summary forever.
   */
  it('keeps the measuring ref attached, or the panel can never come back', () => {
    const executorRef = vi.fn();
    const controller = makeController({ isTooNarrowForContent: true, executorRef });

    render(<QueryTabView controller={controller} tabId="query-1" />);

    expect(executorRef).toHaveBeenCalled();
    const node = executorRef.mock.calls[0]?.[0];
    expect(node).toBeInstanceOf(HTMLElement);
  });
});
