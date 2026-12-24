/**
 * The option of a single-number chart: one to four big numbers, each
 * with its label under it and an optional sparkline under that.
 *
 * ECharts draws the numbers itself, so the chart needs no view code and its saved image holds
 * them. Each number is the label of one invisible point in a grid of its own, so the number sits
 * in the middle of its cell at any panel size, stays text (crisp at any zoom), and its point
 * gives it a tooltip with the exact value. The cells are placed in percent of the panel.
 */
import type { EChartsOption } from 'echarts';
import { escapeHtml } from '../chartData/chartPercent';
import { formatNumber } from '../helpers';
import type { AggregatedChartData, ChartKpi } from '../types';
import type { ChartOptionParts } from './chartOptionParts';

/** The aggregation as the label under a number names it, before the field. */
const AGGREGATION_WORDS: Record<Exclude<ChartKpi['aggregation'], 'count' | 'none'>, string> = {
  sum: 'Sum',
  avg: 'Average',
  min: 'Min',
  max: 'Max'
};

/**
 * The label under a number: "Sum of orders", "Average of durationMs". A count counts the rows,
 * whatever the field, so it reads "Row count". With no aggregation it is the field alone.
 */
export const kpiLabel = (kpi: Pick<ChartKpi, 'field' | 'aggregation'>): string => {
  if (kpi.aggregation === 'count') return 'Row count';
  if (kpi.aggregation === 'none') return kpi.field;
  return `${AGGREGATION_WORDS[kpi.aggregation]} of ${kpi.field}`;
};

/** A number with every digit the double holds, with group separators in its whole part. */
export const exactNumberText = (value: number): string => {
  if (!Number.isFinite(value) || Math.abs(value) >= 1e21) return String(value);
  const [whole = '', fraction] = String(value).split('.');
  const grouped = BigInt(whole).toLocaleString();
  return fraction === undefined ? grouped : `${grouped}.${fraction}`;
};

/** A rich text label reads `{style|text}`, so a field name's braces and bars are replaced. */
const richSafe = (text: string) => text.replace(/\{/g, '(').replace(/\}/g, ')').replace(/\|/g, '/');

/**
 * The columns of the grid of numbers. Up to four numbers sit side by side, and on a small panel
 * three or four numbers wrap to two rows of two.
 */
export const kpiColumns = (count: number, isSmall: boolean): number =>
  isSmall && count > 2 ? 2 : Math.max(1, count);

/** The font size of a big number, by how many share the panel and how wide the panel is. */
const numberFontSize = (count: number, isSmall: boolean): number => {
  if (count <= 1) return isSmall ? 34 : 46;
  if (count === 2) return isSmall ? 28 : 38;
  return isSmall ? 24 : 32;
};

const pct = (value: number) => `${Math.round(value * 100) / 100}%`;

/** A number shows every digit before its decimal point up to this many; past it, the short form. */
export const MAX_EXACT_DIGITS = 9;

/** A glyph of the number font is about this share of the font size wide. */
const GLYPH_WIDTH = 0.6;

/**
 * The figure of one number. A single number is the one chart whose whole job is the figure, so
 * it shows the exact value when it fits: every digit before the decimal point with group
 * separators, and at most two decimals ("5,531", "196,340", "0.12"). Past 9 digits before the
 * decimal point, or wider than `width` pixels at `fontSize`, it shows the short form ("1.2B"). The
 * tooltip always holds the exact value.
 */
export function kpiValueText(value: number, width: number, fontSize: number): string {
  const whole = Math.trunc(Math.abs(value));
  const digits = whole < 1 ? 1 : Math.floor(Math.log10(whole)) + 1;
  const exact = value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  const fits = exact.length * fontSize * GLYPH_WIDTH <= width;
  return Number.isFinite(value) && digits <= MAX_EXACT_DIGITS && fits ? exact : formatNumber(value);
}

export function kpiOption(chartData: AggregatedChartData, parts: ChartOptionParts): EChartsOption {
  const { t, colors, isSmall } = parts;
  const kpis = chartData.kpis ?? [];
  const columns = kpiColumns(kpis.length, isSmall);
  const rows = Math.max(1, Math.ceil(kpis.length / columns));
  // The title takes the top of the panel, in percent of its height.
  const top = parts.title ? (isSmall ? 15 : 12) : 2;
  const cellWidth = 100 / columns;
  const cellHeight = (100 - top - 2) / rows;
  const fontSize = numberFontSize(kpis.length, isSmall);
  // The width each number has: from the measured panel, else from the width of a small or a
  // normal panel. A label is cut past it, and the figure falls back to its short form.
  const panelWidth = parts.width ?? (isSmall ? 250 : 520);
  const labelWidth = Math.floor(panelWidth / columns) - 12;

  const grid: Record<string, unknown>[] = [];
  const xAxis: Record<string, unknown>[] = [];
  const yAxis: Record<string, unknown>[] = [];
  const series: Record<string, unknown>[] = [];

  for (const [i, kpi] of kpis.entries()) {
    const row = Math.floor(i / columns);
    // A last row with fewer numbers is centred under the rows above it.
    const inRow = Math.min(columns, kpis.length - row * columns);
    const left = ((columns - inRow) / 2 + (i % columns)) * cellWidth;
    const cellTop = top + row * cellHeight;
    const spark = (kpi.sparkline?.length ?? 0) > 1;
    const color = colors[i % colors.length];
    const numberHeight = spark ? cellHeight * 0.6 : cellHeight;

    // The number's grid: a value axis from -1 to 1 each way, with the point in the middle.
    const numberGrid = grid.length;
    grid.push({
      left: pct(left),
      width: pct(cellWidth),
      top: pct(cellTop),
      height: pct(numberHeight),
      containLabel: false
    });
    const hidden = { show: false, min: -1, max: 1, gridIndex: numberGrid };
    xAxis.push({ type: 'value', ...hidden });
    yAxis.push({ type: 'value', ...hidden });
    const label = kpiLabel(kpi);
    series.push({
      type: 'scatter',
      name: label,
      xAxisIndex: numberGrid,
      yAxisIndex: numberGrid,
      // With a sparkline the number sits low in its grid, close above the line.
      data: [[0, spark ? -0.4 : 0]],
      // An invisible point under the number, the size of the number, so a pointer on the number
      // shows the tooltip.
      symbol: 'rect',
      symbolSize: [Math.min(labelWidth, fontSize * 4), fontSize * 1.6],
      // A scatter point is drawn at 0.8 opacity by default, and its label with it.
      itemStyle: { color: 'transparent', opacity: 1 },
      emphasis: { disabled: true },
      cursor: 'default',
      animation: false,
      label: {
        show: true,
        position: 'inside',
        width: labelWidth,
        overflow: 'truncate',
        align: 'center',
        formatter: `{v|${kpi.value === null ? '–' : kpiValueText(kpi.value, labelWidth, fontSize)}}\n{l|${richSafe(label)}}`,
        rich: {
          v: {
            fontSize,
            fontWeight: 600,
            color: t.foreground,
            lineHeight: Math.round(fontSize * 1.2),
            align: 'center'
          },
          l: {
            fontSize: isSmall ? 10 : 12,
            color: t.foregroundSecondary,
            lineHeight: isSmall ? 14 : 16,
            align: 'center'
          }
        }
      },
      tooltip: {
        formatter: () =>
          `${escapeHtml(label)}<br/><b>${kpi.value === null ? '–' : exactNumberText(kpi.value)}</b>`
      }
    });

    if (!spark) continue;
    // The sparkline: a thin line under its number, with no axes. Its points show on hover only.
    const sparkGrid = grid.length;
    grid.push({
      left: pct(left + cellWidth * 0.15),
      width: pct(cellWidth * 0.7),
      top: pct(cellTop + cellHeight * 0.64),
      height: pct(cellHeight * 0.26),
      containLabel: false
    });
    xAxis.push({
      type: 'category',
      gridIndex: sparkGrid,
      show: false,
      boundaryGap: false,
      data: chartData.labels
    });
    yAxis.push({ type: 'value', gridIndex: sparkGrid, show: false, scale: true });
    series.push({
      type: 'line',
      name: label,
      xAxisIndex: sparkGrid,
      yAxisIndex: sparkGrid,
      data: kpi.sparkline,
      connectNulls: false,
      smooth: false,
      symbol: 'circle',
      symbolSize: 5,
      lineStyle: { color, width: 1.5 },
      itemStyle: { color, opacity: 0 },
      emphasis: { itemStyle: { opacity: 1 } },
      areaStyle: { color, opacity: 0.12 },
      tooltip: {
        formatter: (params: unknown) => {
          const p = params as { name?: string; value?: unknown };
          const value = typeof p.value === 'number' ? formatNumber(p.value) : '-';
          return `${escapeHtml(p.name ?? '')}: <b>${value}</b>`;
        }
      }
    });
  }

  return {
    ...parts.base,
    legend: undefined,
    grid,
    xAxis,
    yAxis,
    series,
    tooltip: { ...parts.tooltipStyle, trigger: 'item' }
  } as EChartsOption;
}
