/**
 * The Cluster Monitor view on a PostgreSQL sample, with the real cards: the header with the
 * sample's cost and the slow-sample notice, no Metrics and Operations switch, a "Not available"
 * card with its hint, the pg_stat_statements steps, the members of the replication, and the
 * database picker that reaches the controller.
 */
import type { ClusterMonitorController } from '@renderer/features/clusterMonitor/clusterMonitor.types';
import { postgresqlMonitorAdapter } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorAdapter';
import type { PostgresqlSnapshot } from '@shared/providers/monitor/monitorWire';
import type { ClusterMonitorTab } from '@shared/types';
import { fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  PG_SNAPSHOT,
  PG_SNAPSHOT_PLAIN_STANDBY,
  PG_STATEMENTS_STEPS
} from '../../../../../.storybook/fixtures/monitoringPostgresql';

vi.mock('simplebar-react', () => ({
  default: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) =>
    React.createElement('div', props, children)
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: {
    options: Array<{ value: string; label: string }>;
    value: string;
    onChange: (value: string) => void;
    'aria-label'?: string;
  }) =>
    React.createElement(
      'select',
      {
        'aria-label': props['aria-label'] ?? 'Polling interval',
        value: props.value,
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
          props.onChange(event.target.value)
      },
      props.options.map((option) =>
        React.createElement('option', { key: option.value, value: option.value }, option.label)
      )
    )
}));

import { ClusterMonitorView } from '@renderer/features/clusterMonitor/clusterMonitor.view';

const tab: ClusterMonitorTab = {
  id: 'tab-pg',
  type: 'cluster-monitor',
  title: 'Monitor: Analytics',
  order: 0,
  active: true,
  connectionId: 'pg-1',
  pollIntervalMs: 5000
};

function controller(
  snapshot: PostgresqlSnapshot,
  overrides: Partial<ClusterMonitorController> = {}
): ClusterMonitorController {
  const model = postgresqlMonitorAdapter.toModel(snapshot);
  return {
    tab,
    connectionId: 'pg-1',
    isPaused: false,
    pauseLabel: 'Pause monitoring',
    togglePause: vi.fn(),
    pollInterval: 5000,
    handlePollIntervalChange: vi.fn(),
    monitorView: 'metrics',
    slowQueriesApi: null,
    setMonitorView: vi.fn(),
    elapsed: 12,
    adapter: postgresqlMonitorAdapter,
    data: undefined,
    snapshot,
    history: [{ timestamp: Date.parse(snapshot.collectedAt), data: snapshot }],
    cardContext: { database: null, databases: ['postgres', 'staging', 'warehouse'] },
    pickDatabase: vi.fn(),
    sparkTs: [],
    rateSparkTs: [],
    rates: null,
    healthAlerts: postgresqlMonitorAdapter.health(model, null),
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

describe('ClusterMonitorView on PostgreSQL', () => {
  it('the header: host, role, version, database and the sample cost; the view switch', () => {
    render(<ClusterMonitorView controller={controller(PG_SNAPSHOT)} />);
    // The header, and the members card's own row.
    expect(screen.getAllByText('analytics.db.internal:5432')).toHaveLength(2);
    expect(screen.getByText('Primary')).toBeTruthy();
    expect(screen.getByText('PostgreSQL 18.1')).toBeTruthy();
    expect(screen.getByText('Database: warehouse')).toBeTruthy();
    expect(screen.getByTestId('monitor-sample-cost').textContent).toBe('Sample 38 ms');
    // A fast sample has no notice.
    expect(screen.queryByTestId('monitor-slow-sample')).toBeNull();
    // The Operations view.
    expect(screen.getByTestId('monitor-view-operations')).toBeTruthy();
    // The health strip, and the cards.
    expect(screen.getByRole('region', { name: 'Server health summary' }).textContent).toContain(
      'Idle in Transaction 1m 35s'
    );
    expect(screen.getByText('Locks and Waits')).toBeTruthy();
    expect(screen.getByText('Replication: primary')).toBeTruthy();
    expect(screen.getByText('analytics-replica-2')).toBeTruthy();
  });

  it('a sample slower than half the interval says so, and leaves the interval alone', () => {
    const handlePollIntervalChange = vi.fn();
    const { rerender } = render(
      <ClusterMonitorView
        controller={controller(PG_SNAPSHOT_PLAIN_STANDBY, { handlePollIntervalChange })}
      />
    );
    expect(screen.getByTestId('monitor-slow-sample').textContent).toContain(
      'The last sample took 2.9s, more than half the 5s interval.'
    );
    expect(handlePollIntervalChange).not.toHaveBeenCalled();
    // At a 10-second interval the same sample is no notice.
    rerender(
      <ClusterMonitorView
        controller={controller(PG_SNAPSHOT_PLAIN_STANDBY, { pollInterval: 10_000 })}
      />
    );
    expect(screen.queryByTestId('monitor-slow-sample')).toBeNull();
  });

  it('an unavailable section and the pg_stat_statements steps, beside cards that still draw', () => {
    render(<ClusterMonitorView controller={controller(PG_SNAPSHOT_PLAIN_STANDBY)} />);
    const checkpoints = screen.getByTestId('monitor-notice-checkpoints-unavailable');
    expect(within(checkpoints).getByText('Not available')).toBeTruthy();
    expect(within(checkpoints).getByText('The read took longer than 3 seconds.')).toBeTruthy();
    const statements = screen.getByTestId('monitor-notice-statements-off');
    expect(within(statements).getByText('Not enabled')).toBeTruthy();
    expect(within(statements).getByText(PG_STATEMENTS_STEPS)).toBeTruthy();
    expect(screen.getByText('Your own sessions only')).toBeTruthy();
    expect(screen.getByText('Tuples / sec')).toBeTruthy();
  });

  it('the picker sends the database to the controller', () => {
    const pickDatabase = vi.fn();
    render(<ClusterMonitorView controller={controller(PG_SNAPSHOT, { pickDatabase })} />);
    fireEvent.change(screen.getByLabelText('Database'), { target: { value: 'staging' } });
    expect(pickDatabase).toHaveBeenCalledWith('staging');
  });

  it('a long table name is cut with its full name in the title', () => {
    render(<ClusterMonitorView controller={controller(PG_SNAPSHOT)} />);
    const list = screen.getByTestId('monitor-list-top');
    expect(within(list).getByTitle('sales.order_events')).toBeTruthy();
  });
});

describe("the identity line's server window link", () => {
  it("shows the adapter's serverDetails and opens it; no link without one", () => {
    const openServerDetails = vi.fn();
    const adapter = {
      ...postgresqlMonitorAdapter,
      serverDetails: { label: 'All INFO fields', modal: 'redis-server-info' as const }
    };
    const { unmount } = render(
      <ClusterMonitorView
        controller={controller(PG_SNAPSHOT, { adapter: adapter as never, openServerDetails })}
      />
    );
    fireEvent.click(screen.getByTestId('monitor-server-details'));
    expect(openServerDetails).toHaveBeenCalledOnce();
    expect(screen.getByTestId('monitor-server-details').textContent).toBe('All INFO fields');
    unmount();
    render(<ClusterMonitorView controller={controller(PG_SNAPSHOT)} />);
    expect(screen.queryByTestId('monitor-server-details')).toBeNull();
  });
});
