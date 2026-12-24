import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/results/views/chartView/helpers', () => ({
  formatNumber: (n: number) => String(n)
}));

import {
  buildChartOption,
  type ChartOptionInput
} from '@renderer/results/views/chartView/chartOption/buildChartOption';
import type { ChartTheme } from '@renderer/results/views/chartView/chartOption/chartTheme';
import type { AggregatedChartData } from '@renderer/results/views/chartView/types';

/**
 * The Monghoul Dark palette, passed in. This was a `vi.mock` of `chartTheme` returning the
 * same object, back when `buildChartOption` fetched the theme itself off the document.
 */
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
  chartColors: ['#00D474', '#6366f1', '#f59e0b', '#ec4899', '#06b6d4', '#ef4444']
};

const simpleData: AggregatedChartData = {
  labels: ['A', 'B', 'C'],
  series: [{ name: 'Sales', values: [10, 20, 30] }]
};

const multiSeriesData: AggregatedChartData = {
  labels: ['A', 'B', 'C'],
  series: [
    { name: 'Sales', values: [10, 20, 30] },
    { name: 'Profit', values: [5, 15, 25] }
  ]
};

const manyLabelsData: AggregatedChartData = {
  labels: Array.from({ length: 50 }, (_, i) => `Label${i}`),
  series: [{ name: 'Values', values: Array.from({ length: 50 }, (_, i) => i * 10) }]
};

const numericLabelsData: AggregatedChartData = {
  labels: ['1', '2', '3', '4', '5'],
  series: [{ name: 'Y', values: [2, 4, 6, 8, 10] }]
};

describe('buildChartOption', () => {
  it('bar chart returns series type bar with xAxis category and yAxis value', () => {
    const result = buildChartOption({ theme: THEME, chartType: 'bar', chartData: simpleData });
    const series = result.series as any[];
    expect(series[0].type).toBe('bar');
    expect((result.xAxis as any).type).toBe('category');
    expect((result.xAxis as any).data).toEqual(['A', 'B', 'C']);
    const yAxis = result.yAxis as any;
    expect(yAxis.type).toBe('value');
  });

  it('hbar returns inverted axes and series type bar', () => {
    const result = buildChartOption({ theme: THEME, chartType: 'hbar', chartData: simpleData });
    const series = result.series as any[];
    expect(series[0].type).toBe('bar');
    expect((result.yAxis as any).type).toBe('category');
    expect((result.yAxis as any).data).toEqual(['A', 'B', 'C']);
    expect((result.xAxis as any).type).toBe('value');
  });

  it('line chart returns series type line with straight segments and boundaryGap false', () => {
    const result = buildChartOption({ theme: THEME, chartType: 'line', chartData: simpleData });
    const series = result.series as any[];
    expect(series[0].type).toBe('line');
    expect(series[0].smooth).toBe(false);
    expect((result.xAxis as any).boundaryGap).toBe(false);
  });

  it('area chart returns series with areaStyle', () => {
    const result = buildChartOption({ theme: THEME, chartType: 'area', chartData: simpleData });
    const series = result.series as any[];
    expect(series[0].type).toBe('line');
    expect(series[0].areaStyle).toBeDefined();
  });

  it('stackedBar series have stack total', () => {
    const result = buildChartOption({
      theme: THEME,
      chartType: 'stackedBar',
      chartData: multiSeriesData
    });
    const series = result.series as any[];
    expect(series[0].type).toBe('bar');
    expect(series[0].stack).toBe('total');
    expect(series[1].stack).toBe('total');
  });

  it('stackedArea series have stack total and areaStyle', () => {
    const result = buildChartOption({
      theme: THEME,
      chartType: 'stackedArea',
      chartData: multiSeriesData
    });
    const series = result.series as any[];
    expect(series[0].type).toBe('line');
    expect(series[0].stack).toBe('total');
    expect(series[0].areaStyle).toBeDefined();
    expect(series[1].stack).toBe('total');
  });

  it('pie chart returns series type pie with data mapped from labels', () => {
    const result = buildChartOption({ theme: THEME, chartType: 'pie', chartData: simpleData });
    const series = result.series as any[];
    expect(series[0].type).toBe('pie');
    expect(series[0].data).toHaveLength(3);
    expect(series[0].data[0].name).toBe('A');
    expect(series[0].data[0].value).toBe(10);
    expect(series[0].data[2].name).toBe('C');
    expect(series[0].data[2].value).toBe(30);
  });

  /*
   * Two outside labels drew on top of each other, with crossing leader lines, and that picture
   * shipped to the website. `avoidLabelOverlap` only nudges a label along its own guide line, so
   * the collision pass is what keeps the class of defect out at any number of slices.
   */
  it('pie labels carry a collision pass, not only avoidLabelOverlap', () => {
    const series = buildChartOption({ theme: THEME, chartType: 'pie', chartData: simpleData })
      .series as any[];
    expect(series[0].avoidLabelOverlap).toBe(true);
    expect(series[0].labelLayout).toEqual({ hideOverlap: true });
  });

  /**
   * A pie label is drawn ON a slice, so it is answered by the slice rather than by the theme.
   *
   * The hover label took the theme's `foreground` and is always `position: 'inside'`. On a light
   * theme that is near-black, so hovering a dark slice drew a black name on a dark red fill and
   * the name disappeared. It was reported from a Paper-based theme.
   *
   * The slice colours here are passed in and deliberately unambiguous. `isDarkColor` cuts at a
   * luminance of 0.179, and several of the theme's own series sit close enough to that line for
   * an assertion on them to be a claim about the cut rather than about this code.
   */
  const PIE_SLICES = ['#fafafa', '#101010', '#fafafa'];

  /** `isSmall` is the seventh positional argument, and it is what puts a label inside the ring. */
  const pieSeries = (theme = THEME) =>
    (
      buildChartOption({
        theme,
        chartType: 'pie',
        chartData: simpleData,
        seriesColors: PIE_SLICES,
        isSmall: true,
        showLabels: true
      }).series as any[]
    )[0];

  it('colours a pie label by its own slice, at both rest and hover', () => {
    const series = pieSeries({ ...THEME, isDark: false, foreground: '#000000' });

    expect(series.data[0].label.color).toBe('#000000');
    expect(series.data[1].label.color).toBe('#ffffff');

    // The hover label is the one that was broken, and it is the one that is always inside.
    expect(series.data[0].emphasis.label.color).toBe('#000000');
    expect(series.data[1].emphasis.label.color).toBe('#ffffff');

    // The series-level hover label must carry no colour of its own, or it would answer for every
    // slice again and put the defect back.
    expect(series.emphasis.label.color).toBeUndefined();
  });

  it('gives a pie label a halo in the opposite ink', () => {
    // A label centred in the ring still runs over its own edges on a long name or a thin slice,
    // and past the edge it is on the gap, the surface, or the next slice. The stroke is what
    // keeps it readable there.
    const series = pieSeries();

    expect(series.data[1].label).toMatchObject({
      color: '#ffffff',
      textBorderColor: '#000000',
      textBorderWidth: 2
    });
    expect(series.data[0].label).toMatchObject({
      color: '#000000',
      textBorderColor: '#ffffff'
    });
  });

  it('scatter chart returns series type scatter with numeric X when labels are numeric', () => {
    const result = buildChartOption({
      theme: THEME,
      chartType: 'scatter',
      chartData: numericLabelsData
    });
    const series = result.series as any[];
    expect(series[0].type).toBe('scatter');
    expect((result.xAxis as any).type).toBe('value');
    // data should be [numericX, y] pairs
    expect(series[0].data[0]).toEqual([1, 2]);
    expect(series[0].data[4]).toEqual([5, 10]);
  });

  it('scatter with showTrendLine generates additional line series', () => {
    const result = buildChartOption({
      theme: THEME,
      chartType: 'scatter',
      chartData: numericLabelsData,
      showTrendLine: true
    });
    const series = result.series as any[];
    const scatterSeries = series.filter((s: any) => s.type === 'scatter');
    const lineSeries = series.filter((s: any) => s.type === 'line');
    expect(scatterSeries).toHaveLength(1);
    expect(lineSeries).toHaveLength(1);
    expect(lineSeries[0].lineStyle.type).toBe('dashed');
  });

  it('draws the points of the rows, and fits the trend line on them', () => {
    // Two rows at each X. The fit through all four points is y = x + 1; a fit through one
    // point per X (1,1) and (2,2) would be y = x.
    const rowPoints: AggregatedChartData = {
      labels: [],
      series: [
        {
          name: 'Y',
          values: [],
          points: [
            [1, 1],
            [1, 3],
            [2, 2],
            [2, 4]
          ]
        }
      ]
    };
    const result = buildChartOption({
      theme: THEME,
      chartType: 'scatter',
      chartData: rowPoints,
      showTrendLine: true
    });
    const [points, trend] = result.series as any[];
    expect((result.xAxis as any).type).toBe('value');
    expect(points.data).toEqual(rowPoints.series[0]!.points);
    expect(trend.type).toBe('line');
    expect(trend.data).toEqual([
      [1, 2],
      [2, 3]
    ]);
  });

  it('fits a trend line on 500,000 points without spreading them as arguments', () => {
    // `Math.min(...points)` passes every point as an argument and throws a RangeError past the
    // stack's limit: about 125,000 in the app's WebView, and between 200,000 and 500,000 in
    // this test worker, which has a larger stack.
    const points = Array.from({ length: 500_000 }, (_, i) => [i, 2 * i + 1] as [number, number]);
    const many: AggregatedChartData = { labels: [], series: [{ name: 'Y', values: [], points }] };
    const result = buildChartOption({
      theme: THEME,
      chartType: 'scatter',
      chartData: many,
      showTrendLine: true
    });
    const trend = (result.series as any[])[1];
    expect(trend.data).toEqual([
      [0, 1],
      [499_999, 999_999]
    ]);
  });

  it('draws a scatter of more than 2,000 points in large mode, and a small one in full', () => {
    const scatterOf = (count: number) =>
      (
        buildChartOption({
          theme: THEME,
          chartType: 'scatter',
          chartData: {
            labels: [],
            series: [
              {
                name: 'Y',
                values: [],
                points: Array.from({ length: count }, (_, i) => [i, i] as [number, number])
              }
            ]
          }
        }).series as any[]
      )[0];
    expect(scatterOf(2_001).large).toBe(true);
    // Large mode keeps the series colour and the item tooltip, so both are still set.
    expect(scatterOf(2_001).itemStyle.color).toBe(THEME.chartColors[0]);
    expect(scatterOf(2_000).large).toBe(false);
  });

  it('sets option.title when title is provided', () => {
    const result = buildChartOption({
      theme: THEME,
      chartType: 'bar',
      chartData: simpleData,
      title: 'My Chart'
    });
    expect(result.title).toBeDefined();
    expect((result.title as any).text).toBe('My Chart');
  });

  it('option.title is undefined when no title provided', () => {
    const result = buildChartOption({ theme: THEME, chartType: 'bar', chartData: simpleData });
    expect(result.title).toBeUndefined();
  });

  it('slider dataZoom is present when labels.length > 30', () => {
    const result = buildChartOption({ theme: THEME, chartType: 'bar', chartData: manyLabelsData });
    const zoom = result.dataZoom as any[];
    expect(zoom).toBeDefined();
    const slider = zoom.find((z: any) => z.type === 'slider');
    expect(slider).toBeDefined();
    expect(slider.show).toBe(true);
  });

  it('only inside dataZoom when labels.length <= 30', () => {
    const result = buildChartOption({ theme: THEME, chartType: 'bar', chartData: simpleData });
    const zoom = result.dataZoom as any[];
    expect(zoom).toHaveLength(1);
    expect(zoom[0].type).toBe('inside');
  });

  it('dualAxis produces yAxis array of 2', () => {
    const result = buildChartOption({
      theme: THEME,
      chartType: 'bar',
      chartData: multiSeriesData,
      dualAxis: { rightAxisIndices: [1] }
    });
    const yAxis = result.yAxis as any[];
    expect(Array.isArray(yAxis)).toBe(true);
    expect(yAxis).toHaveLength(2);
    expect(yAxis[1].position).toBe('right');
  });

  it('puts every group of a right-axis measure on the right axis', () => {
    // Two groups of two measures. Index 1 is the second MEASURE, so the second series of each
    // group goes right, and not only the second series in the list.
    const grouped: AggregatedChartData = {
      labels: ['A'],
      series: [
        { name: 'EU - sales', values: [1], measureIndex: 0 },
        { name: 'EU - units', values: [2], measureIndex: 1 },
        { name: 'US - sales', values: [3], measureIndex: 0 },
        { name: 'US - units', values: [4], measureIndex: 1 }
      ]
    };
    for (const type of ['bar', 'line', 'area'] as const) {
      const series = buildChartOption({
        theme: THEME,
        chartType: type,
        chartData: grouped,
        dualAxis: { rightAxisIndices: [1] }
      }).series as any[];
      expect(series.map((s) => s.yAxisIndex)).toEqual([0, 1, 0, 1]);
    }
  });

  it('ignores a stored dual axis on a chart with one value axis', () => {
    for (const type of ['hbar', 'pie', 'scatter'] as const) {
      const result = buildChartOption({
        theme: THEME,
        chartType: type,
        chartData: multiSeriesData,
        dualAxis: { rightAxisIndices: [1] }
      });
      expect(Array.isArray(result.yAxis)).toBe(false);
      expect((result.series as any[]).every((s) => !s.yAxisIndex)).toBe(true);
    }
  });

  it('isSmall affects font sizes', () => {
    const small = buildChartOption({
      theme: THEME,
      chartType: 'bar',
      chartData: simpleData,
      title: 'Title',
      isSmall: true
    });
    const normal = buildChartOption({
      theme: THEME,
      chartType: 'bar',
      chartData: simpleData,
      title: 'Title',
      isSmall: false
    });
    expect((small.title as any).textStyle.fontSize).toBeLessThan(
      (normal.title as any).textStyle.fontSize
    );
  });

  it('showLabels on bar has position top, stacked has position inside', () => {
    const barResult = buildChartOption({
      theme: THEME,
      chartType: 'bar',
      chartData: simpleData,
      stacked: false,
      showLabels: true
    });
    const barSeries = (barResult.series as any[])[0];
    expect(barSeries.label.show).toBe(true);
    expect(barSeries.label.position).toBe('top');

    const stackedResult = buildChartOption({
      theme: THEME,
      chartType: 'stackedBar',
      chartData: multiSeriesData,
      showLabels: true
    });
    const stackedSeries = (stackedResult.series as any[])[0];
    expect(stackedSeries.label.show).toBe(true);
    expect(stackedSeries.label.position).toBe('inside');
  });

  it('labels a horizontal bar unless the labels are turned off', () => {
    const hbarLabel = (showLabels: boolean | undefined) =>
      (
        buildChartOption({ theme: THEME, chartType: 'hbar', chartData: simpleData, showLabels })
          .series as any[]
      )[0].label;
    // A config saved with no choice keeps the labels it always had.
    expect(hbarLabel(undefined)?.show).toBe(true);
    expect(hbarLabel(true)?.show).toBe(true);
    expect(hbarLabel(false)).toBeUndefined();
  });

  it('showLegend=false results in legend undefined', () => {
    const result = buildChartOption({
      theme: THEME,
      chartType: 'bar',
      chartData: multiSeriesData,
      showLegend: false
    });
    expect(result.legend).toBeUndefined();
  });

  it('seriesColors override theme chartColors', () => {
    const customColors = ['#ff0000', '#00ff00', '#0000ff'];
    const result = buildChartOption({
      theme: THEME,
      chartType: 'bar',
      chartData: simpleData,
      seriesColors: customColors
    });
    expect(result.color).toEqual(customColors);
  });

  it('unknown chart type returns base option without series', () => {
    const result = buildChartOption({
      theme: THEME,
      chartType: 'unknown' as any,
      chartData: simpleData
    });
    expect(result.backgroundColor).toBe('transparent');
    expect(result.series).toBeUndefined();
    expect(result.xAxis).toBeUndefined();
  });
});

describe('buildChartOption — gaps', () => {
  /** `B` has no value: no row measured it, which the aggregation reports as `null`. */
  const gapData: AggregatedChartData = {
    labels: ['A', 'B', 'C'],
    series: [{ name: 'Sales', values: [10, null, 30] }]
  };

  it('keeps the gap in a line or an area, and does not join the points across it', () => {
    for (const type of ['line', 'area', 'stackedArea'] as const) {
      const series = (
        buildChartOption({ theme: THEME, chartType: type, chartData: gapData }).series as any[]
      )[0];
      expect(series.data).toEqual([10, null, 30]);
      expect(series.connectNulls).toBe(false);
    }
  });

  it('draws no bar for the gap', () => {
    for (const type of ['bar', 'stackedBar', 'hbar'] as const) {
      expect(
        (buildChartOption({ theme: THEME, chartType: type, chartData: gapData }).series as any[])[0]
          .data
      ).toEqual([10, null, 30]);
    }
  });

  it('gives the gap an empty pie slice', () => {
    const slices = (
      buildChartOption({ theme: THEME, chartType: 'pie', chartData: gapData }).series as any[]
    )[0].data;
    expect(slices.map((s: { value: number }) => s.value)).toEqual([10, 0, 30]);
  });

  it('keeps the points of a series with a gap visible past 30 labels', () => {
    // Past 30 labels a line hides its points. A value with a gap on both sides has no line to
    // draw, so without its point it is drawn as nothing at all.
    const labels = Array.from({ length: 40 }, (_, i) => `L${i}`);
    const values = labels.map((_, i) => (i % 2 === 0 ? null : i));
    const long: AggregatedChartData = {
      labels,
      series: [
        { name: 'sparse', values },
        { name: 'whole', values: labels.map((_, i) => i) }
      ]
    };
    for (const type of ['line', 'area'] as const) {
      const [sparse, whole] = buildChartOption({ theme: THEME, chartType: type, chartData: long })
        .series as any[];
      expect(sparse.showSymbol).toBe(true);
      expect(whole.showSymbol).toBe(false);
    }
  });

  it('shows a dash in the tooltip for the gap', () => {
    const tooltip = buildChartOption({ theme: THEME, chartType: 'line', chartData: gapData })
      .tooltip as any;
    expect(tooltip.valueFormatter(null)).toBe('-');
    expect(tooltip.valueFormatter(5)).toBe('5');
  });
});

/** The chart type, the data and a few options, for the cases below. */
const optionOf = (
  type: ChartOptionInput['chartType'],
  data: AggregatedChartData,
  o: {
    theme?: ChartTheme;
    stacked?: boolean;
    isSmall?: boolean;
    showLabels?: boolean;
    rightAxisIndices?: number[];
    dateInterval?: ChartOptionInput['dateInterval'];
  } = {}
) =>
  buildChartOption({
    theme: o.theme ?? THEME,
    chartType: type,
    chartData: data,
    stacked: o.stacked,
    isSmall: o.isSmall,
    showLabels: o.showLabels,
    dualAxis: o.rightAxisIndices ? { rightAxisIndices: o.rightAxisIndices } : undefined,
    dateInterval: o.dateInterval
  }) as any;

const days = (count: number, from = new Date(2026, 6, 20)) =>
  Array.from({ length: count }, (_, i) => {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });

describe('buildChartOption — the date axis', () => {
  const dayData: AggregatedChartData = {
    labels: days(30),
    series: [{ name: 'Orders', values: days(30).map((_, i) => i) }]
  };

  it('draws short day labels flat, and lets ECharts drop the ticks that do not fit', () => {
    const xAxis = optionOf('line', dayData, { dateInterval: 'day' }).xAxis;
    expect(xAxis.axisLabel.rotate).toBe(0);
    expect(xAxis.axisLabel.interval).toBe('auto');
    expect(xAxis.axisLabel.hideOverlap).toBe(true);
    expect(xAxis.axisLabel.formatter('2026-07-20')).toBe('20 Jul 2026');
    expect(xAxis.axisLabel.formatter('2026-08-01')).toBe('1 Aug');
  });

  it('keeps the full bucket label as the axis data, which the tooltip names', () => {
    const option = optionOf('bar', dayData, { dateInterval: 'day' });
    expect(option.xAxis.data).toEqual(dayData.labels);
    expect(option.tooltip.trigger).toBe('axis');
    expect(option.tooltip.formatter).toBeUndefined();
  });

  it('shortens the date labels of a horizontal bar too', () => {
    const yAxis = optionOf('hbar', dayData, { dateInterval: 'day' }).yAxis;
    expect(yAxis.axisLabel.formatter('2026-07-21')).toBe('21 Jul');
    expect(yAxis.inverse).toBe(true);
  });

  it('draws labels in another format as they are', () => {
    const xAxis = optionOf('line', simpleData, { dateInterval: 'day' }).xAxis;
    expect(xAxis.axisLabel.formatter).toBeUndefined();
  });
});

describe('buildChartOption — category labels', () => {
  const named = (count: number, name = 'Customer number'): AggregatedChartData => ({
    // The number first: labels that share a long start draw without it (`sharedPrefixCut`), and
    // these cases are about long labels.
    labels: Array.from({ length: count }, (_, i) => `${i} ${name}`),
    series: [{ name: 'Orders', values: Array.from({ length: count }, (_, i) => i) }]
  });

  it('keeps a few labels flat, and tilts them only when they cannot sit side by side', () => {
    expect(optionOf('bar', simpleData).xAxis.axisLabel.rotate).toBe(0);
    expect(optionOf('bar', named(12)).xAxis.axisLabel.rotate).toBe(45);
    // Eleven one-letter labels stay level; more than ten does not tilt them.
    const letters = named(11, 'x');
    letters.labels = letters.labels.map((_, i) => String.fromCharCode(65 + i));
    expect(optionOf('bar', letters).xAxis.axisLabel.rotate).toBe(0);
  });

  it('cuts a long label with an ellipsis, narrower as the count grows', () => {
    const few = optionOf('bar', named(8)).xAxis.axisLabel;
    const many = optionOf('bar', named(40)).xAxis.axisLabel;
    expect(few.overflow).toBe('truncate');
    expect(many.overflow).toBe('truncate');
    expect(many.width).toBeLessThan(few.width);
  });

  it('shows the full text of a category label on hover', () => {
    expect(optionOf('bar', named(12)).xAxis.tooltip).toEqual({ show: true });
    expect(optionOf('hbar', named(12)).yAxis.tooltip).toEqual({ show: true });
  });

  it('gives a horizontal bar a label column as wide as its longest label, up to a cap', () => {
    const short = optionOf('hbar', simpleData).yAxis.axisLabel.width;
    const long = optionOf('hbar', named(3, 'A longer region')).yAxis.axisLabel.width;
    const huge = optionOf('hbar', named(3, 'x'.repeat(300))).yAxis.axisLabel.width;
    expect(short).toBeLessThan(long);
    expect(long).toBeLessThan(huge);
    expect(huge).toBe(160);
    expect(optionOf('hbar', simpleData).yAxis.axisLabel.overflow).toBe('truncate');
  });
});

describe('buildChartOption — lines and areas', () => {
  it('draws straight 2px lines with filled dots', () => {
    for (const type of ['line', 'area', 'stackedArea'] as const) {
      const [series] = optionOf(type, multiSeriesData).series;
      expect(series.smooth).toBe(false);
      expect(series.lineStyle.width).toBe(2);
      expect(series.symbol).toBe('circle');
    }
  });

  it('fills an area with one light tint of the line colour, and no gradient', () => {
    const [area] = optionOf('area', multiSeriesData).series;
    expect(area.areaStyle.color).toBe(area.lineStyle.color);
    expect(area.areaStyle.opacity).toBeGreaterThanOrEqual(0.12);
    expect(area.areaStyle.opacity).toBeLessThanOrEqual(0.18);

    // A stacked line is filled more lightly than an area chart.
    const [stackedLine] = optionOf('line', multiSeriesData, { stacked: true }).series;
    expect(stackedLine.areaStyle.opacity).toBeLessThan(area.areaStyle.opacity);
    expect(optionOf('line', multiSeriesData).series[0].areaStyle).toBeUndefined();
  });

  it('hides the dots past 30 points', () => {
    const labels = days(31);
    const long: AggregatedChartData = {
      labels,
      series: [{ name: 'Orders', values: labels.map((_, i) => i) }]
    };
    expect(optionOf('line', long).series[0].showSymbol).toBe(false);
    expect(optionOf('line', simpleData).series[0].showSymbol).toBe(true);
  });
});

describe('buildChartOption — grid lines and edges', () => {
  it('draws solid split lines in the theme border colour, quieter on a light theme', () => {
    const dark = optionOf('bar', simpleData).yAxis.splitLine.lineStyle;
    expect(dark).toMatchObject({ color: THEME.border, type: 'solid', opacity: 1 });
    const light = optionOf('bar', simpleData, {
      theme: { ...THEME, isDark: false, border: '#d6dbd1' }
    }).yAxis.splitLine.lineStyle;
    expect(light.color).toBe('#d6dbd1');
    expect(light.opacity).toBeLessThan(1);
  });

  it('draws no axis line or tick on a value axis, and its labels in the secondary colour', () => {
    const { xAxis, yAxis } = optionOf('bar', simpleData);
    expect(yAxis.axisLine.show).toBe(false);
    expect(yAxis.axisTick.show).toBe(false);
    expect(yAxis.axisLabel.color).toBe(THEME.foregroundSecondary);
    expect(xAxis.axisTick.show).toBe(false);
  });

  it('keeps every axis label and axis name inside the plot box', () => {
    for (const type of ['bar', 'hbar', 'line', 'scatter'] as const) {
      const grid = optionOf(type, multiSeriesData).grid;
      expect(grid).toMatchObject({ outerBoundsMode: 'same', outerBoundsContain: 'all' });
      // `containLabel` would put ECharts back on the rule that leaves the axis names out.
      expect(grid.containLabel).toBeUndefined();
    }
  });

  it('aligns the end labels of a value axis along the bottom to its ends', () => {
    for (const type of ['scatter', 'hbar'] as const) {
      const xAxis = optionOf(type, numericLabelsData).xAxis;
      expect(xAxis.type).toBe('value');
      expect(xAxis.axisLabel).toMatchObject({ alignMinLabel: 'left', alignMaxLabel: 'right' });
    }
  });

  it('leaves room right of a horizontal bar for its value labels and its zoom slider', () => {
    const right = (data: AggregatedChartData, showLabels?: boolean) =>
      optionOf('hbar', data, { showLabels }).grid.right as number;
    expect(right(simpleData, false)).toBe(16);
    // The labels are on by default.
    expect(right(simpleData)).toBeGreaterThan(right(simpleData, false));
    expect(right(manyLabelsData, false)).toBeGreaterThan(right(simpleData, false));
  });
});

describe('buildChartOption — dual axis names', () => {
  it('names each value axis after the series it carries', () => {
    const [left, right] = optionOf('line', multiSeriesData, { rightAxisIndices: [1] }).yAxis;
    expect(left.name).toBe('Sales');
    expect(right.name).toBe('Profit');
    expect(left.nameTextStyle).toMatchObject({ color: THEME.foregroundSecondary, align: 'left' });
    expect(right.nameTextStyle).toMatchObject({ color: THEME.foregroundSecondary, align: 'right' });
    // The right axis puts its labels on the left axis' split lines.
    expect(right.alignTicks).toBe(true);
  });

  it('names an axis after every group of its measure, cut short when long', () => {
    const grouped: AggregatedChartData = {
      labels: ['A'],
      series: [
        { name: 'EU - sales', values: [1], measureIndex: 0 },
        { name: 'EU - units', values: [2], measureIndex: 1 },
        { name: 'US - sales', values: [3], measureIndex: 0 },
        { name: 'US - units', values: [4], measureIndex: 1 }
      ]
    };
    const [left, right] = optionOf('bar', grouped, { rightAxisIndices: [1] }).yAxis;
    expect(left.name).toBe('EU - sales, US - sales');
    expect(right.name).toBe('EU - units, US - units');
    const [smallLeft] = optionOf('bar', grouped, { rightAxisIndices: [1], isSmall: true }).yAxis;
    expect(smallLeft.name.endsWith('…')).toBe(true);
  });

  it('names no axis on a chart with one value axis', () => {
    expect(optionOf('line', multiSeriesData).yAxis.name).toBeUndefined();
  });
});

describe('buildChartOption — pie labels', () => {
  const slices: AggregatedChartData = {
    labels: ['big', 'medium', 'tiny', 'small'],
    series: [{ name: 'Share', values: [70, 24.5, 1.5, 4] }]
  };

  it('draws no label for a slice under 4%, and keeps the slice and its hover label', () => {
    for (const isSmall of [false, true]) {
      const data = optionOf('pie', slices, { showLabels: true, isSmall }).series[0].data;
      expect(data[2].label).toEqual({ show: false });
      expect(data[2].labelLine).toEqual({ show: false });
      expect(data[2].value).toBe(1.5);
      expect(data[2].emphasis.label).toBeDefined();
      // Exactly 4% keeps its label.
      expect(data[3].label?.show).not.toBe(false);
      expect(data[0].label?.show).not.toBe(false);
    }
  });
});
