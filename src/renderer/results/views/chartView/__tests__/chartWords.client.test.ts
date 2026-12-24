/**
 * The chart editor's words (2.3.0 chart rework): a suggestion's reason, a field's fact in a picker,
 * a warning with what to do, and the saved chart's title and summary line.
 */
import {
  chartHeaderLine,
  chartSentenceWords,
  chartTitleWords,
  fieldFactWords,
  invalidDetailWords,
  isRowCount,
  listWords,
  noteWords,
  numberWords,
  reasonWords,
  spanWords,
  stripWords,
  valueWords,
  warningWords
} from '@renderer/results/views/chartView/chartWords';
import type { AggregatedChartData } from '@renderer/results/views/chartView/types';
import type { FieldProfile } from '@shared/chart/chartProfile';
import type { Recommendation } from '@shared/chart/chartRecommend';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it } from 'vitest';

const BAR: ChartConfig = {
  chartType: 'bar',
  xAxisField: 'channel',
  yAxisFields: ['orders'],
  aggregation: 'sum'
};

const rec = (
  code: string,
  facts: Recommendation['reason']['facts'],
  config = BAR
): Recommendation => ({ config, title: 't', reason: { code, facts }, score: 1 }) as Recommendation;

/** A field profile with only what the words read. */
const field = (over: Partial<FieldProfile>): FieldProfile =>
  ({
    path: 'f',
    type: 'string',
    role: 'dimension',
    distinctCount: 4,
    ...over
  }) as FieldProfile;

const data = (
  labels: number,
  series: number[][] = [Array(labels).fill(1)]
): AggregatedChartData => ({
  labels: Array.from({ length: labels }, (_, i) => `l${i}`),
  series: series.map((values, i) => ({ name: `s${i}`, values }))
});

describe('numbers and spans', () => {
  it('words a number, a span and a list', () => {
    expect(numberWords(1240)).toBe('1,240');
    expect(numberWords(0.5)).toBe('0.5');
    expect(numberWords(1_234_567)).toBe('1.2M');
    expect(spanWords(0.75)).toBe('18 hours');
    expect(spanWords(41)).toBe('41 days');
    expect(spanWords(1)).toBe('24 hours');
    expect(spanWords(150)).toBe('5 months');
    expect(spanWords(1100)).toBe('3 years');
    expect(listWords(['a'])).toBe('a');
    expect(listWords(['a', 'b', 'c'])).toBe('a, b and c');
  });
});

describe('reasonWords', () => {
  it('words each reason code from its facts', () => {
    expect(reasonWords(rec('time-trend', { time: 'day', measures: 1, days: 30 }))).toBe(
      'day is a date over 30 days'
    );
    expect(
      reasonWords(
        rec('time-by-group', { time: 'day', series: 'channel', seriesValues: 3, days: 30 })
      )
    ).toBe('channel has 3 values over 30 days');
    expect(
      reasonWords(rec('category-rank', { x: 'channel', categories: 3, preAggregated: false }))
    ).toBe('channel has 3 values');
    expect(
      reasonWords(rec('category-rank', { x: '_id', categories: 5, preAggregated: true }))
    ).toBe('one row per _id');
    expect(reasonWords(rec('two-key-group', { x: 'region', split: 'status' }))).toBe(
      'one row per region and status'
    );
    expect(
      reasonWords(
        rec(
          'several-measures',
          { x: 'channel', measures: 2 },
          { ...BAR, dualAxis: { rightAxisIndices: [1] } }
        )
      )
    ).toBe('two measures on different scales');
    expect(reasonWords(rec('several-measures', { x: 'channel', measures: 3 }))).toBe(
      'three measures by channel'
    );
    expect(reasonWords(rec('share', { x: 'channel', categories: 1 }))).toBe(
      'channel has 1 value, parts of a whole'
    );
    expect(reasonWords(rec('correlation', { x: 'visitors', y: 'revenue', r: 0.82 }))).toBe(
      'revenue and visitors move together'
    );
    expect(reasonWords(rec('correlation', { x: 'discount', y: 'margin', r: -0.7 }))).toBe(
      'margin and discount move in opposite directions'
    );
  });

  it('gives no words for a code it does not know', () => {
    expect(reasonWords(rec('heatmap-density', { x: 'a' }))).toBe('');
  });
});

describe('fieldFactWords', () => {
  it('says the main fact of a field for its slot', () => {
    const date = field({ type: 'date', role: 'time' });
    expect(fieldFactWords(date, { code: 'date-span', days: 41 })).toBe('date · 41 days');
    expect(fieldFactWords(field({}), { code: 'categories', count: 4 })).toBe('4 values');
    expect(fieldFactWords(field({}), { code: 'too-many-categories', count: 42_000 })).toBe(
      '42,000 values'
    );
    expect(
      fieldFactWords(field({ role: 'measure' }), { code: 'numeric', min: 0.5, max: 1240 })
    ).toBe('0.5 – 1,240');
    const measure = field({
      role: 'measure',
      type: 'number',
      numbers: { min: 2, max: 90, hasNegative: false, whole: true, meanAbs: 4 }
    });
    expect(fieldFactWords(measure, { code: 'measure', kind: 'amount' })).toBe('2 – 90');
    expect(fieldFactWords(field({ role: 'id' }), { code: 'identifier' })).toBe(
      'id · every value differs'
    );
    expect(fieldFactWords(field({}), { code: 'constant' })).toBe('one value');
    expect(fieldFactWords(field({}), { code: 'sequence' })).toBe('row number');
    expect(
      fieldFactWords(field({ role: 'dimension', distinctCount: 3 }), {
        code: 'not-a-measure',
        role: 'dimension'
      })
    ).toBe('3 values');
    expect(
      fieldFactWords(field({ type: 'object', role: 'other' }), { code: 'other', type: 'object' })
    ).toBe('object');
  });

  it('says how the chart reads an epoch field and what to do with an array', () => {
    const epoch = field({ type: 'date', role: 'time', epochUnit: 'milliseconds' });
    expect(fieldFactWords(epoch, { code: 'date-span', days: 3 })).toBe('epoch ms, read as a date');
    expect(fieldFactWords(field({ role: 'array', type: 'array' }), undefined)).toBe(
      'array · unwind in the query'
    );
  });
});

describe('warningWords', () => {
  it('says each warning with what to do', () => {
    expect(
      warningWords({ code: 'high-cardinality', facts: { field: 'customerId', distinct: 42_000 } })
    ).toBe('customerId has 42,000 values. Pick a top N or another X.');
    expect(warningWords({ code: 'array-field', facts: { field: 'tags' } })).toBe(
      'tags holds arrays. Unwind it in the query to chart its values.'
    );
    expect(warningWords({ code: 'many-nulls', facts: { field: 'region', share: 0.35 } })).toBe(
      'region is empty in 35% of rows. The chart leaves those rows out.'
    );
    expect(
      warningWords({
        code: 'mixed-types',
        facts: { field: 'status', shares: { number: 0.2, string: 0.8 } }
      })
    ).toBe('status mixes text (80%) and numbers (20%). Convert it in the query to chart one type.');
  });

  it('leaves the inexact values to the rounding note', () => {
    expect(warningWords({ code: 'inexact-values', facts: { field: 'total' } })).toBeNull();
  });
});

describe('the saved chart header', () => {
  const DAY: ChartConfig = {
    chartType: 'line',
    xAxisField: 'day',
    yAxisFields: ['orders'],
    aggregation: 'sum',
    dateAggregation: { field: 'day', interval: 'day' }
  };

  it('reads a row count as a row count, never as a count of the X field', () => {
    const rows: ChartConfig = { ...DAY, yAxisFields: ['day'], aggregation: 'count' };
    expect(isRowCount(rows)).toBe(true);
    expect(valueWords(rows)).toBe('Row count');
    expect(chartTitleWords(rows)).toBe('Row count per day');
    const legacy: ChartConfig = { ...BAR, yAxisFields: ['durationMs'], aggregation: 'count' };
    expect(isRowCount(legacy)).toBe(false);
    expect(valueWords(legacy)).toBe('Count of durationMs');
  });

  it('makes a title from the fields when the chart has none', () => {
    expect(chartTitleWords(DAY)).toBe('Sum of orders per day');
    expect(chartTitleWords({ ...BAR, groupByFields: ['region'] })).toBe(
      'Sum of orders by channel by region'
    );
    expect(chartTitleWords({ ...BAR, chartType: 'scatter', aggregation: 'none' })).toBe(
      'orders against channel'
    );
  });

  it('says the value, the X, the buckets and the total', () => {
    expect(chartHeaderLine(DAY, data(30), { total: 5512 })).toBe(
      'Sum of orders · by day · 30 days · 5,512 in total'
    );
    expect(
      chartHeaderLine({ ...DAY, dateAggregation: { field: 'day', interval: 'hour' } }, data(5))
    ).toBe('Sum of orders · by day · 5 hours · local time');
  });

  it('says "top N of M" when the limit cut the categories', () => {
    expect(chartHeaderLine({ ...BAR, dataLimit: 10 }, data(10), { distinctX: 38 })).toBe(
      'Sum of orders · by channel · top 10 of 38'
    );
    expect(chartHeaderLine({ ...BAR, dataLimit: 10 }, data(3), { distinctX: 3 })).toBe(
      'Sum of orders · by channel · 3 values'
    );
  });

  it('prints no aggregation word for values drawn as they are', () => {
    const hash: ChartConfig = {
      chartType: 'bar',
      xAxisField: 'field',
      yAxisFields: ['value'],
      aggregation: 'none'
    };
    // "Value" is the word of `none` in the strip, so the header says it too.
    expect(chartHeaderLine(hash, data(4))).toBe('Value of value · by field · 4 values');
  });

  it('counts the points of a scatter and names its split', () => {
    const scatter: AggregatedChartData = {
      labels: [],
      series: [
        {
          name: 'y',
          values: [],
          points: [
            [1, 2],
            [3, 4]
          ]
        }
      ]
    };
    expect(
      chartHeaderLine(
        { ...BAR, chartType: 'scatter', aggregation: 'none', groupByFields: ['plan'] },
        scatter
      )
    ).toBe('orders · against channel · split by plan · 2 points');
  });
});

describe('the 2.3.0 kinds', () => {
  it('words the reason of each new suggestion template', () => {
    expect(reasonWords(rec('single-number', { measures: 3 }))).toBe('one row with three numbers');
    expect(reasonWords(rec('single-number', { measures: 1 }))).toBe('one row with one number');
    expect(reasonWords(rec('histogram', { field: 'durationMs', rows: 1240 }))).toBe(
      'how 1,240 values of durationMs spread'
    );
    expect(
      reasonWords(
        rec('bars-with-line', { x: 'day', amount: 'orders', rate: 'conversionRate', time: true })
      )
    ).toBe('orders as bars, the rate conversionRate as a line');
    expect(
      reasonWords(
        rec('heatmap', { x: 'country', y: 'name', xValues: 5, yValues: 4, grouped: true })
      )
    ).toBe('country has 5 values, name has 4');
    expect(reasonWords(rec('weekday-hour', { time: 'ts', days: 30 }))).toBe(
      'ts over 30 days, by weekday and hour'
    );
    expect(reasonWords(rec('spread', { x: 'country', rate: 'durationMs', categories: 5 }))).toBe(
      'the spread of durationMs over 5 values of country'
    );
  });

  it('words every note of the drawn chart, and no note it does not know', () => {
    expect(noteWords({ code: 'percent-negative', facts: { series: 'refunds' } })).toBe(
      'refunds has a negative value, so the chart draws values, not shares of 100%.'
    );
    expect(noteWords({ code: 'categories-cut', facts: { axis: 'x', shown: 50, total: 120 } })).toBe(
      'The chart shows 50 of 120 categories.'
    );
    expect(noteWords({ code: 'categories-cut', facts: { axis: 'y', shown: 50, total: 80 } })).toBe(
      'The chart shows 50 of 80 rows.'
    );
    expect(noteWords({ code: 'outliers-cut', facts: { shown: 200, total: 1500 } })).toBe(
      'The chart draws the 200 most extreme of 1,500 outliers.'
    );
    expect(
      noteWords({ code: 'few-values', facts: { categories: ['a', 'b', 'c', 'd', 'e'], min: 5 } })
    ).toBe(
      'a, b, c and 2 more hold fewer than 5 values, so the chart draws the values and no box.'
    );
    expect(noteWords({ code: 'few-values', facts: { categories: ['NL'], min: 5 } })).toBe(
      'NL holds fewer than 5 values, so the chart draws the values and no box.'
    );
    expect(noteWords({ code: 'first-row', facts: { rows: 30 } })).toBe(
      'With no aggregation, each number is the first of 30 rows. Pick Sum or Average to use every row.'
    );
    expect(noteWords({ code: 'values-skipped', facts: { field: 'total', skipped: 3 } })).toBe(
      '3 rows hold a value of total that is not a number. The chart leaves them out.'
    );
    expect(noteWords({ code: 'no-dates', facts: { field: 'ts' } })).toBe(
      'ts holds no dates, so there is no weekday or hour to draw. Pick a date for X.'
    );
    expect(noteWords({ code: 'range-unsupported', facts: { field: 'v' } })).toBe(
      'The values of v span more than the chart can divide into bins.'
    );
    expect(noteWords({ code: 'sankey-cut', facts: {} } as never)).toBeNull();
  });

  it('gives each kind the words of its strip, and a new kind the default words', () => {
    expect(stripWords('line')).toEqual({
      x: 'X',
      xPlaceholder: 'Pick a field',
      y: 'Y',
      rows: 'Rows'
    });
    expect(stripWords('kpi')).toMatchObject({
      x: 'Over',
      xPlaceholder: 'A date, for a trend',
      y: 'Show'
    });
    expect(stripWords('histogram')).toMatchObject({ x: 'Values of' });
    expect(stripWords('boxplot')).toMatchObject({
      x: 'By',
      xPlaceholder: 'All rows in one box',
      y: 'Spread of'
    });
    expect(stripWords('heatmap')).toMatchObject({ y: 'Cells', rows: 'Rows' });
    expect(invalidDetailWords('Pick a field for the rows')).toContain('rows of the heatmap');
  });

  it('says the draft in one line, as the narrow editor shows it closed', () => {
    const line: ChartConfig = {
      chartType: 'line',
      xAxisField: 'day',
      yAxisFields: ['revenue', 'orders', 'visitors'],
      aggregation: 'sum',
      dateAggregation: { field: 'day', interval: 'day' }
    };
    expect(chartSentenceWords(line, 'Line')).toBe(
      'Line · day by Day · Sum of revenue, orders and visitors'
    );
    expect(chartSentenceWords({ ...line, yAxisFields: [''] }, 'Line')).toBe(
      'Line · day by Day · no value yet'
    );
    expect(
      chartSentenceWords(
        { chartType: 'histogram', xAxisField: 'durationMs', aggregation: 'count', bins: 10 },
        'Histogram'
      )
    ).toBe('Histogram · values of durationMs · 10 bins');
    expect(
      chartSentenceWords(
        {
          chartType: 'heatmap',
          xAxisField: 'country',
          yCategoryField: 'name',
          yAxisFields: ['durationMs'],
          aggregation: 'avg'
        },
        'Heatmap'
      )
    ).toBe('Heatmap · country × name · Average of durationMs');
    expect(
      chartSentenceWords(
        { chartType: 'kpi', xAxisField: '', yAxisFields: ['orders'], aggregation: 'sum' },
        'Single number'
      )
    ).toBe('Single number · Sum of orders');
  });

  it('titles and heads each kind by the shape of its data', () => {
    const histogram: ChartConfig = {
      chartType: 'histogram',
      xAxisField: 'durationMs',
      aggregation: 'count'
    };
    const bins: AggregatedChartData = {
      labels: ['0', '500'],
      series: [],
      bins: [
        { lo: 0, hi: 500, count: 40 },
        { lo: 500, hi: 1000, count: 20 }
      ]
    };
    expect(chartTitleWords(histogram)).toBe('Distribution of durationMs');
    expect(chartHeaderLine(histogram, bins)).toBe('Values of durationMs · 2 bins · 60 rows');

    const box: ChartConfig = {
      chartType: 'boxplot',
      xAxisField: 'country',
      yAxisFields: ['durationMs'],
      aggregation: 'none'
    };
    const boxes: AggregatedChartData = {
      labels: ['DE', 'US'],
      series: [],
      boxes: [
        { name: 'DE', count: 12, outliers: [] },
        { name: 'US', count: 12, outliers: [] }
      ]
    };
    expect(chartTitleWords(box)).toBe('Spread of durationMs by country');
    expect(chartHeaderLine(box, boxes)).toBe('durationMs · by country · 2 boxes');

    const heat: ChartConfig = {
      chartType: 'heatmap',
      xAxisField: 'country',
      yCategoryField: 'name',
      yAxisFields: ['durationMs'],
      aggregation: 'avg'
    };
    const cells: AggregatedChartData = {
      labels: ['DE', 'US', 'FR'],
      series: [],
      heatmap: { yLabels: ['a', 'b'], cells: [[0, 0, 1]], valueName: 'durationMs' }
    };
    expect(chartTitleWords(heat)).toBe('Average of durationMs by country and name');
    expect(chartHeaderLine(heat, cells)).toBe(
      'Average of durationMs · by country · rows by name · 3 × 2 cells'
    );
    const weekday: ChartConfig = {
      chartType: 'heatmap',
      xAxisField: 'ts',
      yAxisFields: ['ts'],
      aggregation: 'count',
      heatmapMode: 'weekday-hour'
    };
    expect(chartTitleWords(weekday)).toBe('Row count by weekday and hour of ts');

    const kpi: ChartConfig = {
      chartType: 'kpi',
      xAxisField: '',
      yAxisFields: ['orders'],
      aggregation: 'sum'
    };
    const numbers: AggregatedChartData = {
      labels: [],
      series: [],
      kpis: [{ field: 'orders', aggregation: 'sum', value: 5 }]
    };
    expect(chartHeaderLine(kpi, numbers)).toBe('');

    const percent: ChartConfig = {
      chartType: 'area',
      xAxisField: 'day',
      yAxisFields: ['revenue'],
      aggregation: 'sum',
      groupByFields: ['channel'],
      stacked: true,
      stackMode: 'percent'
    };
    expect(chartHeaderLine(percent, { ...data(4), percent: true })).toBe(
      'Sum of revenue · by day · split by channel · as shares of 100% · 4 values'
    );
    const mixed: ChartConfig = {
      chartType: 'bar',
      xAxisField: 'day',
      yAxisFields: ['orders', 'rate'],
      aggregation: 'sum',
      seriesTypes: ['bar', 'line']
    };
    expect(chartHeaderLine(mixed, data(4))).toBe(
      'Sum of orders and rate · by day · rate as a line · 4 values'
    );
  });
});
