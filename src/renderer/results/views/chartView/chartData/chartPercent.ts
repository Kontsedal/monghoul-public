/**
 * The 100% stacked chart: each label's parts scaled to add to 100.
 *
 * `percentStack` turns the series of `aggregateChartData` into shares and keeps the real values,
 * and the option helpers below draw a 0 to 100 axis and a tooltip with both numbers.
 */
import type { ChartConfig } from '@shared/types';
import { formatNumber } from '../helpers';
import type { AggregatedChartData } from '../types';

/** The chart types that stack, and so can draw their parts as shares. */
const STACKING_TYPES = new Set<ChartConfig['chartType']>([
  'bar',
  'hbar',
  'area',
  'stackedBar',
  'stackedArea'
]);

/** Whether a configuration asks for a 100% stacked chart: a stacking type, stacked, in percent. */
export const asksPercent = (
  config: Pick<ChartConfig, 'chartType' | 'stacked' | 'stackMode'>
): boolean =>
  config.stackMode === 'percent' &&
  STACKING_TYPES.has(config.chartType) &&
  (config.stacked === true ||
    config.chartType === 'stackedBar' ||
    config.chartType === 'stackedArea');

/**
 * Each label's parts as percent of the label's total. A gap stays a gap and counts as 0 in the
 * total. A label whose total is 0 draws nothing, so each of its values becomes a gap.
 *
 * `lineMeasures` names the measures a bar chart draws as lines. Their series do not stack, so
 * they keep their values and add nothing to a total.
 *
 * A negative value has no share of a total, so a series that holds one makes the chart refuse
 * the percent mode: the data comes back as it was, with a `percent-negative` note.
 */
export function percentStack(
  data: AggregatedChartData,
  lineMeasures: ReadonlySet<number> = new Set()
): AggregatedChartData {
  const stacked = data.series.filter((s, i) => !lineMeasures.has(s.measureIndex ?? i));
  const negative = stacked.find((s) => s.values.some((v) => v !== null && v < 0));
  if (negative) {
    const note = { code: 'percent-negative' as const, facts: { series: negative.name } };
    return { ...data, notes: [...(data.notes ?? []), note] };
  }
  const totals = data.labels.map((_, i) => {
    let total = 0;
    for (const s of stacked) total += s.values[i] ?? 0;
    return total;
  });
  return {
    ...data,
    percent: true,
    series: data.series.map((s, i) => {
      if (lineMeasures.has(s.measureIndex ?? i)) return s;
      return {
        ...s,
        rawValues: s.values,
        values: s.values.map((v, label) => {
          const total = totals[label] ?? 0;
          return v === null || total === 0 ? null : (v / total) * 100;
        })
      };
    })
  };
}

/** A share as the axis and a label show it: `42%`, with one decimal under 10. */
export const percentText = (value: number): string =>
  `${value < 10 && value > 0 ? value.toFixed(1).replace(/\.0$/, '') : Math.round(value)}%`;

/** A value axis that runs from 0 to 100 with a `%` on each tick. */
export const percentAxis = <T extends { axisLabel: object }>(axis: T) => ({
  ...axis,
  min: 0,
  max: 100,
  axisLabel: { ...axis.axisLabel, formatter: (value: number) => `${value}%` }
});

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

/** Text safe to put in a tooltip's HTML. A formatter's text is not escaped by ECharts. */
export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);

/** One parameter of an axis tooltip, as ECharts passes it to a formatter. */
interface AxisTooltipParam {
  marker?: string;
  seriesName?: string;
  seriesIndex?: number;
  dataIndex?: number;
  name?: string;
  axisValueLabel?: string;
}

/**
 * The tooltip of a 100% stacked chart: the label, then each series with its share and its real
 * value, as `organic 42% (1.2K)`. A series that does not stack shows its value only.
 */
export const percentTooltipFormatter =
  (data: AggregatedChartData) =>
  (params: unknown): string => {
    const list = (Array.isArray(params) ? params : [params]) as AxisTooltipParam[];
    const head = list[0]?.axisValueLabel ?? list[0]?.name ?? '';
    const lines = list.map((p) => {
      const series = data.series[p.seriesIndex ?? -1];
      const index = p.dataIndex ?? -1;
      const value = series?.values[index] ?? null;
      const raw = series?.rawValues?.[index] ?? null;
      const shown =
        value === null
          ? '-'
          : series?.rawValues
            ? `${percentText(value)} (${raw === null ? '-' : formatNumber(raw)})`
            : formatNumber(value);
      return `${p.marker ?? ''}${escapeHtml(p.seriesName ?? '')}&nbsp;&nbsp;<b>${shown}</b>`;
    });
    return [escapeHtml(head), ...lines].join('<br/>');
  };
