/**
 * The seam where a chart configuration and the rows become what the chart draws. The saved
 * chart (`ChartDisplay`) and the chart editor's preview call it, so a new chart type or a new
 * configuration key changes this file and not the two callers.
 *
 * `buildChartData` turns the rows into labels and series. `chartOptionInputOf` turns the
 * configuration and that data into the input of `buildChartOption`.
 */
import type { ChartExactnessConfig } from '@shared/chart/chartExactness';
import type { ChartConfig } from '@shared/types';
import type { ChartOptionInput } from '../chartOption/buildChartOption';
import { aggregateChartData, scatterChartData } from '../helpers';
import { type AggregatedChartData, type ChartFieldKinds, getYFields } from '../types';
import { boxplotChartData } from './chartBoxplot';
import { heatmapChartData } from './chartHeatmap';
import { histogramChartData } from './chartHistogram';
import { kpiChartData } from './chartKpi';
import { asksPercent, percentStack } from './chartPercent';

/** The part of a chart configuration that decides the data. A full `ChartConfig` is one. */
export type ChartDataInput = Pick<
  ChartConfig,
  | 'chartType'
  | 'xAxisField'
  | 'yAxisField'
  | 'yAxisFields'
  | 'aggregation'
  | 'dateAggregation'
  | 'groupByFields'
  | 'sortBy'
  | 'dataLimit'
  | 'stacked'
  | 'stackMode'
  | 'seriesTypes'
  | 'bins'
  | 'yCategoryField'
  | 'heatmapMode'
>;

/** The part of a chart configuration that decides how the data is drawn. */
export type ChartLookInput = Pick<
  ChartConfig,
  | 'chartType'
  | 'xAxisField'
  | 'dateAggregation'
  | 'title'
  | 'stacked'
  | 'seriesColors'
  | 'showLegend'
  | 'showLabels'
  | 'dualAxis'
  | 'showTrendLine'
  | 'seriesTypes'
>;

/** The keys of `ChartDataInput`: what `buildChartData` reads. */
const DATA_KEYS = [
  'chartType',
  'xAxisField',
  'yAxisField',
  'yAxisFields',
  'aggregation',
  'dateAggregation',
  'groupByFields',
  'sortBy',
  'dataLimit',
  'stacked',
  'stackMode',
  'seriesTypes',
  'bins',
  'yCategoryField',
  'heatmapMode'
] as const satisfies readonly (keyof ChartDataInput)[];

/** The keys of `ChartLookInput`: what the option reads past the data. */
const LOOK_KEYS = [
  'chartType',
  'xAxisField',
  'dateAggregation',
  'title',
  'stacked',
  'seriesColors',
  'showLegend',
  'showLabels',
  'dualAxis',
  'showTrendLine',
  'seriesTypes'
] as const satisfies readonly (keyof ChartLookInput)[];

/** The keys the rounding rule reads (`ChartExactnessConfig`). */
const EXACTNESS_KEYS = [
  'chartType',
  'xAxisField',
  'yAxisField',
  'yAxisFields',
  'aggregation',
  'groupByFields'
] as const satisfies readonly (keyof ChartExactnessConfig)[];

function pick<K extends keyof ChartConfig>(
  config: ChartConfig,
  keys: readonly K[]
): Pick<ChartConfig, K> {
  const part: Partial<ChartConfig> = {};
  for (const key of keys) if (config[key] !== undefined) part[key] = config[key];
  return part as Pick<ChartConfig, K>;
}

/**
 * The parts of a config that each step reads: the data, the look of the option, and the fields
 * of the rounding rule. A caller keeps each part while its JSON value stays the same
 * (`keepEqualValue`), so a title edit does not aggregate the rows again.
 */
export const dataInputOf = (config: ChartConfig): ChartDataInput => pick(config, DATA_KEYS);
export const lookInputOf = (config: ChartConfig): ChartLookInput => pick(config, LOOK_KEYS);
export const exactnessInputOf = (config: ChartConfig): ChartExactnessConfig =>
  pick(config, EXACTNESS_KEYS);

/** The measures a bar chart draws as lines, by their index in the Y fields. */
const lineMeasuresOf = (config: Pick<ChartConfig, 'chartType' | 'seriesTypes'>): Set<number> =>
  new Set(
    config.chartType === 'bar'
      ? (config.seriesTypes ?? []).flatMap((type, i) => (type === 'line' ? [i] : []))
      : []
  );

/**
 * The labels and series a configuration draws from the rows. With no Y field there is nothing to
 * draw. A scatter of a numeric X draws one point per row; a scatter whose X holds no number, and
 * every other chart, aggregates the rows. `fieldKinds` reads epoch dates and numeric text. A 100%
 * stacked chart scales each label's parts to add to 100 (`percentStack`).
 */
export function buildChartData(
  rows: unknown[],
  config: ChartDataInput,
  fieldKinds?: ChartFieldKinds
): AggregatedChartData {
  // A histogram's measure is its X field, and it has no Y field.
  if (config.chartType === 'histogram') {
    return histogramChartData(rows, config.xAxisField, config.bins, fieldKinds);
  }
  const yFields = getYFields(config);
  if (yFields.length === 0) return { labels: [], series: [] };
  if (config.chartType === 'kpi') return kpiChartData(rows, config, yFields, fieldKinds);
  if (config.chartType === 'heatmap') return heatmapChartData(rows, config, yFields, fieldKinds);
  if (config.chartType === 'boxplot') return boxplotChartData(rows, config, yFields, fieldKinds);
  const points =
    config.chartType === 'scatter'
      ? scatterChartData(rows, config.xAxisField, yFields, config.groupByFields, fieldKinds)
      : null;
  if (points) return points;
  const data = aggregateChartData(
    rows,
    config.xAxisField,
    yFields,
    config.aggregation,
    config.dateAggregation,
    config.groupByFields,
    config.sortBy,
    config.dataLimit,
    fieldKinds
  );
  return asksPercent(config) ? percentStack(data, lineMeasuresOf(config)) : data;
}

/**
 * The input of `buildChartOption` for a configuration and the data `buildChartData` gave. The X
 * axis holds date buckets, and gets their interval, only when the date aggregation groups the X
 * field.
 */
export function chartOptionInputOf(
  config: ChartLookInput,
  chartData: AggregatedChartData,
  theme: ChartOptionInput['theme'],
  extras: { isSmall?: boolean; width?: number } = {}
): ChartOptionInput {
  return {
    theme,
    chartType: config.chartType,
    chartData,
    title: config.title,
    stacked: config.stacked,
    seriesColors: config.seriesColors,
    isSmall: extras.isSmall,
    ...(extras.width !== undefined && { width: extras.width }),
    showLegend: config.showLegend,
    showLabels: config.showLabels,
    dualAxis: config.dualAxis,
    showTrendLine: config.showTrendLine,
    seriesTypes: config.seriesTypes,
    dateInterval:
      config.dateAggregation?.field === config.xAxisField
        ? config.dateAggregation.interval
        : undefined
  };
}
