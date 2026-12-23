/**
 * What each chart type takes: its slots and the options that apply to it. Pure data, one entry per type of `CHART_TYPE_IDS`.
 *
 * The chart editor reads it for every per-type rule: the type picker and its groups, the slots of
 * the strip, the options of More options, what a change of type keeps, and what a saved config
 * keeps. A new type needs an entry here and no edit in the editor.
 *
 * `CHART_KINDS` is typed over every `ChartType`, so a type with no entry here fails the
 * typecheck.
 */
import { CHART_TYPE_IDS, type ChartType } from './chartConfig';

/** Whether a chart takes a slot: never, when the user picks one, or always. */
type ChartSlotNeed = 'none' | 'optional' | 'required';

/** The field roles of `chartProfile.ts` that fit the X slot of a chart. */
export type ChartXRole = 'time' | 'dimension' | 'measure';

/**
 * Where the type picker lists a type: the six common types, the newer kinds after them, or
 * nowhere unless a saved chart has the type (the two stacked types an older version saved, which
 * are a bar or an area with Stacked on now).
 */
type ChartKindGroup = 'common' | 'more' | 'legacy';

/** The options a chart editor can offer, each a key or a pair of keys of `ChartConfig`. */
export type ChartOptionKey =
  /** `sortBy`. */
  | 'sort'
  /** `dataLimit`. */
  | 'limit'
  /** `stacked`. */
  | 'stacked'
  /** `stackMode: 'percent'`, with `stacked`. */
  | 'percent'
  /** `dualAxis`. */
  | 'dualAxis'
  /** `seriesTypes`. */
  | 'seriesTypes'
  /** `showLegend`. */
  | 'legend'
  /** `showLabels`. */
  | 'labels'
  /** `showTrendLine`. */
  | 'trendLine'
  /** `bins`. */
  | 'bins'
  /** `heatmapMode`. */
  | 'heatmapMode'
  /** `dateAggregation` of the X field. */
  | 'dateInterval';

export interface ChartKind<T extends ChartType = ChartType> {
  id: T;
  /** The name a person reads, such as "Line" or "Single number". */
  label: string;
  /** One line on what the chart shows, for the type picker. */
  description: string;
  group: ChartKindGroup;
  /**
   * The X field: whether the chart takes one, and the roles that fit it, best first. A chart
   * with no value field (`values.max` 0) draws the values of its X field.
   */
  x: { need: ChartSlotNeed; roles: readonly ChartXRole[] };
  /** How many value fields (`yAxisFields`) the chart draws. */
  values: { min: number; max: number };
  /** The value may be the row count: a count of the X field (`isRowCount`). */
  rowCount: boolean;
  /**
   * The chart combines the values of a bucket by `aggregation`. A scatter, a histogram and a box
   * plot draw every value of a row, so they offer no aggregation.
   */
  aggregation: boolean;
  /** The chart splits its series by `groupByFields`. */
  split: boolean;
  /** The chart takes `yCategoryField`. */
  yCategory: boolean;
  options: readonly ChartOptionKey[];
}

const CATEGORY_X: ChartKind['x'] = { need: 'required', roles: ['time', 'dimension'] };

/** Every chart type and what it takes. */
export const CHART_KINDS: { readonly [T in ChartType]: ChartKind<T> } = {
  bar: {
    id: 'bar',
    label: 'Bar',
    description: 'Compare values across categories',
    group: 'common',
    x: CATEGORY_X,
    values: { min: 1, max: 8 },
    rowCount: true,
    aggregation: true,
    split: true,
    yCategory: false,
    options: [
      'sort',
      'limit',
      'stacked',
      'percent',
      'dualAxis',
      'seriesTypes',
      'legend',
      'labels',
      'dateInterval'
    ]
  },
  hbar: {
    id: 'hbar',
    label: 'Horizontal bar',
    description: 'Bars across, for long category names',
    group: 'common',
    x: { need: 'required', roles: ['dimension'] },
    values: { min: 1, max: 8 },
    rowCount: true,
    aggregation: true,
    split: true,
    yCategory: false,
    options: ['sort', 'limit', 'stacked', 'percent', 'legend', 'labels', 'dateInterval']
  },
  line: {
    id: 'line',
    label: 'Line',
    description: 'Show a trend over time',
    group: 'common',
    x: CATEGORY_X,
    values: { min: 1, max: 8 },
    rowCount: true,
    aggregation: true,
    split: true,
    yCategory: false,
    // `stacked` is kept for a stacked line an older version or `chart_set` wrote. The editor
    // shows its box on a line only while it is on.
    options: ['sort', 'limit', 'stacked', 'dualAxis', 'legend', 'labels', 'dateInterval']
  },
  area: {
    id: 'area',
    label: 'Area',
    description: 'Show a total over time',
    group: 'common',
    x: CATEGORY_X,
    values: { min: 1, max: 8 },
    rowCount: true,
    aggregation: true,
    split: true,
    yCategory: false,
    options: ['sort', 'limit', 'stacked', 'percent', 'dualAxis', 'legend', 'labels', 'dateInterval']
  },
  pie: {
    id: 'pie',
    label: 'Pie',
    description: 'Show the parts of a whole',
    group: 'common',
    x: { need: 'required', roles: ['dimension'] },
    values: { min: 1, max: 1 },
    rowCount: true,
    aggregation: true,
    split: false,
    yCategory: false,
    options: ['sort', 'limit', 'legend', 'labels', 'dateInterval']
  },
  scatter: {
    id: 'scatter',
    label: 'Scatter',
    description: 'Plot one number against another',
    group: 'common',
    x: { need: 'required', roles: ['measure', 'dimension', 'time'] },
    values: { min: 1, max: 4 },
    rowCount: false,
    aggregation: false,
    split: true,
    yCategory: false,
    options: ['legend', 'trendLine']
  },
  stackedBar: {
    id: 'stackedBar',
    label: 'Stacked bar',
    description: 'A bar chart with Stacked on, as an older version saved it',
    group: 'legacy',
    x: CATEGORY_X,
    values: { min: 1, max: 8 },
    rowCount: true,
    aggregation: true,
    split: true,
    yCategory: false,
    options: ['sort', 'limit', 'percent', 'dualAxis', 'legend', 'labels', 'dateInterval']
  },
  stackedArea: {
    id: 'stackedArea',
    label: 'Stacked area',
    description: 'An area chart with Stacked on, as an older version saved it',
    group: 'legacy',
    x: CATEGORY_X,
    values: { min: 1, max: 8 },
    rowCount: true,
    aggregation: true,
    split: true,
    yCategory: false,
    options: ['sort', 'limit', 'percent', 'dualAxis', 'legend', 'labels', 'dateInterval']
  },
  kpi: {
    id: 'kpi',
    label: 'Single number',
    description: 'One to four big numbers, with a trend line under each for a date X',
    group: 'more',
    x: { need: 'optional', roles: ['time'] },
    values: { min: 1, max: 4 },
    rowCount: true,
    aggregation: true,
    split: false,
    yCategory: false,
    options: ['dateInterval']
  },
  histogram: {
    id: 'histogram',
    label: 'Histogram',
    description: 'How the values of one number spread over ranges',
    group: 'more',
    x: { need: 'required', roles: ['measure'] },
    values: { min: 0, max: 0 },
    rowCount: false,
    aggregation: false,
    split: false,
    yCategory: false,
    options: ['bins', 'labels']
  },
  heatmap: {
    id: 'heatmap',
    label: 'Heatmap',
    description: 'A value in each cell of two categories',
    group: 'more',
    x: CATEGORY_X,
    values: { min: 1, max: 1 },
    rowCount: true,
    aggregation: true,
    split: false,
    yCategory: true,
    options: ['heatmapMode', 'labels', 'dateInterval']
  },
  boxplot: {
    id: 'boxplot',
    label: 'Box plot',
    description: 'The spread of a number, per category',
    group: 'more',
    x: { need: 'optional', roles: ['dimension'] },
    values: { min: 1, max: 1 },
    rowCount: false,
    aggregation: false,
    split: false,
    yCategory: false,
    options: ['dateInterval']
  }
};

/** Every chart kind, in the order of `CHART_TYPE_IDS`. */
export const CHART_KIND_LIST: readonly ChartKind[] = CHART_TYPE_IDS.map((id) => CHART_KINDS[id]);

/** The kind of a chart type. A type this build does not know gets the bar's rules. */
export const chartKindOf = (type: string): ChartKind =>
  (CHART_KINDS as Record<string, ChartKind>)[type] ?? CHART_KINDS.bar;

/** Whether an option applies to a chart type. */
export const optionApplies = (type: string, option: ChartOptionKey): boolean =>
  chartKindOf(type).options.includes(option);
