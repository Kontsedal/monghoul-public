import { applyOpacity } from '@renderer/theme/colors';
import { optionApplies } from '@shared/chart/chartKinds';
import type { ChartType, DateInterval } from '@shared/types';
import type { EChartsOption } from 'echarts';
import { percentAxis, percentTooltipFormatter } from '../chartData/chartPercent';
import { scatterSeries } from '../chartData/chartScatter';
import { formatNumber } from '../helpers';
import type { AggregatedChartData } from '../types';
import { categoryAxisText, valueAxisName } from './chartAxis';
import { boxplotOption } from './chartBoxplotOption';
import {
  barSeries,
  type CartesianLook,
  horizontalBarSeries,
  lineSeries
} from './chartCartesianSeries';
import { heatmapOption } from './chartHeatmapOption';
import { histogramOption } from './chartHistogramOption';
import { kpiOption } from './chartKpiOption';
import type { ChartOptionParts } from './chartOptionParts';
import { pieOption } from './chartPieOption';
import { type ChartTheme, chartGridLine } from './chartTheme';
import { bottomZoom, MAX_LABELS_WITHOUT_SLIDER, sideZoom } from './chartZoom';

/** What `buildChartOption` draws. The theme, the chart type and the data are required. */
export interface ChartOptionInput {
  /** The palette and the colours the chart draws with. */
  theme: ChartTheme;
  chartType: ChartType;
  chartData: AggregatedChartData;
  title?: string;
  stacked?: boolean;
  seriesColors?: string[];
  isSmall?: boolean;
  /** The measured panel width, so a single number shows exactly where it fits. */
  width?: number;
  showLegend?: boolean;
  showLabels?: boolean;
  dualAxis?: { rightAxisIndices: number[] };
  showTrendLine?: boolean;
  /** A bar chart only: `line` draws the series of that measure as lines over the bars. */
  seriesTypes?: ('bar' | 'line')[];
  /** The X date bucket interval, so axis labels such as `1 Aug` draw flat. */
  dateInterval?: DateInterval;
}

export const buildChartOption = ({
  theme: t,
  chartType,
  chartData,
  title,
  stacked,
  seriesColors,
  isSmall,
  width,
  showLegend,
  showLabels,
  dualAxis,
  showTrendLine,
  seriesTypes,
  dateInterval
}: ChartOptionInput): EChartsOption => {
  const { labels, series } = chartData;
  // A 100% stacked chart: the series hold shares, and `rawValues` the values (`percentStack`).
  const percent = chartData.percent === true;
  const colors = seriesColors || t.chartColors;
  const hasManyCategoriesForZoom = labels.length > MAX_LABELS_WITHOUT_SLIDER;
  const hasMultipleSeries = series.length > 1;
  const legendVisible = showLegend !== undefined ? showLegend : hasMultipleSeries;

  const tooltipFormatter = {
    /**
     * The theme's own surface at 95%, resolved, since ECharts paints a canvas and reads no CSS
     * variable.
     */
    backgroundColor: applyOpacity(t.background, 95),
    borderColor: t.border,
    borderWidth: 1,
    textStyle: {
      color: t.foreground,
      fontSize: isSmall ? 11 : 12
    },
    confine: true
  };

  const axisLabel = {
    color: t.foregroundSecondary,
    fontSize: isSmall ? 9 : 11
  };

  // A stored dual axis on a chart type with one value axis is ignored, and so is one on a 100%
  // stacked chart, whose stacked series share the 0 to 100 axis.
  const hasDual =
    !percent &&
    optionApplies(chartType, 'dualAxis') &&
    !!dualAxis &&
    dualAxis.rightAxisIndices.length > 0;
  const rightSet = new Set(dualAxis?.rightAxisIndices || []);

  /*
   * Not `containLabel`, which in ECharts 6 leaves axis names out. `outerBoundsMode: 'same'` with
   * `outerBoundsContain: 'all'` fits labels and names.
   */
  const gridBox = (bottom: number) => ({
    left: isSmall ? 8 : 12,
    right: isSmall ? 12 : 16,
    top: title ? (isSmall ? 30 : 36) : 8,
    bottom,
    outerBoundsMode: 'same' as const,
    outerBoundsContain: 'all' as const
  });

  const baseOption: EChartsOption = {
    backgroundColor: 'transparent',
    color: colors,
    animation: true,
    animationDuration: 400,
    animationEasing: 'cubicOut' as const,
    title: title
      ? {
          text: title,
          left: 'center',
          top: 4,
          textStyle: { color: t.foreground, fontSize: isSmall ? 12 : 14, fontWeight: 500 }
        }
      : undefined,
    tooltip: {
      trigger: chartType === 'pie' ? 'item' : 'axis',
      ...tooltipFormatter,
      ...(percent
        ? { formatter: percentTooltipFormatter(chartData) }
        : {
            // A gap reaches the tooltip as `null` or as ECharts' own '-'.
            valueFormatter: (value: unknown) =>
              typeof value === 'number' ? formatNumber(value) : '-'
          })
    },
    legend: legendVisible
      ? {
          show: true,
          type: 'scroll' as const,
          orient: 'horizontal' as const,
          bottom: hasManyCategoriesForZoom ? 36 : 0,
          left: 'center',
          textStyle: { color: t.foregroundSecondary, fontSize: isSmall ? 10 : 11 },
          itemWidth: isSmall ? 10 : 12,
          itemHeight: isSmall ? 10 : 12,
          itemGap: isSmall ? 6 : 10,
          pageIconColor: t.foregroundSecondary,
          pageIconInactiveColor: t.border,
          pageTextStyle: { color: t.foregroundSecondary }
        }
      : undefined,
    grid: gridBox(
      legendVisible ? (hasManyCategoriesForZoom ? 80 : 40) : hasManyCategoriesForZoom ? 50 : 8
    )
  };

  const dataZoom = bottomZoom(t, labels.length, legendVisible);

  // The data stays the full labels, which is what the tooltip names.
  const categoryAxis = (side: boolean) => ({
    type: 'category' as const,
    data: labels,
    axisLine: { lineStyle: { color: t.border } },
    axisTick: { show: false },
    ...categoryAxisText(labels, axisLabel, !!isSmall, dateInterval, side)
  });
  const xAxisCategory = categoryAxis(false);

  // No axis line and no ticks: the split lines carry the scale, as in the Cluster Monitor charts.
  const yAxisValue = {
    type: 'value' as const,
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: {
      ...axisLabel,
      formatter: (value: number) => formatNumber(value)
    },
    splitLine: chartGridLine(t)
  };

  // Along the bottom, the first and the last label align to the ends of the axis, so the last
  // one (`10.0K`) cannot run past the edge of a narrow panel.
  const xAxisValue = {
    ...yAxisValue,
    axisLabel: {
      ...yAxisValue.axisLabel,
      alignMinLabel: 'left' as const,
      alignMaxLabel: 'right' as const
    }
  };

  /*
   * A measure drawn as a line in a bar chart does not stack, so 100% stacking puts it on its own
   * axis.
   */
  const drawsAsLine = (seriesIdx: number) =>
    chartType === 'bar' && seriesTypes?.[series[seriesIdx]?.measureIndex ?? seriesIdx] === 'line';
  const percentLines = percent && series.some((_, i) => drawsAsLine(i));

  // What a chart kind with an option module of its own draws with.
  const parts: ChartOptionParts = {
    t,
    colors,
    isSmall: !!isSmall,
    ...(width !== undefined && width > 0 && { width }),
    title,
    showLabels,
    base: baseOption,
    tooltipStyle: tooltipFormatter,
    axisLabel,
    dateInterval,
    valueAxis: yAxisValue
  };

  // `rightAxisIndices` names measures, and with group-by a measure has one series per group.
  const getYAxisIndex = (seriesIdx: number) =>
    percentLines
      ? drawsAsLine(seriesIdx)
        ? 1
        : 0
      : hasDual && rightSet.has(series[seriesIdx]?.measureIndex ?? seriesIdx)
        ? 1
        : 0;

  /* Dual-axis names above each axis; the right axis aligns its ticks to the left one. */
  const axisName = (side: 0 | 1) => ({
    name: valueAxisName(
      series.filter((_, i) => getYAxisIndex(i) === side).map((s) => s.name),
      isSmall ? 14 : 24
    ),
    nameLocation: 'end' as const,
    nameGap: 8,
    nameTextStyle: {
      color: t.foregroundSecondary,
      fontSize: axisLabel.fontSize,
      align: side === 0 ? ('left' as const) : ('right' as const)
    }
  });
  const yAxisDual =
    hasDual || percentLines
      ? [
          { ...(percent ? percentAxis(yAxisValue) : yAxisValue), ...axisName(0) },
          {
            ...yAxisValue,
            ...axisName(1),
            position: 'right' as const,
            alignTicks: true,
            splitLine: { show: false }
          }
        ]
      : percent
        ? percentAxis(yAxisValue)
        : yAxisValue;

  const isStacked = stacked || chartType === 'stackedBar' || chartType === 'stackedArea';

  const look: CartesianLook = {
    t,
    colors,
    isSmall: !!isSmall,
    showLabels,
    labelCount: labels.length,
    isStacked,
    percent,
    yAxisIndex: getYAxisIndex
  };

  switch (chartType) {
    case 'bar':
    case 'stackedBar':
      return {
        ...baseOption,
        dataZoom,
        xAxis: xAxisCategory,
        yAxis: yAxisDual,
        series: barSeries(series, look, drawsAsLine)
      };

    case 'hbar':
      return {
        ...baseOption,
        /* The right margin holds the value past the longest bar and the zoom slider. */
        grid: {
          ...gridBox(legendVisible ? 40 : 8),
          right:
            (isSmall ? 12 : 16) +
            (showLabels !== false && !isStacked ? 32 : 0) +
            (hasManyCategoriesForZoom ? 24 : 0)
        },
        dataZoom: sideZoom(t, labels.length),
        xAxis: percent ? percentAxis(xAxisValue) : xAxisValue,
        // The label column is as wide as the longest label, up to a cap.
        yAxis: { ...categoryAxis(true), inverse: true },
        series: horizontalBarSeries(series, look)
      };

    case 'line':
      return {
        ...baseOption,
        dataZoom,
        xAxis: { ...xAxisCategory, boundaryGap: false },
        yAxis: yAxisDual,
        series: lineSeries(series, look, false)
      };

    case 'area':
    case 'stackedArea':
      return {
        ...baseOption,
        dataZoom,
        xAxis: { ...xAxisCategory, boundaryGap: false },
        yAxis: yAxisDual,
        series: lineSeries(series, look, true)
      };

    case 'pie':
      return pieOption(chartData, parts, legendVisible);

    case 'scatter': {
      const scatter = scatterSeries(chartData, colors, isSmall, showTrendLine);
      return {
        ...baseOption,
        dataZoom: [{ type: 'inside' }],
        xAxis: scatter.hasNumericX ? xAxisValue : xAxisCategory,
        yAxis: yAxisValue,
        series: scatter.series
      };
    }

    case 'kpi':
      return kpiOption(chartData, parts);

    case 'histogram':
      return histogramOption(chartData, parts);

    case 'heatmap':
      return heatmapOption(chartData, parts);

    case 'boxplot':
      return boxplotOption(chartData, parts);

    default:
      return baseOption;
  }
};
