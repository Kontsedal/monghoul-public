/**
 * A chart's configuration: the chart a query tab or a PostgreSQL draft saves with its result
 * view. `types.ts` re-exports these names.
 */

/**
 * Every chart type, in one list. The zod schemas of a stored chart, of `chart_set` and of
 * `favorite_save` read this list, so a new type is added here once.
 *
 * An app older than 2.3.0 refuses a stored chart of a type it does not know. It ignores a new
 * optional key on a type it knows.
 */
export const CHART_TYPE_IDS = [
  'bar',
  'hbar',
  'line',
  'pie',
  'scatter',
  'area',
  'stackedBar',
  'stackedArea',
  'kpi',
  'histogram',
  'heatmap',
  'boxplot'
] as const;

export type ChartType = (typeof CHART_TYPE_IDS)[number];

/** How a stacked chart scales its parts. `percent` scales the parts of a label to add to 100. */
type ChartStackMode = 'percent';

/** How a bar chart draws the series of one measure. */
export type ChartSeriesType = 'bar' | 'line';

/** A heatmap of a date X can show the weekday against the hour of the day, in local time. */
type ChartHeatmapMode = 'weekday-hour';

export type ChartAggregation = 'sum' | 'count' | 'avg' | 'min' | 'max' | 'none';

export type DateInterval = 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year';

/**
 * Configuration for date aggregation.
 *
 * There is deliberately no `timezone` here: grouping is done with the local-time getters
 * (`chartDateKeys.ts` `formatDateByInterval`, `chartView/chartData/chartDates.ts` `aggregateDateByInterval`), so a bucket
 * always means a day in the machine's own zone. Adding one back means changing the grouping
 * first.
 */
export interface DateAggregationConfig {
  field: string;
  interval: DateInterval;
}

export interface ChartConfig {
  chartType: ChartType;
  /** Field path for X axis / category labels */
  xAxisField: string;
  /** Field path for Y axis / values (backward compatible - use yAxisFields for multiple) */
  yAxisField?: string;
  yAxisFields?: string[];
  /** Aggregation method when multiple values exist per category */
  aggregation: ChartAggregation;
  title?: string;
  showLegend?: boolean;
  showLabels?: boolean;
  groupByFields?: string[];
  dateAggregation?: DateAggregationConfig;
  seriesColors?: string[];
  stacked?: boolean;
  /** Dual Y-axis: assigns specific series to left or right Y axis */
  dualAxis?: {
    /** Series indices rendered on the right Y axis (0-based into yAxisFields) */
    rightAxisIndices: number[];
  };
  /** Limit number of data points for performance */
  dataLimit?: number;
  /**
   * Sort configuration. `field` is what ranks the categories: `'value'` (the first series'
   * aggregate, the default), `'label'` (the category as text) or a y-field name. An unknown value
   * falls back to `'value'`, as configs stored before the key expect. A `string`, not a union,
   * because `chartConfigSchema` reads it as `z.string()` and a narrower type would refuse older
   * saved charts instead of degrading.
   */
  sortBy?: {
    field: string;
    direction: 'asc' | 'desc';
  };
  /** Show a linear trend line on scatter charts */
  showTrendLine?: boolean;
  /** With `stacked` on a bar, hbar or area chart: `percent` draws each label's parts as shares. */
  stackMode?: ChartStackMode;
  /**
   * A bar chart only: how each measure draws, by its index in the Y fields. `line` draws that
   * measure's series as lines over the bars. A missing entry is `bar`.
   */
  seriesTypes?: ChartSeriesType[];
  /** A histogram only: the number of bins, 2 to 200. Without it the chart picks the count. */
  bins?: number;
  /** A heatmap only: the field whose categories make the Y axis. */
  yCategoryField?: string;
  /** A heatmap only: `weekday-hour` draws the weekday against the hour of the date X. */
  heatmapMode?: ChartHeatmapMode;
  /**
   * The preset of the chart wizard of versions before 2.3.0. The editor reads a config that has
   * one and saves the config without it (`savedConfigOf`).
   */
  presetId?: string;
}
