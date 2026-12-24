import type { ChartAggregation, ChartConfig } from '@shared/types';

export interface ChartViewProps {
  data: unknown;
  chartConfig?: ChartConfig;
  onConfigSave?: (config: ChartConfig) => void;
  isSmall?: boolean;
}

/** How the chart reads the values of one field, past what each value says by itself. */
export interface ChartFieldKind {
  /** The field holds numbers that are dates: seconds or milliseconds since 1970. */
  epochUnit?: 'seconds' | 'milliseconds';
  /** The field holds numbers as text, and the chart reads them as numbers. */
  numericText?: true;
}

/**
 * The fields the chart reads in a special way, by path (`chartFieldKinds`). The chart reads a
 * field that is not in the map as its values say.
 */
export type ChartFieldKinds = ReadonlyMap<string, ChartFieldKind>;

export interface FieldMetadata {
  path: string;
  type: 'numeric' | 'categorical' | 'date' | 'boolean' | 'unknown';
  /** How the chart reads the field, when its values alone do not say it. */
  kind?: ChartFieldKind;
  stats?: {
    nullCount: number;
    uniqueCount: number;
    min?: number;
    max?: number;
    dateRange?: [Date, Date];
  };
}

export interface AggregatedSeries {
  name: string;
  /**
   * One value per label. `null` is a gap: no row gave the label a number for this series. A sum
   * and a count have no gap, because a label with no rows sums and counts to 0.
   */
  values: (number | null)[];
  /**
   * A scatter chart's points, one `[x, y]` per row, in place of `values`. Absent on every other
   * chart, and on a scatter whose X field holds no numbers.
   */
  points?: [number, number][];
  /**
   * The index of the series' measure in the Y fields, which `dualAxis.rightAxisIndices` names.
   * With group-by there are several series per measure. Absent means the series' own index.
   */
  measureIndex?: number;
  color?: string;
  /**
   * A 100% stacked chart's values before they became shares, one per label, so the tooltip can
   * name the real value beside the percent. Absent on every other chart.
   */
  rawValues?: (number | null)[];
}

/**
 * Why a chart draws less than, or other than, what its configuration asks. Each note is a code
 * with facts. The view words it, so the chart data holds no text for a person.
 *
 * - `percent-negative`: a series holds a negative value, so a 100% stacked chart draws plain
 *   stacked values. `series` names the first such series.
 * - `categories-cut`: an axis had `total` categories and the chart keeps `shown` of them.
 * - `outliers-cut`: the box plot draws `shown` of its `total` outliers, the most extreme ones.
 * - `few-values`: these categories hold fewer than `min` values, so the box plot draws their
 *   values as points and no box.
 * - `first-row`: a single number with no aggregation shows the value of the first of `rows`.
 * - `values-skipped`: `skipped` rows hold a value at `field` that is not a number.
 * - `no-dates`: a weekday and hour heatmap found no date at `field`.
 * - `range-unsupported`: the values at `field` span more than a double holds, so a histogram
 *   draws no bins.
 * - `values-merged`: with the aggregation `none`, `buckets` buckets of a series held more than
 *   one value, at most `rows`, and each shows its first. `dates` says the X holds date buckets.
 */
export type ChartNote =
  | { code: 'percent-negative'; facts: { series: string } }
  | { code: 'categories-cut'; facts: { axis: 'x' | 'y'; shown: number; total: number } }
  | { code: 'outliers-cut'; facts: { shown: number; total: number } }
  | { code: 'few-values'; facts: { categories: string[]; min: number } }
  | { code: 'first-row'; facts: { rows: number } }
  | { code: 'values-skipped'; facts: { field: string; skipped: number } }
  | { code: 'no-dates'; facts: { field: string } }
  | { code: 'range-unsupported'; facts: { field: string } }
  | { code: 'values-merged'; facts: { buckets: number; rows: number; dates: boolean } };

/** One number of a single-number chart. */
export interface ChartKpi {
  field: string;
  aggregation: ChartAggregation;
  /** The aggregation over every row, or `null` when no row holds a number. */
  value: number | null;
  /** With a date X and an interval: the value per date bucket, one per label. */
  sparkline?: (number | null)[];
}

/** One bin of a histogram: the rows whose value is in `[lo, hi)`, or `[lo, hi]` for the last. */
export interface ChartHistogramBin {
  lo: number;
  hi: number;
  count: number;
}

/** The cells of a heatmap. The X categories are the chart data's `labels`. */
export interface ChartHeatmap {
  /** The Y categories, top to bottom. */
  yLabels: string[];
  /** `[x index, y index, value]`. An empty cell has no entry. */
  cells: [number, number, number][];
  /** The name of what a cell holds: the value field, or `Rows` for a row count. */
  valueName: string;
  mode?: 'weekday-hour';
}

/** The five numbers of one box, by linear interpolation between order statistics. */
export interface ChartBoxStats {
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  /** The lowest value at or above Q1 − 1.5 × IQR: the end of the lower whisker. */
  lowWhisker: number;
  /** The highest value at or below Q3 + 1.5 × IQR: the end of the upper whisker. */
  highWhisker: number;
}

/** One box of a box plot. The box names are the chart data's `labels`, in the same order. */
export interface ChartBox {
  name: string;
  /** The values the box reads. */
  count: number;
  /** Absent when the category holds fewer than 5 values: the chart then draws `values`. */
  stats?: ChartBoxStats;
  /** The values past the whiskers, the most extreme 200 at most. */
  outliers: number[];
  /** The values of a category too small for a box. */
  values?: number[];
}

export interface AggregatedChartData {
  labels: string[];
  series: AggregatedSeries[];
  /** What the chart could not draw as asked. Absent when there is nothing to say. */
  notes?: ChartNote[];
  /** The series values are each label's shares in percent, and `rawValues` hold the values. */
  percent?: true;
  /** A single-number chart's numbers, in Y field order. */
  kpis?: ChartKpi[];
  /** A histogram's bins, low to high. `labels` holds one label per bin. */
  bins?: ChartHistogramBin[];
  heatmap?: ChartHeatmap;
  boxes?: ChartBox[];
}

/** Normalize yAxisField / yAxisFields into a single array */
export const getYFields = (config: Pick<ChartConfig, 'yAxisField' | 'yAxisFields'>): string[] => {
  if (config.yAxisFields?.length) return config.yAxisFields;
  if (config.yAxisField) return [config.yAxisField];
  return [];
};

/** The types of the chart controller's `profile`, `recommendations` and `warnings`. */
export type { FieldProfile, ResultProfile } from '@shared/chart/chartProfile';
export type { ProfileWarning, Recommendation } from '@shared/chart/chartRecommend';
export type { ChartConfig };
