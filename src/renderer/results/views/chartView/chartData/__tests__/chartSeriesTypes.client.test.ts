import {
  buildChartData,
  chartOptionInputOf
} from '@renderer/results/views/chartView/chartData/chartData';
import { buildChartOption } from '@renderer/results/views/chartView/chartOption/buildChartOption';
import type { ChartTheme } from '@renderer/results/views/chartView/chartOption/chartTheme';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it } from 'vitest';

/** Bars with a line (2.3.0 chart rework): `seriesTypes` on a bar chart. */

const THEME = {
  foreground: '#e1e4e8',
  foregroundSecondary: '#8b929e',
  background: '#18181c',
  backgroundSecondary: '#1f1f25',
  border: '#32323c',
  primary: '#00D474',
  isDark: true,
  chartColors: ['#00D474', '#6366f1', '#f59e0b', '#ec4899']
} as ChartTheme;

const ROWS = [
  { day: 'mon', channel: 'organic', orders: 30, rate: 0.02 },
  { day: 'mon', channel: 'paid', orders: 10, rate: 0.04 },
  { day: 'tue', channel: 'organic', orders: 5, rate: 0.03 },
  { day: 'tue', channel: 'paid', orders: 15, rate: 0.05 }
];

const config = (over: Partial<ChartConfig> = {}): ChartConfig => ({
  chartType: 'bar',
  xAxisField: 'day',
  yAxisFields: ['orders', 'rate'],
  aggregation: 'sum',
  seriesTypes: ['bar', 'line'],
  ...over
});

const optionOf = (over: Partial<ChartConfig> = {}) => {
  const c = config(over);
  return buildChartOption(chartOptionInputOf(c, buildChartData(ROWS, c), THEME)) as any;
};

describe('bars with a line', () => {
  it('draws a line measure as a line over the bars', () => {
    const option = optionOf();
    expect(option.series.map((s: any) => [s.name, s.type])).toEqual([
      ['orders', 'bar'],
      ['rate', 'line']
    ]);
    const line = option.series[1];
    expect(line).toMatchObject({ connectNulls: false, smooth: false, z: 3 });
    expect(line.data).toEqual([0.06, 0.08]);
    expect(line.lineStyle.color).toBe('#6366f1');
  });

  it('draws every group of a line measure as a line', () => {
    const option = optionOf({ groupByFields: ['channel'] });
    expect(option.series.map((s: any) => [s.name, s.type])).toEqual([
      ['organic - orders', 'bar'],
      ['organic - rate', 'line'],
      ['paid - orders', 'bar'],
      ['paid - rate', 'line']
    ]);
  });

  it('keeps the axis choice of the dual axis, and puts the line on the right when asked', () => {
    expect(Array.isArray(optionOf().yAxis)).toBe(false);
    const dual = optionOf({ dualAxis: { rightAxisIndices: [1] } });
    expect(dual.yAxis).toHaveLength(2);
    expect(dual.series.map((s: any) => s.yAxisIndex)).toEqual([0, 1]);
    expect(dual.yAxis[1].name).toBe('rate');
  });

  it('stacks the bars and never the line', () => {
    const option = optionOf({ groupByFields: ['channel'], stacked: true });
    expect(option.series.map((s: any) => s.stack ?? null)).toEqual(['total', null, 'total', null]);
  });

  it('keeps a line measure out of the shares of a 100% stacked chart, on a right axis', () => {
    const c = config({ groupByFields: ['channel'], stacked: true, stackMode: 'percent' });
    const data = buildChartData(ROWS, c);
    expect(data.percent).toBe(true);
    expect(data.series.map((s) => s.values)).toEqual([
      [75, 25],
      [0.02, 0.03],
      [25, 75],
      [0.04, 0.05]
    ]);
    const option = buildChartOption(chartOptionInputOf(c, data, THEME)) as any;
    expect(option.yAxis).toHaveLength(2);
    expect(option.yAxis[0]).toMatchObject({ min: 0, max: 100 });
    expect(option.yAxis[1].min).toBeUndefined();
    expect(option.series.map((s: any) => s.yAxisIndex)).toEqual([0, 1, 0, 1]);
  });

  it('draws only bars on any other chart type, and for a measure with no entry', () => {
    expect(optionOf({ seriesTypes: ['line'] }).series.map((s: any) => s.type)).toEqual([
      'line',
      'bar'
    ]);
    expect(optionOf({ seriesTypes: [] }).series.map((s: any) => s.type)).toEqual(['bar', 'bar']);
    expect(optionOf({ chartType: 'stackedBar' }).series.every((s: any) => s.type === 'bar')).toBe(
      true
    );
    expect(optionOf({ chartType: 'hbar' }).series.every((s: any) => s.type === 'bar')).toBe(true);
  });
});
