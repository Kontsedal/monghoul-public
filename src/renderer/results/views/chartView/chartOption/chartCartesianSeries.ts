/**
 * The series of the charts with a category axis: lines and areas, vertical bars with the measures
 * drawn as lines over them, and horizontal bars.
 */
import { percentText } from '../chartData/chartPercent';
import { formatNumber } from '../helpers';
import type { AggregatedSeries } from '../types';
import type { ChartOptionParts } from './chartOptionParts';

/** What every series of one chart shares. */
export interface CartesianLook
  extends Pick<ChartOptionParts, 't' | 'colors' | 'isSmall' | 'showLabels'> {
  /** The number of labels on the category axis. */
  labelCount: number;
  isStacked: boolean;
  /** A 100% stacked chart: the series hold shares. */
  percent: boolean;
  /** The value axis a series draws on: 0 the left one, 1 the right one. */
  yAxisIndex: (seriesIdx: number) => 0 | 1;
}

// A share is drawn as `42%` on a 100% stacked chart's labels.
const shareLabel = (percent: boolean) =>
  percent
    ? { formatter: (params: unknown) => percentText((params as { value: number }).value) }
    : {};

export function lineSeries(series: AggregatedSeries[], look: CartesianLook, withArea: boolean) {
  const { t, colors, isSmall, showLabels, labelCount, isStacked, percent, yAxisIndex } = look;
  return series.map((s, idx) => {
    const color = s.color || colors[idx % colors.length];
    return {
      type: 'line' as const,
      name: s.name,
      data: s.values,
      yAxisIndex: yAxisIndex(idx),
      // A gap (`null`) breaks the line, so the chart does not draw a value between two points
      // that no row measured.
      connectNulls: false,
      // Straight segments, as the Cluster Monitor draws. A curve bends above and below the
      // measured points, so it shows values that no bucket holds.
      smooth: false,
      // Past 30 labels the points are hidden, except in a series with a gap: a value with a gap
      // on both sides has no line, and only its point draws it.
      showSymbol: labelCount <= 30 || s.values.includes(null),
      // A filled dot. ECharts' default hollow one is filled with white on a dark theme.
      symbol: 'circle' as const,
      symbolSize: 4,
      lineStyle: { color, width: 2 },
      itemStyle: { color },
      label: showLabels
        ? {
            show: true,
            fontSize: isSmall ? 9 : 10,
            color: t.foregroundSecondary,
            ...shareLabel(percent)
          }
        : undefined,
      /* One flat tint; a stacked line takes a lighter fill than an area chart. */
      areaStyle: withArea || isStacked ? { color, opacity: withArea ? 0.16 : 0.12 } : undefined,
      stack: isStacked ? 'total' : undefined
    };
  });
}

// A measure a bar chart draws as a line: over the bars, not stacked, with its own labels.
const lineOverBars = (s: AggregatedSeries, idx: number, look: CartesianLook) => {
  const { t, colors, isSmall, showLabels, labelCount, yAxisIndex } = look;
  const color = s.color || colors[idx % colors.length];
  return {
    type: 'line' as const,
    name: s.name,
    data: s.values,
    yAxisIndex: yAxisIndex(idx),
    connectNulls: false,
    smooth: false,
    showSymbol: labelCount <= 30 || s.values.includes(null),
    symbol: 'circle' as const,
    symbolSize: 5,
    lineStyle: { color, width: 2 },
    itemStyle: { color },
    // Above the bars, so a bar never hides the line.
    z: 3,
    label: showLabels
      ? {
          show: true,
          position: 'top' as const,
          fontSize: isSmall ? 9 : 10,
          color: t.foregroundSecondary
        }
      : undefined
  };
};

export function barSeries(
  series: AggregatedSeries[],
  look: CartesianLook,
  drawsAsLine: (seriesIdx: number) => boolean
) {
  const { t, colors, isSmall, showLabels, isStacked, percent, yAxisIndex } = look;
  return series.map((s, idx) =>
    drawsAsLine(idx)
      ? lineOverBars(s, idx, look)
      : {
          type: 'bar' as const,
          name: s.name,
          data: s.values,
          yAxisIndex: yAxisIndex(idx),
          itemStyle: {
            color: s.color || colors[idx % colors.length],
            borderRadius: isStacked ? 0 : [3, 3, 0, 0]
          },
          label: showLabels
            ? isStacked
              ? {
                  show: true,
                  position: 'inside' as const,
                  fontSize: isSmall ? 8 : 10,
                  fontWeight: 'bold' as const,
                  /**
                   * White with a dark outline is legible on any segment colour a theme sets.
                   */
                  color: '#fff',
                  textBorderColor: 'rgba(0,0,0,0.6)',
                  textBorderWidth: 2,
                  ...shareLabel(percent)
                }
              : {
                  show: true,
                  position: 'top' as const,
                  fontSize: isSmall ? 9 : 10,
                  color: t.foregroundSecondary
                }
            : undefined,
          stack: isStacked ? 'total' : undefined,
          emphasis: { itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.3)' } }
        }
  );
}

export function horizontalBarSeries(series: AggregatedSeries[], look: CartesianLook) {
  const { t, colors, isSmall, showLabels, isStacked, percent } = look;
  return series.map((s, idx) => ({
    type: 'bar' as const,
    name: s.name,
    data: s.values,
    itemStyle: {
      color: s.color || colors[idx % colors.length],
      borderRadius: isStacked ? 0 : [0, 3, 3, 0]
    },
    // On by default: a config saved with no choice draws labels here.
    // The editor opens such a config with its Labels box checked to match (`labelsShown`).
    label:
      showLabels !== false
        ? isStacked
          ? {
              show: true,
              position: 'inside' as const,
              fontSize: isSmall ? 8 : 10,
              fontWeight: 'bold' as const,
              color: '#fff',
              textBorderColor: 'rgba(0,0,0,0.6)',
              textBorderWidth: 2,
              formatter: (params: unknown) => {
                const value = (params as { value: number }).value;
                return percent ? percentText(value) : formatNumber(value);
              }
            }
          : {
              show: true,
              position: 'right' as const,
              fontSize: isSmall ? 9 : 10,
              color: t.foregroundSecondary,
              formatter: (params: unknown) => formatNumber((params as { value: number }).value)
            }
        : undefined,
    stack: isStacked ? 'total' : undefined,
    emphasis: { itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.3)' } }
  }));
}
