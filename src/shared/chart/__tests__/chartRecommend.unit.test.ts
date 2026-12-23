/**
 * Chart suggestions: the chart rules, each template, the warnings, and eight results with their
 * expected first chart. The field scores are in chartFieldRank.unit.test.ts.
 */
import { describe, expect, it } from 'bun:test';
import {
  type FieldProfile,
  profileResult,
  type ResultProfile,
  type ValueKind
} from '@shared/chart/chartProfile';
import {
  categoryBars,
  dateIntervalFor,
  dualAxisFor,
  recommendCharts
} from '@shared/chart/chartRecommend';
import { DAY, fp, HOUR, prof, START } from '@tests/helpers/app/chartProfiles';

const first = (profile: ResultProfile) => recommendCharts(profile).recommendations[0];
const byCode = (profile: ResultProfile, code: string) =>
  recommendCharts(profile).recommendations.find((r) => r.reason.code === code);
const codes = (profile: ResultProfile) =>
  recommendCharts(profile).recommendations.map((r) => r.reason.code);

describe('chart rules', () => {
  it('picks the date interval whose bucket count is closest to 30 within 6 to 120', () => {
    expect(dateIntervalFor(41 * DAY)).toBe('day');
    expect(dateIntervalFor(48 * HOUR)).toBe('hour');
    expect(dateIntervalFor(730 * DAY)).toBe('month');
    expect(dateIntervalFor(10 * 365 * DAY)).toBe('quarter');
  });

  it('takes the coarser interval on a tie', () => {
    // 50.75 days: 52 day buckets and 8 week buckets, each 22 from 30.
    expect(dateIntervalFor(50.75 * DAY)).toBe('week');
  });

  it('falls back to hour for a short span and year for a long one', () => {
    expect(dateIntervalFor(HOUR)).toBe('hour');
    expect(dateIntervalFor(0)).toBe('hour');
    expect(dateIntervalFor(300 * 365 * DAY)).toBe('year');
  });

  it('never merges the dates of a grouped result, and gives no interval when it must', () => {
    expect(dateIntervalFor(41 * DAY, 42)).toBe('day');
    expect(dateIntervalFor(4 * DAY, 10)).toBe('hour');
    expect(dateIntervalFor(41 * DAY, 43)).toBeUndefined();
    expect(dateIntervalFor(30 * DAY, 721)).toBeUndefined();
  });

  it('puts a measure on the right axis when the largest is more than 20 times its size', () => {
    const m = (path: string, meanAbs: number) =>
      fp(path, 'measure', {
        numbers: { min: 0, max: 1, hasNegative: false, whole: false, meanAbs }
      });
    expect(dualAxisFor([m('a', 5000), m('b', 120), m('c', 3)])).toEqual({
      rightAxisIndices: [1, 2]
    });
    expect(dualAxisFor([m('a', 100), m('b', 5)])).toBeUndefined();
    expect(dualAxisFor([m('a', 100)])).toBeUndefined();
  });

  it('draws category bars as hbar for long labels or more than 12 categories', () => {
    expect(categoryBars(fp('d', 'dimension'), false)).toEqual({ chartType: 'bar' });
    expect(categoryBars(fp('d', 'dimension', { labelLengthP90: 15 }), false).chartType).toBe(
      'hbar'
    );
    expect(categoryBars(fp('d', 'dimension', { distinctCount: 13 }), false).chartType).toBe('hbar');
  });

  it('keeps the top 10 of more than 20 categories, sorted by value', () => {
    expect(categoryBars(fp('d', 'dimension', { distinctCount: 21 }), false)).toEqual({
      chartType: 'hbar',
      sortBy: { field: 'value', direction: 'desc' },
      dataLimit: 10
    });
    expect(categoryBars(fp('d', 'dimension', { distinctCount: 20 }), true)).toEqual({
      chartType: 'hbar',
      sortBy: { field: 'value', direction: 'desc' }
    });
  });
});

describe('templates', () => {
  const t = fp('t', 'time');
  const status = fp('status', 'dimension', { distinctCount: 4 });
  const total = fp('total', 'measure', { measureNamed: true });
  const ms = fp('durationMs', 'measure', { measureKind: 'rate', measureNamed: true });

  it('time × group stacks the sum of an amount by a series, as an area past 12 buckets', () => {
    const rec = byCode(prof([t, status, total], { longForm: true }), 'time-by-group');
    expect(rec).toMatchObject({ score: 88, title: 'total per day by status' });
    expect(rec?.config).toEqual({
      chartType: 'area',
      xAxisField: 't',
      yAxisFields: ['total'],
      aggregation: 'sum',
      groupByFields: ['status'],
      dateAggregation: { field: 't', interval: 'day' },
      stacked: true
    });
    expect(rec?.reason).toEqual({
      code: 'time-by-group',
      facts: { time: 't', series: 'status', seriesValues: 4, days: 41 }
    });
  });

  it('time × group stacks the row count when the best measure is a rate, as bars for few buckets', () => {
    const short = fp('t', 'time', {
      dates: { min: START, max: START + 5 * DAY, minuteAligned: false }
    });
    const rec = byCode(prof([short, status, ms], { longForm: true }), 'time-by-group');
    expect(rec?.title).toBe('Rows per day by status');
    expect(rec?.config).toMatchObject({
      chartType: 'bar',
      yAxisFields: ['t'],
      aggregation: 'count',
      stacked: true
    });
  });

  it('draws a span under one hour with no interval, and only for 200 rows or fewer', () => {
    // The finest interval is the hour, and a span under one hour would make one bucket: one
    // point. The trend then draws each time as it is, which is readable for few rows only.
    const minutes = fp('t', 'time', {
      distinctCount: 60,
      dates: { min: START, max: START + 59 * 60_000, minuteAligned: true }
    });
    const few = byCode(prof([minutes, total], { rowCount: 60 }), 'time-trend');
    expect(few?.config.dateAggregation).toBeUndefined();
    expect(few?.title).toBe('total over t');
    expect(byCode(prof([minutes, total], { rowCount: 1000 }), 'time-trend')).toBeUndefined();
    // The same holds for a split by a series: 1,000 rows over 59 minutes draw a sawtooth.
    const kind = fp('kind', 'dimension', { distinctCount: 3 });
    const split = prof([minutes, kind, total], { rowCount: 1000, longForm: true });
    expect(byCode(split, 'time-by-group')).toBeUndefined();
    expect(
      byCode({ ...split, rowCount: 60 }, 'time-by-group')?.config.dateAggregation
    ).toBeUndefined();
  });

  it('time × group comes after the time trend for rows that are not grouped', () => {
    expect(codes(prof([t, status, total], { longForm: true })).slice(0, 2)).toEqual([
      'time-trend',
      'time-by-group'
    ]);
  });

  it('time × group comes first, at 92, for a grouped result keyed by time and series', () => {
    const hours = fp('t', 'time', {
      distinctCount: 24,
      dates: { min: START, max: START + 23 * HOUR, minuteAligned: true }
    });
    const profile = prof([hours, status, total], {
      longForm: true,
      preAggregated: true,
      groupKey: ['t', 'status']
    });
    expect(first(profile)).toMatchObject({ score: 92, title: 'total per hour by status' });
    expect(codes(profile)).not.toContain('time-trend');
  });

  it('time × group draws a grouped result of rates as lines, not stacked', () => {
    const hours = fp('t', 'time', {
      distinctCount: 24,
      dates: { min: START, max: START + 23 * HOUR, minuteAligned: true }
    });
    const rec = first(
      prof([hours, status, ms], { longForm: true, preAggregated: true, groupKey: ['t', 'status'] })
    );
    expect(rec?.config).toEqual({
      chartType: 'line',
      xAxisField: 't',
      yAxisFields: ['durationMs'],
      aggregation: 'none',
      groupByFields: ['status'],
      dateAggregation: { field: 't', interval: 'hour' }
    });
  });

  it('time × group needs long form', () => {
    expect(codes(prof([t, status, total]))).not.toContain('time-by-group');
  });

  it('two-key group draws the key with more values on X and splits by the other', () => {
    const month = fp('month', 'dimension', { distinctCount: 12 });
    const year = fp('year', 'dimension', { distinctCount: 3 });
    const rec = first(
      prof([year, month, total], { preAggregated: true, groupKey: ['year', 'month'] })
    );
    expect(rec).toMatchObject({ score: 90, title: 'total by month and year' });
    expect(rec?.config).toEqual({
      chartType: 'bar',
      xAxisField: 'month',
      yAxisFields: ['total'],
      aggregation: 'none',
      groupByFields: ['year']
    });
  });

  it('two-key group needs X at most 50 values and the split at most 8', () => {
    const grouped = (a: number, b: number) =>
      prof(
        [
          fp('a', 'dimension', { distinctCount: a }),
          fp('b', 'dimension', { distinctCount: b }),
          total
        ],
        { preAggregated: true, groupKey: ['a', 'b'] }
      );
    expect(codes(grouped(12, 9))).not.toContain('two-key-group');
    expect(codes(grouped(51, 3))).not.toContain('two-key-group');
    expect(codes(grouped(50, 8))).toContain('two-key-group');
  });

  it('a grouped result with a two-field key draws no chart of one key field alone', () => {
    const profile = prof(
      [fp('a', 'dimension'), fp('b', 'dimension', { distinctCount: 3 }), total],
      {
        preAggregated: true,
        groupKey: ['a', 'b']
      }
    );
    // The heatmap of the same key is no chart of one key field alone.
    expect(codes(profile)).toEqual(['two-key-group', 'heatmap']);
  });

  it('time trend draws up to three measures of one kind, with a dual axis for sizes apart', () => {
    const size = (meanAbs: number) => ({
      numbers: { min: 0, max: 1, hasNegative: false, whole: false, meanAbs }
    });
    const profile = prof([
      t,
      fp('a', 'measure', size(5000)),
      fp('b', 'measure', size(4000)),
      fp('rate', 'measure', { measureKind: 'rate', ...size(1) }),
      fp('c', 'measure', size(3)),
      fp('d', 'measure', size(2))
    ]);
    const rec = first(profile);
    expect(rec).toMatchObject({ score: 92, title: 'a, b and c per day' });
    expect(rec?.config).toEqual({
      chartType: 'line',
      xAxisField: 't',
      yAxisFields: ['a', 'b', 'c'],
      aggregation: 'sum',
      dateAggregation: { field: 't', interval: 'day' },
      dualAxis: { rightAxisIndices: [2] }
    });
  });

  it('time trend sets no interval when every interval would merge rows of a grouped result', () => {
    const hourly = fp('t', 'time', {
      distinctCount: 721,
      dates: { min: START, max: START + 30 * DAY, minuteAligned: true }
    });
    const rec = first(prof([hourly, total], { preAggregated: true, groupKey: ['t'] }));
    expect(rec?.title).toBe('total over t');
    expect(rec?.config).toEqual({
      chartType: 'line',
      xAxisField: 't',
      yAxisFields: ['total'],
      aggregation: 'none'
    });
  });

  it('time trend averages rates and counts rows when there is no measure', () => {
    expect(first(prof([t, ms]))?.config).toMatchObject({
      aggregation: 'avg',
      yAxisFields: ['durationMs']
    });
    const count = first(prof([t]));
    expect(count?.title).toBe('Rows per day');
    expect(count?.config).toMatchObject({ yAxisFields: ['t'], aggregation: 'count' });
  });

  it('category rank sorts one value by a dimension, highest first', () => {
    const rec = first(prof([status, total]));
    expect(rec).toMatchObject({ score: 85, title: 'total by status' });
    expect(rec?.config).toEqual({
      chartType: 'bar',
      sortBy: { field: 'value', direction: 'desc' },
      xAxisField: 'status',
      yAxisFields: ['total'],
      aggregation: 'sum'
    });
    expect(first(prof([status]))?.title).toBe('Rows by status');
  });

  it('category rank scores 90 for a grouped result and does not aggregate again', () => {
    const rec = first(prof([status, total], { preAggregated: true, groupKey: ['status'] }));
    expect(rec).toMatchObject({ score: 90 });
    expect(rec?.config.aggregation).toBe('none');
  });

  it('category rank keeps the top 10 of a dimension with many values', () => {
    const rec = first(prof([fp('city', 'dimension', { distinctCount: 80 }), total]));
    expect(rec?.config).toMatchObject({ chartType: 'hbar', dataLimit: 10 });
  });

  it('several measures draws two to four amounts by the next dimension when rank has the best', () => {
    const amounts = ['a', 'b', 'c', 'd', 'e'].map((p) => fp(p, 'measure'));
    const region = fp('region', 'dimension', { distinctCount: 6 });
    const recs = recommendCharts(prof([status, region, ...amounts])).recommendations;
    expect(recs.map((r) => [r.reason.code, r.config.chartType, r.config.xAxisField])).toEqual([
      ['category-rank', 'bar', 'status'],
      ['several-measures', 'bar', 'region'],
      ['share', 'pie', 'status'],
      // 400 rows of measures that are not grouped also get a histogram.
      ['histogram', 'histogram', 'a']
    ]);
    expect(recs[1]?.config).toEqual({
      chartType: 'bar',
      xAxisField: 'region',
      yAxisFields: ['a', 'b', 'c', 'd'],
      aggregation: 'sum'
    });
    expect(recs[1]?.title).toBe('a, b, c and d by region');
  });

  it('several measures gives way when its only dimension is taken by the rank chart', () => {
    const recs = recommendCharts(prof([status, fp('a', 'measure'), fp('b', 'measure')]));
    expect(recs.recommendations.map((r) => r.reason.code)).toEqual([
      'category-rank',
      'share',
      'histogram'
    ]);
  });

  it('several measures needs two measures of one kind', () => {
    const profile = prof([status, fp('region', 'dimension'), total, ms]);
    expect(codes(profile)).not.toContain('several-measures');
  });

  it('share draws a pie of an amount with no negative value, or of the rows', () => {
    const pie = (fields: FieldProfile[], more: Partial<ResultProfile> = {}) =>
      recommendCharts(prof(fields, more)).recommendations.find((r) => r.config.chartType === 'pie');
    expect(pie([status, total])?.config).toEqual({
      chartType: 'pie',
      xAxisField: 'status',
      yAxisFields: ['total'],
      aggregation: 'sum'
    });
    const negative = fp('delta', 'measure', {
      numbers: { min: -5, max: 5, hasNegative: true, whole: true, meanAbs: 2 }
    });
    expect(pie([status, negative])?.title).toBe('Share of rows by status');
    expect(pie([status, ms])?.config.aggregation).toBe('count');
    expect(pie([fp('d', 'dimension', { distinctCount: 7 }), total])).toBeUndefined();
    expect(pie([status, ms], { preAggregated: true, groupKey: ['status'] })).toBeUndefined();
  });

  it('correlation draws the most correlated pair as a scatter with a trend line', () => {
    const profile = prof([fp('a', 'measure'), fp('b', 'measure'), fp('c', 'measure')], {
      correlations: [
        { x: 'a', y: 'b', r: 0.6, n: 50 },
        { x: 'a', y: 'c', r: -0.9, n: 50 },
        { x: 'b', y: 'c', r: 0.1, n: 50 }
      ]
    });
    const rec = first(profile);
    expect(rec).toMatchObject({ score: 70, title: 'c against a' });
    expect(rec?.config).toEqual({
      chartType: 'scatter',
      xAxisField: 'a',
      yAxisFields: ['c'],
      aggregation: 'none',
      showTrendLine: true
    });
    expect(rec?.reason.facts).toEqual({ x: 'a', y: 'c', r: -0.9 });
    const weak = { ...profile, correlations: [{ x: 'a', y: 'b', r: 0.3, n: 50 }] };
    // The histogram of 400 rows (60) comes before a weak correlation.
    expect(byCode(weak, 'correlation')?.score).toBe(50);
  });
});

describe('recommendCharts', () => {
  it('returns at most five charts, never two of one type on one X', () => {
    const profile = prof(
      [
        t(),
        fp('status', 'dimension', { distinctCount: 4 }),
        fp('a', 'measure'),
        fp('b', 'measure')
      ],
      { longForm: true, correlations: [{ x: 'a', y: 'b', r: 0.7, n: 100 }] }
    );
    const recs = recommendCharts(profile).recommendations;
    expect(recs.map((r) => r.reason.code)).toEqual([
      'time-trend',
      'time-by-group',
      'category-rank',
      'share',
      'correlation'
    ]);
    const slots = recs.map((r) => `${r.config.chartType} ${r.config.xAxisField}`);
    expect(new Set(slots).size).toBe(slots.length);

    function t() {
      return fp('t', 'time');
    }
  });

  it('returns no chart when the evidence is weak', () => {
    // A measure of 30 rows or more draws a histogram and nothing else, so 29 rows draw none.
    const few = { rowCount: 29, sampleSize: 29 };
    expect(recommendCharts(prof([fp('m', 'measure')], few)).recommendations).toEqual([]);
    expect(recommendCharts(prof([fp('i', 'id'), fp('m', 'measure')], few)).recommendations).toEqual(
      []
    );
    const constant = fp('d', 'dimension', { distinctCount: 1 });
    expect(recommendCharts(prof([constant, fp('m', 'measure')], few)).recommendations).toEqual([]);
    expect(codes(prof([fp('m', 'measure')]))).toEqual(['histogram']);
    expect(recommendCharts(profileResult([]))).toEqual({ recommendations: [], warnings: [] });
  });

  it('draws no measure that scores 20 or less as a value', () => {
    const sparse = fp('m', 'measure', { nullShare: 0.9 });
    expect(first(prof([fp('d', 'dimension'), sparse]))?.title).toBe('Rows by d');
  });

  it('gives the same answer for the same profile', () => {
    const profile = prof([fp('t', 'time'), fp('d', 'dimension'), fp('m', 'measure')]);
    expect(recommendCharts(profile)).toEqual(recommendCharts(profile));
  });
});

describe('warnings', () => {
  it('names a sampled profile first', () => {
    const profile = prof([fp('d', 'dimension')], {
      sampled: true,
      rowCount: 12_000,
      sampleSize: 5000
    });
    expect(recommendCharts(profile).warnings[0]).toEqual({
      code: 'sampled',
      facts: { rowCount: 12_000, sampleSize: 5000 }
    });
  });

  it('names every epoch date and array field, used or not', () => {
    const profile = prof([fp('signupAt', 'time', { epochUnit: 'seconds' }), fp('tags', 'array')]);
    expect(recommendCharts(profile).warnings).toEqual([
      { code: 'epoch-date', facts: { field: 'signupAt', unit: 'seconds' } },
      { code: 'array-field', facts: { field: 'tags' } }
    ]);
  });

  it('names the problems of the fields the charts read, and not of the others', () => {
    const shares: Record<ValueKind, number> = {
      number: 0.6,
      numericText: 0,
      boolean: 0,
      date: 0,
      string: 0.3,
      object: 0,
      array: 0,
      null: 0.1
    };
    const profile = prof([
      fp('city', 'dimension', { distinctCount: 300, mixed: true, shares, nullShare: 0.25 }),
      fp('total', 'measure', { inexact: true, shares: { ...shares, numericText: 0.5 } }),
      fp('unused', 'freeText', { nullShare: 0.9, mixed: true })
    ]);
    expect(recommendCharts(profile).warnings).toEqual([
      { code: 'high-cardinality', facts: { field: 'city', distinct: 300 } },
      { code: 'mixed-types', facts: { field: 'city', shares: { number: 0.6, string: 0.3 } } },
      { code: 'many-nulls', facts: { field: 'city', share: 0.25 } },
      { code: 'inexact-values', facts: { field: 'total' } },
      { code: 'numeric-text', facts: { field: 'total' } }
    ]);
  });

  it('names an inexact field only where a chart reads it as a number', () => {
    const profile = prof([fp('code', 'dimension', { inexact: true }), fp('m', 'measure')]);
    expect(recommendCharts(profile).warnings).toEqual([]);
  });
});

let seed = 42;
/** A fixed sequence of numbers in [0, 1), so each fixture is the same on every run. */
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const objectId = (n: number) => ({ $oid: n.toString(16).padStart(24, '0') });

describe('fixtures', () => {
  it('1. a $group output {_id, count}: a bar of count by _id, highest first, not aggregated', () => {
    const rows = [
      { _id: 'shipped', count: 120 },
      { _id: 'pending', count: 80 },
      { _id: 'cancelled', count: 45 },
      { _id: 'returned', count: 30 },
      { _id: 'lost', count: 12 }
    ];
    expect(first(profileResult(rows))?.config).toEqual({
      chartType: 'bar',
      sortBy: { field: 'value', direction: 'desc' },
      xAxisField: '_id',
      yAxisFields: ['count'],
      aggregation: 'none'
    });
  });

  it('2. {_id: {year, month}, total}: total by _id.month, split by _id.year, as grouped bars', () => {
    // The two-key template gives grouped bars, not a line, because the renderer sorts the labels as
    // text, so a line by month would run 1, 10, 11, 12, 2, ...
    const rows = [2024, 2025, 2026].flatMap((year) =>
      Array.from({ length: 12 }, (_, m) => ({
        _id: { year, month: m + 1 },
        total: 1000 + (year - 2024) * 500 + (m + 1) * 37.5
      }))
    );
    const rec = first(profileResult(rows));
    expect(rec?.config).toEqual({
      chartType: 'bar',
      xAxisField: '_id.month',
      yAxisFields: ['total'],
      aggregation: 'none',
      groupByFields: ['_id.year']
    });
  });

  it('3. SQL GROUP BY region, product: grouped bars of revenue by product, split by region', () => {
    const rows = ['north', 'south', 'west'].flatMap((region, r) =>
      ['alpha', 'beta', 'gamma', 'delta', 'epsilon'].map((product, p) => ({
        region,
        product,
        revenue: { $numberDecimal: `${1000 + r * 310 + p * 77}.50` }
      }))
    );
    const profile = profileResult(rows, {
      columnTypes: { region: 'string', product: 'string', revenue: 'number' }
    });
    const { recommendations, warnings } = recommendCharts(profile);
    expect(recommendations[0]?.config).toEqual({
      chartType: 'bar',
      xAxisField: 'product',
      yAxisFields: ['revenue'],
      aggregation: 'none',
      groupByFields: ['region']
    });
    expect(warnings).toEqual([{ code: 'inexact-values', facts: { field: 'revenue' } }]);
  });

  it('4. raw orders: the line of sum(total) per day first, stacked by status second', () => {
    seed = 42;
    const rows = Array.from({ length: 400 }, (_, i) => ({
      _id: objectId(0xabc000 + i),
      createdAt: { $date: new Date(START + Math.floor(rand() * 41 * DAY)).toISOString() },
      total: { $numberDecimal: (10 + rand() * 300).toFixed(2) },
      status: ['paid', 'shipped', 'refunded', 'pending'][Math.floor(rand() * 4)]
    }));
    const { recommendations, warnings } = recommendCharts(profileResult(rows));
    expect(recommendations[0]?.title).toBe('total per day');
    expect(recommendations[0]?.config).toEqual({
      chartType: 'line',
      xAxisField: 'createdAt',
      yAxisFields: ['total'],
      aggregation: 'sum',
      dateAggregation: { field: 'createdAt', interval: 'day' }
    });
    expect(recommendations[1]?.config).toEqual({
      chartType: 'area',
      xAxisField: 'createdAt',
      yAxisFields: ['total'],
      aggregation: 'sum',
      groupByFields: ['status'],
      dateAggregation: { field: 'createdAt', interval: 'day' },
      stacked: true
    });
    expect(warnings).toContainEqual({ code: 'inexact-values', facts: { field: 'total' } });
  });

  it('5. an hourly series with measures of very different size: lines with a dual axis', () => {
    // `errors` holds 10 whole values and no measure name, but it sits beside the key of a
    // pre-bucketed series, so it is a measure.
    seed = 42;
    const rows = Array.from({ length: 72 }, (_, i) => ({
      ts: new Date(START + i * HOUR).toISOString(),
      requests: 4000 + Math.round(rand() * 2000),
      errors: Math.round(rand() * 9),
      latencyMs: 90 + Math.round(rand() * 60)
    }));
    expect(first(profileResult(rows))?.config).toEqual({
      chartType: 'line',
      xAxisField: 'ts',
      yAxisFields: ['latencyMs', 'requests', 'errors'],
      aggregation: 'none',
      dateAggregation: { field: 'ts', interval: 'hour' },
      dualAxis: { rightAxisIndices: [0, 2] }
    });
  });

  it('6. a Redis HGETALL table: a bar of value by entry, highest first', async () => {
    const { redisChartDocuments } = await import('@shared/providers/redis/redisChart');
    const column = (id: string, ordinal: number, name: string) => ({
      id,
      ordinal,
      name,
      typeName: 'text',
      format: 'redis',
      category: 'text' as const
    });
    const rows = redisChartDocuments({
      kind: 'tabular',
      columns: [column('c0', 0, 'entry'), column('c1', 1, 'value')],
      rows: [
        ['pageviews', '1520'],
        ['signups', '87'],
        ['logins', '940'],
        ['purchases', '41'],
        ['refunds', '6'],
        ['searches', '2210']
      ],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    });
    expect(first(profileResult(rows))?.config).toEqual({
      chartType: 'bar',
      sortBy: { field: 'value', direction: 'desc' },
      xAxisField: 'entry',
      yAxisFields: ['value'],
      aggregation: 'none'
    });
  });

  it('7. event logs: the average durationMs per hour first, the row count by level second', () => {
    // The time trend draws the best measure, and durationMs is a rate, so the line is its average.
    seed = 42;
    const rows = Array.from({ length: 1500 }, (_, i) => ({
      ts: new Date(START + Math.floor((i / 1500) * 48 * HOUR) + 137).toISOString(),
      level: ['info', 'info', 'info', 'warn', 'error', 'debug'][Math.floor(rand() * 6)],
      durationMs: 5 + Math.round(rand() * 400)
    }));
    const [trend, stacked] = recommendCharts(profileResult(rows)).recommendations;
    expect(trend?.title).toBe('durationMs per hour');
    expect(trend?.config).toEqual({
      chartType: 'line',
      xAxisField: 'ts',
      yAxisFields: ['durationMs'],
      aggregation: 'avg',
      dateAggregation: { field: 'ts', interval: 'hour' }
    });
    expect(stacked?.title).toBe('Rows per hour by level');
    expect(stacked?.config).toEqual({
      chartType: 'area',
      xAxisField: 'ts',
      yAxisFields: ['ts'],
      aggregation: 'count',
      groupByFields: ['level'],
      dateAggregation: { field: 'ts', interval: 'hour' },
      stacked: true
    });
  });

  it('8. users with epoch signupAt and array tags: the row count per month, with two warnings', () => {
    seed = 42;
    const rows = Array.from({ length: 300 }, (_, i) => ({
      _id: objectId(0xdef000 + i),
      email: `user${i}@example.com`,
      signupAt: START - 730 * DAY + Math.floor(rand() * 730 * DAY),
      tags: ['a', 'b'].slice(0, 1 + (i % 2)),
      plan: ['free', 'pro', 'team'][i % 3]
    }));
    const { recommendations, warnings } = recommendCharts(profileResult(rows));
    expect(recommendations[0]?.config).toEqual({
      chartType: 'line',
      xAxisField: 'signupAt',
      yAxisFields: ['signupAt'],
      aggregation: 'count',
      dateAggregation: { field: 'signupAt', interval: 'month' }
    });
    expect(warnings).toEqual([
      { code: 'epoch-date', facts: { field: 'signupAt', unit: 'milliseconds' } },
      { code: 'array-field', facts: { field: 'tags' } }
    ]);
  });
});
