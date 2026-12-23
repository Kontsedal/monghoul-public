import { clickhouseOperations } from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorOperations';
import { mongodbMonitorAdapter } from '@renderer/features/clusterMonitor/mongodb/mongodb.monitorAdapter';
import { postgresqlOperations } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorOperations';
import type {
  HistoryEntry,
  Operation,
  ProfilerEntry
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import type { SlowQueriesController } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SortableHeaderProbeProps {
  label: string;
  sortKey: string;
  sort: unknown;
  onSort: (key: never) => void;
  tip: string;
}

interface DurationProbeProps {
  value: number;
  onChange: (value: number) => void;
  options: Array<{ label: string; value: number }>;
}

interface DbSelectorProbeProps {
  value: string;
  onChange: (value: string) => void;
  databases: string[];
  isLoading: boolean;
  error: unknown;
}

interface ProfilerControlsProbeProps {
  dbName: string;
  level: number;
  slowms: number;
  statusError: unknown;
  setLevel: (level: number) => void;
  isPending: boolean;
}

interface ExportProbeProps {
  entries: ProfilerEntry[];
  onExport: (format: 'json' | 'csv') => void;
  exporting: boolean;
}

interface OperationRowProbeProps {
  op: Operation | HistoryEntry;
  isExpanded: boolean;
  isNew: boolean;
  isCompleted: boolean;
  historyEntry: HistoryEntry | null;
  maxDuration: number;
  viewMode: string;
  killingOpId: string | number | null;
  killIsPending: boolean;
  onToggleExpand: () => void;
  onKillClick: (opid: string | number) => void;
  onNsClick: (ns: string) => void;
  inlineDetail?: boolean;
}

interface EmptyStateProbeProps {
  filtered: boolean;
  viewMode: string;
}

interface SummaryProbeProps {
  total: number;
  collScanCount: number;
  lockWaitCount: number;
  maxDuration: number;
}

const mocks = vi.hoisted(() => ({
  sortableHeaders: [] as SortableHeaderProbeProps[],
  durations: [] as DurationProbeProps[],
  dbSelector: null as DbSelectorProbeProps | null,
  profilerControls: null as ProfilerControlsProbeProps | null,
  exportButton: null as ExportProbeProps | null,
  profilerView: null as Record<string, unknown> | null,
  operationRows: [] as OperationRowProbeProps[],
  stackedRows: [] as OperationRowProbeProps[],
  logPanels: [] as Record<string, unknown>[],
  stackedSorts: [] as Record<string, unknown>[],
  emptyState: null as EmptyStateProbeProps | null,
  summary: null as SummaryProbeProps | null
}));

vi.mock('@renderer/components/infoTip', () => ({
  InfoTip: ({ text }: { text: string }) => React.createElement('span', { title: text }, 'info')
}));

vi.mock('@renderer/primitives/feedback/alertBox', () => ({
  AlertBox: ({ children, title }: { children: React.ReactNode; title: string }) =>
    React.createElement('div', { role: 'alert' }, title, children)
}));

vi.mock('@renderer/primitives/feedback/loader', () => ({
  Loader: ({ message }: { message: string }) =>
    React.createElement('div', { 'data-testid': 'loader' }, message)
}));

vi.mock('simplebar-react', () => ({
  default: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) =>
    React.createElement('div', props, children)
}));

vi.mock('@renderer/features/clusterMonitor/slowQueries/slowQueriesCells', () => ({
  // The side detail draws the real CommandDetail, which reads this chip.
  DetailChip: ({ label, value }: { label: string; value: string }) =>
    React.createElement('span', null, `${label}: ${value}`),
  SortableHeader: (props: SortableHeaderProbeProps) => {
    mocks.sortableHeaders.push(props);
    return React.createElement(
      'th',
      null,
      React.createElement(
        'button',
        { type: 'button', onClick: () => props.onSort(props.sortKey as never) },
        props.label
      )
    );
  }
}));

vi.mock('@renderer/features/clusterMonitor/slowQueries/slowQueriesControls', () => ({
  DbSelector: (props: DbSelectorProbeProps) => {
    mocks.dbSelector = props;
    return React.createElement('div', { 'data-testid': 'db-selector' });
  },
  DurationDropdown: (props: DurationProbeProps) => {
    mocks.durations.push(props);
    return React.createElement('div', { 'data-testid': 'duration-dropdown' });
  },
  ExportButton: (props: ExportProbeProps) => {
    mocks.exportButton = props;
    return React.createElement('div', { 'data-testid': 'export-button' });
  },
  ProfilerControls: (props: ProfilerControlsProbeProps) => {
    mocks.profilerControls = props;
    return React.createElement('div', { 'data-testid': 'profiler-controls' });
  }
}));

vi.mock('@renderer/features/clusterMonitor/slowQueries/slowQueriesProfilerView', () => ({
  ProfilerView: (props: Record<string, unknown>) => {
    mocks.profilerView = props;
    return React.createElement('div', { 'data-testid': 'profiler-view' });
  }
}));

vi.mock('@renderer/features/clusterMonitor/slowQueries/slowQueriesRows', () => ({
  OperationRow: (props: OperationRowProbeProps) => {
    mocks.operationRows.push(props);
    return React.createElement(
      'tr',
      null,
      React.createElement(
        'td',
        null,
        React.createElement(
          'button',
          { type: 'button', onClick: props.onToggleExpand },
          `row-${props.op.opid}`
        )
      )
    );
  }
}));

vi.mock('@renderer/features/clusterMonitor/slowQueries/statements/slowQueriesStatements', () => ({
  StatementsPanel: (props: Record<string, unknown>) => {
    mocks.logPanels.push({ panel: 'statements', ...props });
    return null;
  }
}));
vi.mock('@renderer/features/clusterMonitor/slowQueries/queryLog/slowQueriesQueryLog', () => ({
  QueryLogPanel: (props: Record<string, unknown>) => {
    mocks.logPanels.push({ panel: 'queryLog', ...props });
    return null;
  }
}));
vi.mock('@renderer/features/clusterMonitor/slowQueries/slowQueriesStackedRows', () => ({
  StackedOperationRow: (props: OperationRowProbeProps) => {
    mocks.stackedRows.push(props);
    return React.createElement(
      'tr',
      null,
      React.createElement(
        'td',
        null,
        React.createElement(
          'button',
          { type: 'button', onClick: props.onToggleExpand },
          `stacked-${props.op.opid}`
        )
      )
    );
  }
}));
vi.mock('@renderer/features/clusterMonitor/slowQueries/slowQueriesStackedSort', () => ({
  PROFILER_SORT_OPTIONS: [{ key: 'duration', label: 'Duration' }],
  StackedSort: (props: Record<string, unknown>) => {
    mocks.stackedSorts.push({ kind: 'plain', ...props });
    return React.createElement('span', { 'data-testid': 'stacked-sort' });
  },
  LogStackedSort: (props: Record<string, unknown>) => {
    mocks.stackedSorts.push({ kind: 'log', ...props });
    return React.createElement('span', { 'data-testid': 'stacked-sort' });
  }
}));
vi.mock('@renderer/features/clusterMonitor/slowQueries/slowQueriesSummary', () => ({
  EmptyState: (props: EmptyStateProbeProps) => {
    mocks.emptyState = props;
    return React.createElement('div', { 'data-testid': 'empty-state' });
  },
  SummaryBar: (props: SummaryProbeProps) => {
    mocks.summary = props;
    return React.createElement('div', { 'data-testid': 'summary-bar' });
  }
}));

import { SlowQueriesView } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.view';

const operation = (opid: string | number, overrides: Partial<Operation> = {}): Operation => ({
  opid,
  type: 'query',
  namespace: 'store.orders',
  durationSecs: 4,
  durationMicros: 4_000_000,
  planSummary: 'IXSCAN',
  commandShape: 'find({})',
  rawCommand: { find: 'orders' },
  client: '127.0.0.1',
  appName: 'test',
  description: 'query store.orders',
  waitingForLock: false,
  numYields: 1,
  ...overrides
});

const profilerEntry: ProfilerEntry = {
  ts: '2026-08-15T10:00:00.000Z',
  millis: 150,
  op: 'query',
  ns: 'store.orders',
  planSummary: 'IXSCAN',
  keysExamined: 1,
  docsExamined: 1,
  nreturned: 1,
  responseLength: 100,
  client: '127.0.0.1',
  appName: 'test',
  user: 'admin',
  command: { find: 'orders' },
  commandShape: 'find({})'
};

function makeController(
  overrides: {
    state?: Partial<SlowQueriesController['state']>;
    filters?: Partial<SlowQueriesController['filters']>;
    liveOps?: Partial<SlowQueriesController['liveOps']>;
    history?: Partial<SlowQueriesController['history']>;
    profiler?: Partial<SlowQueriesController['profiler']>;
    kill?: Partial<SlowQueriesController['kill']>;
    actions?: Partial<SlowQueriesController['actions']>;
  } = {}
): SlowQueriesController {
  const controller: SlowQueriesController = {
    connectionId: 'connection-1',
    operations: mongodbMonitorAdapter.operations,
    state: {
      viewMode: 'live',
      setViewMode: vi.fn(),
      expandedOp: null,
      expandedProfilerIdx: null,
      excludeInternal: false,
      toggleExcludeInternal: vi.fn()
    },
    filters: {
      nsFilter: '',
      setNsFilter: vi.fn(),
      minDurationSecs: 0,
      setMinDurationSecs: vi.fn(),
      profilerMinMillis: 0,
      setProfilerMinMillis: vi.fn(),
      isFiltered: false,
      displayCount: 2
    },
    liveOps: {
      filtered: [operation('op-1'), operation('op-2')],
      newOpIds: new Set(),
      maxDuration: 4,
      stats: { total: 2, collScanCount: 0, lockWaitCount: 0, maxDuration: 4 },
      opsSort: { key: 'duration', dir: 'desc' },
      toggleOpsSort: vi.fn(),
      isLoading: false,
      isError: false,
      isForbidden: false,
      error: undefined,
      refetch: vi.fn()
    },
    history: { historySize: 0 },
    profiler: {
      profilerDb: 'store',
      setProfilerDb: vi.fn(),
      profilerFiltered: [profilerEntry],
      profilerSort: { key: 'time', dir: 'desc' },
      toggleProfilerSort: vi.fn(),
      profilingOff: false,
      isLoading: false,
      isError: false,
      isForbidden: false,
      error: undefined,
      refetch: vi.fn(),
      databases: ['admin', 'store'],
      databasesLoading: false,
      databasesError: undefined,
      level: 1,
      slowms: 100,
      statusError: undefined,
      setLevel: vi.fn(),
      setLevelPending: false,
      onExport: vi.fn(),
      exporting: false
    },
    kill: {
      killingOpId: null,
      handleKillClick: vi.fn(),
      isPending: false
    },
    actions: {
      handleNsClick: vi.fn(),
      handleToggleExpand: vi.fn(),
      handleToggleProfilerExpand: vi.fn()
    }
  };

  return {
    ...controller,
    state: { ...controller.state, ...overrides.state },
    filters: { ...controller.filters, ...overrides.filters },
    liveOps: { ...controller.liveOps, ...overrides.liveOps },
    history: { ...controller.history, ...overrides.history },
    profiler: { ...controller.profiler, ...overrides.profiler },
    kill: { ...controller.kill, ...overrides.kill },
    actions: { ...controller.actions, ...overrides.actions }
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sortableHeaders = [];
  mocks.durations = [];
  mocks.dbSelector = null;
  mocks.profilerControls = null;
  mocks.exportButton = null;
  mocks.profilerView = null;
  mocks.operationRows = [];
  mocks.stackedRows = [];
  mocks.logPanels = [];
  mocks.stackedSorts = [];
  mocks.emptyState = null;
  mocks.summary = null;
});

describe('SlowQueriesView', () => {
  it('wires the live toolbar, search, sorting, and operation rows', () => {
    const completed = { ...operation('done-1'), seenAt: 1, completedAt: 2 };
    const running = { ...operation('running-1'), seenAt: 3, completedAt: null };
    const unknownCompletion = {
      ...operation('unknown-1'),
      seenAt: 4,
      completedAt: undefined
    } as unknown as HistoryEntry;
    const controller = makeController({
      state: { expandedOp: 'op-1' },
      filters: { nsFilter: 'orders', minDurationSecs: 1, isFiltered: true, displayCount: 4 },
      liveOps: {
        filtered: [operation('op-1'), completed, running, unknownCompletion],
        newOpIds: new Set(['op-1'])
      },
      history: { historySize: 4 },
      kill: { killingOpId: 'op-1', isPending: true }
    });
    render(<SlowQueriesView controller={controller} />);

    /*
     * `radio` named by the visible word. The view-mode group is a `SegmentedGroup`, and its
     * accessible names are "Live" / "History" / "Profiler", because a name that differs from the
     * text on screen breaks a speech-input user. Live is the mode this controller reports, so
     * clicking it fires nothing: React only calls `onChange` for a radio whose checked value moved.
     */
    fireEvent.click(screen.getByRole('radio', { name: 'Live' }));
    fireEvent.click(screen.getByRole('radio', { name: 'History' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Profiler' }));
    expect(controller.state.setViewMode).toHaveBeenNthCalledWith(1, 'history');
    expect(controller.state.setViewMode).toHaveBeenNthCalledWith(2, 'profiler');
    expect(controller.state.setViewMode).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('switch'));
    expect(controller.state.toggleExcludeInternal).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search operations' }), {
      target: { value: 'users' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(controller.filters.setNsFilter).toHaveBeenNthCalledWith(1, 'users');
    expect(controller.filters.setNsFilter).toHaveBeenNthCalledWith(2, '');
    expect(screen.getByText('4 ops')).toBeInTheDocument();

    expect(mocks.durations).toHaveLength(1);
    expect(mocks.durations[0]).toMatchObject({ value: 1 });
    mocks.durations[0]!.onChange(5);
    expect(controller.filters.setMinDurationSecs).toHaveBeenCalledWith(5);
    expect(mocks.summary).toEqual(controller.liveOps.stats);

    expect(screen.getByRole('table', { name: 'Live operations' })).toHaveAttribute(
      'aria-live',
      'polite'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Collection' }));
    fireEvent.click(screen.getByRole('button', { name: 'Duration' }));
    fireEvent.click(screen.getByRole('button', { name: 'Plan' }));
    expect(controller.liveOps.toggleOpsSort).toHaveBeenNthCalledWith(1, 'namespace');
    expect(controller.liveOps.toggleOpsSort).toHaveBeenNthCalledWith(2, 'duration');
    expect(controller.liveOps.toggleOpsSort).toHaveBeenNthCalledWith(3, 'plan');

    expect(mocks.operationRows).toHaveLength(4);
    expect(mocks.operationRows[0]).toMatchObject({
      isExpanded: true,
      isNew: true,
      isCompleted: false,
      historyEntry: null,
      maxDuration: 4,
      viewMode: 'live',
      killingOpId: 'op-1',
      killIsPending: true
    });
    expect(mocks.operationRows.slice(1).map((row) => row.isCompleted)).toEqual([
      true,
      false,
      false
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'row-op-1' }));
    mocks.operationRows[0]!.onKillClick('op-1');
    mocks.operationRows[0]!.onNsClick('store.orders');
    expect(controller.actions.handleToggleExpand).toHaveBeenCalledWith('op-1');
    expect(controller.kill.handleKillClick).toHaveBeenCalledWith('op-1');
    expect(controller.actions.handleNsClick).toHaveBeenCalledWith('store.orders');
  });

  it('renders history semantics and the enabled user-operations switch', () => {
    const entry = { ...operation(42), seenAt: 1, completedAt: null };
    const controller = makeController({
      state: { viewMode: 'history', excludeInternal: true },
      filters: { displayCount: 1 },
      liveOps: { filtered: [entry] },
      history: { historySize: 1 }
    });
    const { rerender } = render(<SlowQueriesView controller={controller} />);

    expect(screen.getByText('1 op')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Operation history' })).not.toHaveAttribute(
      'aria-live'
    );
    expect(screen.getByText('Status')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(mocks.operationRows[0]).toMatchObject({
      historyEntry: entry,
      isCompleted: false,
      viewMode: 'history'
    });
    // The badge rides on the label, which carries the segment's text.
    expect(screen.getByRole('radio', { name: 'History' }).nextElementSibling).toHaveTextContent(
      '1'
    );

    rerender(
      <SlowQueriesView
        controller={makeController({ state: { viewMode: 'live', excludeInternal: true } })}
      />
    );
    expect(screen.getByRole('switch', { name: 'Toggle to show all operations' })).toBeChecked();
    // The title sits on the wrapper, not on the switch: the `Switch` primitive takes no `title`. A
    // `title` on an ancestor still answers a hover over the control, so the explanation is
    // reachable, and this asserts it is there.
    expect(screen.getByRole('switch').closest('[title]')).toHaveAttribute(
      'title',
      expect.stringContaining('internal MongoDB operations are hidden')
    );
  });

  it('passes profiler controls and content actions through', () => {
    const controller = makeController({
      state: { viewMode: 'profiler', expandedProfilerIdx: 0 },
      filters: { nsFilter: '', profilerMinMillis: 500, isFiltered: true, displayCount: 1 },
      profiler: {
        databasesLoading: true,
        databasesError: new Error('unavailable'),
        level: 2,
        slowms: 250,
        statusError: new Error('status unavailable'),
        setLevelPending: true,
        exporting: true,
        profilingOff: true
      }
    });
    render(<SlowQueriesView controller={controller} />);

    expect(screen.getByTestId('db-selector')).toBeInTheDocument();
    expect(mocks.dbSelector).toMatchObject({
      value: 'store',
      databases: ['admin', 'store'],
      isLoading: true
    });
    mocks.dbSelector!.onChange('admin');
    expect(controller.profiler.setProfilerDb).toHaveBeenCalledWith('admin');

    expect(mocks.profilerControls).toMatchObject({
      dbName: 'store',
      level: 2,
      slowms: 250,
      isPending: true
    });
    mocks.profilerControls!.setLevel(0);
    expect(controller.profiler.setLevel).toHaveBeenCalledWith(0);

    expect(mocks.durations).toHaveLength(1);
    expect(mocks.durations[0]).toMatchObject({ value: 500 });
    mocks.durations[0]!.onChange(1000);
    expect(controller.filters.setProfilerMinMillis).toHaveBeenCalledWith(1000);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh profiler data' }));
    expect(controller.profiler.refetch).toHaveBeenCalledOnce();

    expect(mocks.exportButton).toMatchObject({ entries: [profilerEntry], exporting: true });
    mocks.exportButton!.onExport('csv');
    expect(controller.profiler.onExport).toHaveBeenCalledWith('csv');
    expect(mocks.profilerView).toMatchObject({
      entries: [profilerEntry],
      hasDb: true,
      isFiltered: true,
      expandedIdx: 0,
      profilingOff: true,
      sort: { key: 'time', dir: 'desc' }
    });
    (mocks.profilerView!['onToggleExpand'] as (idx: number) => void)(3);
    (mocks.profilerView!['onNsClick'] as (ns: string) => void)('store.users');
    (mocks.profilerView!['onSort'] as (key: string) => void)('duration');
    (mocks.profilerView!['onRefetch'] as () => void)();
    expect(controller.actions.handleToggleProfilerExpand).toHaveBeenCalledWith(3);
    expect(controller.actions.handleNsClick).toHaveBeenCalledWith('store.users');
    expect(controller.profiler.toggleProfilerSort).toHaveBeenCalledWith('duration');
    expect(controller.profiler.refetch).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('summary-bar')).not.toBeInTheDocument();
    expect(screen.queryByTitle(/Live/)).not.toBeInTheDocument();
  });

  it('passes a missing profiler database through as false', () => {
    render(
      <SlowQueriesView
        controller={makeController({
          state: { viewMode: 'profiler' },
          profiler: { profilerDb: '' }
        })}
      />
    );

    expect(mocks.profilerView).toMatchObject({ hasDb: false });
  });

  it('renders loading, forbidden, failure, and empty live states', () => {
    const { rerender } = render(
      <SlowQueriesView controller={makeController({ liveOps: { isLoading: true } })} />
    );
    expect(screen.getByTestId('loader')).toHaveTextContent('Fetching operations...');

    rerender(
      <SlowQueriesView
        controller={makeController({
          liveOps: {
            isForbidden: true,
            error: { message: 'clusterMonitor is required' }
          }
        })}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('clusterMonitor is required');

    rerender(
      <SlowQueriesView
        controller={makeController({ liveOps: { isForbidden: true, error: undefined } })}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The connected user needs the clusterMonitor role'
    );

    const failed = makeController({
      liveOps: { isError: true, error: { message: 'network unavailable' } }
    });
    rerender(<SlowQueriesView controller={failed} />);
    expect(screen.getByText('network unavailable')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(failed.liveOps.refetch).toHaveBeenCalledOnce();

    rerender(
      <SlowQueriesView
        controller={makeController({
          filters: { isFiltered: true },
          liveOps: { filtered: [], error: undefined }
        })}
      />
    );
    expect(mocks.emptyState).toEqual({ filtered: true, viewMode: 'live' });
  });
});
/**
 * The operations screen below the panel's content floor. It is a filter bar, a search box, a
 * five-number stat strip and a table, and at 240px that would arrive as six stacked rows of
 * controls above rows reading `OP -`, with no room for the namespace that identifies an operation.
 */
describe('SlowQueriesView with the detail beside the table', () => {
  it('shows the chosen row beside the table, and asks the rows for no inline detail', () => {
    mocks.operationRows.length = 0;
    const controller = makeController({
      state: { expandedOp: 'op-1' },
      liveOps: { filtered: [operation('op-1'), operation('op-2')] }
    });
    render(<SlowQueriesView controller={controller} isSideDetail />);
    const aside = screen.getByRole('complementary', { name: 'Operation detail' });
    expect(aside).toHaveTextContent('store.orders');
    // The chosen row's own detail, from the same CommandDetail the row shows inline.
    expect(aside).toHaveTextContent('Op ID: op-1');
    expect(mocks.operationRows.every((row) => row.inlineDetail === false)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close the operation detail' }));
    expect(controller.actions.handleToggleExpand).toHaveBeenCalledWith('op-1');
    // Escape inside the panel closes it too.
    fireEvent.keyDown(aside, { key: 'Escape' });
    expect(controller.actions.handleToggleExpand).toHaveBeenCalledTimes(2);
  });

  it('says how to choose a row, and when the chosen one has left the list', () => {
    const { rerender } = render(
      <SlowQueriesView controller={makeController({ state: { expandedOp: null } })} isSideDetail />
    );
    expect(screen.getByRole('complementary')).toHaveTextContent('Choose an operation');
    rerender(
      <SlowQueriesView
        controller={makeController({ state: { expandedOp: 'gone' } })}
        isSideDetail
      />
    );
    expect(screen.getByRole('complementary')).toHaveTextContent('not in the list now');
  });

  it('keeps the detail under the row below the width', () => {
    mocks.operationRows.length = 0;
    render(
      <SlowQueriesView
        controller={makeController({ liveOps: { filtered: [operation('op-1')] } })}
      />
    );
    expect(screen.queryByRole('complementary')).toBeNull();
    // The view passes `!isSideDetail`, so the rows draw their detail in place.
    expect(mocks.operationRows.every((row) => row.inlineDetail === true)).toBe(true);
  });
});

describe('SlowQueriesView when the panel is too narrow', () => {
  it('shows the counts as text and none of the table', () => {
    const controller = makeController();
    controller.liveOps.stats = { total: 3, collScanCount: 1, lockWaitCount: 1, maxDuration: 42 };

    render(<SlowQueriesView controller={controller} isTooNarrow />);

    expect(screen.getByTestId('slow-queries-too-narrow')).toBeInTheDocument();
    expect(screen.getByText('3 operations')).toBeInTheDocument();
    expect(screen.getByText('1 COLLSCAN')).toBeInTheDocument();
    expect(screen.getByText('1 lock wait')).toBeInTheDocument();
    expect(screen.queryByTestId('result-search-btn')).toBeNull();
  });

  it('omits a zero count rather than printing it', () => {
    const controller = makeController();
    controller.liveOps.stats = { total: 1, collScanCount: 0, lockWaitCount: 0, maxDuration: 4 };

    render(<SlowQueriesView controller={controller} isTooNarrow />);

    expect(screen.getByText('1 operation')).toBeInTheDocument();
    expect(screen.queryByText(/COLLSCAN/)).toBeNull();
    expect(screen.queryByText(/lock wait/)).toBeNull();
  });
});

/**
 * Below the table's 540px floor each operation is a stacked row, so nothing scrolls sideways. The
 * table, its column header and its sort go; a click still opens the same detail.
 */
describe('SlowQueriesView below the table floor', () => {
  it('draws a stacked row for each operation, and no table header', () => {
    const controller = makeController();

    render(<SlowQueriesView controller={controller} isStacked />);

    expect(mocks.stackedRows.map((row) => row.op.opid)).toEqual(['op-1', 'op-2']);
    expect(mocks.operationRows).toEqual([]);
    expect(mocks.sortableHeaders).toEqual([]);
    expect(screen.getByRole('table', { name: 'Live operations' })).toBeInTheDocument();
    // The toolbar and the counts stay: only the table changes shape.
    expect(screen.getByRole('textbox', { name: 'Search operations' })).toBeInTheDocument();
    expect(mocks.summary).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'stacked-op-2' }));
    expect(controller.actions.handleToggleExpand).toHaveBeenCalledWith('op-2');
    // The stacked row gets the table's kill, its confirm state and its pending state.
    expect(mocks.stackedRows[0]).toMatchObject({
      killingOpId: null,
      killIsPending: false,
      onKillClick: controller.kill.handleKillClick
    });
  });

  it('keeps the table at its floor and above', () => {
    render(<SlowQueriesView controller={makeController()} />);

    expect(mocks.stackedRows).toEqual([]);
    expect(mocks.operationRows).toHaveLength(2);
  });

  it('asks the profiler view for stacked rows too', () => {
    render(
      <SlowQueriesView controller={makeController({ state: { viewMode: 'profiler' } })} isStacked />
    );

    expect(mocks.profilerView).toEqual(expect.objectContaining({ stacked: true }));
  });

  // Stacked rows have no header, so the count says the order and offers it.
  it('says the order beside the count and offers the sort columns', () => {
    const controller = makeController();
    const { rerender } = render(<SlowQueriesView controller={controller} />);
    expect(screen.queryByTestId('stacked-sort')).toBeNull();

    rerender(<SlowQueriesView controller={controller} isStacked />);
    expect(screen.getByTestId('stacked-sort').parentElement).toHaveTextContent(/ops,$/);
    expect(mocks.stackedSorts.at(-1)).toMatchObject({
      kind: 'plain',
      sort: controller.liveOps.opsSort,
      onSort: controller.liveOps.toggleOpsSort
    });
    expect(mocks.stackedSorts.at(-1)?.['options']).toEqual(
      controller.operations.columns.map((column) => ({
        key: column.sortKey,
        label: column.label
      }))
    );
  });

  it('offers the profiler sort in a stacked profiler', () => {
    const controller = makeController({ state: { viewMode: 'profiler' } });
    render(<SlowQueriesView controller={controller} isStacked />);
    expect(mocks.stackedSorts.at(-1)).toMatchObject({
      kind: 'plain',
      sort: controller.profiler.profilerSort,
      onSort: controller.profiler.toggleProfilerSort
    });
  });

  it('leaves the text summary below the content floor', () => {
    render(<SlowQueriesView controller={makeController()} isTooNarrow isStacked />);

    expect(screen.getByTestId('slow-queries-too-narrow')).toBeInTheDocument();
    expect(mocks.stackedRows).toEqual([]);
  });
});

/** The Statements and Query Log panels get their own stacked state, at their own floor. */
describe('SlowQueriesView hands the log panels their stacked state', () => {
  const inLogMode = (
    operations: SlowQueriesController['operations'],
    key: 'statements' | 'queryLog'
  ) => ({
    ...makeController({ state: { viewMode: 'profiler' } }),
    operations,
    [key]: {} as never
  });

  it('stacks the Statements panel below its floor', () => {
    render(
      <SlowQueriesView
        controller={inLogMode(
          { ...mongodbMonitorAdapter.operations, statements: postgresqlOperations.statements },
          'statements'
        )}
        isLogStacked
      />
    );
    expect(mocks.logPanels).toEqual([
      expect.objectContaining({ panel: 'statements', stacked: true })
    ]);
    // The Statements list's own sort, read from its signals.
    expect(mocks.stackedSorts.at(-1)).toMatchObject({
      kind: 'log',
      options: postgresqlOperations.statements!.columns
    });
  });

  it('stacks the Query Log panel below its floor, and not on the Operations floor alone', () => {
    const controller = inLogMode(
      { ...mongodbMonitorAdapter.operations, queryLog: clickhouseOperations.queryLog },
      'queryLog'
    );
    const { rerender } = render(<SlowQueriesView controller={controller} isLogStacked />);
    expect(mocks.logPanels.at(-1)).toEqual(
      expect.objectContaining({ panel: 'queryLog', stacked: true })
    );

    rerender(<SlowQueriesView controller={controller} isStacked />);
    expect(mocks.logPanels.at(-1)).toEqual(
      expect.objectContaining({ panel: 'queryLog', stacked: false })
    );
  });
});

/**
 * A monitor spec can carry its own words (`countNoun`, `clientLabel`, `appLabel`, `lockWaitLabel`),
 * and Redis does. MongoDB, PostgreSQL and ClickHouse set none of them, so each keeps the default
 * words. PostgreSQL's summary says `Blocked` for its lock waits.
 */
describe('the Operations words of MongoDB, PostgreSQL and ClickHouse', () => {
  const engines = [
    { name: 'MongoDB', operations: mongodbMonitorAdapter.operations, lockWait: 'lock wait' },
    { name: 'PostgreSQL', operations: postgresqlOperations, lockWait: 'blocked' },
    { name: 'ClickHouse', operations: clickhouseOperations, lockWait: 'lock wait' }
  ];

  it.each(engines)(
    '$name: the spec names no count noun, client label or app label',
    ({ operations }) => {
      expect(operations.countNoun).toBeUndefined();
      expect(operations.detail?.clientLabel).toBeUndefined();
      expect(operations.detail?.appLabel).toBeUndefined();
    }
  );

  it.each(engines)('$name: the count says op and ops', ({ operations }) => {
    const one = render(
      <SlowQueriesView
        controller={{
          ...makeController({ filters: { displayCount: 1 } }),
          operations
        }}
      />
    );
    expect(screen.getByText('1 op')).toBeInTheDocument();
    one.unmount();
    render(
      <SlowQueriesView
        controller={{
          ...makeController({ filters: { displayCount: 2 } }),
          operations
        }}
      />
    );
    expect(screen.getByText('2 ops')).toBeInTheDocument();
  });

  it.each(engines)(
    '$name: the detail names the client and the app Client and App',
    ({ operations }) => {
      const controller = {
        ...makeController({
          state: { expandedOp: 'op-1' },
          liveOps: { filtered: [operation('op-1')] }
        }),
        operations
      };
      render(<SlowQueriesView controller={controller} isSideDetail />);
      const aside = screen.getByRole('complementary', { name: 'Operation detail' });
      expect(aside).toHaveTextContent('Client: 127.0.0.1');
      expect(aside).toHaveTextContent('App: test');
    }
  );

  it.each(engines)(
    '$name: the lock wait words in the summary and in the narrow text',
    ({ operations, lockWait }) => {
      const controller = { ...makeController(), operations };
      controller.liveOps.stats = { total: 3, collScanCount: 0, lockWaitCount: 2, maxDuration: 4 };
      const { unmount } = render(<SlowQueriesView controller={controller} />);
      // The summary reads the spec's own word, and says Lock wait when the spec has none.
      expect((mocks.summary as Record<string, unknown> | null)?.['lockWaitLabel']).toBe(
        operations.lockWaitLabel
      );
      unmount();
      render(<SlowQueriesView controller={controller} isTooNarrow />);
      expect(screen.getByText(`2 ${lockWait}`)).toBeInTheDocument();
    }
  );

  it('PostgreSQL says Blocked, and the other two name no word of their own', () => {
    expect(postgresqlOperations.lockWaitLabel).toBe('Blocked');
    expect(mongodbMonitorAdapter.operations.lockWaitLabel).toBeUndefined();
    expect(clickhouseOperations.lockWaitLabel).toBeUndefined();
  });

  it("ClickHouse's query log count says query and queries", () => {
    const controller = {
      ...makeController({ state: { viewMode: 'profiler' } }),
      operations: clickhouseOperations,
      queryLog: {} as never
    };
    const first = render(
      <SlowQueriesView
        controller={{ ...controller, filters: { ...controller.filters, displayCount: 1 } }}
      />
    );
    expect(screen.getByText('1 query')).toBeInTheDocument();
    first.unmount();
    render(
      <SlowQueriesView
        controller={{ ...controller, filters: { ...controller.filters, displayCount: 5 } }}
      />
    );
    expect(screen.getByText('5 queries')).toBeInTheDocument();
  });
});
