/**
 * The option of a histogram: one bar per bin on a value X axis, the
 * bars touching, with the bin edges as the ticks.
 *
 * Each bar is a rectangle of a custom series from its low edge to its high edge, so the bars
 * touch exactly at any width, which a bar series on a value axis does not promise.
 */
import type { EChartsOption } from 'echarts';
import { edgeLabel } from '../chartData/chartHistogram';
import { escapeHtml } from '../chartData/chartPercent';
import { formatNumber } from '../helpers';
import type { AggregatedChartData } from '../types';
import type { ChartOptionParts } from './chartOptionParts';

/** The parts of the ECharts custom series API that a bar uses. */
interface CustomApi {
  value: (dimension: number) => number;
  coord: (point: [number, number]) => [number, number];
}

const rowsText = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'row' : 'rows'}`;

export function histogramOption(
  chartData: AggregatedChartData,
  parts: ChartOptionParts
): EChartsOption {
  const { t, colors, isSmall } = parts;
  const bins = chartData.bins ?? [];
  const first = bins[0];
  const last = bins.at(-1);
  const color = chartData.series[0]?.color ?? colors[0];
  // The step of the edges; one bin of one value has none.
  const step = first && first.hi > first.lo ? first.hi - first.lo : 0;
  const edge = (value: number) => edgeLabel(value, step);
  const field = escapeHtml(chartData.series[0]?.name ?? '');
  // At most about 10 ticks, or 5 on a small panel, each on a bin edge.
  const tickEvery = Math.max(1, Math.ceil(bins.length / (isSmall ? 5 : 10)));

  return {
    ...parts.base,
    legend: undefined,
    grid: { ...(parts.base.grid as object), bottom: 8 },
    tooltip: {
      ...parts.tooltipStyle,
      trigger: 'item',
      formatter: (params: unknown) => {
        const bin = bins[(params as { dataIndex?: number }).dataIndex ?? -1];
        if (!bin) return '';
        return `${field}<br/>${edge(bin.lo)} – ${edge(bin.hi)}: <b>${rowsText(bin.count)}</b>`;
      }
    },
    xAxis: {
      type: 'value',
      // One bin of one value is drawn a step wide around it.
      min: first ? (step > 0 ? first.lo : first.lo - 0.5) : undefined,
      max: last ? (step > 0 ? last.hi : last.hi + 0.5) : undefined,
      ...(step > 0 && { interval: step * tickEvery }),
      axisLine: { show: true, lineStyle: { color: t.border } },
      axisTick: { show: true, lineStyle: { color: t.border } },
      splitLine: { show: false },
      axisLabel: {
        ...parts.axisLabel,
        hideOverlap: true,
        alignMinLabel: 'left',
        alignMaxLabel: 'right',
        formatter: (value: number) => (step > 0 ? edge(value) : formatNumber(value))
      }
    },
    // Room above the highest bar for its count.
    yAxis: {
      ...parts.valueAxis,
      minInterval: 1,
      ...(parts.showLabels && { boundaryGap: [0, '10%'] })
    },
    series: [
      {
        type: 'custom',
        name: chartData.series[0]?.name ?? '',
        data: bins.map((b) =>
          step > 0 ? [b.lo, b.hi, b.count] : [b.lo - 0.5, b.hi + 0.5, b.count]
        ),
        encode: { x: [0, 1], y: 2, tooltip: 2 },
        renderItem: (_params: unknown, api: CustomApi) => {
          const [x0, y0] = api.coord([api.value(0), api.value(2)]);
          const [x1, y1] = api.coord([api.value(1), 0]);
          const count = api.value(2);
          return {
            type: 'rect',
            shape: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
            // A lighter fill with an edge in the full colour, so the touching bars stay apart.
            style: { fill: color, opacity: 0.85, stroke: color, lineWidth: 1 },
            // The count above the bar. A custom series draws no `label` of its own.
            ...(parts.showLabels &&
              count > 0 && {
                textContent: {
                  style: {
                    text: formatNumber(count),
                    fill: t.foregroundSecondary,
                    fontSize: isSmall ? 9 : 10
                  }
                },
                textConfig: { position: 'top', distance: 3 }
              })
          };
        }
      }
    ]
  } as EChartsOption;
}
