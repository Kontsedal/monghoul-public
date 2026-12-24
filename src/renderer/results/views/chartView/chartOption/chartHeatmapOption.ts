/**
 * The option of a heatmap: a grid of cells whose colour runs from a
 * low tint of the theme's surface to the theme's first chart colour.
 */
import type { EChartsOption } from 'echarts';
import { escapeHtml } from '../chartData/chartPercent';
import { formatNumber } from '../helpers';
import type { AggregatedChartData } from '../types';
import { categoryAxisText } from './chartAxis';
import type { ChartOptionParts } from './chartOptionParts';
import { luminance, mixColors } from './chartTheme';

/** The share of the chart colour in the colour of the lowest value. */
const LOW_TINT = 0.14;

/**
 * The fill of a cell, as the continuous `visualMap` paints it: the colour at the value's place
 * between `min` and `max`, on the straight line from `low` to `high`. ECharts gives a label no
 * access to that fill, so the label colour is picked from this one.
 */
export function heatmapCellColor(
  value: number,
  min: number,
  max: number,
  low: string,
  high: string
): string {
  const share = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 1;
  return mixColors(low, high, share);
}

/**
 * The text colour for a label on a fill: black on a light fill, white on a dark one. The two
 * contrast ratios cross at a luminance of 0.179, as `isDark` in `chartTheme.ts` cuts, so the
 * worse of the two is still above 4.5:1. A fill this cannot read gets white.
 */
export const labelInkOn = (fill: string): string =>
  (luminance(fill) ?? 0) < 0.179 ? '#ffffff' : '#000000';

/** Cell labels are drawn only up to this many cells across and down. */
const LABEL_LIMITS = { normal: { x: 24, y: 14 }, small: { x: 10, y: 7 } };

export function heatmapOption(
  chartData: AggregatedChartData,
  parts: ChartOptionParts
): EChartsOption {
  const { t, colors, isSmall } = parts;
  const heatmap = chartData.heatmap ?? { yLabels: [], cells: [], valueName: '' };
  const { labels } = chartData;
  const { yLabels, cells } = heatmap;
  const weekdayHour = heatmap.mode === 'weekday-hour';

  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const [, , value] of cells) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  if (cells.length === 0) {
    min = 0;
    max = 1;
  } else if (min === max) {
    // One value draws every cell in the full colour.
    min = Math.min(0, max - 1);
  }

  const high = colors[0] ?? t.primary;
  const low = mixColors(t.background, high, LOW_TINT);
  const limits = isSmall ? LABEL_LIMITS.small : LABEL_LIMITS.normal;
  const cellLabels = !!parts.showLabels && labels.length <= limits.x && yLabels.length <= limits.y;
  // The scale under the plot, except on a small panel, where the tooltip gives the values.
  const showScale = !isSmall && cells.length > 0;
  const fontSize = parts.axisLabel.fontSize;

  const xText = weekdayHour
    ? {
        axisLabel: {
          ...parts.axisLabel,
          interval: isSmall ? 5 : 2,
          formatter: (value: string) => value.slice(0, 2)
        }
      }
    : categoryAxisText(labels, parts.axisLabel, isSmall, parts.dateInterval, false);

  return {
    ...parts.base,
    legend: undefined,
    grid: { ...(parts.base.grid as object), bottom: showScale ? 40 : 8 },
    tooltip: {
      ...parts.tooltipStyle,
      trigger: 'item',
      formatter: (params: unknown) => {
        const value = (params as { value?: [number, number, number] }).value;
        if (!value) return '';
        const [xi, yi, cell] = value;
        const x = labels[xi] ?? '';
        const y = yLabels[yi] ?? '';
        const where = weekdayHour ? `${y} ${x}` : `${x}, ${y}`;
        return `${escapeHtml(heatmap.valueName)}<br/>${escapeHtml(where)}: <b>${formatNumber(cell)}</b>`;
      }
    },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: t.border } },
      axisTick: { show: false },
      splitArea: { show: false },
      ...xText
    },
    yAxis: {
      type: 'category',
      data: yLabels,
      // The first category at the top, as a table reads.
      inverse: true,
      axisLine: { show: false },
      axisTick: { show: false },
      ...categoryAxisText(yLabels, parts.axisLabel, isSmall, undefined, true)
    },
    visualMap: {
      type: 'continuous',
      min,
      max,
      show: showScale,
      calculable: false,
      orient: 'horizontal',
      left: 'center',
      bottom: 0,
      itemWidth: 10,
      itemHeight: 140,
      // The lowest value at the left end of the scale and the highest at the right.
      text: [formatNumber(max), formatNumber(min)],
      textGap: 6,
      textStyle: { color: t.foregroundSecondary, fontSize },
      formatter: (value: unknown) => (typeof value === 'number' ? formatNumber(value) : ''),
      inRange: { color: [low, high] }
    },
    series: [
      {
        type: 'heatmap',
        name: heatmap.valueName,
        // With labels, each cell carries the text colour its own fill needs.
        data: cellLabels
          ? cells.map((cell) => ({
              value: cell,
              label: { color: labelInkOn(heatmapCellColor(cell[2], min, max, low, high)) }
            }))
          : cells,
        // A gap of the surface colour between the cells.
        itemStyle: { borderColor: t.background, borderWidth: 1, borderRadius: 2 },
        emphasis: { itemStyle: { borderColor: t.foreground, borderWidth: 1 } },
        label: cellLabels
          ? {
              show: true,
              fontSize: isSmall ? 8 : 10,
              formatter: (params: unknown) => {
                const value = (params as { value?: [number, number, number] }).value;
                return value ? formatNumber(value[2]) : '';
              }
            }
          : { show: false }
      }
    ]
  } as EChartsOption;
}
