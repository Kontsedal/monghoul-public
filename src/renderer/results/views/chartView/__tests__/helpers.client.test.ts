import { formatDateByInterval } from '@renderer/results/views/chartView/chartData/chartDates';
import {
  aggregateChartData,
  applyAggregation,
  extractRawValue,
  formatNumber,
  getValueAtPath,
  sameChartConfig,
  scatterChartData
} from '@renderer/results/views/chartView/helpers';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it } from 'vitest';

describe('extractRawValue', () => {
  it('returns primitives as-is', () => {
    expect(extractRawValue(42)).toBe(42);
    expect(extractRawValue('hello')).toBe('hello');
    expect(extractRawValue(null)).toBeNull();
  });

  it('extracts $oid', () => {
    expect(extractRawValue({ $oid: 'abc' })).toBe('abc');
  });

  it('extracts $numberLong', () => {
    expect(extractRawValue({ $numberLong: '999' })).toBe('999');
  });

  it('extracts $date', () => {
    expect(extractRawValue({ $date: '2024-01-01' })).toBe('2024-01-01');
  });
});

describe('getValueAtPath', () => {
  const obj = { a: { b: { c: 42 } }, arr: [10, 20, 30] };

  it('traverses nested path', () => {
    expect(getValueAtPath(obj, 'a.b.c')).toBe(42);
  });

  it('traverses arrays', () => {
    expect(getValueAtPath(obj, 'arr.1')).toBe(20);
  });

  it('returns undefined for missing path', () => {
    expect(getValueAtPath(obj, 'x.y.z')).toBeUndefined();
  });

  it('handles null input', () => {
    expect(getValueAtPath(null, 'a')).toBeUndefined();
  });
});

describe('applyAggregation', () => {
  const vals = [10, 20, 30, 40, 50];

  it('sums values', () => {
    expect(applyAggregation(vals, 'sum')).toBe(150);
  });

  it('averages values', () => {
    expect(applyAggregation(vals, 'avg')).toBe(30);
  });

  it('counts values', () => {
    expect(applyAggregation(vals, 'count')).toBe(5);
  });

  it('finds min', () => {
    expect(applyAggregation(vals, 'min')).toBe(10);
  });

  it('finds max', () => {
    expect(applyAggregation(vals, 'max')).toBe(50);
  });

  it('finds the min and the max of 500,000 values in one bucket', () => {
    // A spread of every value as an argument throws a RangeError past the stack's limit.
    const many = Array.from({ length: 500_000 }, (_, i) => i - 7);
    expect(applyAggregation(many, 'min')).toBe(-7);
    expect(applyAggregation(many, 'max')).toBe(499_992);
  });

  it('returns first value for none', () => {
    expect(applyAggregation(vals, 'none')).toBe(10);
  });

  it('returns 0 for empty array', () => {
    expect(applyAggregation([], 'sum')).toBe(0);
  });
});

describe('aggregateChartData — a SQL date', () => {
  it('buckets a space-separated date by its local day', () => {
    const result = aggregateChartData(
      [
        { at: '2026-08-01 10:00:00', n: 1 },
        { at: '2026-08-01 23:00:00', n: 2 }
      ],
      'at',
      ['n'],
      'sum',
      { field: 'at', interval: 'day' }
    );
    expect(result.labels).toEqual(['2026-08-01']);
    expect(result.series[0]!.values).toEqual([3]);
  });
});

describe('formatDateByInterval', () => {
  const date = new Date('2024-03-15T14:30:00Z');

  it('formats by day', () => {
    const result = formatDateByInterval(date, 'day');
    expect(result).toContain('2024');
    expect(result).toContain('03');
    expect(result).toContain('15');
  });

  it('formats by month', () => {
    const result = formatDateByInterval(date, 'month');
    expect(result).toContain('2024');
  });

  it('formats by year', () => {
    const result = formatDateByInterval(date, 'year');
    expect(result).toBe('2024');
  });

  it('formats by hour', () => {
    const result = formatDateByInterval(date, 'hour');
    expect(result.length).toBeGreaterThan(0);
  });
});

describe('formatNumber', () => {
  it('formats small numbers', () => {
    expect(formatNumber(42)).toBe('42');
  });

  it('formats billions as B', () => {
    expect(formatNumber(1_234_567_890)).toBe('1.2B');
    expect(formatNumber(-2_500_000_000)).toBe('-2.5B');
  });

  it('formats thousands with K', () => {
    const result = formatNumber(1500);
    expect(result).toContain('K');
  });

  it('formats millions with M', () => {
    const result = formatNumber(2500000);
    expect(result).toContain('M');
  });

  it('handles 0', () => {
    expect(formatNumber(0)).toBe('0');
  });

  it('handles decimals', () => {
    const result = formatNumber(Math.PI);
    expect(result).toContain('3'); // locale-dependent separator
  });
});

describe('aggregateChartData', () => {
  const data = [
    { category: 'A', value: 10 },
    { category: 'B', value: 20 },
    { category: 'A', value: 30 },
    { category: 'B', value: 40 }
  ];

  it('aggregates by category with sum', () => {
    const result = aggregateChartData(data, 'category', ['value'], 'sum');
    expect(result.labels).toContain('A');
    expect(result.labels).toContain('B');
    expect(result.series.length).toBeGreaterThan(0);
    const aIdx = result.labels.indexOf('A');
    const bIdx = result.labels.indexOf('B');
    expect(result.series[0]!.values[aIdx]).toBe(40);
    expect(result.series[0]!.values[bIdx]).toBe(60);
  });

  it('aggregates with count', () => {
    const result = aggregateChartData(data, 'category', ['value'], 'count');
    const aIdx = result.labels.indexOf('A');
    expect(result.series[0]!.values[aIdx]).toBe(2);
  });

  it('handles empty data', () => {
    const result = aggregateChartData([], 'category', ['value'], 'sum');
    expect(result.labels).toEqual([]);
  });
});

// The branches the cases above do not reach
//
// The chart pipeline's grouping, sort-by-value and Top-N arms were all unexecuted, as were four
// of the six date intervals. Every one of them is a checkbox in the advanced wizard, so a
// regression there draws the wrong series or the wrong bucket — silently, since nothing throws.

describe('extractRawValue — the canonical $date form', () => {
  it('turns a {$numberLong} $date into an ISO string', () => {
    // What the driver sends for a date outside the relaxed-EJSON window. Left as an object it
    // would reach the axis as "[object Object]".
    expect(extractRawValue({ $date: { $numberLong: '1700000000000' } })).toBe(
      new Date(1700000000000).toISOString()
    );
  });

  // The renderer's own reader threw a RangeError here, from `toISOString`, and the chart showed
  // "Chart rendering failed". The shared reader gives the digits, so the row is a category.
  it('gives the digits of a {$numberLong} $date past the date range, and does not throw', () => {
    const docs = [{ at: { $date: { $numberLong: '9e99' } }, n: 1 }];
    expect(extractRawValue(docs[0]!.at)).toBe('9e99');
    expect(aggregateChartData(docs, 'at', ['n'], 'sum').labels).toEqual(['9e99']);
    expect(
      aggregateChartData(docs, 'at', ['n'], 'sum', { field: 'at', interval: 'day' }).labels
    ).toEqual([]);
  });
});

describe('formatDateByInterval — the remaining intervals', () => {
  const date = new Date(2026, 7, 23, 14, 30); // 23 Aug 2026, local time

  it('formats by week as an ISO week number', () => {
    expect(formatDateByInterval(date, 'week')).toMatch(/^2026-W\d{2}$/);
  });

  it('labels a week with its ISO week-year, not the calendar year', () => {
    expect(formatDateByInterval(new Date(2018, 0, 1), 'week')).toBe('2018-W01');
    // A Monday in December that starts week 1 of the next year.
    expect(formatDateByInterval(new Date(2018, 11, 31), 'week')).toBe('2019-W01');
    // A Friday in January that ends the last week of the year before.
    expect(formatDateByInterval(new Date(2021, 0, 1), 'week')).toBe('2020-W53');
  });

  it('keeps the first and the last week of a year in two buckets', () => {
    const docs = [
      { at: new Date(2018, 0, 1, 12).toISOString(), n: 1 },
      { at: new Date(2018, 11, 31, 12).toISOString(), n: 2 },
      { at: new Date(2019, 0, 2, 12).toISOString(), n: 4 }
    ];
    const result = aggregateChartData(docs, 'at', ['n'], 'sum', { field: 'at', interval: 'week' });
    expect(result.labels[0]).toBe('2018-W01');
    expect(result.labels.at(-1)).toBe('2019-W01');
    expect(result.series[0]!.values[0]).toBe(1);
    expect(result.series[0]!.values.at(-1)).toBe(6);
  });

  it('formats by quarter', () => {
    expect(formatDateByInterval(date, 'quarter')).toBe('2026-Q3');
    expect(formatDateByInterval(new Date(2026, 0, 5), 'quarter')).toBe('2026-Q1');
    expect(formatDateByInterval(new Date(2026, 11, 5), 'quarter')).toBe('2026-Q4');
  });

  it('falls back to the full ISO string for an interval it does not know', () => {
    expect(formatDateByInterval(date, 'decade' as never)).toBe(date.toISOString());
  });
});

describe('aggregateChartData — date buckets', () => {
  /** Two readings in the same hour on one day, and one the next day. */
  const docs = [
    { at: new Date(2026, 7, 23, 10, 15).toISOString(), n: 1 },
    { at: new Date(2026, 7, 23, 10, 45).toISOString(), n: 2 },
    { at: new Date(2026, 7, 24, 9, 0).toISOString(), n: 4 }
  ];

  const bucket = (interval: string) =>
    aggregateChartData(docs, 'at', ['n'], 'sum', { field: 'at', interval: interval as never });

  it('buckets by hour, collapsing the two readings in the same hour', () => {
    const result = bucket('hour');
    // 10:00 to 09:00 the next day is 24 hours, and the 22 between them hold no rows. A sum of
    // no rows is 0.
    expect(result.labels).toHaveLength(24);
    expect(result.labels[0]).toBe('2026-08-23 10:00');
    expect(result.labels.at(-1)).toBe('2026-08-24 09:00');
    expect(result.series[0]!.values).toEqual([3, ...Array(22).fill(0), 4]);
  });

  it('buckets by day', () => {
    const result = bucket('day');
    expect(result.labels).toEqual(['2026-08-23', '2026-08-24']);
    expect(result.series[0]!.values).toEqual([3, 4]);
  });

  it('buckets by ISO week, which starts on Monday', () => {
    // The two fixture days straddle a Monday, so they are two buckets — that IS the contract
    // (`aggregateDateByInterval` walks back to Monday, treating Sunday as the week's end).
    expect(bucket('week').labels).toEqual(['2026-W34', '2026-W35']);

    const sameWeek = [
      { at: new Date(2026, 7, 24).toISOString(), n: 1 }, // Monday
      { at: new Date(2026, 7, 26).toISOString(), n: 2 }, // Wednesday
      { at: new Date(2026, 7, 30).toISOString(), n: 4 } // Sunday, still that week
    ];
    const result = aggregateChartData(sameWeek, 'at', ['n'], 'sum', {
      field: 'at',
      interval: 'week'
    });
    expect(result.labels).toEqual(['2026-W35']);
    expect(result.series[0]!.values).toEqual([7]);
  });

  it('buckets by month, quarter and year', () => {
    expect(bucket('month').labels).toEqual(['2026-08']);
    expect(bucket('quarter').labels).toEqual(['2026-Q3']);
    expect(bucket('year').labels).toEqual(['2026']);
    expect(bucket('year').series[0]!.values).toEqual([7]);
  });

  it('skips a document whose x value is not a date at all', () => {
    const result = aggregateChartData([...docs, { at: 'not a date', n: 99 }], 'at', ['n'], 'sum', {
      field: 'at',
      interval: 'day'
    });
    expect(result.series[0]!.values).toEqual([3, 4]);
  });

  it('fills the empty buckets between the first and the last date, so the axis is even', () => {
    const sparse = [
      { at: new Date(2026, 7, 1, 12).toISOString(), n: 1 },
      { at: new Date(2026, 7, 4, 12).toISOString(), n: 4 }
    ];
    const byDay = (aggregation: 'sum' | 'count' | 'avg') =>
      aggregateChartData(sparse, 'at', ['n'], aggregation, { field: 'at', interval: 'day' });
    expect(byDay('sum').labels).toEqual(['2026-08-01', '2026-08-02', '2026-08-03', '2026-08-04']);
    // A sum or a count of an empty bucket is 0; an average of one is a gap.
    expect(byDay('sum').series[0]!.values).toEqual([1, 0, 0, 4]);
    expect(byDay('count').series[0]!.values).toEqual([1, 0, 0, 1]);
    expect(byDay('avg').series[0]!.values).toEqual([1, null, null, 4]);
  });

  it('fills across a year end, for months and for ISO weeks', () => {
    const across = (from: Date, to: Date, interval: 'month' | 'week') =>
      aggregateChartData(
        [
          { at: from.toISOString(), n: 1 },
          { at: to.toISOString(), n: 1 }
        ],
        'at',
        ['n'],
        'sum',
        { field: 'at', interval }
      ).labels;
    expect(across(new Date(2025, 10, 15), new Date(2026, 1, 15), 'month')).toEqual([
      '2025-11',
      '2025-12',
      '2026-01',
      '2026-02'
    ]);
    expect(across(new Date(2018, 11, 24, 12), new Date(2019, 0, 7, 12), 'week')).toEqual([
      '2018-W52',
      '2019-W01',
      '2019-W02'
    ]);
  });

  it('does not fill past 2,000 buckets, and keeps only the buckets with rows', () => {
    // 100 days by the hour is 2,400 buckets.
    const far = [
      { at: new Date(2026, 0, 1, 12).toISOString(), n: 1 },
      { at: new Date(2026, 3, 11, 12).toISOString(), n: 2 }
    ];
    const result = aggregateChartData(far, 'at', ['n'], 'sum', { field: 'at', interval: 'hour' });
    expect(result.labels).toHaveLength(2);
    expect(result.series[0]!.values).toEqual([1, 2]);
  });

  it('leaves date buckets in chronological order even when sortBy asks otherwise', () => {
    // Sorting a time axis by value would scramble it, so the sort arm is skipped for dates.
    const result = aggregateChartData(
      docs,
      'at',
      ['n'],
      'sum',
      { field: 'at', interval: 'day' },
      undefined,
      { field: 'value', direction: 'desc' }
    );
    expect(result.labels).toEqual(['2026-08-23', '2026-08-24']);
  });
});

describe('aggregateChartData — sortBy.field', () => {
  /**
   * `field` was written into every stored config and never read: this sorted by the first series
   * whatever it said, and both writers hardcoded `'value'`. Three values work now, and the
   * fallback matters as much as the two new ones — a saved chart tab must sort as it always did.
   */
  const docs = [
    { city: 'Zurich', sales: 10, returns: 9 },
    { city: 'Amsterdam', sales: 30, returns: 1 },
    { city: 'Munich', sales: 20, returns: 5 }
  ];

  const sorted = (field: string, direction: 'asc' | 'desc', yFields = ['sales']) =>
    aggregateChartData(docs, 'city', yFields, 'sum', undefined, undefined, { field, direction });

  it("ranks by the first series' value for 'value'", () => {
    expect(sorted('value', 'desc').labels).toEqual(['Amsterdam', 'Munich', 'Zurich']);
    expect(sorted('value', 'asc').labels).toEqual(['Zurich', 'Munich', 'Amsterdam']);
  });

  it("ranks by the category name for 'label'", () => {
    // The order a value cannot produce: alphabetical is unrelated to size, and here it is the
    // exact reverse of the ascending-by-value order.
    expect(sorted('label', 'asc').labels).toEqual(['Amsterdam', 'Munich', 'Zurich']);
    expect(sorted('label', 'desc').labels).toEqual(['Zurich', 'Munich', 'Amsterdam']);
  });

  it('ranks by a named y-field rather than the first one', () => {
    // `returns` orders the cities the opposite way from `sales`, so a result that matches
    // `sales` would mean the field was ignored.
    const result = sorted('returns', 'desc', ['sales', 'returns']);

    expect(result.labels).toEqual(['Zurich', 'Munich', 'Amsterdam']);
    // Every series is re-ordered with the labels, not just the one that was ranked.
    expect(result.series.find((s) => s.name === 'sales')?.values).toEqual([10, 20, 30]);
    expect(result.series.find((s) => s.name === 'returns')?.values).toEqual([9, 5, 1]);
  });

  it('falls back to the first series for a field it does not recognise', () => {
    // The compatibility case. A config written before the key was read carries `'value'`, and a
    // config written by some older path may carry anything; neither may fail to sort.
    expect(sorted('a field that is not there', 'desc').labels).toEqual([
      'Amsterdam',
      'Munich',
      'Zurich'
    ]);
  });
});

describe('aggregateChartData — grouping', () => {
  const docs = [
    { region: 'EU', product: 'a', sales: 10, units: 1 },
    { region: 'EU', product: 'b', sales: 20, units: 2 },
    { region: 'US', product: 'a', sales: 30, units: 3 },
    { region: 'US', product: 'b', sales: 40, units: 4 }
  ];

  it('makes one series per group, named by the group key', () => {
    const result = aggregateChartData(docs, 'product', ['sales'], 'sum', undefined, ['region']);

    expect(result.labels).toEqual(['a', 'b']);
    expect(result.series).toEqual([
      { name: 'EU', values: [10, 20], measureIndex: 0 },
      { name: 'US', values: [30, 40], measureIndex: 0 }
    ]);
  });

  it('names a series "group - field" once there is more than one y field', () => {
    const result = aggregateChartData(docs, 'product', ['sales', 'units'], 'sum', undefined, [
      'region'
    ]);

    expect(result.series.map((s) => s.name)).toEqual([
      'EU - sales',
      'EU - units',
      'US - sales',
      'US - units'
    ]);
    expect(result.series[1]!.values).toEqual([1, 2]);
  });

  it('keeps two groups apart when their joined names are the same', () => {
    // ("a | b", "c") and ("a", "b | c") both read "a | b | c", and a missing value and the
    // text "(null)" both read "(null)". Each pair is two groups, so two series.
    const rows = [
      { p: 'a | b', q: 'c', x: 'k', v: 1 },
      { p: 'a', q: 'b | c', x: 'k', v: 2 },
      { p: '(null)', q: 'd', x: 'k', v: 3 },
      { q: 'd', x: 'k', v: 4 }
    ];
    const result = aggregateChartData(rows, 'x', ['v'], 'sum', undefined, ['p', 'q']);
    expect(result.series.map((s) => [s.name, s.values])).toEqual([
      ['(null) | d', [3]],
      ['(null) | d (2)', [4]],
      ['a | b | c', [1]],
      ['a | b | c (2)', [2]]
    ]);
  });

  it('marks each series with the index of its measure, for the dual axis', () => {
    const result = aggregateChartData(docs, 'product', ['sales', 'units'], 'sum', undefined, [
      'region'
    ]);
    expect(result.series.map((s) => s.measureIndex)).toEqual([0, 1, 0, 1]);
  });

  it('joins several group fields into one key', () => {
    const result = aggregateChartData(docs, 'product', ['sales'], 'sum', undefined, [
      'region',
      'product'
    ]);
    expect(result.series.map((s) => s.name)).toEqual(['EU | a', 'EU | b', 'US | a', 'US | b']);
  });

  it('labels a missing group value "(null)" rather than dropping the document', () => {
    const result = aggregateChartData(
      [...docs, { product: 'a', sales: 5 }],
      'product',
      ['sales'],
      'sum',
      undefined,
      ['region']
    );
    expect(result.series.map((s) => s.name)).toContain('(null)');
  });

  it('leaves a gap for a label a group has no rows for, under an average', () => {
    // An average of no rows has no value. A 0 there would pull a line down to the axis.
    const sparse = [
      { region: 'EU', product: 'a', sales: 10 },
      { region: 'US', product: 'b', sales: 40 }
    ];
    const result = aggregateChartData(sparse, 'product', ['sales'], 'avg', undefined, ['region']);
    expect(result.series).toEqual([
      { name: 'EU', values: [10, null], measureIndex: 0 },
      { name: 'US', values: [null, 40], measureIndex: 0 }
    ]);
  });

  it('reads 0 for a sum or a count of no rows, and a gap for the others', () => {
    // "Sum of total per day" reads 0 on a day with no orders, and a sparse daily line stays
    // whole. An average, a minimum, a maximum or a first value of no rows has no value.
    const sparse = [
      { region: 'EU', product: 'a', sales: 10 },
      { region: 'US', product: 'b', sales: 40 }
    ];
    const valuesOf = (aggregation: 'sum' | 'count' | 'avg' | 'min' | 'max' | 'none') =>
      aggregateChartData(sparse, 'product', ['sales'], aggregation, undefined, ['region'])
        .series[0]!.values;
    expect(valuesOf('sum')).toEqual([10, 0]);
    expect(valuesOf('count')).toEqual([1, 0]);
    for (const aggregation of ['avg', 'min', 'max', 'none'] as const) {
      expect(valuesOf(aggregation)).toEqual([10, null]);
    }
  });

  it('ignores a blank group-by row, which the wizard produces for an unfilled select', () => {
    const result = aggregateChartData(docs, 'product', ['sales'], 'sum', undefined, ['', '']);
    expect(result.series.map((s) => s.name)).toEqual(['sales']);
  });
});

describe('aggregateChartData — counting non-numeric y values', () => {
  it('counts a text y field as one per document', () => {
    const docs = [
      { kind: 'x', label: 'a' },
      { kind: 'x', label: 'b' },
      { kind: 'y', label: 'c' }
    ];
    const result = aggregateChartData(docs, 'kind', ['label'], 'count');
    expect(result.series[0]!.values).toEqual([2, 1]);
  });

  it('contributes nothing for a text y field under any other aggregation', () => {
    // Nothing to add: a sum of no numbers is 0, and an average of none is a gap.
    const result = aggregateChartData([{ kind: 'x', label: 'a' }], 'kind', ['label'], 'sum');
    expect(result.series[0]!.values).toEqual([0]);
    const averaged = aggregateChartData([{ kind: 'x', label: 'a' }], 'kind', ['label'], 'avg');
    expect(averaged.series[0]!.values).toEqual([null]);
  });
});

describe('aggregateChartData — sort by value and Top N', () => {
  const docs = [
    { name: 'alpha', v: 5, w: 500 },
    { name: 'beta', v: 50, w: 5 },
    { name: 'gamma', v: 25, w: 250 },
    { name: 'delta', v: 1, w: 1000 }
  ];

  it('sorts labels by the aggregated value, descending', () => {
    const result = aggregateChartData(docs, 'name', ['v'], 'sum', undefined, undefined, {
      field: 'value',
      direction: 'desc'
    });
    expect(result.labels).toEqual(['beta', 'gamma', 'alpha', 'delta']);
    expect(result.series[0]!.values).toEqual([50, 25, 5, 1]);
  });

  it('sorts ascending, and reorders EVERY series to match the new label order', () => {
    // The order comes from the FIRST series; a second series must be permuted the same way or
    // its bars end up over the wrong labels.
    const result = aggregateChartData(docs, 'name', ['v', 'w'], 'sum', undefined, undefined, {
      field: 'value',
      direction: 'asc'
    });
    expect(result.labels).toEqual(['delta', 'alpha', 'gamma', 'beta']);
    expect(result.series[0]!.values).toEqual([1, 5, 25, 50]);
    expect(result.series[1]!.values).toEqual([1000, 500, 250, 5]);
  });

  it('ranks a gap after every value, in both directions', () => {
    const sparse = [
      { name: 'a', v: 5 },
      { name: 'b', v: 'n/a' },
      { name: 'c', v: 1 }
    ];
    const rank = (direction: 'asc' | 'desc') =>
      aggregateChartData(sparse, 'name', ['v'], 'avg', undefined, undefined, {
        field: 'value',
        direction
      });
    expect(rank('desc').labels).toEqual(['a', 'c', 'b']);
    expect(rank('asc').labels).toEqual(['c', 'a', 'b']);
    expect(rank('asc').series[0]!.values).toEqual([1, 5, null]);
  });

  it('keeps alphabetical order when no sort is asked for', () => {
    const result = aggregateChartData(docs, 'name', ['v'], 'sum');
    expect(result.labels).toEqual(['alpha', 'beta', 'delta', 'gamma']);
  });

  it('keeps number order, not text order, when every label is a number', () => {
    const sizes = [{ size: 10 }, { size: 2 }, { size: 1.5 }, { size: -3 }];
    expect(aggregateChartData(sizes, 'size', ['size'], 'count').labels).toEqual([
      '-3',
      '1.5',
      '2',
      '10'
    ]);
    // One label that is not a number puts the whole axis back in text order.
    const mixed = [...sizes, { size: 'n/a' }];
    expect(aggregateChartData(mixed, 'size', ['size'], 'count').labels).toEqual([
      '-3',
      '1.5',
      '10',
      '2',
      'n/a'
    ]);
  });

  it("ranks number labels as numbers for the 'label' sort", () => {
    const sizes = [{ size: 10 }, { size: 2 }, { size: 1 }];
    const result = aggregateChartData(sizes, 'size', ['size'], 'count', undefined, undefined, {
      field: 'label',
      direction: 'desc'
    });
    expect(result.labels).toEqual(['10', '2', '1']);
  });

  it('orders number group keys as numbers', () => {
    const tiers = [
      { name: 'a', tier: 10, v: 1 },
      { name: 'a', tier: 2, v: 1 }
    ];
    const result = aggregateChartData(tiers, 'name', ['v'], 'sum', undefined, ['tier']);
    expect(result.series.map((s) => s.name)).toEqual(['2', '10']);
  });

  it('applies a data limit to the labels and to every series', () => {
    const result = aggregateChartData(
      docs,
      'name',
      ['v'],
      'sum',
      undefined,
      undefined,
      { field: 'value', direction: 'desc' },
      2
    );
    expect(result.labels).toEqual(['beta', 'gamma']);
    expect(result.series[0]!.values).toEqual([50, 25]);
  });

  it('keeps the top N by value when a limit has no sort', () => {
    // The first N labels in label order are not a top N: alpha and beta would be kept here.
    const result = aggregateChartData(
      docs,
      'name',
      ['v'],
      'sum',
      undefined,
      undefined,
      undefined,
      2
    );
    expect(result.labels).toEqual(['beta', 'gamma']);
    expect(result.series[0]!.values).toEqual([50, 25]);
  });

  it('keeps the first N dates in time order when a limit has no sort', () => {
    const days = [
      { at: new Date(2026, 7, 1, 12).toISOString(), n: 1 },
      { at: new Date(2026, 7, 2, 12).toISOString(), n: 9 },
      { at: new Date(2026, 7, 3, 12).toISOString(), n: 5 }
    ];
    const result = aggregateChartData(
      days,
      'at',
      ['n'],
      'sum',
      { field: 'at', interval: 'day' },
      undefined,
      undefined,
      2
    );
    expect(result.labels).toEqual(['2026-08-01', '2026-08-02']);
  });

  it('leaves a result shorter than the limit alone', () => {
    const result = aggregateChartData(
      docs,
      'name',
      ['v'],
      'sum',
      undefined,
      undefined,
      undefined,
      10
    );
    expect(result.labels).toHaveLength(4);
  });
});

describe('aggregateChartData — a field picked twice on the Y axis', () => {
  // Blank rows are filtered out of `yAxisFields` but not deduped. Two entries with one series name
  // would make ONE series accumulate both, twice as many values as there are labels, and
  // sort-by-value, which reads `seriesResult.values().next()` as "the first series", would get that
  // doubled array and do nothing.
  const docs = [
    { name: 'alpha', v: 5 },
    { name: 'beta', v: 50 },
    { name: 'gamma', v: 25 }
  ];

  it('keeps the two series apart instead of collapsing them into one', () => {
    const result = aggregateChartData(docs, 'name', ['v', 'v'], 'sum');

    expect(result.series).toHaveLength(2);
    expect(result.series.map((s) => s.name)).toEqual(['v', 'v (2)']);
    // One value per label in each, not six in one.
    for (const s of result.series) expect(s.values).toEqual([5, 50, 25]);
  });

  it('sorts by value again, which the collapsed series had disabled', () => {
    const result = aggregateChartData(docs, 'name', ['v', 'v'], 'sum', undefined, undefined, {
      field: 'value',
      direction: 'desc'
    });

    expect(result.labels).toEqual(['beta', 'gamma', 'alpha']);
    expect(result.series[0]!.values).toEqual([50, 25, 5]);
    expect(result.series[1]!.values).toEqual([50, 25, 5]);
  });

  it('disambiguates a duplicate inside a group as well', () => {
    const grouped = [
      { region: 'EU', name: 'alpha', v: 5 },
      { region: 'US', name: 'alpha', v: 7 }
    ];
    const result = aggregateChartData(grouped, 'name', ['v', 'v'], 'sum', undefined, ['region']);

    expect(result.series.map((s) => s.name)).toEqual([
      'EU - v',
      'EU - v (2)',
      'US - v',
      'US - v (2)'
    ]);
    expect(result.series.map((s) => s.values)).toEqual([[5], [5], [7], [7]]);
  });

  it('numbers a third copy too', () => {
    const result = aggregateChartData(docs, 'name', ['v', 'v', 'v'], 'sum');
    expect(result.series.map((s) => s.name)).toEqual(['v', 'v (2)', 'v (3)']);
  });

  it('leaves distinct fields named exactly as before', () => {
    // The disambiguation must be invisible to every config that was already correct.
    const two = [{ name: 'a', v: 1, w: 2 }];
    expect(aggregateChartData(two, 'name', ['v', 'w'], 'sum').series.map((s) => s.name)).toEqual([
      'v',
      'w'
    ]);
    const grouped = [{ region: 'EU', name: 'a', v: 1, w: 2 }];
    expect(
      aggregateChartData(grouped, 'name', ['v', 'w'], 'sum', undefined, ['region']).series.map(
        (s) => s.name
      )
    ).toEqual(['EU - v', 'EU - w']);
    expect(
      aggregateChartData(grouped, 'name', ['v'], 'sum', undefined, ['region']).series.map(
        (s) => s.name
      )
    ).toEqual(['EU']);
  });

  it('gives every series its own slot, so dual-axis indices point at real series', () => {
    // `dualAxis.rightAxisIndices` indexes the SERIES array (`buildChartOption.ts:170`), so a
    // collapsed pair left index 1 pointing at nothing.
    const result = aggregateChartData(docs, 'name', ['v', 'v'], 'sum');
    expect(result.series[1]).toBeDefined();
  });
});

/**
 * The comparison `chartView.controller.ts`'s external-config sync runs instead of `!==`. What it
 * has to get right is the shape of a real round-trip: the value crosses tRPC through
 * `chartConfigSchema`, so Zod rebuilds it in SCHEMA key order, and it is stored as JSON, so a key
 * set to `undefined` comes back absent. Both look like a change to any cheaper test.
 */
describe('sameChartConfig', () => {
  const BASE: ChartConfig = {
    chartType: 'bar',
    xAxisField: 'createdAt',
    yAxisFields: ['revenue', 'orders'],
    aggregation: 'sum',
    title: 'Revenue',
    dateAggregation: { field: 'createdAt', interval: 'day' },
    dualAxis: { rightAxisIndices: [1] },
    sortBy: { field: 'value', direction: 'desc' }
  };

  it('holds for the same reference and for two undefineds', () => {
    expect(sameChartConfig(BASE, BASE)).toBe(true);
    expect(sameChartConfig(undefined, undefined)).toBe(true);
  });

  it('holds across a re-serialized copy — the case the reference check got wrong', () => {
    expect(sameChartConfig(BASE, JSON.parse(JSON.stringify(BASE)) as ChartConfig)).toBe(true);
  });

  it('holds when the keys come back in a different order', () => {
    const reordered = Object.fromEntries(Object.entries(BASE).reverse()) as unknown as ChartConfig;
    expect(sameChartConfig(BASE, reordered)).toBe(true);
  });

  it('holds when an explicit `undefined` comes back as an absent key', () => {
    const withUndefined = { ...BASE, showTrendLine: undefined };
    expect(sameChartConfig(withUndefined, BASE)).toBe(true);
    expect(sameChartConfig(BASE, withUndefined)).toBe(true);
  });

  it('fails when one side is undefined', () => {
    expect(sameChartConfig(BASE, undefined)).toBe(false);
    expect(sameChartConfig(undefined, BASE)).toBe(false);
  });

  it('fails on a changed top-level value', () => {
    expect(sameChartConfig(BASE, { ...BASE, title: 'Orders' })).toBe(false);
    expect(sameChartConfig(BASE, { ...BASE, aggregation: 'avg' })).toBe(false);
  });

  it('fails on a changed NESTED value', () => {
    expect(
      sameChartConfig(BASE, {
        ...BASE,
        dateAggregation: { field: 'createdAt', interval: 'week' }
      })
    ).toBe(false);
    expect(sameChartConfig(BASE, { ...BASE, dualAxis: { rightAxisIndices: [0] } })).toBe(false);
  });

  it('fails on an array that changed length or order', () => {
    expect(sameChartConfig(BASE, { ...BASE, yAxisFields: ['revenue'] })).toBe(false);
    expect(sameChartConfig(BASE, { ...BASE, yAxisFields: ['orders', 'revenue'] })).toBe(false);
  });

  it('fails on a key ADDED with a real value', () => {
    expect(sameChartConfig(BASE, { ...BASE, presetId: 'top-n' })).toBe(false);
  });

  it('does not confuse an array with an object of the same indices', () => {
    const asObject = { ...BASE, yAxisFields: { 0: 'revenue', 1: 'orders' } } as never;
    expect(sameChartConfig(BASE, asObject)).toBe(false);
  });
});

// Relaxed EJSON keeps Decimal128 and Long WRAPPED while Int32 and Double arrive as plain numbers,
// so a money column reaches the chart as `{$numberDecimal: '284.90'}`. A chart that dropped every
// such point would draw a flat line at zero with a correct category axis, which looks like data
// that is zero rather than like a chart that refused it.
describe('wrapped BSON numbers', () => {
  const sales = [
    { day: 'Mon', revenue: { $numberDecimal: '284.90' }, orders: { $numberLong: '12' } },
    { day: 'Tue', revenue: { $numberDecimal: '15.10' }, orders: { $numberLong: '3' } }
  ];

  it('plots a Decimal128 field instead of zero', () => {
    const result = aggregateChartData(sales, 'day', ['revenue'], 'sum');
    expect(result.series[0]!.values).toEqual([284.9, 15.1]);
  });

  it('plots a Long field instead of zero', () => {
    const result = aggregateChartData(sales, 'day', ['orders'], 'sum');
    expect(result.series[0]!.values).toEqual([12, 3]);
  });

  // The envelope decides, not the string: with no field kinds, a text field that holds digits
  // gives no number, which is why the number is read from the document rather than parsed back
  // out of the unwrapped value. `chartFields.client.test.ts` has the profile's numeric-text kind.
  it('reads no number from a numeric-looking string when no kind says so', () => {
    const docs = [
      { day: 'Mon', sku: '284.90' },
      { day: 'Tue', sku: '15.10' }
    ];
    // Nothing to add, so each label sums to 0.
    expect(aggregateChartData(docs, 'day', ['sku'], 'sum').series[0]!.values).toEqual([0, 0]);
  });

  // A Long x-axis stays a STRING label: `String(Number('9223372036854775807'))` would round two
  // distinct ids onto one category.
  it('keeps a Long category label exact', () => {
    const docs = [
      { id: { $numberLong: '9223372036854775807' }, n: 1 },
      { id: { $numberLong: '9223372036854775806' }, n: 2 }
    ];
    const result = aggregateChartData(docs, 'id', ['n'], 'sum');
    expect(result.labels).toEqual(['9223372036854775806', '9223372036854775807']);
  });

  // B02 L210: canonical EJSON keeps a non-finite Double as text, and `parseFloat('Infinity')` is
  // Infinity. The chart must skip it, not sum it into an Infinity bar.
  it('skips a non-finite Double instead of plotting Infinity', () => {
    const docs = [
      { day: 'Mon', v: { $numberDouble: 'Infinity' } },
      { day: 'Mon', v: { $numberDouble: '-Infinity' } },
      { day: 'Mon', v: { $numberDouble: 'NaN' } },
      { day: 'Mon', v: 4 }
    ];
    const result = aggregateChartData(docs, 'day', ['v'], 'sum');
    expect(result.series[0]!.values).toEqual([4]);
  });
});

describe('scatterChartData', () => {
  /** Two rows share X = 1. A scatter shows both, where the aggregation kept one value per X. */
  const rows = [
    { x: 1, y: 2, z: 20, g: 'b' },
    { x: 1, y: 5, z: 50, g: 'a' },
    { x: 2, y: 3, z: 30, g: 'b' }
  ];

  it('plots one point per row, even when rows share an X', () => {
    const result = scatterChartData(rows, 'x', ['y']);
    expect(result?.series).toEqual([
      {
        name: 'y',
        values: [],
        points: [
          [1, 2],
          [1, 5],
          [2, 3]
        ]
      }
    ]);
  });

  it('plots each Y field, and each group, as its own series', () => {
    expect(scatterChartData(rows, 'x', ['y', 'z'])?.series.map((s) => s.points)).toEqual([
      [
        [1, 2],
        [1, 5],
        [2, 3]
      ],
      [
        [1, 20],
        [1, 50],
        [2, 30]
      ]
    ]);
    const grouped = scatterChartData(rows, 'x', ['y'], ['g']);
    expect(grouped?.series.map((s) => [s.name, s.points])).toEqual([
      ['a', [[1, 5]]],
      [
        'b',
        [
          [1, 2],
          [2, 3]
        ]
      ]
    ]);
  });

  it('leaves out a row whose X or Y is not a number', () => {
    const mixed = [
      ...rows,
      { x: 'n/a', y: 1 },
      { x: 3, y: null },
      { x: { $numberLong: '4' }, y: 4 }
    ];
    expect(scatterChartData(mixed, 'x', ['y'])?.series[0]?.points).toEqual([
      [1, 2],
      [1, 5],
      [2, 3],
      [4, 4]
    ]);
  });

  it('answers null when no row has a number at X, so the chart uses the categories', () => {
    expect(scatterChartData([{ x: 'a', y: 1 }], 'x', ['y'])).toBeNull();
  });
});

// Field kinds: the profile reads epoch numbers as dates and numeric text as numbers

describe('aggregateChartData and scatterChartData — field kinds', () => {
  const JAN_15 = Date.UTC(2026, 0, 15, 12);
  const FEB_15 = Date.UTC(2026, 1, 15, 12);
  const MONTH = { field: 'at', interval: 'month' } as const;

  it('buckets epoch milliseconds as dates', () => {
    const rows = [{ at: JAN_15 }, { at: JAN_15 + 1000 }, { at: FEB_15 }];
    const kinds = new Map([['at', { epochUnit: 'milliseconds' as const }]]);
    const result = aggregateChartData(rows, 'at', ['at'], 'count', MONTH, [], undefined, 0, kinds);
    expect(result.labels).toEqual(['2026-01', '2026-02']);
    expect(result.series[0]!.values).toEqual([2, 1]);
  });

  it('buckets epoch seconds as dates, a wrapped Long too', () => {
    const rows = [{ at: JAN_15 / 1000 }, { at: { $numberLong: String(FEB_15 / 1000) } }];
    const kinds = new Map([['at', { epochUnit: 'seconds' as const }]]);
    const result = aggregateChartData(rows, 'at', ['at'], 'count', MONTH, [], undefined, 0, kinds);
    expect(result.labels).toEqual(['2026-01', '2026-02']);
  });

  it('reads an epoch number as no date without the kind, as it always did', () => {
    const result = aggregateChartData([{ at: JAN_15 }], 'at', ['at'], 'count', MONTH);
    expect(result.labels).toEqual([]);
  });

  it('parses the text of an epoch field that is not a number', () => {
    const rows = [{ at: JAN_15 }, { at: '2026-02-15T12:00:00Z' }];
    const kinds = new Map([['at', { epochUnit: 'milliseconds' as const }]]);
    const result = aggregateChartData(rows, 'at', ['at'], 'count', MONTH, [], undefined, 0, kinds);
    expect(result.labels).toEqual(['2026-01', '2026-02']);
  });

  it('sums a numeric-text measure, and skips a text that is not a canonical number', () => {
    const rows = [
      { day: 'Mon', total: '12.50' },
      { day: 'Mon', total: '7' },
      { day: 'Tue', total: '012' },
      { day: 'Tue', total: 'n/a' },
      { day: 'Tue', total: 3 }
    ];
    const kinds = new Map([['total', { numericText: true as const }]]);
    const result = aggregateChartData(
      rows,
      'day',
      ['total'],
      'sum',
      undefined,
      undefined,
      undefined,
      undefined,
      kinds
    );
    expect(result.series[0]!.values).toEqual([19.5, 3]);
    // Without the kind, the text gives no number, as before.
    expect(aggregateChartData(rows, 'day', ['total'], 'sum').series[0]!.values).toEqual([0, 3]);
  });

  it('places the points of a numeric-text X and Y on a scatter', () => {
    const rows = [
      { x: '1', y: '2.5' },
      { x: '2', y: 4 }
    ];
    const kinds = new Map([
      ['x', { numericText: true as const }],
      ['y', { numericText: true as const }]
    ]);
    expect(scatterChartData(rows, 'x', ['y'], undefined, kinds)?.series[0]?.points).toEqual([
      [1, 2.5],
      [2, 4]
    ]);
    expect(scatterChartData(rows, 'x', ['y'])).toBeNull();
  });
});
