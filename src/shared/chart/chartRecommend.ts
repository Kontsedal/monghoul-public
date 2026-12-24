/**
 * Chart suggestions from a result profile, pure: at most five, best first, from fixed templates.
 * The first draws with no click, so it is the simplest true chart. Ties go to column order, then
 * path, then template order.
 */
import type { ChartConfig, ChartType } from './chartConfig';
import { spanDays } from './chartFieldRank';
import type { FieldProfile, ResultProfile, ValueKind } from './chartProfile';
import {
  type Candidate,
  type Context,
  categoryBars,
  contextOf,
  coversKey,
  dualAxisFor,
  type Recommendation,
  type Template,
  timeAxis,
  type Values,
  valuesOf,
  valueTitle,
  xOptions,
  yFieldsOf
} from './chartRecommendContext';
import {
  barsWithLine,
  heatmapOfPair,
  histogram,
  singleNumber,
  spread,
  weekdayHour
} from './chartRecommendKinds';

export {
  categoryBars,
  dateIntervalFor,
  dualAxisFor,
  type Recommendation
} from './chartRecommendContext';

export type ProfileWarning =
  | { code: 'sampled'; facts: { rowCount: number; sampleSize: number } }
  | { code: 'epoch-date'; facts: { field: string; unit: 'seconds' | 'milliseconds' } }
  | { code: 'array-field'; facts: { field: string } }
  | { code: 'high-cardinality'; facts: { field: string; distinct: number } }
  | { code: 'mixed-types'; facts: { field: string; shares: Partial<Record<ValueKind, number>> } }
  | { code: 'many-nulls'; facts: { field: string; share: number } }
  | { code: 'inexact-values'; facts: { field: string } }
  | { code: 'numeric-text'; facts: { field: string } };

const MAX_RECOMMENDATIONS = 5;
/** A stacked chart shows few buckets as bars, and more as an area. */
const STACKED_BAR_BUCKETS = 12;

/** Rows put the plain trend first; a grouped time-and-series result puts time by group first. */
const timeScores = (ctx: Context) =>
  ctx.profile.preAggregated ? { byGroup: 92, trend: 88 } : { byGroup: 88, trend: 92 };

/** A time chart over a span under one hour draws at most this many rows. */
const SHORT_SPAN_ROWS = 200;

/** Time × group: a time X split by a dimension of 2 to 8 values, stacked unless rates. */
const timeByGroup: Template = {
  build(ctx) {
    const time = ctx.times[0];
    const series = ctx.series[0];
    if (!ctx.profile.longForm || !time || !series) return [];
    if (!coversKey(ctx, [time.path, series.path])) return [];
    const axis = timeAxis(ctx, time);
    // A span under one hour draws each time as it is, which reads only for few rows.
    if (axis.short && ctx.profile.rowCount > SHORT_SPAN_ROWS) return [];
    let values: Values;
    let stacked = true;
    if (ctx.profile.preAggregated) {
      const best = ctx.measures[0];
      if (!best) return [];
      values = { fields: [best], aggregation: 'none' };
      stacked = best.measureKind !== 'rate';
    } else {
      const amount = ctx.measures.find((m) => m.measureKind === 'amount');
      values = amount
        ? { fields: [amount], aggregation: 'sum' }
        : { fields: [], aggregation: 'count' };
    }
    const chartType: ChartType = !stacked
      ? 'line'
      : axis.buckets <= STACKED_BAR_BUCKETS
        ? 'bar'
        : 'area';
    return [
      {
        base: timeScores(ctx).byGroup,
        config: {
          chartType,
          xAxisField: time.path,
          yAxisFields: yFieldsOf(values, time),
          aggregation: values.aggregation,
          groupByFields: [series.path],
          ...(axis.dateAggregation && { dateAggregation: axis.dateAggregation }),
          ...(stacked && { stacked: true })
        },
        title: `${valueTitle(values)} ${axis.phrase} by ${series.path}`,
        reason: {
          code: 'time-by-group',
          facts: {
            time: time.path,
            series: series.path,
            seriesValues: series.distinctCount,
            days: spanDays(time)
          }
        }
      }
    ];
  }
};

/**
 * Two-key group as grouped bars: the bigger key on X (at most 50), the other splits (at most 8).
 */
const twoKeyGroup: Template = {
  build(ctx) {
    if (!ctx.profile.preAggregated || ctx.profile.groupKey.length !== 2) return [];
    const keys = ctx.profile.groupKey.map((p) => ctx.byPath.get(p) as FieldProfile);
    if (keys.some((k) => k.role !== 'dimension')) return [];
    const [x, split] = [...keys].sort(
      (a, b) => b.distinctCount - a.distinctCount || a.order - b.order
    );
    const measure = ctx.measures[0];
    if (!x || !split || !measure || x.distinctCount > 50 || split.distinctCount > 8) {
      return [];
    }
    return [
      {
        base: 90,
        config: {
          ...categoryBars(x, false),
          xAxisField: x.path,
          yAxisFields: [measure.path],
          aggregation: 'none',
          groupByFields: [split.path]
        },
        title: `${measure.path} by ${x.path} and ${split.path}`,
        reason: {
          code: 'two-key-group',
          facts: {
            x: x.path,
            split: split.path,
            xValues: x.distinctCount,
            splitValues: split.distinctCount
          }
        }
      }
    ];
  }
};

/** Up to three measures, or the row count, over time. */
const timeTrend: Template = {
  build(ctx) {
    const time = ctx.times[0];
    if (!time || !coversKey(ctx, [time.path])) return [];
    const values = valuesOf(ctx, 3);
    if (ctx.profile.preAggregated && values.fields.length === 0) return [];
    const axis = timeAxis(ctx, time);
    // A span under one hour draws each time as it is, which reads only for few rows.
    if (axis.short && ctx.profile.rowCount > SHORT_SPAN_ROWS) return [];
    const dualAxis = dualAxisFor(values.fields);
    return [
      {
        base: timeScores(ctx).trend,
        config: {
          chartType: 'line',
          xAxisField: time.path,
          yAxisFields: yFieldsOf(values, time),
          aggregation: values.aggregation,
          ...(axis.dateAggregation && { dateAggregation: axis.dateAggregation }),
          ...(dualAxis && { dualAxis })
        },
        title: `${valueTitle(values)} ${axis.phrase}`,
        reason: {
          code: 'time-trend',
          facts: { time: time.path, measures: values.fields.length, days: spanDays(time) }
        }
      }
    ];
  }
};

/** Category rank, 85 (90 for a grouped result): one value by a dimension, highest first. */
const categoryRank: Template = {
  build(ctx) {
    const values = valuesOf(ctx, 1);
    if (ctx.profile.preAggregated && values.fields.length === 0) return [];
    return xOptions(ctx, ctx.dimensions).map((x) => ({
      base: ctx.profile.preAggregated ? 90 : 85,
      config: {
        ...categoryBars(x, true),
        xAxisField: x.path,
        yAxisFields: yFieldsOf(values, x),
        aggregation: values.aggregation
      },
      title: `${valueTitle(values)} by ${x.path}`,
      reason: {
        code: 'category-rank',
        facts: { x: x.path, categories: x.distinctCount, preAggregated: ctx.profile.preAggregated }
      }
    }));
  }
};

/** Several measures, 80: two to four measures by a dimension, as bars side by side. */
const severalMeasures: Template = {
  build(ctx) {
    const values = valuesOf(ctx, 4);
    if (values.fields.length < 2) return [];
    const dualAxis = dualAxisFor(values.fields);
    return xOptions(ctx, ctx.dimensions).map((x) => ({
      base: 80,
      config: {
        ...categoryBars(x, false),
        xAxisField: x.path,
        yAxisFields: yFieldsOf(values, x),
        aggregation: values.aggregation,
        ...(dualAxis && { dualAxis })
      },
      title: `${valueTitle(values)} by ${x.path}`,
      reason: { code: 'several-measures', facts: { x: x.path, measures: values.fields.length } }
    }));
  }
};

/** A pie of 2 to 6 values, of a non-negative sum or the row count; averages have no share. */
const share: Template = {
  build(ctx) {
    const amount = ctx.measures.find((m) => m.measureKind === 'amount' && !m.numbers?.hasNegative);
    if (ctx.profile.preAggregated && !amount) return [];
    const values: Values = amount
      ? { fields: [amount], aggregation: ctx.profile.preAggregated ? 'none' : 'sum' }
      : { fields: [], aggregation: 'count' };
    const pies = ctx.dimensions.filter((d) => d.distinctCount <= 6);
    return xOptions(ctx, pies).map((x) => ({
      base: 70,
      config: {
        chartType: 'pie',
        xAxisField: x.path,
        yAxisFields: yFieldsOf(values, x),
        aggregation: values.aggregation
      },
      title: `Share of ${amount ? amount.path : 'rows'} by ${x.path}`,
      reason: { code: 'share', facts: { x: x.path, categories: x.distinctCount } }
    }));
  }
};

/** Correlation, 50 (70 when |r| ≥ 0.5): the most correlated pair of measures as a scatter. */
const correlation: Template = {
  build(ctx) {
    const usable = new Set(ctx.measures.map((m) => m.path));
    let best: ResultProfile['correlations'][number] | undefined;
    for (const pair of ctx.profile.correlations) {
      if (!usable.has(pair.x) || !usable.has(pair.y)) continue;
      if (!best || Math.abs(pair.r) > Math.abs(best.r)) best = pair;
    }
    if (!best) return [];
    const r = Math.round(best.r * 100) / 100;
    return [
      {
        base: Math.abs(best.r) >= 0.5 ? 70 : 50,
        config: {
          chartType: 'scatter',
          xAxisField: best.x,
          yAxisFields: [best.y],
          aggregation: 'none',
          showTrendLine: true
        },
        title: `${best.y} against ${best.x}`,
        reason: { code: 'correlation', facts: { x: best.x, y: best.y, r } }
      }
    ];
  }
};

/** In tie-break order; a new chart type adds its template here. */
const TEMPLATES: readonly Template[] = [
  timeByGroup,
  twoKeyGroup,
  timeTrend,
  categoryRank,
  severalMeasures,
  share,
  correlation,
  singleNumber,
  barsWithLine,
  heatmapOfPair,
  spread,
  weekdayHour,
  histogram
];

/** The chart types whose X field is not a category axis: a number, a time pattern, or none. */
const NOT_CATEGORY_X = new Set<ChartType>(['scatter', 'histogram', 'kpi']);

/** The fields a chart reads as numbers: its measures, and the X of a scatter or a histogram. */
function numericFields(config: ChartConfig): string[] {
  if (config.chartType === 'histogram') return [config.xAxisField];
  const ys = config.aggregation === 'count' ? [] : (config.yAxisFields ?? []);
  return config.chartType === 'scatter' ? [config.xAxisField, ...ys] : ys;
}

/** The warnings for the profile and for the fields the charts read. */
function warningsFor(profile: ResultProfile, charts: readonly Recommendation[]): ProfileWarning[] {
  const read = new Set<string>();
  const numeric = new Set<string>();
  const categoryX = new Set<string>();
  for (const { config } of charts) {
    read.add(config.xAxisField);
    for (const path of [...(config.yAxisFields ?? []), ...(config.groupByFields ?? [])]) {
      read.add(path);
    }
    for (const path of numericFields(config)) numeric.add(path);
    const pattern = config.heatmapMode !== undefined;
    if (!config.dateAggregation && !pattern && !NOT_CATEGORY_X.has(config.chartType)) {
      categoryX.add(config.xAxisField);
    }
    if (config.yCategoryField) {
      read.add(config.yCategoryField);
      categoryX.add(config.yCategoryField);
    }
  }
  const warnings: ProfileWarning[] = [];
  if (profile.sampled) {
    warnings.push({
      code: 'sampled',
      facts: { rowCount: profile.rowCount, sampleSize: profile.sampleSize }
    });
  }
  for (const f of profile.fields) {
    const field = f.path;
    if (f.epochUnit) warnings.push({ code: 'epoch-date', facts: { field, unit: f.epochUnit } });
    if (f.role === 'array') warnings.push({ code: 'array-field', facts: { field } });
    if (!read.has(field)) continue;
    if (categoryX.has(field) && f.role !== 'time' && f.distinctCount > 200) {
      warnings.push({
        code: 'high-cardinality',
        facts: { field, distinct: f.distinctCount }
      });
    }
    if (f.mixed) {
      const shares: Partial<Record<ValueKind, number>> = {};
      for (const [kind, value] of Object.entries(f.shares) as [ValueKind, number][]) {
        if (kind !== 'null' && value > 0) shares[kind] = value;
      }
      warnings.push({ code: 'mixed-types', facts: { field, shares } });
    }
    if (f.nullShare > 0.2)
      warnings.push({ code: 'many-nulls', facts: { field, share: f.nullShare } });
    if (numeric.has(field) && f.inexact)
      warnings.push({ code: 'inexact-values', facts: { field } });
    if (numeric.has(field) && f.shares.numericText > 0) {
      warnings.push({ code: 'numeric-text', facts: { field } });
    }
  }
  return warnings;
}

/**
 * Up to five charts, one per template, never the same type and X twice. One row gets its numbers;
 * a result with no time, dimension, two measures or 30 rows gets none.
 */
export function recommendCharts(profile: ResultProfile): {
  recommendations: Recommendation[];
  warnings: ProfileWarning[];
} {
  const ctx = contextOf(profile);
  const built = TEMPLATES.flatMap((template, index) => {
    const options = template.build(ctx);
    const best = options[0];
    return best ? [{ options, base: best.base, index }] : [];
  }).sort((a, b) => b.base - a.base || a.index - b.index);

  // Bars with a line are another chart than bars, so they do not take the slot of the bars.
  const slotOf = (c: Candidate) =>
    `${c.config.chartType}${c.config.seriesTypes ? '+line' : ''}\u0000${c.config.xAxisField}`;
  const recommendations: Recommendation[] = [];
  const shown = new Set<string>();
  for (const { options } of built) {
    const candidate = options.find((c) => !shown.has(slotOf(c)));
    if (!candidate) continue;
    shown.add(slotOf(candidate));
    const { base, ...rest } = candidate;
    recommendations.push({ ...rest, score: base });
    if (recommendations.length === MAX_RECOMMENDATIONS) break;
  }
  return { recommendations, warnings: warningsFor(profile, recommendations) };
}
