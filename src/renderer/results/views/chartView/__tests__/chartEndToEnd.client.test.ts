import { buildChartData } from '@renderer/results/views/chartView/chartData/chartData';
import { parseDate } from '@renderer/results/views/chartView/chartData/chartDates';
import { intervalFor } from '@renderer/results/views/chartView/chartDraft';
import { chartFieldKinds, chartFieldList } from '@renderer/results/views/chartView/chartFields';
import { noteWords } from '@renderer/results/views/chartView/chartWords';
import { profileResult } from '@shared/chart/chartProfile';
import { parseIsoDate } from '@shared/chart/chartProfileScan';
import { recommendCharts } from '@shared/chart/chartRecommend';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it } from 'vitest';

/**
 * The chart from rows to drawn data, as the app builds it: the profile reads the rows, the first
 * suggestion gives the config, and the chart data reads the rows with the profile's field kinds.
 * Each case holds a finding of the 2.3.0 review with its exact input.
 */
function firstChart(rows: unknown[]) {
  const profile = profileResult(rows);
  const { recommendations, warnings } = recommendCharts(profile);
  const config = recommendations[0]?.config as ChartConfig;
  const kinds = chartFieldKinds(chartFieldList(profile));
  return { profile, config, warnings, data: buildChartData(rows, config, kinds) };
}

describe('a date with a short offset', () => {
  const rows = [
    { ts: '2026-01-01 12:00:00+02', total: 10 },
    { ts: '2026-01-02 12:00:00+02', total: 20 },
    { ts: '2026-01-03 12:00:00+02', total: 30 }
  ];

  it('is a date to the profile and to the chart, and the chart keeps every row', () => {
    const { profile, config, data } = firstChart(rows);
    expect(profile.fields.find((f) => f.path === 'ts')?.role).toBe('time');
    expect(config.xAxisField).toBe('ts');
    const drawn = data.series.flatMap((s) => s.values).reduce((a, b) => (a ?? 0) + (b ?? 0), 0);
    expect(drawn).toBe(60);
  });

  it('gives one instant to the profile and to the chart', () => {
    for (const text of [
      '2026-01-01 12:00:00+02',
      '2026-01-01T12:00:00+0200',
      '2026-01-01T10:00:00.250Z',
      '2026-01-01 12:00'
    ]) {
      expect(parseDate(text)?.getTime()).toBe(parseIsoDate(text));
    }
  });

  it('reads a time with no zone, and a day alone, as local time in both', () => {
    expect(parseIsoDate('2026-01-01 23:30:00')).toBe(new Date(2026, 0, 1, 23, 30).getTime());
    expect(parseIsoDate('2026-01-01')).toBe(new Date(2026, 0, 1).getTime());
    expect(parseDate('2026-01-01')?.getTime()).toBe(new Date(2026, 0, 1).getTime());
    // A day alone is the local day, so its bucket is that day in every zone.
    const day = buildChartData([{ d: '2026-01-01', v: 1 }], {
      chartType: 'bar',
      xAxisField: 'd',
      yAxisFields: ['v'],
      aggregation: 'sum',
      dateAggregation: { field: 'd', interval: 'day' }
    });
    expect(day.labels).toEqual(['2026-01-01']);
  });

  it('keeps the parse of text that is not ISO', () => {
    expect(parseDate('Jan 5, 2026')?.getFullYear()).toBe(2026);
    expect(parseDate('not a date')).toBeNull();
  });
});

describe('group keys keep the type of the value', () => {
  const bars = (rows: unknown[], over: Partial<ChartConfig> = {}) =>
    buildChartData(rows, {
      chartType: 'bar',
      xAxisField: 'x',
      yAxisFields: ['v'],
      aggregation: 'sum',
      groupByFields: ['g'],
      ...over
    });

  it('splits a number 1 and a text "1" into two groups, the second named "1 (2)"', () => {
    const data = bars([
      { x: 'a', g: 1, v: 10 },
      { x: 'a', g: '1', v: 20 }
    ]);
    expect(data.series.map((s) => [s.name, s.values])).toEqual([
      ['1', [10]],
      ['1 (2)', [20]]
    ]);
  });

  it('keeps a Long and a number of the same value in one group', () => {
    const data = bars([
      { x: 'a', g: { $numberLong: '5' }, v: 10 },
      { x: 'a', g: 5, v: 20 }
    ]);
    expect(data.series.map((s) => [s.name, s.values])).toEqual([['5', [30]]]);
  });

  it('names an object or an array group by its JSON, so two objects are two groups', () => {
    const data = bars([
      { x: 'a', g: { k: 1 }, v: 10 },
      { x: 'a', g: { k: 2 }, v: 20 },
      { x: 'a', g: [1, 2], v: 5 }
    ]);
    expect(data.series.map((s) => [s.name, s.values])).toEqual([
      ['[1,2]', [5]],
      ['{"k":1}', [10]],
      ['{"k":2}', [20]]
    ]);
  });

  it('names an object on X by its JSON, and keeps a number 1 and a text "1" on X as one category', () => {
    const data = bars(
      [
        { x: { k: 1 }, v: 10 },
        { x: { k: 2 }, v: 20 },
        { x: 1, v: 1 },
        { x: '1', v: 2 }
      ],
      { groupByFields: [] }
    );
    expect(data.labels).toEqual(['1', '{"k":1}', '{"k":2}']);
    expect(data.series[0]?.values).toEqual([3, 10, 20]);
  });
});

describe('numbers and numeric text in one field', () => {
  const REGIONS = ['north', 'south', 'west'];
  const rowsWith = (last: unknown) => [
    ...Array.from({ length: 99 }, (_, i) => ({ region: REGIONS[i % 3], total: 1 + (i % 3) })),
    { region: 'north', total: last }
  ];
  const sumOf = (data: { series: { values: (number | null)[] }[] }) =>
    data.series.flatMap((s) => s.values).reduce<number>((a, b) => a + (b ?? 0), 0);
  // The review's input: 1, 2 and 3 over 99 rows sum to 198, so the 100 rows hold 298.
  const NATIVE_SUM = 198;

  it('reads the text "100" beside 99 numbers, and the first chart sums all 100 rows', () => {
    const { profile, config, data, warnings } = firstChart(rowsWith('100'));
    const total = profile.fields.find((f) => f.path === 'total');
    expect(total?.shares.numericText).toBeGreaterThan(0);
    expect(config.yAxisFields).toContain('total');
    expect(config.aggregation).toBe('sum');
    expect(sumOf(data)).toBe(298);
    expect(warnings).toContainEqual({ code: 'numeric-text', facts: { field: 'total' } });
  });

  it('keeps a text with a leading zero as text', () => {
    const { profile, data } = firstChart(rowsWith('0100'));
    expect(profile.fields.find((f) => f.path === 'total')?.shares.numericText).toBe(0);
    expect(sumOf(data)).toBe(NATIVE_SUM);
  });

  it('marks long digits in text as values the chart rounds', () => {
    const { profile } = firstChart(rowsWith('12345678901234567890'));
    const total = profile.fields.find((f) => f.path === 'total');
    expect(total?.shares.numericText).toBeGreaterThan(0);
    expect(total?.inexact).toBe(true);
  });
});

describe('a field whose name names a measure', () => {
  const oid = (i: number) => ({ $oid: (0x65a000000000000000000000n + BigInt(i)).toString(16) });
  const rowsWith = (amount: (i: number) => number) =>
    Array.from({ length: 30 }, (_, i) => ({
      _id: oid(i),
      category: i % 2 === 0 ? 'books' : 'games',
      amount: amount(i)
    }));
  const sumOf = (data: { series: { values: (number | null)[] }[] }) =>
    data.series.flatMap((s) => s.values).reduce<number>((a, b) => a + (b ?? 0), 0);

  it('is a measure when its values run 1 to 30, and the first chart sums it', () => {
    const { profile, config, data } = firstChart(rowsWith((i) => i + 1));
    const amount = profile.fields.find((f) => f.path === 'amount');
    expect(amount?.sequence).toBe(true);
    expect(amount?.role).toBe('measure');
    expect(config.yAxisFields).toEqual(['amount']);
    expect(config.aggregation).toBe('sum');
    expect(sumOf(data)).toBe(465);
  });

  it('is a measure when its values are 10 and 20 by turns, and the first chart sums it', () => {
    const { profile, config, data } = firstChart(rowsWith((i) => (i % 2 === 0 ? 10 : 20)));
    expect(profile.fields.find((f) => f.path === 'amount')?.role).toBe('measure');
    expect(config.yAxisFields).toEqual(['amount']);
    expect(config.aggregation).toBe('sum');
    expect(sumOf(data)).toBe(450);
  });

  it('is still an ID when its name is an ID name or its values are ObjectIds', () => {
    const named = profileResult(
      Array.from({ length: 30 }, (_, i) => ({ amount_id: i + 1, category: `c${i % 2}` }))
    );
    expect(named.fields.find((f) => f.path === 'amount_id')?.role).toBe('id');
    const shaped = profileResult(
      Array.from({ length: 30 }, (_, i) => ({ amount: oid(i).$oid, category: `c${i % 2}` }))
    );
    expect(shaped.fields.find((f) => f.path === 'amount')?.role).toBe('id');
  });
});

describe('the dates of a grouped result keep a bucket each', () => {
  // A grouped result: each time is unique and on a whole minute, and the total beside it.
  const rows = [
    { ts: '2026-01-01T12:00:00Z', total: 10 },
    { ts: '2026-01-01T12:01:00Z', total: 20 },
    { ts: '2026-01-31T12:00:00Z', total: 30 }
  ];

  it('draws every value: no interval puts two of the dates in one bucket', () => {
    const { profile, config, data } = firstChart(rows);
    expect(profile.preAggregated).toBe(true);
    expect(config.aggregation).toBe('none');
    expect(config.dateAggregation).toBeUndefined();
    expect(data.series.flatMap((s) => s.values).sort()).toEqual([10, 20, 30]);
    expect(intervalFor(profile, 'ts')).toBeUndefined();
  });

  it('takes a finer interval when the one the span picks merges two dates', () => {
    // Over 2 months the span picks a week, but two dates share 1 January; hours keep them apart.
    const profile = profileResult([
      { ts: '2026-01-01T12:00:00Z', total: 10 },
      { ts: '2026-01-01T18:00:00Z', total: 20 },
      { ts: '2026-03-01T12:00:00Z', total: 30 }
    ]);
    expect(profile.preAggregated).toBe(true);
    expect(intervalFor(profile, 'ts')).toBe('hour');
    const { config } = firstChart([
      { ts: '2026-01-01T12:00:00Z', total: 10 },
      { ts: '2026-01-01T18:00:00Z', total: 20 },
      { ts: '2026-03-01T12:00:00Z', total: 30 }
    ]);
    expect(config.dateAggregation).toEqual({ field: 'ts', interval: 'hour' });
  });

  it('notes a bucket where Value meets several rows, in an old saved chart too', () => {
    const saved: ChartConfig = {
      chartType: 'line',
      xAxisField: 'ts',
      yAxisFields: ['total'],
      aggregation: 'none',
      dateAggregation: { field: 'ts', interval: 'day' }
    };
    const data = buildChartData(rows, saved);
    const note = data.notes?.find((n) => n.code === 'values-merged');
    expect(note).toEqual({ code: 'values-merged', facts: { buckets: 1, rows: 2, dates: true } });
    expect(noteWords(note!)).toBe(
      'Value shows the first of several rows in 1 bucket, up to 2 rows in one. Pick Sum or Average, or a finer interval.'
    );
    expect(buildChartData(rows, { ...saved, aggregation: 'sum' }).notes).toBeUndefined();
  });

  it('notes it on a category axis, a split chart and a heatmap', () => {
    const byRegion = [
      { region: 'north', kind: 'a', total: 1 },
      { region: 'north', kind: 'a', total: 2 },
      { region: 'north', kind: 'b', total: 3 },
      { region: 'south', kind: 'a', total: 4 },
      { region: 'south', kind: 'a', total: 5 },
      { region: 'south', kind: 'a', total: 6 }
    ];
    const bars = buildChartData(byRegion, {
      chartType: 'bar',
      xAxisField: 'region',
      yAxisFields: ['total'],
      aggregation: 'none'
    });
    expect(bars.notes).toContainEqual({
      code: 'values-merged',
      facts: { buckets: 2, rows: 3, dates: false }
    });
    expect(noteWords(bars.notes![0]!)).toBe(
      'Value shows the first of several rows in 2 buckets, up to 3 rows in one. Pick Sum or Average.'
    );
    const split = buildChartData(byRegion, {
      chartType: 'bar',
      xAxisField: 'region',
      yAxisFields: ['total'],
      groupByFields: ['kind'],
      aggregation: 'none'
    });
    expect(split.notes).toContainEqual({
      code: 'values-merged',
      facts: { buckets: 2, rows: 3, dates: false }
    });
    const heat = buildChartData(byRegion, {
      chartType: 'heatmap',
      xAxisField: 'region',
      yCategoryField: 'kind',
      yAxisFields: ['total'],
      aggregation: 'none'
    });
    expect(heat.notes).toContainEqual({
      code: 'values-merged',
      facts: { buckets: 2, rows: 3, dates: false }
    });
  });
});
