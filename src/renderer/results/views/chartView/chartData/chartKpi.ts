/**
 * The data of a single-number chart: for each value field, the
 * aggregation over every row, and with a date X and an interval the value per date bucket for a
 * sparkline.
 */
import type { ChartConfig } from '@shared/types';
import { aggregateChartData, bucketValue, numberAt } from '../helpers';
import type { AggregatedChartData, ChartFieldKinds, ChartKpi, ChartNote } from '../types';

/** A single-number chart shows at most this many numbers. */
export const MAX_KPIS = 4;

/**
 * The numbers of a single-number chart. A sum and a count of no numbers are 0, and the other
 * aggregations of no numbers are `null`. A count counts every row. With no aggregation (`none`)
 * a number is the value of the first row, as for a result of one row; with more rows a
 * `first-row` note says so.
 *
 * With a date X and an interval that groups it, each number also gets the value per date bucket,
 * and the chart data's labels are the buckets.
 */
export function kpiChartData(
  rows: unknown[],
  config: Pick<ChartConfig, 'xAxisField' | 'aggregation' | 'dateAggregation'>,
  yFields: string[],
  fieldKinds?: ChartFieldKinds
): AggregatedChartData {
  const fields = yFields.slice(0, MAX_KPIS);
  const { aggregation } = config;
  const kpis: ChartKpi[] = fields.map((field) => {
    if (aggregation === 'none') {
      const first = rows.length > 0 ? numberAt(rows[0], field, fieldKinds) : undefined;
      return { field, aggregation, value: first ?? null };
    }
    if (aggregation === 'count') return { field, aggregation, value: rows.length };
    const values: number[] = [];
    for (const row of rows) {
      const value = numberAt(row, field, fieldKinds);
      if (value !== undefined) values.push(value);
    }
    return { field, aggregation, value: bucketValue(values, aggregation) };
  });

  const notes: ChartNote[] =
    aggregation === 'none' && rows.length > 1
      ? [{ code: 'first-row', facts: { rows: rows.length } }]
      : [];

  let labels: string[] = [];
  const dates = config.dateAggregation;
  if (config.xAxisField && dates?.field === config.xAxisField) {
    const buckets = aggregateChartData(
      rows,
      config.xAxisField,
      fields,
      aggregation,
      dates,
      undefined,
      undefined,
      undefined,
      fieldKinds
    );
    labels = buckets.labels;
    for (const [i, kpi] of kpis.entries()) kpi.sparkline = buckets.series[i]?.values ?? [];
  }

  return { labels, series: [], kpis, ...(notes.length > 0 && { notes }) };
}
