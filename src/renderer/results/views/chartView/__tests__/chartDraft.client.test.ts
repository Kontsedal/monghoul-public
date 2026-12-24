/**
 * The chart editor's draft (2.3.0 chart rework): seeding, validity, the saved config, every change
 * with the kind registry's rules, the round trip of a config of every kind, a change of type, the
 * field pickers and the warnings.
 */

import { buildChartData } from '@renderer/results/views/chartView/chartData/chartData';
import {
  draftOf,
  draftWarnings,
  EMPTY_DRAFT,
  fieldOptions,
  intervalFor,
  invalidReason,
  NOT_USEFUL,
  percentApplies,
  ROW_COUNT,
  savedConfigOf,
  stackedShown,
  withAggregation,
  withBins,
  withChartType,
  withDualAxis,
  withInterval,
  withLimit,
  withPercent,
  withRightAxis,
  withSeriesType,
  withSort,
  withSortField,
  withSplit,
  withSplitAdded,
  withSplitRemoved,
  withStacked,
  withValue,
  withValueAdded,
  withValueRemoved,
  withWeekdayHour,
  withX,
  withYCategory
} from '@renderer/results/views/chartView/chartDraft';
import { CHART_KINDS } from '@shared/chart/chartKinds';
import { profileResult } from '@shared/chart/chartProfile';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it } from 'vitest';

const CHANNELS = ['organic', 'paid', 'email'];
/** 40 days of orders by channel, with a rate, a unique customer and tags. */
const ROWS = Array.from({ length: 40 }, (_, i) => ({
  _id: { $oid: (0xabc000 + i).toString(16).padStart(24, '0') },
  day: { $date: new Date(Date.UTC(2026, 7, 1 + i)).toISOString() },
  orders: 100 + ((i * 37) % 90),
  conversionRate: 0.01 + ((i * 7) % 10) / 1000,
  channel: CHANNELS[i % 3],
  tags: ['a', 'b'].slice(0, 1 + (i % 2))
}));
const PROFILE = profileResult(ROWS);

/** 300 rows whose `customer` has 300 values: an X no chart can label. */
const WIDE = Array.from({ length: 300 }, (_, i) => ({
  customer: `customer-${i}`,
  total: 10 + (i % 17),
  region: i % 3 === 0 ? null : 'eu'
}));
const WIDE_PROFILE = profileResult(WIDE);

const BAR: ChartConfig = {
  chartType: 'bar',
  xAxisField: 'channel',
  yAxisFields: ['orders'],
  aggregation: 'sum'
};

describe('seeding and validity', () => {
  it('reads a legacy config with yAxisField and a presetId as a draft', () => {
    const legacy: ChartConfig = {
      chartType: 'bar',
      xAxisField: 'channel',
      yAxisField: 'orders',
      aggregation: 'sum',
      presetId: 'top-n'
    };
    expect(draftOf(legacy)).toEqual({
      chartType: 'bar',
      xAxisField: 'channel',
      yAxisFields: ['orders'],
      aggregation: 'sum'
    });
    expect(draftOf({ ...BAR, yAxisFields: [] }).yAxisFields).toEqual(['']);
  });

  it('says what to pick first', () => {
    expect(invalidReason(EMPTY_DRAFT)).toBe('Pick a field for X');
    expect(invalidReason({ ...EMPTY_DRAFT, xAxisField: 'channel' })).toBe('Pick a value for Y');
    expect(invalidReason(BAR)).toBeNull();
  });
});

describe('savedConfigOf', () => {
  it('drops empty slots, the preset id and the legacy Y field', () => {
    expect(
      savedConfigOf({
        ...BAR,
        yAxisField: 'orders',
        yAxisFields: ['orders', ''],
        groupByFields: [''],
        presetId: 'x',
        title: '  '
      })
    ).toEqual(BAR);
  });

  // The storage schema then drops the unknown key and refuses the unknown type: the editor only
  // must not crash on a config of a newer version.
  it('opens a config with a type and a key it does not know with no crash', () => {
    const newer = { ...BAR, chartType: 'sankey', colorScale: 'viridis' } as unknown as ChartConfig;
    expect(() => invalidReason(draftOf(newer))).not.toThrow();
    expect(savedConfigOf(draftOf(newer))).toEqual(newer);
  });

  it('drops the look options the chart type does not apply, and keeps what the data reads', () => {
    const everything: ChartConfig = {
      ...BAR,
      yAxisFields: ['orders', 'conversionRate'],
      groupByFields: ['channel'],
      stacked: true,
      dualAxis: { rightAxisIndices: [1] },
      sortBy: { field: 'value', direction: 'desc' },
      dataLimit: 10,
      showTrendLine: true
    };
    const pie = savedConfigOf({ ...everything, chartType: 'pie' });
    // The values and the split are what the data reads, so an untouched pie keeps them.
    expect(pie).toEqual({
      chartType: 'pie',
      xAxisField: 'channel',
      yAxisFields: ['orders', 'conversionRate'],
      groupByFields: ['channel'],
      aggregation: 'sum',
      sortBy: { field: 'value', direction: 'desc' },
      dataLimit: 10
    });
    const scatter = savedConfigOf({ ...everything, chartType: 'scatter' });
    expect(scatter.showTrendLine).toBe(true);
    expect(scatter.sortBy).toEqual({ field: 'value', direction: 'desc' });
    expect(scatter.dataLimit).toBe(10);
    expect(scatter.stacked).toBeUndefined();
    expect(scatter.dualAxis).toBeUndefined();
    const hbar = savedConfigOf({ ...everything, chartType: 'hbar' });
    expect(hbar.stacked).toBe(true);
    expect(hbar.dualAxis).toBeUndefined();
    const line = savedConfigOf({ ...everything, chartType: 'line' });
    expect(line.stacked).toBe(true);
    expect(line.dualAxis).toEqual({ rightAxisIndices: [1] });
    expect(line.showTrendLine).toBeUndefined();
  });

  it('keeps a date interval only for the X it groups', () => {
    const stale: ChartConfig = { ...BAR, dateAggregation: { field: 'day', interval: 'week' } };
    expect(savedConfigOf(stale).dateAggregation).toBeUndefined();
  });
});

describe('the changes', () => {
  it('turns a chart into a pie with the first value and no split', () => {
    const many = {
      ...BAR,
      yAxisFields: ['', 'orders', 'conversionRate'],
      groupByFields: ['channel']
    };
    expect(withChartType(many, 'pie', PROFILE)).toEqual({
      ...BAR,
      chartType: 'pie',
      yAxisFields: ['orders']
    });
    expect(withChartType(many, 'line', PROFILE).groupByFields).toEqual(['channel']);
  });

  it('gives a date X its interval, keeps it on a move to another date, and drops it on a category', () => {
    const dated = withX(BAR, 'day', PROFILE);
    expect(dated.dateAggregation).toEqual({ field: 'day', interval: 'day' });
    const weekly = withInterval(dated, 'week');
    expect(withX(weekly, 'day', PROFILE).dateAggregation).toEqual({
      field: 'day',
      interval: 'week'
    });
    expect(withX(weekly, 'channel', PROFILE).dateAggregation).toBeUndefined();
    expect(withInterval(weekly, null).dateAggregation).toBeUndefined();
  });

  it('stores the row count as a count of X, and moves it with X', () => {
    const rows = withValue(
      { ...BAR, yAxisFields: ['orders', 'conversionRate'], dualAxis: { rightAxisIndices: [1] } },
      0,
      ROW_COUNT,
      PROFILE
    );
    expect(rows).toEqual({
      chartType: 'bar',
      xAxisField: 'channel',
      yAxisFields: ['channel'],
      aggregation: 'count'
    });
    expect(withX(rows, 'day', PROFILE).yAxisFields).toEqual(['day']);
    expect(withValueAdded(rows)).toBe(rows);
    expect(withAggregation(rows, 'avg')).toBe(rows);
  });

  it('gives a field that replaces the row count the aggregation of its kind', () => {
    const rows = withValue(BAR, 0, ROW_COUNT, PROFILE);
    expect(withValue(rows, 0, 'orders', PROFILE)).toMatchObject({
      yAxisFields: ['orders'],
      aggregation: 'sum'
    });
    expect(withValue(rows, 0, 'conversionRate', PROFILE).aggregation).toBe('avg');
    // A second value keeps the aggregation the chart has.
    const two = withValue(
      withValueAdded({ ...BAR, aggregation: 'max' }),
      1,
      'conversionRate',
      PROFILE
    );
    expect(two).toMatchObject({ yAxisFields: ['orders', 'conversionRate'], aggregation: 'max' });
  });

  it('adds and removes values, and the right-axis choices move with them', () => {
    const three = { ...BAR, yAxisFields: ['a', 'b', 'c'], dualAxis: { rightAxisIndices: [0, 2] } };
    expect(withValueRemoved(three, 1)).toMatchObject({
      yAxisFields: ['a', 'c'],
      dualAxis: { rightAxisIndices: [0, 1] }
    });
    expect(withValueRemoved(three, 0)).toMatchObject({
      yAxisFields: ['b', 'c'],
      dualAxis: { rightAxisIndices: [1] }
    });
    expect(withValueRemoved(BAR, 0).yAxisFields).toEqual(['']);
    expect(withValueAdded({ ...BAR, chartType: 'pie' }).yAxisFields).toEqual(['orders']);
  });

  it('adds, sets and removes a split, but not on a pie', () => {
    const split = withSplit(withSplitAdded(BAR), 0, 'channel');
    expect(split.groupByFields).toEqual(['channel']);
    expect(withSplitRemoved(split, 0).groupByFields).toBeUndefined();
    expect(withSplitAdded({ ...BAR, chartType: 'pie' }).groupByFields).toBeUndefined();
  });

  it('sorts, ranks by a field, limits and puts values on a second axis', () => {
    const sorted = withSort(BAR, 'asc');
    expect(sorted.sortBy).toEqual({ field: 'value', direction: 'asc' });
    expect(withSortField(sorted, 'label').sortBy).toEqual({ field: 'label', direction: 'asc' });
    expect(withSort(sorted, 'none').sortBy).toBeUndefined();
    expect(withLimit(BAR, 10).dataLimit).toBe(10);
    expect(withLimit(withLimit(BAR, 10), 0).dataLimit).toBeUndefined();
    const two = { ...BAR, yAxisFields: ['orders', 'conversionRate'] };
    expect(withDualAxis(two, true).dualAxis).toEqual({ rightAxisIndices: [1] });
    expect(withDualAxis(withDualAxis(two, true), false).dualAxis).toBeUndefined();
    expect(withRightAxis(withRightAxis(two, 0, true), 1, true).dualAxis).toEqual({
      rightAxisIndices: [0, 1]
    });
    expect(
      withRightAxis({ ...two, dualAxis: { rightAxisIndices: [1] } }, 1, false).dualAxis
    ).toBeUndefined();
  });
});

describe('fieldOptions', () => {
  it('groups the X fields by role, best first, with the arrays and ids last', () => {
    const options = fieldOptions(PROFILE, 'x');
    // `rankFields` scores a category with 2 to 50 values (50) over a time (40).
    expect(options[0]).toEqual({ path: 'channel', group: 'Categories', fact: '3 values' });
    expect(options.find((o) => o.path === 'day')).toEqual({
      path: 'day',
      group: 'Dates',
      fact: 'date · 39 days'
    });
    expect(options.find((o) => o.path === '_id')?.group).toBe(NOT_USEFUL);
    expect(options.at(-1)).toEqual({
      path: 'tags',
      group: NOT_USEFUL,
      fact: 'array · unwind in the query'
    });
    const groups = [...new Set(options.map((o) => o.group))];
    expect(groups.at(-1)).toBe(NOT_USEFUL);
  });

  it('offers the measures as values and the few-valued fields as splits', () => {
    const values = fieldOptions(PROFILE, 'value');
    expect(
      values
        .filter((o) => o.group === 'Numbers')
        .map((o) => o.path)
        .sort()
    ).toEqual(['conversionRate', 'orders']);
    const splits = fieldOptions(PROFILE, 'split');
    expect(splits[0]).toMatchObject({ path: 'channel', group: 'Categories' });
  });
});

describe('draftWarnings', () => {
  it('warns about a category X with more than 200 values until a limit is set', () => {
    const draft: ChartConfig = {
      chartType: 'bar',
      xAxisField: 'customer',
      yAxisFields: ['total'],
      aggregation: 'sum'
    };
    expect(draftWarnings(WIDE_PROFILE, draft, true)).toContainEqual({
      code: 'high-cardinality',
      facts: { field: 'customer', distinct: 300 }
    });
    expect(
      draftWarnings(WIDE_PROFILE, { ...draft, dataLimit: 10 }, true).some(
        (w) => w.code === 'high-cardinality'
      )
    ).toBe(false);
  });

  it('warns about a field empty in many rows only when the draft reads it', () => {
    const draft: ChartConfig = {
      chartType: 'bar',
      xAxisField: 'region',
      yAxisFields: ['total'],
      aggregation: 'sum'
    };
    expect(draftWarnings(WIDE_PROFILE, draft, true).map((w) => w.code)).toContain('many-nulls');
    expect(
      draftWarnings(WIDE_PROFILE, { ...draft, xAxisField: 'total' }, true).map((w) => w.code)
    ).not.toContain('many-nulls');
  });

  it('names the array fields while nothing is picked and nothing is suggested', () => {
    expect(draftWarnings(PROFILE, EMPTY_DRAFT, false)).toContainEqual({
      code: 'array-field',
      facts: { field: 'tags' }
    });
    expect(draftWarnings(PROFILE, EMPTY_DRAFT, true)).toEqual([]);
  });
});

/** One saved config of every kind, with every key the kind takes (configs of SP c230-p6). */
const EVERY_KIND: ChartConfig[] = [
  { ...BAR, sortBy: { field: 'value', direction: 'desc' }, dataLimit: 5, showLabels: true },
  {
    chartType: 'hbar',
    xAxisField: 'channel',
    yAxisFields: ['orders'],
    aggregation: 'sum',
    stacked: true,
    stackMode: 'percent',
    groupByFields: ['day'],
    showLegend: false
  },
  {
    chartType: 'line',
    xAxisField: 'day',
    yAxisFields: ['orders', 'conversionRate'],
    aggregation: 'sum',
    dateAggregation: { field: 'day', interval: 'week' },
    dualAxis: { rightAxisIndices: [1] }
  },
  {
    chartType: 'area',
    xAxisField: 'day',
    yAxisFields: ['orders'],
    aggregation: 'sum',
    groupByFields: ['channel'],
    stacked: true,
    stackMode: 'percent',
    showLegend: true,
    dateAggregation: { field: 'day', interval: 'week' },
    title: 'Revenue share by channel'
  },
  {
    chartType: 'pie',
    xAxisField: 'channel',
    yAxisFields: ['orders'],
    aggregation: 'count',
    showLabels: true
  },
  {
    chartType: 'scatter',
    xAxisField: 'orders',
    yAxisFields: ['conversionRate'],
    aggregation: 'none',
    showTrendLine: true
  },
  {
    chartType: 'stackedBar',
    xAxisField: 'channel',
    yAxisFields: ['orders'],
    aggregation: 'sum',
    stackMode: 'percent'
  },
  {
    chartType: 'stackedArea',
    xAxisField: 'day',
    yAxisFields: ['orders'],
    aggregation: 'sum',
    dateAggregation: { field: 'day', interval: 'day' }
  },
  {
    chartType: 'bar',
    xAxisField: 'day',
    yAxisFields: ['orders', 'conversionRate'],
    aggregation: 'sum',
    seriesTypes: ['bar', 'line'],
    dualAxis: { rightAxisIndices: [1] },
    showLegend: true,
    dateAggregation: { field: 'day', interval: 'day' },
    title: 'Orders and conversion rate'
  },
  {
    chartType: 'kpi',
    xAxisField: 'day',
    yAxisFields: ['orders', 'conversionRate'],
    aggregation: 'sum',
    dateAggregation: { field: 'day', interval: 'day' },
    title: 'August totals'
  },
  { chartType: 'kpi', xAxisField: '', yAxisFields: ['orders'], aggregation: 'none' },
  {
    chartType: 'histogram',
    xAxisField: 'orders',
    aggregation: 'count',
    bins: 10,
    title: 'Orders a day'
  },
  {
    chartType: 'heatmap',
    xAxisField: 'channel',
    yCategoryField: 'day',
    yAxisFields: ['orders'],
    aggregation: 'avg',
    showLabels: true
  },
  {
    chartType: 'heatmap',
    xAxisField: 'day',
    yAxisFields: ['day'],
    aggregation: 'count',
    heatmapMode: 'weekday-hour',
    title: 'Rows by weekday and hour'
  },
  { chartType: 'boxplot', xAxisField: 'channel', yAxisFields: ['orders'], aggregation: 'none' },
  { chartType: 'boxplot', xAxisField: '', yAxisFields: ['orders'], aggregation: 'none' }
];

/**
 * The keys the data path reads (`buildChartData`), each with a value that changes what it draws
 * from `ROWS`. A saved config may hold any of them, whatever its kind: an older version or
 * `chart_set` wrote it.
 */
const DATA_KEYS: Partial<ChartConfig>[] = [
  { dateAggregation: { field: 'day', interval: 'week' } },
  { sortBy: { field: 'value', direction: 'asc' } },
  { dataLimit: 2 },
  { groupByFields: ['channel'] },
  { stacked: true, stackMode: 'percent' },
  { yCategoryField: 'channel' },
  { heatmapMode: 'weekday-hour' },
  { bins: 4 }
];

/** Every combination of the data keys, as one partial config each. */
const dataKeyCombinations = (): Partial<ChartConfig>[] =>
  Array.from({ length: 2 ** DATA_KEYS.length }, (_, mask) =>
    Object.assign({}, ...DATA_KEYS.filter((_, i) => mask & (1 << i)))
  );

describe('the Stacked box', () => {
  it('shows on a bar and an area, and on a line only while the line is stacked', () => {
    expect(stackedShown({ chartType: 'bar' })).toBe(true);
    expect(stackedShown({ chartType: 'area' })).toBe(true);
    expect(stackedShown({ chartType: 'hbar' })).toBe(true);
    expect(stackedShown({ chartType: 'line' })).toBe(false);
    expect(stackedShown({ chartType: 'line', stacked: true })).toBe(true);
    expect(stackedShown({ chartType: 'pie', stacked: true })).toBe(false);
  });

  it('keeps a stacked line that an older version or chart_set wrote, and can turn it off', () => {
    const line: ChartConfig = { ...BAR, chartType: 'line', stacked: true };
    expect(savedConfigOf(draftOf(line))).toEqual(line);
    const off = withStacked(line, false);
    expect(off.stacked).toBe(false);
    expect(stackedShown(off)).toBe(false);
  });
});

describe('an untouched saved config', () => {
  /**
   * Every chart type, both axes, both aggregations and all 256 combinations of the data keys: some
   * 24,000 chart builds over 40 rows. About 1 s alone and 2.2 s beside a typecheck, and past the
   * 5 s default under the full suite's load. The work is the loop, so the case gets its own time.
   */
  it('draws the same data after the editor opens it and saves it', () => {
    const combinations = dataKeyCombinations();
    for (const kind of Object.values(CHART_KINDS)) {
      const ys =
        kind.values.max === 0 ? [] : ['orders', 'conversionRate'].slice(0, kind.values.max);
      for (const x of ['day', 'channel']) {
        for (const aggregation of ['sum', 'none'] as const) {
          for (const keys of combinations) {
            const config: ChartConfig = {
              chartType: kind.id,
              xAxisField: kind.values.max === 0 ? 'orders' : x,
              yAxisFields: ys,
              aggregation,
              ...keys
            };
            const saved = savedConfigOf(draftOf(config));
            const label = `${kind.id} ${x} ${aggregation} ${JSON.stringify(keys)}`;
            expect(buildChartData(ROWS, saved), label).toEqual(buildChartData(ROWS, config));
          }
        }
      }
    }
  }, 20_000);

  it('drops a sort or a limit the type does not apply when the user changes it', () => {
    const scatter: ChartConfig = {
      ...BAR,
      chartType: 'scatter',
      dataLimit: 5,
      sortBy: { field: 'value', direction: 'desc' }
    };
    expect(savedConfigOf(draftOf(scatter)).dataLimit).toBe(5);
    expect(withLimit(scatter, 1).dataLimit).toBeUndefined();
    expect(withSort(scatter, 'asc').sortBy).toBeUndefined();
    expect(withLimit(BAR, 3).dataLimit).toBe(3);
  });

  it('keeps the daily totals of a horizontal bar with an interval', () => {
    const hbar: ChartConfig = {
      chartType: 'hbar',
      xAxisField: 'day',
      yAxisFields: ['orders'],
      aggregation: 'sum',
      dateAggregation: { field: 'day', interval: 'week' }
    };
    expect(savedConfigOf(draftOf(hbar))).toEqual(hbar);
  });
});

describe('a config of every kind', () => {
  it('round-trips through the editor unchanged when nothing is touched', () => {
    for (const config of EVERY_KIND) expect(savedConfigOf(draftOf(config))).toEqual(config);
  });

  it('is valid, and the editor names the slot an incomplete one lacks', () => {
    for (const config of EVERY_KIND) expect(invalidReason(draftOf(config))).toBeNull();
    const histogram: ChartConfig = { chartType: 'histogram', xAxisField: '', aggregation: 'count' };
    expect(invalidReason(draftOf(histogram))).toBe('Pick a field for the values');
    const heatmap: ChartConfig = {
      chartType: 'heatmap',
      xAxisField: 'channel',
      yAxisFields: ['orders'],
      aggregation: 'sum'
    };
    expect(invalidReason(heatmap)).toBe('Pick a field for the rows');
    expect(
      invalidReason({ ...heatmap, xAxisField: 'day', heatmapMode: 'weekday-hour' })
    ).toBeNull();
    expect(
      invalidReason({ chartType: 'kpi', xAxisField: '', yAxisFields: [''], aggregation: 'sum' })
    ).toBe('Pick a value');
  });
});

describe('the options of the registry', () => {
  it('offers the percent mode only on a stack, and ends it when the stack goes', () => {
    const bar: ChartConfig = { ...BAR, groupByFields: ['day'] };
    expect(percentApplies(bar)).toBe(false);
    const stacked = withPercent(withStacked(bar, true), true);
    expect(percentApplies(stacked)).toBe(true);
    expect(savedConfigOf(stacked)).toMatchObject({ stacked: true, stackMode: 'percent' });
    expect(savedConfigOf(withStacked(stacked, false)).stackMode).toBeUndefined();
    // An older stacked type stacks by itself, so it offers the percent mode with no Stacked box.
    expect(percentApplies({ ...BAR, chartType: 'stackedArea' })).toBe(true);
    expect(percentApplies({ ...BAR, chartType: 'pie', stacked: true })).toBe(false);
  });

  it('draws a value as a line over the bars, and moves the choice with the values', () => {
    const two: ChartConfig = { ...BAR, yAxisFields: ['orders', 'conversionRate', 'day'] };
    const mixed = withSeriesType(two, 1, 'line');
    expect(mixed.seriesTypes).toEqual(['bar', 'line', 'bar']);
    expect(withValueRemoved(mixed, 0).seriesTypes).toEqual(['line', 'bar']);
    expect(withValueRemoved(mixed, 1).seriesTypes).toBeUndefined();
    expect(withSeriesType(mixed, 1, 'bar').seriesTypes).toBeUndefined();
    expect(savedConfigOf({ ...mixed, chartType: 'line' }).seriesTypes).toBeUndefined();
  });

  it('holds the bins between 2 and 200, and Auto drops them', () => {
    const histogram: ChartConfig = {
      chartType: 'histogram',
      xAxisField: 'orders',
      aggregation: 'count'
    };
    expect(withBins(histogram, 500).bins).toBe(200);
    expect(withBins(histogram, 1).bins).toBe(2);
    expect(withBins(withBins(histogram, 10), undefined).bins).toBeUndefined();
  });

  it('turns the weekday mode on in place of an interval and rows, and off with an interval', () => {
    const heatmap: ChartConfig = withYCategory(
      {
        chartType: 'heatmap',
        xAxisField: 'day',
        yAxisFields: ['day'],
        aggregation: 'count',
        dateAggregation: { field: 'day', interval: 'day' }
      },
      'channel'
    );
    const byHour = withWeekdayHour(heatmap);
    expect(savedConfigOf(byHour)).toEqual({
      chartType: 'heatmap',
      xAxisField: 'day',
      yAxisFields: ['day'],
      aggregation: 'count',
      heatmapMode: 'weekday-hour'
    });
    expect(withInterval(byHour, 'week').heatmapMode).toBeUndefined();
    // An X that is not a date ends it.
    expect(withX(byHour, 'channel', PROFILE).heatmapMode).toBeUndefined();
  });

  it('gives a span under one hour no interval', () => {
    const minutes = profileResult(
      Array.from({ length: 30 }, (_, i) => ({
        at: { $date: new Date(Date.UTC(2026, 7, 1, 8, i)).toISOString() },
        n: i % 7
      }))
    );
    expect(intervalFor(minutes, 'at')).toBeUndefined();
    expect(withX(BAR, 'at', minutes).dateAggregation).toBeUndefined();
  });
});

describe('a change of chart type', () => {
  it('turns bars of a value into a histogram of that value, and back', () => {
    const histogram = withChartType({ ...BAR, xAxisField: 'day' }, 'histogram', PROFILE);
    expect(savedConfigOf(histogram)).toEqual({
      chartType: 'histogram',
      xAxisField: 'orders',
      aggregation: 'sum'
    });
    const back = withChartType(histogram, 'bar', PROFILE);
    expect(back).toMatchObject({ xAxisField: '', yAxisFields: ['orders'], aggregation: 'sum' });
    expect(invalidReason(back)).toBe('Pick a field for X');
  });

  it('moves a split to the rows of a heatmap, and the rows back to a split', () => {
    const heatmap = withChartType(
      { ...BAR, xAxisField: 'day', groupByFields: ['channel'] },
      'heatmap',
      PROFILE
    );
    expect(heatmap.yCategoryField).toBe('channel');
    expect(heatmap.groupByFields).toBeUndefined();
    expect(withChartType(heatmap, 'line', PROFILE).groupByFields).toEqual(['channel']);
  });

  it('drops an X that does not fit a kind whose X is optional, and the options it takes not', () => {
    const bar: ChartConfig = {
      ...BAR,
      sortBy: { field: 'value', direction: 'desc' },
      dataLimit: 10,
      showLabels: true,
      groupByFields: ['day']
    };
    const kpi = withChartType(bar, 'kpi', PROFILE);
    expect(kpi.xAxisField).toBe('');
    expect(kpi.sortBy).toBeUndefined();
    expect(kpi.dataLimit).toBeUndefined();
    expect(kpi.showLabels).toBeUndefined();
    expect(kpi.groupByFields).toBeUndefined();
    // A date X fits a single number, and gets the interval of its span.
    expect(withChartType({ ...BAR, xAxisField: 'day' }, 'kpi', PROFILE)).toMatchObject({
      xAxisField: 'day',
      dateAggregation: { field: 'day', interval: 'day' }
    });
  });

  it("keeps up to the kind's number of values, and the row count where the kind takes one", () => {
    const many: ChartConfig = { ...BAR, yAxisFields: ['orders', 'conversionRate'] };
    expect(withChartType(many, 'boxplot', PROFILE).yAxisFields).toEqual(['orders']);
    const rows = withValue(BAR, 0, ROW_COUNT, PROFILE);
    expect(withChartType(rows, 'heatmap', PROFILE).yAxisFields).toEqual(['channel']);
    expect(withChartType(rows, 'boxplot', PROFILE).yAxisFields).toEqual(['']);
    expect(withValue({ ...BAR, chartType: 'boxplot' }, 0, ROW_COUNT, PROFILE).aggregation).toBe(
      'sum'
    );
  });

  it('turns an older stacked type into its type with Stacked on', () => {
    const old: ChartConfig = { ...BAR, chartType: 'stackedBar', stackMode: 'percent' };
    expect(savedConfigOf(withChartType(old, 'bar', PROFILE))).toMatchObject({
      chartType: 'bar',
      stacked: true,
      stackMode: 'percent'
    });
  });

  it('orders the X groups by the roles of the kind: dates first for a line', () => {
    const groups = (roles: Parameters<typeof fieldOptions>[2]) => [
      ...new Set(fieldOptions(PROFILE, 'x', roles).map((o) => o.group))
    ];
    expect(groups(['time', 'dimension'])).toEqual(['Dates', 'Categories', 'Numbers', NOT_USEFUL]);
    expect(groups(['measure'])[0]).toBe('Numbers');
  });
});
