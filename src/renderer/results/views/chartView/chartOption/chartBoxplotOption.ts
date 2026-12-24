/**
 * The option of a box plot: a box from Q1 to Q3 with the median, its
 * whiskers, and the outliers as points. A category too small for a box shows its values as
 * points.
 */
import type { EChartsOption } from 'echarts';
import { escapeHtml } from '../chartData/chartPercent';
import { formatNumber } from '../helpers';
import type { AggregatedChartData, ChartBox } from '../types';
import { categoryAxisText } from './chartAxis';
import type { ChartOptionParts } from './chartOptionParts';
import { mixColors } from './chartTheme';

/** The lines of a box's tooltip: its count, then its numbers from the top down. */
export function boxTooltip(box: ChartBox): string {
  const lines = [`<b>${escapeHtml(box.name)}</b> (${box.count.toLocaleString()} values)`];
  const s = box.stats;
  if (s) {
    const row = (label: string, value: number) => `${label}: <b>${formatNumber(value)}</b>`;
    lines.push(row('Max', s.max));
    if (s.highWhisker !== s.max) lines.push(row('Upper whisker', s.highWhisker));
    lines.push(row('Q3', s.q3), row('Median', s.median), row('Q1', s.q1));
    if (s.lowWhisker !== s.min) lines.push(row('Lower whisker', s.lowWhisker));
    lines.push(row('Min', s.min));
  }
  return lines.join('<br/>');
}

export function boxplotOption(
  chartData: AggregatedChartData,
  parts: ChartOptionParts
): EChartsOption {
  const { t, colors, isSmall } = parts;
  const boxes = chartData.boxes ?? [];
  const { labels } = chartData;
  const color = colors[0] ?? t.primary;

  const outliers: [number, number][] = [];
  const values: [number, number][] = [];
  for (const [i, box] of boxes.entries()) {
    for (const v of box.outliers) outliers.push([i, v]);
    for (const v of box.values ?? []) values.push([i, v]);
  }
  const pointTooltip = {
    formatter: (params: unknown) => {
      const [i, v] = ((params as { value?: [number, number] }).value ?? [0, 0]) as [number, number];
      return `${escapeHtml(labels[i] ?? '')}: <b>${formatNumber(v)}</b>`;
    }
  };
  const points = (name: string, data: [number, number][], hollow: boolean) => ({
    type: 'scatter' as const,
    name,
    data,
    symbolSize: isSmall ? 4 : 5,
    // Past 2,000 points ECharts draws the series as one path.
    large: data.length > 2000,
    itemStyle: hollow
      ? { color: t.background, borderColor: color, borderWidth: 1 }
      : { color, opacity: 0.75 },
    tooltip: pointTooltip
  });

  return {
    ...parts.base,
    legend: undefined,
    grid: { ...(parts.base.grid as object), bottom: 8 },
    tooltip: { ...parts.tooltipStyle, trigger: 'item' },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: t.border } },
      axisTick: { show: false },
      ...categoryAxisText(labels, parts.axisLabel, isSmall, parts.dateInterval, false)
    },
    // The axis spans the values, not 0 to the largest.
    yAxis: { ...parts.valueAxis, scale: true },
    series: [
      {
        type: 'boxplot',
        name: chartData.boxes?.[0] ? 'Spread' : '',
        data: boxes.map((b) =>
          b.stats
            ? [b.stats.lowWhisker, b.stats.q1, b.stats.median, b.stats.q3, b.stats.highWhisker]
            : []
        ),
        boxWidth: isSmall ? [6, 28] : [8, 48],
        itemStyle: {
          color: mixColors(t.background, color, 0.25),
          borderColor: color,
          borderWidth: 1.5
        },
        emphasis: { itemStyle: { borderColor: t.foreground } },
        tooltip: {
          formatter: (params: unknown) => {
            const box = boxes[(params as { dataIndex?: number }).dataIndex ?? -1];
            return box ? boxTooltip(box) : '';
          }
        }
      },
      // Outliers are filled; the values of a category too small for a box are hollow.
      ...(outliers.length > 0 ? [points('Outliers', outliers, false)] : []),
      ...(values.length > 0 ? [points('Values', values, true)] : [])
    ]
  } as EChartsOption;
}
