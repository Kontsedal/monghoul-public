/**
 * Chart suggestions of the 2.3.0 chart kinds: each template, and three results with the chart they
 * get.
 */
import { describe, expect, it } from 'bun:test';
import { profileResult, type ResultProfile } from '@shared/chart/chartProfile';
import { recommendCharts } from '@shared/chart/chartRecommend';
import { DAY, fp, HOUR, prof, START } from '@tests/helpers/app/chartProfiles';

const first = (profile: ResultProfile) => recommendCharts(profile).recommendations[0];
const byCode = (profile: ResultProfile, code: string) =>
  recommendCharts(profile).recommendations.find((r) => r.reason.code === code);
const codes = (profile: ResultProfile) =>
  recommendCharts(profile).recommendations.map((r) => r.reason.code);

const total = fp('total', 'measure', { measureNamed: true });
const rate = fp('durationMs', 'measure', { measureKind: 'rate', measureNamed: true });

describe('templates of the 2.3.0 chart kinds', () => {
  it('single number: one row of numbers is up to four numbers, first, with no aggregation', () => {
    const numbers = ['a', 'b', 'c', 'd', 'e'].map((p) =>
      fp(p, 'other', { type: 'number', distinctCount: 1 })
    );
    const profile = prof([fp('_id', 'id'), ...numbers], { rowCount: 1, sampleSize: 1 });
    const rec = first(profile);
    expect(rec).toMatchObject({ score: 100, title: 'a, b, c and d' });
    expect(rec?.config).toEqual({
      chartType: 'kpi',
      xAxisField: '',
      yAxisFields: ['a', 'b', 'c', 'd'],
      aggregation: 'none'
    });
    expect(rec?.reason).toEqual({ code: 'single-number', facts: { measures: 4 } });
    expect(codes(prof([total], { rowCount: 2 }))).not.toContain('single-number');
    const constant = fp('s', 'dimension', { distinctCount: 1 });
    expect(codes(prof([constant], { rowCount: 1 }))).toEqual([]);
  });

  it('histogram: the best measure of 30 rows or more that are not grouped', () => {
    const rec = byCode(prof([total], { rowCount: 30 }), 'histogram');
    expect(rec).toMatchObject({ score: 60, title: 'Distribution of total' });
    expect(rec?.config).toEqual({
      chartType: 'histogram',
      xAxisField: 'total',
      aggregation: 'count'
    });
    expect(codes(prof([total], { rowCount: 29 }))).not.toContain('histogram');
    const status = fp('status', 'dimension');
    const grouped = prof([status, total], { preAggregated: true, groupKey: ['status'] });
    expect(codes(grouped)).not.toContain('histogram');
    expect(codes(prof([fp('m', 'measure', { distinctCount: 1 })]))).not.toContain('histogram');
  });

  it('bars with a line: an amount as bars and a rate as a line on the right, 86 on time', () => {
    const hours = fp('t', 'time', {
      distinctCount: 24,
      dates: { min: START, max: START + 23 * HOUR, minuteAligned: true }
    });
    const profile = prof([hours, total, rate], { preAggregated: true, groupKey: ['t'] });
    const rec = byCode(profile, 'bars-with-line');
    expect(rec).toMatchObject({ score: 86, title: 'total and durationMs per hour' });
    expect(rec?.config).toEqual({
      chartType: 'bar',
      xAxisField: 't',
      yAxisFields: ['total', 'durationMs'],
      aggregation: 'none',
      seriesTypes: ['bar', 'line'],
      dualAxis: { rightAxisIndices: [1] },
      dateAggregation: { field: 't', interval: 'hour' }
    });
    expect(codes(profile).slice(0, 2)).toEqual(['time-trend', 'bars-with-line']);
  });

  it('bars with a line: 82 on a category, and never for rows that are not grouped', () => {
    const region = fp('region', 'dimension', { distinctCount: 6 });
    const grouped = prof([region, total, rate], { preAggregated: true, groupKey: ['region'] });
    const rec = byCode(grouped, 'bars-with-line');
    expect(rec?.score).toBe(82);
    expect(rec?.config).toMatchObject({
      chartType: 'bar',
      xAxisField: 'region',
      sortBy: { field: 'value', direction: 'desc' }
    });
    expect(codes(grouped).slice(0, 2)).toEqual(['category-rank', 'bars-with-line']);
    expect(codes(prof([region, total, rate]))).not.toContain('bars-with-line');
    const amountsOnly = prof([region, total], { preAggregated: true, groupKey: ['region'] });
    expect(codes(amountsOnly)).not.toContain('bars-with-line');
  });

  it('heatmap: a grouped pair of dimensions, below the grouped bars for a split of 8 or fewer', () => {
    const pair = (a: number, b: number) =>
      prof(
        [
          fp('a', 'dimension', { distinctCount: a }),
          fp('b', 'dimension', { distinctCount: b }),
          total
        ],
        { preAggregated: true, groupKey: ['a', 'b'] }
      );
    expect(codes(pair(24, 7))).toEqual(['two-key-group', 'heatmap']);
    const rec = first(pair(12, 10));
    expect(rec).toMatchObject({ score: 84, title: 'total by a and b' });
    expect(rec?.config).toEqual({
      chartType: 'heatmap',
      xAxisField: 'a',
      yCategoryField: 'b',
      yAxisFields: ['total'],
      aggregation: 'none'
    });
    expect(rec?.reason.facts).toMatchObject({ xValues: 12, yValues: 10, grouped: false });
    expect(codes(pair(51, 10))).not.toContain('heatmap');
    expect(codes(pair(1, 10))).not.toContain('heatmap');
  });

  it('weekday × hour: the row count of 500 rows or more over 14 days or more', () => {
    const t = fp('t', 'time', {
      dates: { min: START, max: START + 14 * DAY, minuteAligned: false }
    });
    const rec = byCode(prof([t], { rowCount: 500 }), 'weekday-hour');
    expect(rec).toMatchObject({ score: 62, title: 'Rows by weekday and hour of t' });
    expect(rec?.config).toEqual({
      chartType: 'heatmap',
      xAxisField: 't',
      yAxisFields: ['t'],
      aggregation: 'count',
      heatmapMode: 'weekday-hour'
    });
    expect(codes(prof([t], { rowCount: 499 }))).not.toContain('weekday-hour');
    const short = fp('t', 'time', {
      dates: { min: START, max: START + 13 * DAY, minuteAligned: false }
    });
    expect(codes(prof([short], { rowCount: 5000 }))).not.toContain('weekday-hour');
  });

  it('box plot: a rate by a dimension of 2 to 12 values with 20 rows per value', () => {
    const level = fp('level', 'dimension', { distinctCount: 4 });
    const rec = byCode(prof([level, rate], { rowCount: 80 }), 'spread');
    expect(rec).toMatchObject({ score: 64, title: 'Spread of durationMs by level' });
    expect(rec?.config).toEqual({
      chartType: 'boxplot',
      xAxisField: 'level',
      yAxisFields: ['durationMs'],
      aggregation: 'none'
    });
    expect(codes(prof([level, rate], { rowCount: 79 }))).not.toContain('spread');
    expect(codes(prof([level, total], { rowCount: 400 }))).not.toContain('spread');
    const wide = fp('city', 'dimension', { distinctCount: 13 });
    expect(codes(prof([wide, rate], { rowCount: 4000 }))).not.toContain('spread');
  });

  it('never suggests a 100% stacked chart', () => {
    const status = fp('status', 'dimension', { distinctCount: 4 });
    const profile = prof([fp('t', 'time'), status, total], { longForm: true });
    for (const { config } of recommendCharts(profile).recommendations) {
      expect(config.stackMode).toBeUndefined();
    }
  });

  it('warns about a histogram measure as a number, not about its many values as labels', () => {
    const wide = fp('total', 'measure', { distinctCount: 900, inexact: true });
    expect(recommendCharts(prof([wide])).warnings).toEqual([
      { code: 'inexact-values', facts: { field: 'total' } }
    ]);
  });
});

let seed = 42;
/** A fixed sequence of numbers in [0, 1), so each fixture is the same on every run. */
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

describe('fixtures of the 2.3.0 chart kinds', () => {
  it('9. a $group with no key and three totals: three numbers, first', () => {
    const rows = [{ _id: null, revenue: 18_240.5, orders: 312, avgBasket: 58.46 }];
    expect(first(profileResult(rows))?.config).toEqual({
      chartType: 'kpi',
      xAxisField: '',
      yAxisFields: ['revenue', 'orders', 'avgBasket'],
      aggregation: 'none'
    });
  });

  it('10. a SQL GROUP BY of 12 countries and 10 products: a heatmap first', () => {
    const countries = ['DE', 'US', 'GB', 'FR', 'NL', 'ES', 'IT', 'PL', 'SE', 'JP', 'BR', 'IN'];
    const products = 'abcdefghij'.split('').map((c) => `product ${c}`);
    const rows = countries.flatMap((country, i) =>
      products.map((product, j) => ({ country, product, revenue: 100 + i * 31 + j * 7 }))
    );
    expect(first(profileResult(rows))?.config).toEqual({
      chartType: 'heatmap',
      xAxisField: 'country',
      yCategoryField: 'product',
      yAxisFields: ['revenue'],
      aggregation: 'none'
    });
  });

  it('11. three weeks of raw events: a box plot of the duration, and a weekday and hour heatmap', () => {
    seed = 42;
    const rows = Array.from({ length: 2000 }, () => ({
      ts: new Date(START + Math.floor(rand() * 21 * DAY)).toISOString(),
      level: ['info', 'warn', 'error', 'debug'][Math.floor(rand() * 4)],
      durationMs: 5 + Math.round(rand() * 400)
    }));
    const recs = recommendCharts(profileResult(rows)).recommendations;
    const configOf = (code: string) => recs.find((r) => r.reason.code === code)?.config;
    expect(configOf('spread')).toEqual({
      chartType: 'boxplot',
      xAxisField: 'level',
      yAxisFields: ['durationMs'],
      aggregation: 'none'
    });
    // Five charts score above it, so the weekday heatmap (62) is the sixth and is left out.
    expect(recs).toHaveLength(5);
    expect(configOf('weekday-hour')).toBeUndefined();
    const plain = rows.map(({ ts, durationMs }) => ({ ts, durationMs }));
    expect(codes(profileResult(plain))).toEqual(['time-trend', 'weekday-hour', 'histogram']);
  });
});
