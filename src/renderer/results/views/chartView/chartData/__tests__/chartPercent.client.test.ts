import {
  buildChartData,
  chartOptionInputOf
} from '@renderer/results/views/chartView/chartData/chartData';
import {
  asksPercent,
  escapeHtml,
  percentStack,
  percentText,
  percentTooltipFormatter
} from '@renderer/results/views/chartView/chartData/chartPercent';
import { buildChartOption } from '@renderer/results/views/chartView/chartOption/buildChartOption';
import type { ChartTheme } from '@renderer/results/views/chartView/chartOption/chartTheme';
import type { AggregatedChartData } from '@renderer/results/views/chartView/types';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it } from 'vitest';

/** The 100% stacked chart (2.3.0 chart rework). */

const THEME: ChartTheme = {
  foreground: '#e1e4e8',
  foregroundSecondary: '#8b929e',
  foregroundTertiary: '#5c6370',
  background: '#18181c',
  backgroundSecondary: '#1f1f25',
  backgroundTertiary: '#282830',
  border: '#32323c',
  primary: '#00D474',
  isDark: true,
  chartColors: ['#00D474', '#6366f1', '#f59e0b']
};

const ROWS = [
  { day: 'mon', channel: 'organic', orders: 30 },
  { day: 'mon', channel: 'paid', orders: 10 },
  { day: 'tue', channel: 'organic', orders: 5 },
  { day: 'tue', channel: 'paid', orders: 15 },
  { day: 'wed', channel: 'organic', orders: 0 },
  { day: 'wed', channel: 'paid', orders: 0 }
];

const config = (over: Partial<ChartConfig> = {}): ChartConfig => ({
  chartType: 'bar',
  xAxisField: 'day',
  yAxisFields: ['orders'],
  aggregation: 'sum',
  groupByFields: ['channel'],
  stacked: true,
  stackMode: 'percent',
  ...over
});

describe('asksPercent', () => {
  it('needs a stacking type that is stacked, in percent mode', () => {
    expect(asksPercent(config())).toBe(true);
    expect(asksPercent(config({ chartType: 'hbar' }))).toBe(true);
    expect(asksPercent(config({ chartType: 'area' }))).toBe(true);
    expect(asksPercent(config({ chartType: 'stackedBar', stacked: false }))).toBe(true);
    expect(asksPercent(config({ stacked: false }))).toBe(false);
    expect(asksPercent(config({ stackMode: undefined }))).toBe(false);
    expect(asksPercent(config({ chartType: 'line' }))).toBe(false);
    expect(asksPercent(config({ chartType: 'pie' }))).toBe(false);
  });
});

describe('percentStack', () => {
  it('scales the parts of each label to add to 100 and keeps the real values', () => {
    const data = buildChartData(ROWS, config());
    expect(data.percent).toBe(true);
    expect(data.labels).toEqual(['mon', 'tue', 'wed']);
    const [organic, paid] = data.series;
    expect(organic?.values).toEqual([75, 25, null]);
    expect(paid?.values).toEqual([25, 75, null]);
    expect(organic?.rawValues).toEqual([30, 5, 0]);
    for (const i of [0, 1]) {
      expect((organic?.values[i] ?? 0) + (paid?.values[i] ?? 0)).toBeCloseTo(100);
    }
  });

  it('draws nothing for a label whose total is 0, and keeps a gap a gap', () => {
    const data: AggregatedChartData = {
      labels: ['a', 'b'],
      series: [
        { name: 's1', values: [null, 0] },
        { name: 's2', values: [4, 0] }
      ]
    };
    const scaled = percentStack(data);
    expect(scaled.series[0]?.values).toEqual([null, null]);
    expect(scaled.series[1]?.values).toEqual([100, null]);
  });

  it('refuses the percent mode for a negative value and says which series', () => {
    const data: AggregatedChartData = {
      labels: ['a'],
      series: [
        { name: 'gain', values: [5] },
        { name: 'loss', values: [-3] }
      ]
    };
    const result = percentStack(data);
    expect(result.percent).toBeUndefined();
    expect(result.series).toEqual(data.series);
    expect(result.notes).toEqual([{ code: 'percent-negative', facts: { series: 'loss' } }]);
    expect(buildChartData([{ day: 'a', orders: -1 }], config({ groupByFields: [] })).notes).toEqual(
      [{ code: 'percent-negative', facts: { series: 'orders' } }]
    );
  });

  it('leaves the series of a line measure out of the shares', () => {
    const data: AggregatedChartData = {
      labels: ['a'],
      series: [
        { name: 'orders', values: [6], measureIndex: 0 },
        { name: 'returns', values: [2], measureIndex: 1 },
        { name: 'rate', values: [-0.5], measureIndex: 2 }
      ]
    };
    const result = percentStack(data, new Set([2]));
    expect(result.series.map((s) => s.values)).toEqual([[75], [25], [-0.5]]);
    expect(result.series[2]?.rawValues).toBeUndefined();
  });

  it('does not scale a chart that is not stacked', () => {
    expect(buildChartData(ROWS, config({ stacked: false })).percent).toBeUndefined();
  });
});

describe('the 100% stacked option', () => {
  const optionOf = (over: Partial<ChartConfig> = {}) => {
    const c = config(over);
    return buildChartOption(chartOptionInputOf(c, buildChartData(ROWS, c), THEME)) as any;
  };

  it('draws a 0 to 100 value axis with a percent sign', () => {
    const option = optionOf();
    expect(option.yAxis).toMatchObject({ min: 0, max: 100 });
    expect(option.yAxis.axisLabel.formatter(40)).toBe('40%');
    expect(option.series.every((s: any) => s.stack === 'total')).toBe(true);
    const hbar = optionOf({ chartType: 'hbar' });
    expect(hbar.xAxis).toMatchObject({ min: 0, max: 100 });
    expect(hbar.series[0].label.formatter({ value: 75 })).toBe('75%');
    expect(optionOf({ chartType: 'area' }).yAxis).toMatchObject({ min: 0, max: 100 });
  });

  it('puts every series on the left axis, whatever the dual axis says', () => {
    const option = optionOf({ dualAxis: { rightAxisIndices: [0] } });
    expect(Array.isArray(option.yAxis)).toBe(false);
    expect(option.series.every((s: any) => s.yAxisIndex === 0)).toBe(true);
  });

  it('labels a stacked part with its share', () => {
    const option = optionOf({ showLabels: true });
    expect(option.series[0].label.formatter({ value: 33.333 })).toBe('33%');
    expect(option.series[0].label.formatter({ value: 4.25 })).toBe('4.3%');
  });

  it('shows the share and the real value in the tooltip', () => {
    const option = optionOf();
    const html = option.tooltip.formatter([
      { seriesIndex: 0, dataIndex: 0, seriesName: 'organic', axisValueLabel: 'mon', marker: '' },
      { seriesIndex: 1, dataIndex: 0, seriesName: 'paid', marker: '' }
    ]);
    expect(html).toBe(
      'mon<br/>organic&nbsp;&nbsp;<b>75% (30)</b><br/>paid&nbsp;&nbsp;<b>25% (10)</b>'
    );
    expect(option.tooltip.valueFormatter).toBeUndefined();
  });

  it('escapes the names in the tooltip, and shows a gap and a line value plainly', () => {
    const data: AggregatedChartData = {
      labels: ['<a>'],
      series: [
        { name: 'x&y', values: [null], rawValues: [0] },
        { name: 'line', values: [2500] }
      ]
    };
    const html = percentTooltipFormatter(data)([
      { seriesIndex: 0, dataIndex: 0, seriesName: 'x&y', name: '<a>' },
      { seriesIndex: 1, dataIndex: 0, seriesName: 'line' }
    ]);
    expect(html).toBe('&lt;a&gt;<br/>x&amp;y&nbsp;&nbsp;<b>-</b><br/>line&nbsp;&nbsp;<b>2.5K</b>');
    expect(escapeHtml(`"'`)).toBe('&quot;&#39;');
  });

  it('writes a share with one decimal under 10', () => {
    expect(percentText(0)).toBe('0%');
    expect(percentText(5)).toBe('5%');
    expect(percentText(9.96)).toBe('10%');
    expect(percentText(42.4)).toBe('42%');
  });
});
