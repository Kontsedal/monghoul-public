/**
 * The words of the chart editor and the saved chart's header. Pure. `chartRecommend.ts` and
 * `chartFieldRank.ts` give reasons as codes with facts, so wording changes need no rule change;
 * this words a suggestion's reason, a field's picker fact, a warning and its remedy, a note on the
 * drawn chart, each kind's strip words, and a saved chart's title and summary. An unknown code gets
 * no words rather than wrong ones.
 */
import type { FieldReason } from '@shared/chart/chartFieldRank';
import { chartKindOf } from '@shared/chart/chartKinds';
import type { FieldProfile, ValueKind } from '@shared/chart/chartProfile';
import type { ProfileWarning, Recommendation } from '@shared/chart/chartRecommend';
import type { ChartAggregation, ChartConfig, ChartType, DateInterval } from '@shared/types';
import { type AggregatedChartData, type ChartNote, getYFields } from './types';

/** A count with thousands separators: `42,000`. */
export const countWords = (n: number): string => n.toLocaleString('en-US');

/** One end of a range: `0.5`, `1,240`, `1.2M`. */
export function numberWords(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${Number((n / 1e9).toFixed(1))}B`;
  if (abs >= 1e6) return `${Number((n / 1e6).toFixed(1))}M`;
  if (abs >= 1e5) return `${Number((n / 1e3).toFixed(1))}K`;
  return n.toLocaleString('en-US', { maximumFractionDigits: abs < 1 ? 3 : 2 });
}

/** `n thing` or `n things`. */
const plural = (n: number, one: string, many = `${one}s`): string =>
  `${countWords(n)} ${n === 1 ? one : many}`;

/** The span of a date field: `18 hours`, `41 days`, `5 months`, `3 years`. */
export function spanWords(days: number): string {
  if (days < 2) return plural(Math.max(1, Math.round(days * 24)), 'hour');
  if (days < 90) return plural(Math.round(days), 'day');
  if (days < 730) return plural(Math.round(days / 30.4375), 'month');
  return plural(Math.round(days / 365.25), 'year');
}

/** "a", "a and b", "a, b and c". */
export function listWords(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

const fact = (facts: Recommendation['reason']['facts'], key: string): string =>
  String(facts[key] ?? '');
const factNumber = (facts: Recommendation['reason']['facts'], key: string): number =>
  Number(facts[key] ?? 0);

/**
 * One line that says why a suggestion fits the result: "day is a date over 30 days", "channel has
 * 3 values", "two measures on different scales". Empty for a code this module does not know.
 */
export function reasonWords(recommendation: Recommendation): string {
  const { code, facts } = recommendation.reason;
  switch (code) {
    case 'time-trend':
      return `${fact(facts, 'time')} is a date over ${spanWords(factNumber(facts, 'days'))}`;
    case 'time-by-group':
      return `${fact(facts, 'series')} has ${plural(factNumber(facts, 'seriesValues'), 'value')} over ${spanWords(factNumber(facts, 'days'))}`;
    case 'two-key-group':
      return `one row per ${fact(facts, 'x')} and ${fact(facts, 'split')}`;
    case 'category-rank':
      return facts['preAggregated'] === true
        ? `one row per ${fact(facts, 'x')}`
        : `${fact(facts, 'x')} has ${plural(factNumber(facts, 'categories'), 'value')}`;
    case 'several-measures':
      return recommendation.config.dualAxis
        ? `${numberName(factNumber(facts, 'measures'))} measures on different scales`
        : `${numberName(factNumber(facts, 'measures'))} measures by ${fact(facts, 'x')}`;
    case 'share':
      return `${fact(facts, 'x')} has ${plural(factNumber(facts, 'categories'), 'value')}, parts of a whole`;
    case 'correlation':
      return factNumber(facts, 'r') < 0
        ? `${fact(facts, 'y')} and ${fact(facts, 'x')} move in opposite directions`
        : `${fact(facts, 'y')} and ${fact(facts, 'x')} move together`;
    case 'single-number':
      return factNumber(facts, 'measures') === 1
        ? 'one row with one number'
        : `one row with ${numberName(factNumber(facts, 'measures'))} numbers`;
    case 'histogram':
      return `how ${plural(factNumber(facts, 'rows'), 'value')} of ${fact(facts, 'field')} spread`;
    case 'bars-with-line':
      return `${fact(facts, 'amount')} as bars, the rate ${fact(facts, 'rate')} as a line`;
    case 'heatmap':
      return `${fact(facts, 'x')} has ${plural(factNumber(facts, 'xValues'), 'value')}, ${fact(facts, 'y')} has ${countWords(factNumber(facts, 'yValues'))}`;
    case 'weekday-hour':
      return `${fact(facts, 'time')} over ${spanWords(factNumber(facts, 'days'))}, by weekday and hour`;
    case 'spread':
      return `the spread of ${fact(facts, 'rate')} over ${plural(factNumber(facts, 'categories'), 'value')} of ${fact(facts, 'x')}`;
    default:
      return '';
  }
}

const NUMBER_NAMES = ['zero', 'one', 'two', 'three', 'four', 'five'];
const numberName = (n: number): string => NUMBER_NAMES[n] ?? countWords(n);

/** The words for a type the rules give no role. */
const TYPE_WORDS: Record<FieldProfile['type'], string> = {
  number: 'number',
  date: 'date',
  boolean: 'true or false',
  string: 'text',
  array: 'array',
  object: 'object',
  mixed: 'mixed types',
  empty: 'no values'
};

const epochWords = (unit: 'seconds' | 'milliseconds'): string =>
  `epoch ${unit === 'seconds' ? 's' : 'ms'}, read as a date`;

const rangeWords = (field: FieldProfile): string | null =>
  field.numbers ? `${numberWords(field.numbers.min)} – ${numberWords(field.numbers.max)}` : null;

/**
 * The short fact a field picker shows at the right of a field: "date · 41 days", "4 values",
 * "0.5 – 1,240", "id · every value differs", "array · unwind in the query". `reason` is the
 * field's rank reason for the slot, and `undefined` for a field the ranks leave out (an array).
 */
export function fieldFactWords(field: FieldProfile, reason: FieldReason | undefined): string {
  if (field.role === 'array' || !reason) return 'array · unwind in the query';
  if (field.epochUnit) return epochWords(field.epochUnit);
  switch (reason.code) {
    case 'date-span':
      return `date · ${spanWords(reason.days)}`;
    case 'categories':
    case 'group-key':
    case 'too-many-categories':
      return plural(reason.count, 'value');
    case 'numeric':
      return `${numberWords(reason.min)} – ${numberWords(reason.max)}`;
    case 'measure':
      return rangeWords(field) ?? 'number';
    case 'sequence':
      return 'row number';
    case 'constant':
      return 'one value';
    case 'identifier':
      return 'id · every value differs';
    case 'free-text':
      return 'long text';
    case 'not-a-measure':
      if (field.role === 'time') return 'date';
      if (field.role === 'dimension') return plural(field.distinctCount, 'value');
      if (field.role === 'freeText') return 'long text';
      return TYPE_WORDS[field.type];
    case 'other':
      return TYPE_WORDS[reason.type];
    default:
      return TYPE_WORDS[field.type];
  }
}

const KIND_WORDS: Record<ValueKind, string> = {
  number: 'numbers',
  numericText: 'numbers as text',
  boolean: 'true or false',
  date: 'dates',
  string: 'text',
  object: 'objects',
  array: 'arrays',
  null: 'empty values'
};

const percent = (share: number): string => `${Math.round(share * 100)}%`;

/**
 * A warning in words, with what to do about it: "customerId has 42,000 values. Pick a top N or
 * another X." `null` for a warning the chart line does not show: the rounding note says the one
 * about inexact values, and a code this module does not know gets no words.
 */
export function warningWords(warning: ProfileWarning): string | null {
  switch (warning.code) {
    case 'sampled':
      return `The field facts come from ${countWords(warning.facts.sampleSize)} of ${countWords(warning.facts.rowCount)} rows. The chart draws every row.`;
    case 'epoch-date':
      return `${warning.facts.field} holds epoch ${warning.facts.unit}. The chart reads them as dates.`;
    case 'array-field':
      return `${warning.facts.field} holds arrays. Unwind it in the query to chart its values.`;
    case 'high-cardinality':
      return `${warning.facts.field} has ${countWords(warning.facts.distinct)} values. Pick a top N or another X.`;
    case 'mixed-types': {
      const parts = (Object.entries(warning.facts.shares) as [ValueKind, number][])
        .sort((a, b) => b[1] - a[1])
        .map(([kind, share]) => `${KIND_WORDS[kind]} (${percent(share)})`);
      return `${warning.facts.field} mixes ${listWords(parts)}. Convert it in the query to chart one type.`;
    }
    case 'many-nulls':
      return `${warning.facts.field} is empty in ${percent(warning.facts.share)} of rows. The chart leaves those rows out.`;
    case 'numeric-text':
      return `${warning.facts.field} holds numbers as text. The chart reads them as numbers.`;
    default:
      return null;
  }
}

/** "a, b and c", or "a, b, c and 4 more" past three names. */
const someWords = (names: readonly string[]): string =>
  names.length <= 3
    ? listWords(names)
    : `${names.slice(0, 3).join(', ')} and ${countWords(names.length - 3)} more`;

/**
 * A note of the drawn chart in words: why it draws less than, or other than, what its config
 * asks (`ChartNote`). `null` for a code this module does not know.
 */
export function noteWords(note: ChartNote): string | null {
  switch (note.code) {
    case 'percent-negative':
      return `${note.facts.series} has a negative value, so the chart draws values, not shares of 100%.`;
    case 'categories-cut':
      return `The chart shows ${countWords(note.facts.shown)} of ${countWords(note.facts.total)} ${note.facts.axis === 'y' ? 'rows' : 'categories'}.`;
    case 'outliers-cut':
      return `The chart draws the ${countWords(note.facts.shown)} most extreme of ${countWords(note.facts.total)} outliers.`;
    case 'few-values':
      return `${someWords(note.facts.categories)} ${note.facts.categories.length === 1 ? 'holds' : 'hold'} fewer than ${countWords(note.facts.min)} values, so the chart draws the values and no box.`;
    case 'first-row':
      return `With no aggregation, each number is the first of ${plural(note.facts.rows, 'row')}. Pick Sum or Average to use every row.`;
    case 'values-skipped':
      return `${plural(note.facts.skipped, 'row')} ${note.facts.skipped === 1 ? 'holds' : 'hold'} a value of ${note.facts.field} that is not a number. The chart leaves ${note.facts.skipped === 1 ? 'it' : 'them'} out.`;
    case 'no-dates':
      return `${note.facts.field} holds no dates, so there is no weekday or hour to draw. Pick a date for X.`;
    case 'range-unsupported':
      return `The values of ${note.facts.field} span more than the chart can divide into bins.`;
    case 'values-merged':
      return `Value shows the first of several rows in ${plural(note.facts.buckets, 'bucket')}, up to ${countWords(note.facts.rows)} rows in one. Pick Sum or Average${note.facts.dates ? ', or a finer interval' : ''}.`;
    default:
      return null;
  }
}

/** The words of the strip's slots for one chart kind. */
export interface StripWords {
  /** The word before the X picker. */
  x: string;
  /** The X picker with no field: what to pick, and what an optional X adds. */
  xPlaceholder: string;
  /** The word before the value: "Y". */
  y: string;
  /** The word before the rows of a heatmap. */
  rows: string;
}

const DEFAULT_STRIP: StripWords = { x: 'X', xPlaceholder: 'Pick a field', y: 'Y', rows: 'Rows' };

/**
 * The words of each kind whose strip reads other than "X [day] · Y [Sum] of [orders]". A kind
 * with no entry takes the default words, so a new kind reads as an X and a Y.
 */
const STRIP_WORDS: Partial<Record<ChartType, Partial<StripWords>>> = {
  kpi: { x: 'Over', xPlaceholder: 'A date, for a trend', y: 'Show' },
  histogram: { x: 'Values of', xPlaceholder: 'Pick a number field' },
  heatmap: { y: 'Cells' },
  boxplot: { x: 'By', xPlaceholder: 'All rows in one box', y: 'Spread of' }
};

export const stripWords = (type: ChartType): StripWords => ({
  ...DEFAULT_STRIP,
  ...STRIP_WORDS[type]
});

/**
 * The draft in one line, as the narrow editor shows it closed: "Line · day by Day · Sum of
 * revenue, orders and visitors". A slot with no field says so.
 */
export function chartSentenceWords(config: ChartConfig, kindLabel: string): string {
  const kind = chartKindOf(config.chartType);
  const words = stripWords(config.chartType);
  const parts: string[] = [kindLabel];
  const x = config.xAxisField;
  const interval =
    config.dateAggregation?.field === x && x ? config.dateAggregation.interval : null;
  const xText = x
    ? `${x}${config.heatmapMode === 'weekday-hour' ? ' by weekday and hour' : interval ? ` by ${capital(interval)}` : ''}`
    : kind.x.need === 'required'
      ? `no ${words.x === 'X' ? 'X' : 'field'} yet`
      : '';
  if (kind.values.max === 0) {
    parts.push(x ? `values of ${x}` : 'no field yet');
    if (config.bins) parts.push(`${countWords(config.bins)} bins`);
    return parts.join(' · ');
  }
  if (xText)
    parts.push(
      kind.yCategory && config.yCategoryField ? `${xText} × ${config.yCategoryField}` : xText
    );
  const ys = getYFields(config).filter(Boolean);
  parts.push(ys.length > 0 || isRowCount(config) ? valueWords(config) : 'no value yet');
  const groups = (config.groupByFields ?? []).filter(Boolean);
  if (groups.length > 0) parts.push(`split by ${listWords(groups)}`);
  return parts.join(' · ');
}

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** What the chart area says under a reason the draft cannot be saved (`invalidReason`). */
const INVALID_DETAILS: Record<string, string> = {
  'Pick a field for X': 'Then pick a value for Y: a field that holds numbers, or Row count.',
  'Pick a field for the values':
    'A field that holds numbers. The chart counts its values in ranges.',
  'Pick a field for the rows': 'A field of categories, for the rows of the heatmap.'
};

export const invalidDetailWords = (reason: string): string =>
  INVALID_DETAILS[reason] ?? 'A field that holds numbers, or Row count.';

/** The aggregation words. `none` is "Value": a grouped result's value, as it is. */
const AGGREGATION_WORDS: Record<ChartAggregation, string> = {
  sum: 'Sum',
  avg: 'Average',
  min: 'Min',
  max: 'Max',
  count: 'Count',
  none: 'Value'
};

/**
 * A row count is stored as a count of the X field (`yFieldsOf` in `chartRecommend.ts`): each row
 * with an X pushes one entry to its bucket. The editor shows it as "Row count".
 */
export function isRowCount(
  config: Pick<ChartConfig, 'aggregation' | 'xAxisField'> & {
    yAxisField?: string;
    yAxisFields?: string[];
  }
): boolean {
  const ys = getYFields(config);
  return config.aggregation === 'count' && ys.length === 1 && ys[0] === config.xAxisField;
}

/**
 * What the chart draws on its value axis: "Sum of orders", "Value of revenue", "Row count". A
 * kind that draws every value of a row (a scatter, a box plot) takes no aggregation word, and a
 * histogram draws the values of its X.
 */
export function valueWords(config: ChartConfig): string {
  const kind = chartKindOf(config.chartType);
  if (kind.values.max === 0) return `Values of ${config.xAxisField}`;
  if (isRowCount(config)) return 'Row count';
  const fields = listWords(getYFields(config));
  const word = kind.aggregation ? (AGGREGATION_WORDS[config.aggregation] ?? '') : '';
  return word ? `${word} of ${fields}` : fields;
}

/**
 * The title of a chart with no title of its own, built like a suggestion's: "Sum of orders per
 * day", "Distribution of durationMs", "Spread of durationMs by country".
 */
export function chartTitleWords(config: ChartConfig): string {
  const kind = chartKindOf(config.chartType);
  const x = config.xAxisField;
  if (kind.values.max === 0) return `Distribution of ${x}`;
  const value = valueWords(config);
  if (config.chartType === 'scatter') return `${value} against ${x}`;
  if (!kind.aggregation) return x ? `Spread of ${value} by ${x}` : `Spread of ${value}`;
  if (config.heatmapMode === 'weekday-hour') return `${value} by weekday and hour of ${x}`;
  const interval = config.dateAggregation?.field === x ? config.dateAggregation.interval : null;
  const xPart = !x ? '' : interval ? `per ${interval}` : `by ${x}`;
  const rows = kind.yCategory && config.yCategoryField ? ` and ${config.yCategoryField}` : '';
  const groups = (config.groupByFields ?? []).filter(Boolean);
  return [
    value,
    xPart ? `${xPart}${rows}` : '',
    ...(groups.length > 0 ? [`by ${listWords(groups)}`] : [])
  ]
    .filter(Boolean)
    .join(' ');
}

const INTERVAL_PLURAL: Record<DateInterval, [string, string]> = {
  hour: ['hour', 'hours'],
  day: ['day', 'days'],
  week: ['week', 'weeks'],
  month: ['month', 'months'],
  quarter: ['quarter', 'quarters'],
  year: ['year', 'years']
};

export interface ChartHeaderFacts {
  /**
   * The title above the line is made from the fields (`chartTitleWords`), so it already says the
   * value and the X: the line leaves them out.
   */
  titleFromFields?: boolean;
  /** The categories the chart could show before its limit, when the profile knows them. */
  distinctX?: number;
  /** The sum the chart draws, when `chartTotal` allows one. */
  total?: number | null;
}

/**
 * What the chart draws, by the shape of its data: "30 days", "top 10 of 38", "5 bins · 60 rows",
 * "4 boxes", "5 × 7 cells", "12 points". `null` for a single number, whose numbers are the chart.
 */
function shapeWords(
  config: ChartConfig,
  data: AggregatedChartData,
  facts: ChartHeaderFacts
): string[] | null {
  if (data.kpis) return null;
  if (data.bins) {
    const rows = data.bins.reduce((n, b) => n + b.count, 0);
    return [plural(data.bins.length, 'bin'), plural(rows, 'row')];
  }
  if (data.boxes) return [plural(data.boxes.length, 'box', 'boxes')];
  if (data.heatmap) {
    return [`${countWords(data.labels.length)} × ${countWords(data.heatmap.yLabels.length)} cells`];
  }
  if (data.series.some((s) => s.points)) {
    const points = data.series.reduce((n, s) => n + (s.points?.length ?? 0), 0);
    return [plural(points, 'point')];
  }
  const shown = data.labels.length;
  const interval =
    config.dateAggregation?.field === config.xAxisField ? config.dateAggregation.interval : null;
  const cut =
    config.dataLimit !== undefined &&
    shown === config.dataLimit &&
    facts.distinctX !== undefined &&
    facts.distinctX > shown;
  const parts: string[] = [];
  if (cut) parts.push(`top ${countWords(shown)} of ${countWords(facts.distinctX ?? 0)}`);
  else if (interval) {
    const [one, many] = INTERVAL_PLURAL[interval];
    parts.push(plural(shown, one, many));
  } else parts.push(plural(shown, 'value'));
  if (interval === 'hour') parts.push('local time');
  return parts;
}

/**
 * The line under a saved chart's title, in words: "Sum of orders · by day · 30 days · 5,512 in
 * total". The parts are the value, the X, the split or the rows, the shape of the data and the
 * total. A single number has no line: `''`.
 */
export function chartHeaderLine(
  config: ChartConfig,
  data: AggregatedChartData,
  facts: ChartHeaderFacts = {}
): string {
  const shape = shapeWords(config, data, facts);
  if (shape === null) return '';
  const kind = chartKindOf(config.chartType);
  const x = config.xAxisField;
  const parts: string[] = [];
  if (!facts.titleFromFields) {
    parts.push(valueWords(config));
    if (config.heatmapMode === 'weekday-hour') parts.push(`by weekday and hour of ${x}`);
    else if (kind.values.max > 0 && x) {
      parts.push(config.chartType === 'scatter' ? `against ${x}` : `by ${x}`);
    }
  }
  if (kind.yCategory && config.yCategoryField && config.heatmapMode !== 'weekday-hour') {
    parts.push(`rows by ${config.yCategoryField}`);
  }
  const groups = (config.groupByFields ?? []).filter(Boolean);
  if (groups.length > 0) parts.push(`split by ${listWords(groups)}`);
  if (data.percent) parts.push('as shares of 100%');
  const lines = getYFields(config).filter((_, i) => config.seriesTypes?.[i] === 'line');
  if (kind.options.includes('seriesTypes') && lines.length > 0)
    parts.push(`${listWords(lines)} as a line`);
  parts.push(...shape);
  if (facts.total !== undefined && facts.total !== null) {
    parts.push(`${numberWords(facts.total)} in total`);
  }
  return parts.join(' · ');
}
