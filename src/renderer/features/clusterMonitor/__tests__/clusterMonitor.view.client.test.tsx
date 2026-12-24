import type {
  HistoryEntry,
  ServerStatus
} from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import type {
  ClusterMonitorController,
  MonitorRates
} from '@renderer/features/clusterMonitor/clusterMonitor.types';
import { mongodbMonitorAdapter } from '@renderer/features/clusterMonitor/mongodb/mongodb.monitorAdapter';
import type { ClusterMonitorTab } from '@shared/types';
import { fireEvent, render, screen } from '@testing-library/react';
import { readRendererFile } from '@tests/helpers/client/sourceText';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SelectProbeProps {
  options: Array<{ value: string; label: string }>;
  value: string;
  onChange: (value: string) => void;
  selectSize: string;
  disableFocusRing: boolean;
}

interface MetricCardProbeProps {
  title: string;
  icon: React.ReactNode;
  tooltip: string;
  className?: string;
  children: React.ReactNode;
}

interface MetricRowProbeProps {
  label: string;
  value: string;
  subValue?: string;
  tooltip: string;
  sparkData?: number[];
  sparkTimestamps?: number[];
  sparkColor?: string;
  /** The lead tier's headline row — one per lead card, none in the band. */
  emphasis?: boolean;
}

interface ThresholdBarProbeProps {
  label: string;
  percent: number;
  display: string;
}

interface ReplicaProbeProps {
  name: string;
  stateStr: string;
  health: number;
  self: boolean;
  pingMs: number;
  lagSeconds: number;
}

const mocks = vi.hoisted(() => ({
  select: null as SelectProbeProps | null,
  metricCards: [] as MetricCardProbeProps[],
  metricRows: [] as MetricRowProbeProps[],
  thresholdBars: [] as ThresholdBarProbeProps[],
  replicaMembers: [] as ReplicaProbeProps[],
  slowQueries: null as Record<string, unknown> | null
}));

vi.mock('@renderer/primitives/feedback/loader', () => ({
  Loader: ({ message }: { message: string }) =>
    React.createElement('div', { 'data-testid': 'loader' }, message)
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: SelectProbeProps) => {
    mocks.select = props;
    return React.createElement(
      'select',
      {
        'aria-label': 'Polling interval',
        value: props.value,
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
          props.onChange(event.target.value)
      },
      props.options.map((option) =>
        React.createElement('option', { key: option.value, value: option.value }, option.label)
      )
    );
  }
}));

vi.mock('simplebar-react', () => ({
  default: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) =>
    React.createElement('div', props, children)
}));

vi.mock('@renderer/features/clusterMonitor/clusterMonitor.helpers', async () => {
  const actual = await vi.importActual<
    typeof import('@renderer/features/clusterMonitor/clusterMonitor.helpers')
  >('@renderer/features/clusterMonitor/clusterMonitor.helpers');
  return {
    ...actual,
    POLL_OPTIONS: [
      { label: '1s', value: 1000 },
      { label: '5s', value: 5000 }
    ],
    formatBytes: (value: number) => `bytes:${value}`,
    formatNumber: (value: number) => `number:${value}`,
    formatRate: (value: number) => `rate:${value}`,
    formatUptime: (value: number) => `uptime:${value}`,
    getSparkData: (history: HistoryEntry[], getter: (data: ServerStatus) => number) =>
      history.map((entry) => getter(entry.data)),
    getRateSparkData: (history: HistoryEntry[], getter: (data: ServerStatus) => number) =>
      history.map((entry) => getter(entry.data))
  };
});

vi.mock('@renderer/features/clusterMonitor/metrics/metricCard', () => ({
  MetricCard: (props: MetricCardProbeProps) => {
    mocks.metricCards.push(props);
    return React.createElement('section', { 'aria-label': props.title }, props.children);
  },
  MetricRow: (props: MetricRowProbeProps) => {
    mocks.metricRows.push(props);
    return React.createElement(
      'div',
      { 'data-testid': `metric-${props.label}` },
      `${props.label}:${props.value}:${props.subValue ?? ''}`
    );
  },
  ThresholdBar: (props: ThresholdBarProbeProps) => {
    mocks.thresholdBars.push(props);
    return React.createElement('div', { 'data-testid': `bar-${props.label}` }, props.display);
  },
  ReplicaMember: (props: ReplicaProbeProps) => {
    mocks.replicaMembers.push(props);
    return React.createElement('div', { 'data-testid': `replica-${props.name}` }, props.stateStr);
  }
}));

vi.mock('@renderer/features/clusterMonitor/slowQueries/slowQueries', () => ({
  SlowQueries: (props: Record<string, unknown>) => {
    mocks.slowQueries = props;
    return React.createElement('div', { 'data-testid': 'slow-queries' });
  }
}));

import { ClusterMonitorView } from '@renderer/features/clusterMonitor/clusterMonitor.view';

const tab = {
  id: 'monitor-1',
  type: 'cluster-monitor',
  title: 'Monitor',
  order: 0,
  active: true,
  connectionId: 'connection-1',
  pollIntervalMs: 5000
} as ClusterMonitorTab;

function makeStatus(overrides: Partial<ServerStatus> = {}): ServerStatus {
  return {
    host: 'db.example.test:27017',
    version: '8.0.1',
    uptime: 3661,
    localTime: '2026-08-15T10:00:00.000Z',
    process: 'mongod',
    storageEngine: 'wiredTiger',
    connections: { current: 10, available: 90, totalCreated: 200 },
    memory: { resident: 512, virtual: 2048 },
    opcounters: { insert: 10, query: 20, update: 30, delete: 40, getmore: 50, command: 60 },
    network: { bytesIn: 1024, bytesOut: 2048, numRequests: 300 },
    globalLock: {
      currentQueue: { total: 3, readers: 1, writers: 2 },
      activeClients: { total: 7, readers: 4, writers: 3 }
    },
    wiredTiger: {
      cacheSize: 1000,
      cacheUsed: 500,
      dirtyBytes: 50,
      pagesRead: 100,
      pagesWritten: 80,
      evictedUnmodified: 4,
      evictedModified: 2,
      readTicketsAvailable: 100,
      readTicketsTotal: 128,
      writeTicketsAvailable: 90,
      writeTicketsTotal: 128
    },
    cursors: { open: 5, noTimeout: 1, timedOut: 2 },
    documentMetrics: { returned: 100, inserted: 20, updated: 30, deleted: 10 },
    queryExecutor: { scanned: 250, scannedObjects: 1500 },
    replication: {
      setName: 'rs0',
      myState: 1,
      members: [
        {
          name: 'db-1:27017',
          stateStr: 'PRIMARY',
          health: 1,
          self: true,
          uptime: 3600,
          pingMs: 1,
          lagSeconds: 0,
          optimeDate: '2026-08-15T10:00:00.000Z',
          lastHeartbeat: null
        },
        {
          name: 'db-2:27017',
          stateStr: 'SECONDARY',
          health: 1,
          self: false,
          uptime: 3500,
          pingMs: 2,
          lagSeconds: 3,
          optimeDate: '2026-08-15T09:59:57.000Z',
          lastHeartbeat: '2026-08-15T10:00:00.000Z'
        }
      ]
    },
    collectedAt: '2026-08-15T10:00:00.000Z',
    ...overrides
  };
}

const rates: MonitorRates = {
  insert: 1,
  query: 2,
  update: 3,
  delete: 4,
  getmore: 5,
  command: 6,
  netIn: 7,
  netOut: 8,
  requests: 9,
  docsReturned: 10,
  docsInserted: 11,
  docsUpdated: 12,
  docsDeleted: 13,
  wtPagesRead: 14,
  wtPagesWritten: 15,
  keysScanned: 16,
  docsScanned: 150
};

function makeController(
  overrides: Partial<ClusterMonitorController> = {}
): ClusterMonitorController {
  const data = makeStatus();
  const history: HistoryEntry[] = [
    { timestamp: 1, data: makeStatus({ wiredTiger: null }) },
    { timestamp: 2, data }
  ];
  return {
    tab,
    connectionId: 'connection-1',
    isPaused: false,
    pauseLabel: 'Pause monitoring',
    togglePause: vi.fn(),
    pollInterval: 5000,
    handlePollIntervalChange: vi.fn(),
    monitorView: 'metrics',
    slowQueriesApi: null,
    setMonitorView: vi.fn(),
    elapsed: 65,
    adapter: mongodbMonitorAdapter,
    data,
    history,
    sparkTs: [1, 2],
    rateSparkTs: [2],
    rates,
    healthAlerts: [
      { label: 'Connections', value: 'healthy', severity: 'ok' },
      { label: 'Queue', value: 'busy', severity: 'warn' },
      {
        label: 'Cache',
        value: 'full',
        severity: 'critical',
        detail: 'The cache is full.',
        card: { key: 'cache', title: 'WiredTiger Cache' }
      }
    ],
    isLoading: false,
    isError: false,
    errorMessage: undefined,
    refetch: vi.fn(),
    needsSignIn: false,
    signIn: vi.fn(),
    chartHistory: [],
    isOperationsSideDetail: false,
    chartWindow: 300_000,
    setChartWindow: vi.fn(),
    openServerDetails: vi.fn(),
    toolbarTier: 'full',
    showPauseLabel: true,
    isTooNarrowForCards: false,
    isOperationsStacked: false,
    isLogStacked: false,
    toolbarRef: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.select = null;
  mocks.metricCards = [];
  mocks.metricRows = [];
  mocks.thresholdBars = [];
  mocks.replicaMembers = [];
  mocks.slowQueries = null;
});

describe('ClusterMonitorView', () => {
  it('renders nothing before its tab is available', () => {
    const { container } = render(
      <ClusterMonitorView controller={makeController({ tab: undefined })} />
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('draws the overview charts with a window switch and a keyboard readout', () => {
    const controller = makeController({
      chartHistory: [
        { t: 0, values: { 'ops.commands': 600, 'ops.reads': 230, 'ops.writes': 70 } },
        { t: 5_000, values: { 'ops.commands': 611, 'ops.reads': 236, 'ops.writes': 75 } }
      ]
    });
    render(<ClusterMonitorView controller={controller} />);

    expect(screen.getByTestId('monitor-chart-ops')).toBeInTheDocument();
    // The name stays put from poll to poll; the latest values are its description.
    const chart = screen.getByRole('slider', { name: 'Operations, per sec, last 5m' });
    expect(chart).toHaveAccessibleDescription(/Commands rate:611/);
    expect(chart).toHaveAttribute('aria-valuetext', 'The last sample');
    expect(chart).toHaveAttribute('aria-valuenow', '100');
    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    expect(chart.getAttribute('aria-valuetext')).toContain('Commands rate:600');
    fireEvent.keyDown(chart, { key: 'Escape' });
    expect(chart).toHaveAttribute('aria-valuetext', 'The last sample');

    fireEvent.click(screen.getByRole('radio', { name: '15m' }));
    expect(controller.setChartWindow).toHaveBeenCalledExactlyOnceWith(900_000);
  });

  it('names the last sample in the legend, not an older value after a reset', () => {
    render(
      <ClusterMonitorView
        controller={makeController({
          chartHistory: [
            { t: 0, values: { 'ops.commands': 600 } },
            { t: 5_000, values: { 'ops.commands': 611 } },
            { t: 10_000, values: { 'ops.commands': null } }
          ]
        })}
      />
    );
    const chart = screen.getByRole('slider', { name: /^Operations/ });
    expect(chart).toHaveAccessibleDescription(/Commands no value/);
    expect(chart).not.toHaveAccessibleDescription(/611/);
  });

  it('keeps the readout on its sample when a poll adds a point', () => {
    const points = [
      { t: 0, values: { 'ops.commands': 600 } },
      { t: 5_000, values: { 'ops.commands': 611 } }
    ];
    const { rerender } = render(
      <ClusterMonitorView controller={makeController({ chartHistory: points })} />
    );
    const chart = screen.getByRole('slider', { name: /^Operations/ });
    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    expect(chart.getAttribute('aria-valuetext')).toContain('rate:600');
    rerender(
      <ClusterMonitorView
        controller={makeController({
          chartHistory: [...points, { t: 10_000, values: { 'ops.commands': 620 } }]
        })}
      />
    );
    const again = screen.getByRole('slider', { name: /^Operations/ });
    expect(again.getAttribute('aria-valuetext')).toContain('rate:600');
  });

  it('wires the wide toolbar and forwards complete metrics', () => {
    const controller = makeController();
    render(<ClusterMonitorView controller={controller} />);

    /*
     * `radio`, not `button`: both toolbar groups are `SegmentedGroup`, and its segments are real
     * radio inputs. That also means the already-chosen segment fires nothing, because React only
     * calls `onChange` for a radio whose checked value moved. This controller reports `metrics` and
     * `5000`, so those two clicks are correctly no-ops.
     */
    fireEvent.click(screen.getByRole('radio', { name: 'Metrics' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Operations' }));
    expect(controller.setMonitorView).toHaveBeenCalledExactlyOnceWith('operations');

    fireEvent.click(screen.getByRole('radio', { name: '5s' }));
    fireEvent.click(screen.getByRole('radio', { name: '1s' }));
    expect(controller.handlePollIntervalChange).toHaveBeenCalledExactlyOnceWith(1000);
    fireEvent.click(screen.getByRole('button', { name: 'Pause monitoring' }));
    expect(controller.togglePause).toHaveBeenCalledOnce();

    // No `Live` word. Running and paused are carried by the button's verb alone, so the status area
    // does not say the same fact a second time. `ui-guide.md` principle 1. The word survives only
    // for `Error`, which a pause toggle cannot express.
    expect(screen.queryByText('Live')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause monitoring' })).toHaveTextContent('Pause');
    expect(screen.getByText('uptime:65')).toBeInTheDocument();
    expect(screen.getByText('db.example.test:27017')).toBeInTheDocument();
    expect(screen.getByText('MongoDB 8.0.1')).toBeInTheDocument();
    expect(screen.getByText('Uptime: uptime:3661')).toBeInTheDocument();
    /*
     * The health panel: a headline that counts, a healthy chip with no colour, and the worst chip's
     * sentence with a link to its card.
     */
    const health = screen.getByRole('region', { name: 'Server health summary' });
    expect(screen.getByTestId('monitor-health-headline')).toHaveTextContent(
      '1 critical, 1 warning'
    );
    expect(health).toHaveTextContent('Connections healthy');
    expect(health).toHaveTextContent('Queue busy');
    expect(screen.getByTestId('monitor-health-detail')).toHaveTextContent('The cache is full.');
    // The cards are mocked here, so no cache card is on screen and Show is not offered.
    // `monitorHealth.client.test.tsx` covers the link with a card present.
    expect(screen.queryByRole('button', { name: 'Show WiredTiger Cache' })).toBeNull();
    // The live region says the headline and the worst check, never a value.
    expect(screen.getByRole('status')).toHaveTextContent('1 critical, 1 warning: Cache');

    /*
     * The replica-set badge takes no `text-transform`. A set name comes from the database, and
     * `guides/ui-guide.md`'s casing table puts data, identifiers and user input in the
     * no-transform row. A hyphenated shard name would be shouted in the header while the card
     * title below prints the same name untransformed.
     *
     * A class check rather than a text check, because `text-transform` is CSS and happy-dom
     * computes no styles: `textContent` reads `rs0` either way.
     */
    const replicaBadge = screen.getByText('rs0');
    expect(replicaBadge.className).not.toContain('uppercase');

    /*
     * The order is the hierarchy, so this assertion is the hierarchy: four lead cards, then the
     * compact band, then replication. Nine cards of equal weight in declaration order would make
     * the grid a wall.
     *
     * Memory is not in the lead tier: it has two rows, neither with a threshold anyone acts on.
     * Scan Efficiency is, because scan-to-return predicts an index problem before anything else
     * on this screen moves.
     */
    expect(mocks.metricCards.map((card) => card.title)).toEqual([
      // Lead tier
      'Connections',
      'Operations / sec',
      'Scan Efficiency',
      'WiredTiger Cache',
      // Compact band
      'Memory',
      'Network',
      'Documents / sec',
      'Cursors',
      'Global Lock',
      'Replica Set: rs0'
    ]);
    // No `highlight`: it painted the value `--color-primary` on the headline row of every lead
    // card, so with one per card it distinguished nothing among them. The row still leads, by
    // `text-lg font-semibold`.
    expect(mocks.metricRows.find((row) => row.label === 'Query')).toMatchObject({
      value: 'rate:2',
      sparkData: [20, 20],
      sparkTimestamps: [2]
    });
    expect(mocks.metricRows.find((row) => row.label === 'Used')).toMatchObject({
      value: 'bytes:500',
      subValue: 'of bytes:1000',
      sparkData: [0, 500]
    });
    /* The label is short because the lead tier is four across, so the label column is narrow,
       and the `15x` says "ratio" itself. */
    expect(mocks.metricRows.find((row) => row.label === 'Scan-to-return')).toMatchObject({
      value: 'rate:15x',
      subValue: 'high — check indexes'
    });
    /*
     * The tiering, asserted mechanically: the card order above says which cards lead, and these say
     * what leading means. Without them the hierarchy is a declaration order that any later edit
     * can flatten without a test noticing.
     */
    const LEAD = ['Connections', 'Operations / sec', 'Scan Efficiency', 'WiredTiger Cache'];
    const emphasised = mocks.metricRows.filter((row) => row.emphasis);
    // Exactly one headline row per lead card, and not one anywhere else.
    expect(emphasised).toHaveLength(LEAD.length);
    expect(emphasised.map((row) => row.label)).toEqual([
      'Current',
      'Query',
      'Scan-to-return',
      'Used'
    ]);

    /*
     * The bars. Read and write tickets have a bar, so a reader does not have to do the division in
     * `104 / 128`. The lock queue deliberately has no bar: a queue has no maximum, so there is no
     * denominator for "how full".
     */
    expect(mocks.thresholdBars.map((bar) => bar.label)).toEqual([
      'Usage',
      'Cache fill',
      'Read tickets in use',
      'Write tickets in use'
    ]);
    // Pressure, not availability: a full bar means contention, like every other bar here.
    expect(mocks.thresholdBars.find((bar) => bar.label === 'Read tickets in use')).toMatchObject({
      display: '28 / 128 in use'
    });

    /*
     * The lifetime totals are not on the cards: five cumulative figures that do not move inside a
     * session do not belong among live rates, so they are behind a disclosure. `Timed out` is not
     * among them: its own tooltip says a rising count is the signal, so it keeps its sparkline and
     * its place in Cursors.
     */
    for (const gone of ['Total Created', 'Total In', 'Total Out', 'Total returned']) {
      expect(mocks.metricRows.find((row) => row.label === gone)).toBeUndefined();
    }
    expect(mocks.metricRows.find((row) => row.label === 'Timed out')?.sparkData).toBeDefined();

    expect(mocks.replicaMembers).toEqual([
      expect.objectContaining({ name: 'db-1:27017', stateStr: 'PRIMARY', self: true }),
      expect.objectContaining({ name: 'db-2:27017', stateStr: 'SECONDARY', lagSeconds: 3 })
    ]);
    expect(controller.toolbarRef).toHaveBeenCalledWith(expect.any(HTMLDivElement));
  });

  it('uses the compact selector and renders paused metrics without optional server data', () => {
    const data = makeStatus({
      connections: { current: 10, available: 0, totalCreated: 10 },
      wiredTiger: null,
      replication: null
    });
    const controller = makeController({
      isPaused: true,
      pauseLabel: 'Resume monitoring',
      elapsed: 0,
      toolbarTier: 'compactInterval',
      data,
      history: [{ timestamp: 1, data }],
      rates: null,
      healthAlerts: [],
      // Two samples with no WiredTiger: the cache chart is left out, as the cache card is.
      chartHistory: [
        { t: 1, values: { 'connections.current': 10, 'cache.used': null } },
        { t: 5_001, values: { 'connections.current': 10, 'cache.used': null } }
      ]
    });
    render(<ClusterMonitorView controller={controller} />);

    expect(screen.queryByText('Interval')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Polling interval' }), {
      target: { value: '1000' }
    });
    expect(controller.handlePollIntervalChange).toHaveBeenCalledWith(1000);
    expect(mocks.select).toMatchObject({
      value: '5000',
      selectSize: 'xs',
      disableFocusRing: true
    });
    // The button is the one carrier: its verb, its icon and, while paused, its colour.
    expect(screen.queryByText('Paused')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume monitoring' })).toHaveTextContent('Resume');
    expect(screen.queryByText('uptime:0')).not.toBeInTheDocument();
    expect(screen.queryByText('Usage')).not.toBeInTheDocument();
    expect(screen.queryByText('WiredTiger Cache')).not.toBeInTheDocument();
    expect(screen.queryByText('Replica Set: rs0')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(mocks.metricRows.find((row) => row.label === 'Query')).toMatchObject({ value: '—' });
    expect(mocks.metricRows.find((row) => row.label === 'In / sec')).toMatchObject({
      value: '0 B'
    });
  });

  it('renders loading and both server-status errors', () => {
    const { rerender } = render(
      <ClusterMonitorView controller={makeController({ isLoading: true })} />
    );
    expect(screen.getByTestId('loader')).toHaveTextContent('Connecting to server...');

    const failed = makeController({
      isError: true,
      errorMessage: 'Connection refused'
    });
    rerender(<ClusterMonitorView controller={failed} />);
    expect(screen.getByText('Error')).toBeInTheDocument();
    expect(screen.getByText('Connection refused')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(failed.refetch).toHaveBeenCalledOnce();

    rerender(
      <ClusterMonitorView controller={makeController({ isError: true, errorMessage: undefined })} />
    );
    expect(screen.getByText(/clusterMonitor role/)).toBeInTheDocument();
  });

  it('forwards operations mode and tolerates metrics without data', () => {
    const operations = makeController({
      monitorView: 'operations',
      connectionId: 'connection-2',
      pollInterval: 1000,
      isPaused: true,
      slowQueriesApi: {} as never
    });
    const { rerender } = render(<ClusterMonitorView controller={operations} />);

    expect(screen.getByTestId('slow-queries')).toBeInTheDocument();
    expect(mocks.slowQueries).toMatchObject({
      api: operations.slowQueriesApi,
      connectionId: 'connection-2',
      pollInterval: 1000,
      isPaused: true
    });

    rerender(<ClusterMonitorView controller={makeController({ data: undefined })} />);
    expect(screen.queryByTestId('slow-queries')).not.toBeInTheDocument();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('covers warning and healthy summaries plus cache pressure levels', () => {
    const warningData = makeStatus({
      replication: null,
      wiredTiger: {
        ...makeStatus().wiredTiger!,
        cacheSize: 100,
        cacheUsed: 95
      }
    });
    const { rerender } = render(
      <ClusterMonitorView
        controller={makeController({
          data: warningData,
          history: [{ timestamp: 1, data: warningData }],
          healthAlerts: [
            { label: 'Connections', value: 'healthy', severity: 'ok' },
            { label: 'Queue', value: 'busy', severity: 'warn' }
          ],
          rates: { ...rates, docsReturned: 0 }
        })}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('1 warning');
    expect(screen.getByRole('region', { name: 'Server health summary' })).toHaveTextContent(
      'Queue busy'
    );
    expect(screen.queryByTestId('metric-Scan-to-return ratio')).not.toBeInTheDocument();

    const healthyData = makeStatus({
      replication: null,
      wiredTiger: {
        ...makeStatus().wiredTiger!,
        cacheSize: 100,
        cacheUsed: 80
      }
    });
    rerender(
      <ClusterMonitorView
        controller={makeController({
          data: healthyData,
          history: [{ timestamp: 1, data: healthyData }],
          healthAlerts: [{ label: 'Connections', value: 'healthy', severity: 'ok' }],
          rates: { ...rates, docsScanned: 50 }
        })}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('No issues detected');
    expect(screen.getByRole('region', { name: 'Server health summary' })).toHaveTextContent(
      'Connections healthy'
    );
    expect(mocks.metricRows.at(-1)).toBeDefined();

    const emptyCache = makeStatus({
      replication: null,
      wiredTiger: { ...makeStatus().wiredTiger!, cacheSize: 0, cacheUsed: 0 }
    });
    rerender(
      <ClusterMonitorView
        controller={makeController({
          data: emptyCache,
          history: [{ timestamp: 1, data: emptyCache }],
          healthAlerts: [],
          rates: null
        })}
      />
    );
    expect(screen.queryByText('Cache fill')).not.toBeInTheDocument();
  });

  /**
   * An idle server. Two of its cards must keep their shape when nothing is happening, which is
   * when a layout has the least slack.
   */
  describe('an idle server', () => {
    const idle = () =>
      makeController({
        rates: { ...rates, docsReturned: 0, docsScanned: 0 },
        data: makeStatus({
          wiredTiger: {
            cacheSize: 1000,
            cacheUsed: 500,
            dirtyBytes: 50,
            pagesRead: 100,
            pagesWritten: 80,
            evictedUnmodified: 4,
            evictedModified: 2,
            // A server that does not report tickets at all.
            readTicketsAvailable: 0,
            readTicketsTotal: 0,
            writeTicketsAvailable: 0,
            writeTicketsTotal: 0
          }
        })
      });

    it('omits the ticket bars rather than drawing a full-alarm bar on an untouched server', () => {
      render(<ClusterMonitorView controller={idle()} />);

      const labels = mocks.thresholdBars.map((bar) => bar.label);
      expect(labels).not.toContain('Read tickets in use');
      expect(labels).not.toContain('Write tickets in use');
      expect(screen.queryByText('Tickets (concurrency)')).toBeNull();
      // The cache's own bar is unaffected — this hides one section, not the card.
      expect(labels).toContain('Cache fill');
    });

    it('still draws both ticket bars when the server does report them', () => {
      render(<ClusterMonitorView controller={makeController()} />);

      const labels = mocks.thresholdBars.map((bar) => bar.label);
      expect(labels).toContain('Read tickets in use');
      expect(labels).toContain('Write tickets in use');
    });

    it('keeps the scan-to-return row instead of collapsing the card to two rows', () => {
      render(<ClusterMonitorView controller={idle()} />);

      const row = mocks.metricRows.find((r) => r.label === 'Scan-to-return');
      expect(row).toBeDefined();
      expect(row?.value).toBe('—');
      expect(row?.subValue).toBe('no reads yet');
      // It is still the card's headline: losing the emphasis would cost the same height.
      expect(row?.emphasis).toBe(true);
    });

    it('reports the ratio once reads exist', () => {
      render(<ClusterMonitorView controller={makeController()} />);

      const row = mocks.metricRows.find((r) => r.label === 'Scan-to-return');
      expect(row?.value).toBe('rate:15x');
      expect(row?.subValue).toBe('high — check indexes');
    });
  });
});

/**
 * A source assertion, because the bug it guards is invisible to a rendered test.
 *
 * The metric tiers pick their column count with container queries (`@min-[900px]` and friends).
 * `@container` must sit on the capped `max-w-*` wrapper that holds the cards, not on the SimpleBar,
 * the full panel: otherwise the query measures one element while another constrains the cards. At
 * a 2000px window the panel is 1577px, which switches the band to five columns for a grid that is
 * still 1120px wide: 211px cards with every label shredded to `Phy…`.
 *
 * happy-dom computes no layout, so nothing rendered here can see it. What is checkable is the
 * structural rule: the element that answers the container query must be the element that caps the
 * width. If those separate, every threshold in both tiers becomes a number about something else.
 */
describe('the metric tiers query the element that constrains them', () => {
  // The code with its comments blanked: a class string in a comment does not count.
  const source = readRendererFile('features/clusterMonitor/clusterMonitor.view.tsx').code;

  it('puts @container on the capped wrapper, not on the scroller', () => {
    // The scroller must NOT carry it.
    expect(source).not.toMatch(/SimpleBar className="h-full @container"/);
    // One element carries both the cap and the container.
    expect(source).toMatch(/max-w-\[\d+px\] mx-auto @container/);
  });

  it('caps at a width the tiers can actually fill', () => {
    // 1800px is four cards at ~430px. `max-w-6xl` (1152px) could not fit four of anything at a
    // readable width, so the widest step was unreachable by construction.
    const cap = /max-w-\[(\d+)px\]/.exec(source);
    expect(cap).not.toBeNull();
    expect(Number(cap?.[1])).toBeGreaterThanOrEqual(1500);
  });
});

/**
 * The rule the fourth arrangement is built on, asserted on the source because nothing else can
 * see it: happy-dom computes no layout, so `columns-4` and `columns-9` are indistinguishable
 * strings, and a screenshot only shows the widths someone thought to shoot.
 */
describe('the column flow always has more cards than columns', () => {
  const source = readRendererFile('features/clusterMonitor/metrics/metricsGrid.tsx').code;

  it('packs every card in ONE flow rather than one flow per tier', () => {
    // Two flows is what stranded cards: each tier's height is its own tallest card, and a tier
    // with as many columns as cards packs nothing at all.
    const flows = source.match(/className="columns-1/g) ?? [];
    expect(flows).toHaveLength(1);
    expect(source).toMatch(/<LeadTier \{\.\.\.tier\} \/>\s*<BandTier \{\.\.\.tier\} \/>/);
  });

  /**
   * A multicol container trims the trailing margin of the last box in each column, so the flow's
   * box ends exactly on that card's border edge. The lowest card would then sit directly on the
   * lifetime-totals block below it. The separation has to be the flow's own margin.
   */
  it('carries its own bottom margin rather than leaning on a card to supply it', () => {
    const flow = /className="(columns-1[^"]*)"/.exec(source);
    expect(flow).not.toBeNull();
    expect(flow?.[1]?.split(' ') ?? []).toContain('mb-4');
  });

  it('never asks for as many columns as there are cards', () => {
    // Nine cards: four lead, five band. At `columns-9` the flow is `items-start` again.
    const counts = [...source.matchAll(/columns-(\d+)/g)].map((m) => Number(m[1]));
    expect(counts.length).toBeGreaterThan(0);
    expect(Math.max(...counts)).toBeLessThan(9);
  });
});
/**
 * The floor beneath the compact tier: below it the view drops the metric cards entirely, because
 * a card's `label … spark value` row cannot be made to work under about 260px (it showed
 * `Connections 9/838.` and `Operatio / sec`). The health strip survives because it is already
 * short pills of the five numbers that matter.
 */
describe('ClusterMonitorView when the panel is too narrow for cards', () => {
  it('renders the health values as text, with no cards and no strip', () => {
    render(<ClusterMonitorView controller={makeController({ isTooNarrowForCards: true })} />);

    expect(screen.getByTestId('cluster-monitor-too-narrow')).toBeInTheDocument();
    // The values survive; the layout around them does not.
    expect(screen.getByText('healthy')).toBeInTheDocument();
    expect(screen.getByText('busy')).toBeInTheDocument();
    expect(screen.getByText('full')).toBeInTheDocument();
    expect(mocks.metricCards).toHaveLength(0);
    expect(screen.queryByLabelText('Server health summary')).toBeNull();
  });

  it('renders the cards at any width above the floor', () => {
    render(<ClusterMonitorView controller={makeController()} />);
    expect(mocks.metricCards.length).toBeGreaterThan(0);
  });

  /**
   * The toolbar collapses with the body: replacing the cards alone would leave five ragged rows of
   * controls above four lines of text.
   *
   * Pause is the one control that stays, because a poll is still running behind the summary and it
   * has no other route. Its word is what goes, and `clusterMonitor.widths.ts` decides
   * when from the parts the row is holding: the button is 56.9px with its label and 27px without,
   * against a view switch at 116.7 that cannot shed anything.
   */
  it('keeps Pause and drops its word, at both verbs', () => {
    const { rerender } = render(
      <ClusterMonitorView controller={makeController({ showPauseLabel: false })} />
    );
    const pause = screen.getByRole('button', { name: 'Pause monitoring' });
    expect(pause).toBeInTheDocument();
    expect(pause).not.toHaveTextContent('Pause');
    // The verb survives for a pointer and for a screen reader; only the width loses it.
    expect(pause).toHaveAttribute('title', 'Pause monitoring');

    rerender(
      <ClusterMonitorView
        controller={makeController({
          showPauseLabel: false,
          isPaused: true,
          // The real controller computes one from the other; this double keeps them apart, so a
          // case about the paused verb has to set both or it measures the running one.
          pauseLabel: 'Resume monitoring'
        })}
      />
    );
    const resume = screen.getByRole('button', { name: 'Resume monitoring' });
    expect(resume).not.toHaveTextContent('Resume');
    expect(resume).toHaveAttribute('title', 'Resume monitoring');
  });

  it('draws the word again above the floor', () => {
    render(<ClusterMonitorView controller={makeController()} />);
    expect(screen.getByRole('button', { name: 'Pause monitoring' })).toHaveTextContent('Pause');
  });

  /**
   * Monotonic, which needs both inputs rather than either one. The budget alone hands the word
   * back below the content floor, because the floor takes the interval and the clock off the row
   * and that frees more than the word costs. Dragging a panel narrower would then turn
   * the label on, off, on and off again. `showPauseLabel` is the room and the floor together,
   * so it only ever goes one way as the panel narrows.
   */
  it('keeps the word off below the floor even when the row would have room', () => {
    render(
      <ClusterMonitorView
        controller={makeController({
          // Exactly the state the budget would say yes to: below the floor the interval and the
          // clock are gone, so the row has room the word could use.
          isTooNarrowForCards: true,
          toolbarTier: 'full',
          showPauseLabel: false
        })}
      />
    );
    const pause = screen.getByRole('button', { name: 'Pause monitoring' });
    expect(pause).toBeInTheDocument();
    expect(pause).not.toHaveTextContent('Pause');
  });
});

/**
 * The bridge measures the panel on the monitor's toolbar, and the toolbar stays while the
 * Operations lists draw stacked rows. So the ref stays attached and the panel can widen back out.
 */
describe('ClusterMonitorView with stacked Operations rows', () => {
  it('hands the stacked state to the Operations view and keeps the measured toolbar', () => {
    const controller = makeController({
      monitorView: 'operations',
      slowQueriesApi: {} as never,
      isOperationsStacked: true
    });
    render(<ClusterMonitorView controller={controller} />);

    expect(mocks.slowQueries).toMatchObject({ isStacked: true, isTooNarrow: false });
    expect(controller.toolbarRef).toHaveBeenCalledWith(expect.any(HTMLDivElement));
  });
});

/** The log lists' stacked state goes to the Operations view as well. */
describe('ClusterMonitorView with stacked log rows', () => {
  it('hands the Statements and Query Log stacked state to the Operations view', () => {
    render(
      <ClusterMonitorView
        controller={makeController({
          monitorView: 'operations',
          slowQueriesApi: {} as never,
          isLogStacked: true
        })}
      />
    );
    expect(mocks.slowQueries).toMatchObject({ isLogStacked: true, isStacked: false });
  });
});
