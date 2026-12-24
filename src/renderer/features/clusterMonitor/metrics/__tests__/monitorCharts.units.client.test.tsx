import { clickhouseCharts } from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorCharts';
import { MonitorCharts } from '@renderer/features/clusterMonitor/metrics/monitorCharts';
import type { MonitorChartPoint } from '@renderer/features/clusterMonitor/monitorModel';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

const point = (t: number, extra: Partial<MonitorChartPoint> = {}): MonitorChartPoint => ({
  t,
  values: { 'memory.busiest': 100 + t, 'queries.selects': 5 + t },
  ...extra
});

const draw = (history: MonitorChartPoint[]) =>
  render(
    <MonitorCharts
      charts={clickhouseCharts as never}
      history={history}
      windowMs={300_000}
      onWindowChange={() => {}}
    />
  );

describe('MonitorCharts unit', () => {
  it('names the memory chart "busiest replica" on a cluster', () => {
    draw([point(0), point(5_000)]);
    const chart = screen.getByTestId('monitor-chart-memory');
    expect(within(chart).getByText('busiest replica')).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Memory, busiest replica, last 5m' })).toBeVisible();
  });

  it('prefers the unit the reading gives, in the title and in the accessible name', () => {
    const units = { memory: 'this server' };
    draw([point(0, { units }), point(5_000, { units })]);
    const chart = screen.getByTestId('monitor-chart-memory');
    expect(within(chart).getByText('this server')).toBeInTheDocument();
    expect(within(chart).queryByText('busiest replica')).not.toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Memory, this server, last 5m' })).toBeVisible();
    // The other charts keep their own unit.
    expect(screen.getByRole('slider', { name: 'Queries, per sec, last 5m' })).toBeVisible();
  });
});
