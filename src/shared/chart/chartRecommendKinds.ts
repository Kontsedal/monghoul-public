/**
 * The chart suggestion templates of the newer chart kinds: the single number, the
 * histogram, bars with a line, the heatmap of a grouped pair, the weekday and hour heatmap, and
 * the box plot. A 100% stacked chart answers a question about shares that a profile cannot see,
 * so no template suggests it.
 */
import type { ChartConfig } from './chartConfig';
import { spanDays } from './chartFieldRank';
import type { FieldProfile } from './chartProfile';
import {
  type Candidate,
  coversKey,
  listOf,
  type Template,
  timeAxis,
  xOptions
} from './chartRecommendContext';

/** A single number shows at most this many values. */
const MAX_NUMBERS = 4;

/**
 * Single number, 100: a result of one row with at least one number, as up to four big numbers
 * of that row. One row has no axis to draw, so no other chart is useful and this one comes
 * first. The profile reads a number of one row as no measure (one distinct value), so the
 * template takes the number fields that are not identifiers.
 */
export const singleNumber: Template = {
  build(ctx) {
    if (ctx.profile.rowCount !== 1) return [];
    const numbers = ctx.profile.fields
      .filter((f) => f.type === 'number' && f.role !== 'id' && !f.idLike)
      .slice(0, MAX_NUMBERS);
    if (numbers.length === 0) return [];
    const paths = numbers.map((f) => f.path);
    return [
      {
        base: 100,
        config: { chartType: 'kpi', xAxisField: '', yAxisFields: paths, aggregation: 'none' },
        title: listOf(paths),
        reason: { code: 'single-number', facts: { measures: paths.length } }
      }
    ];
  }
};

/** A histogram needs at least this many rows to show a shape. */
const HISTOGRAM_ROWS = 30;

/** Histogram, 60: the spread of the best measure of at least 30 rows that are not grouped. */
export const histogram: Template = {
  build(ctx) {
    const measure = ctx.measures[0];
    if (ctx.profile.preAggregated || ctx.profile.rowCount < HISTOGRAM_ROWS) return [];
    if (!measure || measure.distinctCount < 2) return [];
    return [
      {
        base: 60,
        config: { chartType: 'histogram', xAxisField: measure.path, aggregation: 'count' },
        title: `Distribution of ${measure.path}`,
        reason: { code: 'histogram', facts: { field: measure.path, rows: ctx.profile.rowCount } }
      }
    ];
  }
};

/**
 * Bars with a line, 86 on a time X and 82 on a category X: an amount as bars and a rate as a line
 * on the right axis. Only for a grouped result, because one aggregation applies to every value
 * field: rows would need a sum for the amount and an average for the rate.
 */
export const barsWithLine: Template = {
  build(ctx) {
    if (!ctx.profile.preAggregated) return [];
    const amount = ctx.measures.find((m) => m.measureKind === 'amount');
    const rate = ctx.measures.find((m) => m.measureKind === 'rate');
    if (!amount || !rate) return [];
    const base = (
      x: FieldProfile
    ): Pick<ChartConfig, 'xAxisField' | 'yAxisFields'> & {
      chartType: 'bar';
    } => ({ chartType: 'bar', xAxisField: x.path, yAxisFields: [amount.path, rate.path] });
    const look = {
      aggregation: 'none' as const,
      seriesTypes: ['bar' as const, 'line' as const],
      dualAxis: { rightAxisIndices: [1] }
    };
    const names = `${amount.path} and ${rate.path}`;
    const candidates: Candidate[] = [];
    const time = ctx.times[0];
    if (time && coversKey(ctx, [time.path])) {
      const axis = timeAxis(ctx, time);
      candidates.push({
        base: 86,
        config: {
          ...base(time),
          ...look,
          ...(axis.dateAggregation && { dateAggregation: axis.dateAggregation })
        },
        title: `${names} ${axis.phrase}`,
        reason: {
          code: 'bars-with-line',
          facts: { x: time.path, amount: amount.path, rate: rate.path, time: true }
        }
      });
    }
    for (const x of xOptions(ctx, ctx.dimensions)) {
      const many = x.distinctCount > 20;
      candidates.push({
        base: 82,
        config: {
          ...base(x),
          ...look,
          sortBy: { field: 'value', direction: 'desc' },
          ...(many && { dataLimit: 10 })
        },
        title: `${names} by ${x.path}`,
        reason: {
          code: 'bars-with-line',
          facts: { x: x.path, amount: amount.path, rate: rate.path, time: false }
        }
      });
    }
    return candidates;
  }
};

/** A heatmap axis holds at most this many categories when suggested. */
const HEATMAP_VALUES = { min: 2, max: 50 };
/** A grouped bar chart splits by at most this many values. */
const GROUPED_BAR_SPLIT = 8;

/**
 * Heatmap, 84: a grouped result keyed by two dimensions of 2 to 50 values each, with the measure
 * in the cells. The grouped bars of the same key score 90 when the split has at most 8 values;
 * with more they are not offered, so the heatmap comes first.
 */
export const heatmapOfPair: Template = {
  build(ctx) {
    if (!ctx.profile.preAggregated || ctx.profile.groupKey.length !== 2) return [];
    const keys = ctx.profile.groupKey.map((p) => ctx.byPath.get(p) as FieldProfile);
    const fits = (k: FieldProfile) =>
      k.role === 'dimension' &&
      k.distinctCount >= HEATMAP_VALUES.min &&
      k.distinctCount <= HEATMAP_VALUES.max;
    const measure = ctx.measures[0];
    if (!measure || !keys.every(fits)) return [];
    const [x, y] = [...keys].sort((a, b) => b.distinctCount - a.distinctCount || a.order - b.order);
    if (!x || !y) return [];
    return [
      {
        base: 84,
        config: {
          chartType: 'heatmap',
          xAxisField: x.path,
          yCategoryField: y.path,
          yAxisFields: [measure.path],
          aggregation: 'none'
        },
        title: `${measure.path} by ${x.path} and ${y.path}`,
        reason: {
          code: 'heatmap',
          facts: {
            x: x.path,
            y: y.path,
            xValues: x.distinctCount,
            yValues: y.distinctCount,
            grouped: y.distinctCount <= GROUPED_BAR_SPLIT
          }
        }
      }
    ];
  }
};

/** A weekday and hour heatmap needs this span and this many rows to show a week's pattern. */
const WEEKDAY_HOUR = { days: 14, rows: 500 };

/** Weekday × hour, 62: the row count of rows that are not grouped, over 14 days or more. */
export const weekdayHour: Template = {
  build(ctx) {
    const time = ctx.times[0];
    if (ctx.profile.preAggregated || ctx.profile.rowCount < WEEKDAY_HOUR.rows || !time) return [];
    const days = spanDays(time);
    if (days < WEEKDAY_HOUR.days) return [];
    return [
      {
        base: 62,
        config: {
          chartType: 'heatmap',
          xAxisField: time.path,
          yAxisFields: [time.path],
          aggregation: 'count',
          heatmapMode: 'weekday-hour'
        },
        title: `Rows by weekday and hour of ${time.path}`,
        reason: { code: 'weekday-hour', facts: { time: time.path, days } }
      }
    ];
  }
};

/** A box plot draws a dimension of 2 to 12 values, with this many rows per value on average. */
const SPREAD = { min: 2, max: 12, rowsPerBox: 20 };

/** Box plot, 64: the spread of a rate per dimension value, for rows that are not grouped. */
export const spread: Template = {
  build(ctx) {
    const rate = ctx.measures.find((m) => m.measureKind === 'rate');
    if (ctx.profile.preAggregated || !rate) return [];
    const fits = ctx.dimensions.filter(
      (d) =>
        d.distinctCount >= SPREAD.min &&
        d.distinctCount <= SPREAD.max &&
        ctx.profile.rowCount / d.distinctCount >= SPREAD.rowsPerBox
    );
    return xOptions(ctx, fits).map((x) => ({
      base: 64,
      config: {
        chartType: 'boxplot',
        xAxisField: x.path,
        yAxisFields: [rate.path],
        aggregation: 'none'
      },
      title: `Spread of ${rate.path} by ${x.path}`,
      reason: { code: 'spread', facts: { x: x.path, rate: rate.path, categories: x.distinctCount } }
    }));
  }
};
