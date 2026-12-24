import {
  buildChartData,
  chartOptionInputOf
} from '@renderer/results/views/chartView/chartData/chartData';
import { buildChartOption } from '@renderer/results/views/chartView/chartOption/buildChartOption';
import {
  exactNumberText,
  kpiColumns,
  kpiLabel,
  kpiValueText,
  MAX_EXACT_DIGITS
} from '@renderer/results/views/chartView/chartOption/chartKpiOption';
import type { ChartTheme } from '@renderer/results/views/chartView/chartOption/chartTheme';
import { chartRoundingNote } from '@renderer/results/views/chartView/chartRoundingNote';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it } from 'vitest';

/** The single-number chart (2.3.0 chart rework). */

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

// Local noon, so the day buckets do not depend on the machine's zone.
const day = (d: number) => new Date(2026, 7, d, 12).toISOString();
const ROWS = [
  { day: day(1), orders: 10, revenue: { $numberDecimal: '100.5' }, rate: 0.5, note: 'x' },
  { day: day(1), orders: 20, revenue: { $numberDecimal: '200' }, rate: null },
  { day: day(3), orders: 30, revenue: { $numberDecimal: '300' }, rate: 0.25 }
];

const config = (over: Partial<ChartConfig> = {}): ChartConfig => ({
  chartType: 'kpi',
  xAxisField: '',
  yAxisFields: ['orders'],
  aggregation: 'sum',
  ...over
});

describe('kpi chart data', () => {
  it('aggregates each value field over every row', () => {
    const data = buildChartData(ROWS, config({ yAxisFields: ['orders', 'revenue', 'rate'] }));
    expect(data.kpis).toEqual([
      { field: 'orders', aggregation: 'sum', value: 60 },
      { field: 'revenue', aggregation: 'sum', value: 600.5 },
      { field: 'rate', aggregation: 'sum', value: 0.75 }
    ]);
    expect(data.labels).toEqual([]);
    expect(data.series).toEqual([]);
    expect(data.notes).toBeUndefined();
  });

  it('takes the average, the minimum, the maximum and the row count', () => {
    const value = (aggregation: ChartConfig['aggregation'], field = 'orders') =>
      buildChartData(ROWS, config({ aggregation, yAxisFields: [field] })).kpis?.[0]?.value;
    expect(value('avg')).toBe(20);
    expect(value('min')).toBe(10);
    expect(value('max')).toBe(30);
    expect(value('count')).toBe(3);
    expect(value('count', 'note')).toBe(3);
    expect(value('avg', 'rate')).toBe(0.375);
    // No number: a sum is 0 and an average is no value.
    expect(value('sum', 'note')).toBe(0);
    expect(value('avg', 'note')).toBeNull();
  });

  it('shows the first row with no aggregation, and says so for more than one row', () => {
    const one = buildChartData([ROWS[0]], config({ aggregation: 'none' }));
    expect(one.kpis?.[0]?.value).toBe(10);
    expect(one.notes).toBeUndefined();
    const many = buildChartData(ROWS, config({ aggregation: 'none', yAxisFields: ['rate'] }));
    expect(many.kpis?.[0]?.value).toBe(0.5);
    expect(many.notes).toEqual([{ code: 'first-row', facts: { rows: 3 } }]);
    expect(buildChartData([], config({ aggregation: 'none' })).kpis?.[0]?.value).toBeNull();
  });

  it('keeps at most four numbers', () => {
    const data = buildChartData(ROWS, config({ yAxisFields: ['a', 'b', 'c', 'd', 'e'] }));
    expect(data.kpis?.map((k) => k.field)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('adds a sparkline per number over the date buckets of a date X', () => {
    const data = buildChartData(
      ROWS,
      config({
        xAxisField: 'day',
        yAxisFields: ['orders', 'rate'],
        dateAggregation: { field: 'day', interval: 'day' }
      })
    );
    expect(data.labels).toEqual(['2026-08-01', '2026-08-02', '2026-08-03']);
    expect(data.kpis?.[0]?.sparkline).toEqual([30, 0, 30]);
    expect(data.kpis?.[1]?.sparkline).toEqual([0.5, 0, 0.25]);
    expect(data.kpis?.[0]?.value).toBe(60);
    // A date aggregation of another field draws no sparkline.
    const other = buildChartData(
      ROWS,
      config({ xAxisField: 'day', dateAggregation: { field: 'x', interval: 'day' } })
    );
    expect(other.kpis?.[0]?.sparkline).toBeUndefined();
  });
});

describe('kpi chart option', () => {
  const optionOf = (over: Partial<ChartConfig> = {}, isSmall = false) => {
    const c = config(over);
    return buildChartOption(
      chartOptionInputOf(c, buildChartData(ROWS, c), THEME, { isSmall })
    ) as any;
  };

  it('draws each number as the label of an invisible point in a grid of its own', () => {
    const option = optionOf({ yAxisFields: ['orders', 'revenue'] });
    expect(option.grid).toHaveLength(2);
    expect(option.series).toHaveLength(2);
    const [first] = option.series;
    expect(first.type).toBe('scatter');
    expect(first.itemStyle).toEqual({ color: 'transparent', opacity: 1 });
    expect(first.label.formatter).toBe('{v|60}\n{l|Sum of orders}');
    expect(first.label.rich.v.color).toBe(THEME.foreground);
    expect(first.label.rich.l.color).toBe(THEME.foregroundSecondary);
    // `formatNumber` writes the decimal separator of the locale.
    expect(option.series[1].label.formatter).toMatch(/^\{v\|600[.,]5\}\n\{l\|Sum of revenue\}$/);
    expect(option.xAxis.every((a: any) => a.show === false)).toBe(true);
    expect(option.legend).toBeUndefined();
    expect(option.tooltip.trigger).toBe('item');
  });

  it('puts the exact value in the tooltip, and on the panel the figure that fits', () => {
    const rows = [{ n: 1234567.891 }];
    const c = config({ yAxisFields: ['n'], aggregation: 'none' });
    const option = buildChartOption(chartOptionInputOf(c, buildChartData(rows, c), THEME)) as any;
    expect(option.series[0].label.formatter).toBe('{v|1,234,567.89}\n{l|n}');
    expect(option.series[0].tooltip.formatter()).toBe(
      `n<br/><b>${exactNumberText(1234567.891)}</b>`
    );
    expect(exactNumberText(1234567.891)).toMatch(/^1.234.567\.891$/);
  });

  it('places up to four numbers side by side, and wraps three or four to two rows when small', () => {
    expect([1, 2, 3, 4].map((n) => kpiColumns(n, false))).toEqual([1, 2, 3, 4]);
    expect([1, 2, 3, 4].map((n) => kpiColumns(n, true))).toEqual([1, 2, 2, 2]);
    const four = optionOf({ yAxisFields: ['a', 'b', 'c', 'd'] }, true);
    expect(four.grid.map((g: any) => [g.left, g.top])).toEqual([
      ['0%', '2%'],
      ['50%', '2%'],
      ['0%', '50%'],
      ['50%', '50%']
    ]);
    // A title takes the top of the panel.
    expect(optionOf({ yAxisFields: ['a'], title: 'T' }, true).grid[0].top).toBe('15%');
    // A last row of one is centred.
    const three = optionOf({ yAxisFields: ['a', 'b', 'c'] }, true);
    expect(three.grid[2].left).toBe('25%');
  });

  it('draws a thin sparkline with no axes under a number', () => {
    const option = optionOf({
      xAxisField: 'day',
      dateAggregation: { field: 'day', interval: 'day' }
    });
    expect(option.grid).toHaveLength(2);
    const line = option.series[1];
    expect(line).toMatchObject({ type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: [30, 0, 30] });
    expect(line.lineStyle.width).toBeLessThan(2);
    expect(option.xAxis[1]).toMatchObject({ type: 'category', show: false });
    expect(option.yAxis[1]).toMatchObject({ show: false, scale: true });
    expect(line.tooltip.formatter({ name: '2026-08-01', value: 30 })).toBe('2026-08-01: <b>30</b>');
  });

  it('names the aggregation before the field, and keeps rich text safe', () => {
    const label = (aggregation: ChartConfig['aggregation']) =>
      kpiLabel({ field: 'durationMs', aggregation });
    expect(label('sum')).toBe('Sum of durationMs');
    expect(label('avg')).toBe('Average of durationMs');
    expect(label('min')).toBe('Min of durationMs');
    expect(label('max')).toBe('Max of durationMs');
    expect(label('count')).toBe('Row count');
    expect(label('none')).toBe('durationMs');
    const option = optionOf({ yAxisFields: ['a{b}|c'], aggregation: 'sum' });
    expect(option.series[0].label.formatter).toBe('{v|0}\n{l|Sum of a(b)/c}');
    const count = optionOf({ yAxisFields: ['orders'], aggregation: 'count' });
    expect(count.series[0].label.formatter).toBe('{v|3}\n{l|Row count}');
  });

  it('shows a dash for a number that has no value', () => {
    const option = optionOf({ yAxisFields: ['note'], aggregation: 'max' });
    expect(option.series[0].label.formatter).toBe('{v|–}\n{l|Max of note}');
  });
});

/**
 * A single number is the one chart whose whole job is the figure, so it shows the exact value
 * when it fits: every digit before the decimal point with group separators, and at most two
 * decimals. Past 9 digits, or past the width one number has, it shows the short form.
 */
describe('the figure of a single number', () => {
  const figure = (value: number, over: Partial<ChartConfig> = {}, extras = {}) => {
    const rows = [{ n: value, m: value, o: value, p: value }];
    const c = config({ aggregation: 'none', ...over });
    const option = buildChartOption(
      chartOptionInputOf(c, buildChartData(rows, c), THEME, extras)
    ) as any;
    return String(option.series[0].label.formatter).split('\n')[0]?.slice(3, -1);
  };

  it('shows the full number with separators and two decimals at most', () => {
    expect(figure(5531, { yAxisFields: ['n'] })).toBe('5,531');
    expect(figure(196340, { yAxisFields: ['n', 'm'] })).toBe('196,340');
    expect(figure(0.12345, { yAxisFields: ['n'] })).toBe('0.12');
    expect(figure(-42.5, { yAxisFields: ['n'] })).toBe('-42.5');
  });

  it('falls back to the short form past 9 digits before the decimal point', () => {
    expect(MAX_EXACT_DIGITS).toBe(9);
    expect(figure(987654321, { yAxisFields: ['n'] })).toBe('987,654,321');
    expect(figure(1234567890, { yAxisFields: ['n'] })).toBe('1.2B');
    expect(figure(1234567890, { yAxisFields: ['n'] }, { width: 4000 })).toBe('1.2B');
  });

  it('decides from the width each number has: the panel, how many share it, a small panel', () => {
    // Four numbers in a normal panel of the 520px estimate: 118px each at 32px.
    expect(figure(5531, { yAxisFields: ['n', 'm', 'o', 'p'] })).toBe('5,531');
    expect(figure(196340, { yAxisFields: ['n', 'm', 'o', 'p'] })).toBe('196.3K');
    // A measured panel of 1,600px gives each of four numbers room for nine digits.
    expect(figure(196340, { yAxisFields: ['n', 'm', 'o', 'p'] }, { width: 1600 })).toBe('196,340');
    // A small panel wraps four numbers to two columns of the 250px estimate.
    expect(figure(196340, { yAxisFields: ['n', 'm', 'o', 'p'] }, { isSmall: true })).toBe(
      '196,340'
    );
    expect(figure(1234567, { yAxisFields: ['n', 'm', 'o', 'p'] }, { isSmall: true })).toBe('1.2M');
  });

  it('measures the text it would draw', () => {
    expect(kpiValueText(5531, 200, 46)).toBe('5,531');
    // "5,531" is 5 glyphs of about 0.6 of the font size: 138px at 46px.
    expect(kpiValueText(5531, 130, 46)).toBe('5.5K');
    expect(kpiValueText(5531, 140, 46)).toBe('5,531');
  });

  it('keeps the rounding note for a value the chart rounds', () => {
    const decimals = [{ total: { $numberDecimal: '12345.67' } }];
    const c = config({ yAxisFields: ['total'], aggregation: 'sum' });
    expect(chartRoundingNote(decimals, c)).toContain('The chart rounds "total"');
  });
});
