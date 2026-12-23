import { largestLabels } from '@renderer/results/views/chartView/chartData/chartCategories';
import {
  buildChartData,
  chartOptionInputOf
} from '@renderer/results/views/chartView/chartData/chartData';
import { HOURS } from '@renderer/results/views/chartView/chartData/chartHeatmap';
import { buildChartOption } from '@renderer/results/views/chartView/chartOption/buildChartOption';
import {
  heatmapCellColor,
  labelInkOn
} from '@renderer/results/views/chartView/chartOption/chartHeatmapOption';
import {
  type ChartTheme,
  mixColors
} from '@renderer/results/views/chartView/chartOption/chartTheme';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it } from 'vitest';

/** The heatmap (2.3.0 chart rework). */

const THEME = {
  foreground: '#e1e4e8',
  foregroundSecondary: '#8b929e',
  background: '#000000',
  backgroundSecondary: '#1f1f25',
  border: '#32323c',
  primary: '#00D474',
  isDark: true,
  chartColors: ['#ffffff', '#6366f1']
} as ChartTheme;

const ROWS = [
  { country: 'DE', name: 'view', ms: 10 },
  { country: 'DE', name: 'view', ms: 30 },
  { country: 'DE', name: 'buy', ms: 5 },
  { country: 'US', name: 'buy', ms: 7 },
  { country: 'US', name: 'buy', ms: 'n/a' },
  { country: null, name: 'buy', ms: 1 },
  { country: 'FR' }
];

const config = (over: Partial<ChartConfig> = {}): ChartConfig => ({
  chartType: 'heatmap',
  xAxisField: 'country',
  yCategoryField: 'name',
  yAxisFields: ['ms'],
  aggregation: 'avg',
  ...over
});

describe('heatmap chart data', () => {
  it('aggregates the value per X and Y category, and leaves an empty cell out', () => {
    const data = buildChartData(ROWS, config());
    expect(data.labels).toEqual(['DE', 'US']);
    expect(data.heatmap).toEqual({
      yLabels: ['buy', 'view'],
      valueName: 'ms',
      cells: [
        [0, 0, 5],
        [0, 1, 20],
        [1, 0, 7]
      ]
    });
  });

  it('counts the rows, and gives an empty cell a 0 for a count or a sum', () => {
    const count = buildChartData(ROWS, config({ aggregation: 'count', yAxisFields: ['country'] }));
    expect(count.heatmap?.cells).toEqual([
      [0, 0, 1],
      [0, 1, 2],
      [1, 0, 2],
      [1, 1, 0]
    ]);
    expect(count.heatmap?.valueName).toBe('Rows');
    const sum = buildChartData(ROWS, config({ aggregation: 'sum' }));
    expect(sum.heatmap?.cells).toContainEqual([1, 1, 0]);
  });

  it('buckets a date X by its interval, with the empty buckets between', () => {
    const at = (d: number) => new Date(2026, 7, d, 12).toISOString();
    const rows = [
      { ts: at(1), name: 'a' },
      { ts: at(3), name: 'a' },
      { ts: at(3), name: 'b' }
    ];
    const data = buildChartData(
      rows,
      config({
        xAxisField: 'ts',
        yAxisFields: ['ts'],
        aggregation: 'count',
        dateAggregation: { field: 'ts', interval: 'day' }
      })
    );
    expect(data.labels).toEqual(['2026-08-01', '2026-08-02', '2026-08-03']);
    expect(data.heatmap?.cells).toContainEqual([1, 0, 0]);
    expect(data.heatmap?.cells).toContainEqual([2, 1, 1]);
  });

  it('draws the weekday against the hour of a date X, Monday first, in local time', () => {
    // 2026-08-04 is a Tuesday.
    const rows = [
      { ts: new Date(2026, 7, 4, 14, 5).toISOString() },
      { ts: new Date(2026, 7, 4, 14, 50).toISOString() },
      { ts: new Date(2026, 7, 9, 0, 1).toISOString() },
      { ts: 'not a date' }
    ];
    const data = buildChartData(
      rows,
      config({
        xAxisField: 'ts',
        yAxisFields: ['ts'],
        aggregation: 'count',
        heatmapMode: 'weekday-hour'
      })
    );
    expect(data.labels).toEqual(HOURS);
    expect(data.heatmap?.yLabels).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(data.heatmap?.mode).toBe('weekday-hour');
    expect(data.heatmap?.cells).toHaveLength(7 * 24);
    expect(data.heatmap?.cells).toContainEqual([14, 1, 2]);
    expect(data.heatmap?.cells).toContainEqual([0, 6, 1]);
  });

  it('notes a weekday heatmap that finds no date', () => {
    const data = buildChartData(
      [{ ts: 'x' }],
      config({ xAxisField: 'ts', aggregation: 'count', heatmapMode: 'weekday-hour' })
    );
    expect(data.heatmap?.cells).toEqual([]);
    expect(data.notes).toEqual([{ code: 'no-dates', facts: { field: 'ts' } }]);
  });

  it('keeps the 50 categories with the largest totals on each axis, and notes the cut', () => {
    const rows = Array.from({ length: 60 }, (_, i) =>
      Array.from({ length: i + 1 }, () => ({
        x: `x${String(i).padStart(2, '0')}`,
        y: `y${i % 55}`
      }))
    ).flat();
    const data = buildChartData(
      rows,
      config({ xAxisField: 'x', yCategoryField: 'y', yAxisFields: ['x'], aggregation: 'count' })
    );
    expect(data.labels).toHaveLength(50);
    expect(data.labels[0]).toBe('x10');
    expect(data.heatmap?.yLabels).toHaveLength(50);
    expect(data.notes).toEqual([
      { code: 'categories-cut', facts: { axis: 'x', shown: 50, total: 60 } },
      { code: 'categories-cut', facts: { axis: 'y', shown: 50, total: 55 } }
    ]);
  });

  it('keeps the latest 50 buckets of a date X', () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({
      ts: new Date(2026, 0, 1 + i, 12).toISOString(),
      y: 'a'
    }));
    const data = buildChartData(
      rows,
      config({
        xAxisField: 'ts',
        yCategoryField: 'y',
        yAxisFields: ['ts'],
        aggregation: 'count',
        dateAggregation: { field: 'ts', interval: 'day' }
      })
    );
    expect(data.labels[0]).toBe('2026-01-11');
    expect(data.labels.at(-1)).toBe('2026-03-01');
  });

  it('draws nothing with no Y category field', () => {
    expect(buildChartData(ROWS, config({ yCategoryField: undefined }))).toEqual({
      labels: [],
      series: []
    });
  });

  it('keeps the labels with the largest totals in their order', () => {
    const totals: Record<string, number> = { a: 1, b: 5, c: 3, d: 5 };
    expect(largestLabels(['a', 'b', 'c', 'd'], (l) => totals[l] ?? 0, 3)).toEqual(['b', 'c', 'd']);
    expect(largestLabels(['a'], () => 0, 3)).toEqual(['a']);
  });
});

describe('heatmap chart option', () => {
  const optionOf = (over: Partial<ChartConfig> = {}, isSmall = false) => {
    const c = config(over);
    return buildChartOption(
      chartOptionInputOf(c, buildChartData(ROWS, c), THEME, { isSmall })
    ) as any;
  };

  it('colours the cells from a low tint of the surface to the first chart colour', () => {
    const option = optionOf();
    expect(option.series[0].type).toBe('heatmap');
    expect(option.visualMap).toMatchObject({ type: 'continuous', min: 5, max: 20, show: true });
    expect(option.visualMap.inRange.color).toEqual([
      mixColors('#000000', '#ffffff', 0.14),
      '#ffffff'
    ]);
    expect(mixColors('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(option.yAxis).toMatchObject({ type: 'category', data: ['buy', 'view'], inverse: true });
    expect(option.series[0].itemStyle.borderColor).toBe('#000000');
  });

  it('hides the scale on a small panel', () => {
    expect(optionOf({}, true).visualMap.show).toBe(false);
  });

  it('names the cell and its value in the tooltip', () => {
    const option = optionOf();
    expect(option.tooltip.formatter({ value: [0, 1, 20] })).toBe('ms<br/>DE, view: <b>20</b>');
    const week = buildChartOption(
      chartOptionInputOf(
        config({ xAxisField: 'ts', aggregation: 'count', heatmapMode: 'weekday-hour' }),
        buildChartData(
          [{ ts: new Date(2026, 7, 4, 14).toISOString() }],
          config({ xAxisField: 'ts', aggregation: 'count', heatmapMode: 'weekday-hour' })
        ),
        THEME
      )
    ) as any;
    expect(week.tooltip.formatter({ value: [14, 1, 37] })).toBe('Rows<br/>Tue 14:00: <b>37</b>');
  });

  it('labels the cells only when asked and when they are large enough', () => {
    expect(optionOf().series[0].label.show).toBe(false);
    const on = optionOf({ showLabels: true }).series[0].label;
    expect(on.show).toBe(true);
    expect(on.formatter({ value: [0, 0, 5] })).toBe('5');
    const week = buildChartOption(
      chartOptionInputOf(
        config({ xAxisField: 'ts', heatmapMode: 'weekday-hour', showLabels: true }),
        buildChartData([], config({ xAxisField: 'ts', heatmapMode: 'weekday-hour' })),
        THEME,
        { isSmall: true }
      )
    ) as any;
    expect(week.series[0].label.show).toBe(false);
  });
});

describe('heatmap cell label colours', () => {
  // The scales the option builds: a 14% tint of the first chart colour over the surface.
  const DARK = { surface: '#18181c', high: '#30b378' };
  const LIGHT = { surface: '#ffffff', high: '#1a7f37' };
  const scaleOf = (theme: { surface: string; high: string }) => ({
    low: mixColors(theme.surface, theme.high, 0.14),
    high: theme.high
  });

  it('computes the fill visualMap paints, from the place of the value on the scale', () => {
    const { low, high } = scaleOf(DARK);
    expect(heatmapCellColor(0, 0, 100, low, high)).toBe(low);
    expect(heatmapCellColor(100, 0, 100, low, high)).toBe(high);
    expect(heatmapCellColor(50, 0, 100, low, high)).toBe(mixColors(low, high, 0.5));
    // A value out of range holds to the ends, and one value paints the full colour.
    expect(heatmapCellColor(-5, 0, 100, low, high)).toBe(low);
    expect(heatmapCellColor(7, 7, 7, low, high)).toBe(high);
  });

  it('picks light text on a dark fill and dark text on a light fill, in both themes', () => {
    const inks = (theme: { surface: string; high: string }) => {
      const { low, high } = scaleOf(theme);
      return [0, 50, 100].map((v) => labelInkOn(heatmapCellColor(v, 0, 100, low, high)));
    };
    // Dark theme: the low tint is near the dark surface, and the chart green takes black.
    expect(inks(DARK)).toEqual(['#ffffff', '#ffffff', '#000000']);
    // Light theme: the low tint is near white, and the deep green takes white.
    expect(inks(LIGHT)).toEqual(['#000000', '#000000', '#ffffff']);
  });

  it('gives each labelled cell its ink, with no ring around the digits', () => {
    const labelled = config({ showLabels: true });
    const option = buildChartOption(
      chartOptionInputOf(labelled, buildChartData(ROWS, labelled), THEME)
    ) as any;
    const [series] = option.series;
    expect(series.label.textBorderWidth).toBeUndefined();
    expect(series.label.color).toBeUndefined();
    // THEME runs the scale from black to white: the low cell takes white text, the high black.
    expect(series.data).toEqual([
      { value: [0, 0, 5], label: { color: '#ffffff' } },
      { value: [0, 1, 20], label: { color: '#000000' } },
      { value: [1, 0, 7], label: { color: '#ffffff' } }
    ]);
    const plain = buildChartOption(
      chartOptionInputOf(config(), buildChartData(ROWS, config()), THEME)
    ) as any;
    expect(plain.series[0].data).toEqual([
      [0, 0, 5],
      [0, 1, 20],
      [1, 0, 7]
    ]);
  });
});
