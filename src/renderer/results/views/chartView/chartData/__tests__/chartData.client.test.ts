import {
  buildChartData,
  chartOptionInputOf
} from '@renderer/results/views/chartView/chartData/chartData';
import type { ChartTheme } from '@renderer/results/views/chartView/chartOption/chartTheme';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it } from 'vitest';

/** The seam where a configuration and the rows become what the chart draws. */

const ROWS = [
  { x: 1, y: 2, status: 'a' },
  { x: 1, y: 5, status: 'b' },
  { x: 2, y: 3, status: 'a' }
];

const config = (over: Partial<ChartConfig>): ChartConfig => ({
  chartType: 'bar',
  xAxisField: 'status',
  yAxisFields: ['y'],
  aggregation: 'sum',
  ...over
});

describe('buildChartData', () => {
  it('aggregates the rows of a plain chart by its X field', () => {
    expect(buildChartData(ROWS, config({}))).toEqual({
      labels: ['a', 'b'],
      series: [{ name: 'y', values: [5, 5], measureIndex: 0 }]
    });
  });

  it('reads the single Y field of an older configuration', () => {
    const data = buildChartData(ROWS, config({ yAxisFields: undefined, yAxisField: 'y' }));
    expect(data.series[0]?.values).toEqual([5, 5]);
  });

  it('draws one point per row for a scatter of a numeric X', () => {
    const data = buildChartData(ROWS, config({ chartType: 'scatter', xAxisField: 'x' }));
    expect(data.labels).toEqual([]);
    expect(data.series[0]?.points).toEqual([
      [1, 2],
      [1, 5],
      [2, 3]
    ]);
  });

  it('aggregates a scatter whose X holds no number', () => {
    expect(buildChartData(ROWS, config({ chartType: 'scatter' }))).toEqual(
      buildChartData(ROWS, config({}))
    );
  });

  it('reads numeric text as numbers with the field kinds', () => {
    const rows = [{ status: 'a', y: '2.5' }];
    const kinds = new Map([['y', { numericText: true as const }]]);
    expect(buildChartData(rows, config({}), kinds).series[0]?.values).toEqual([2.5]);
    expect(buildChartData(rows, config({})).series[0]?.values).toEqual([0]);
  });

  it('draws nothing with no Y field', () => {
    expect(buildChartData(ROWS, config({ yAxisFields: [] }))).toEqual({ labels: [], series: [] });
  });
});

describe('chartOptionInputOf', () => {
  const theme = { background: '#000' } as ChartTheme;
  const data = { labels: [], series: [] };

  it('copies the look of the configuration, and the size the caller knows', () => {
    const look = config({
      title: 'Orders',
      stacked: true,
      seriesColors: ['#f00'],
      showLegend: false,
      showLabels: true,
      dualAxis: { rightAxisIndices: [1] },
      showTrendLine: true
    });
    expect(chartOptionInputOf(look, data, theme, { isSmall: true })).toEqual({
      theme,
      chartType: 'bar',
      chartData: data,
      title: 'Orders',
      stacked: true,
      seriesColors: ['#f00'],
      isSmall: true,
      showLegend: false,
      showLabels: true,
      dualAxis: { rightAxisIndices: [1] },
      showTrendLine: true,
      dateInterval: undefined
    });
  });

  it('gives the date interval only when the date aggregation groups the X field', () => {
    const dateAggregation = { field: 'status', interval: 'week' } as const;
    expect(chartOptionInputOf(config({ dateAggregation }), data, theme).dateInterval).toBe('week');
    expect(
      chartOptionInputOf(
        config({ dateAggregation: { ...dateAggregation, field: 'other' } }),
        data,
        theme
      ).dateInterval
    ).toBeUndefined();
  });
});
