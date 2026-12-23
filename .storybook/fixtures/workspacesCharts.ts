/**
 * The chart workspaces, split out of `workspaces.ts` when that file crossed the 800-line cap.
 *
 * A real seam rather than a cut at the line count: these three fixtures are the only users of
 * `chartPanel`, so the helper comes with them and nothing else in the catalogue moves. They are
 * re-exported from `workspaces.ts`, so every story keeps importing them from where it always did.
 */

import type { QueryResult } from '@shared/types';
import type { MockDocument } from './documents';
import { DAILY_METRICS, EVENTS } from './documents';
import { collscan, ixscan, panel, queryTab, result, workspace } from './workspace';

/**
 * One panel holding one saved chart, with the result taking the whole panel.
 *
 * `resultFullscreen: 'tab'` is the toggle in the result toolbar, so a panel here shows what a user
 * sees after pressing it. Without it eight panels would each spend a third of their height on an
 * editor nobody is reading in a chart dashboard.
 */
function chartPanel(
  id: string,
  title: string,
  chartConfig: NonNullable<QueryResult['chartConfig']>,
  documents: MockDocument[] = DAILY_METRICS
) {
  const isMetrics = documents === DAILY_METRICS;
  return panel(id, [
    queryTab({
      title,
      code: isMetrics
        ? 'db.daily_metrics.find({}).sort({ day: 1 })'
        : "db.events.find({ ts: { $gte: ISODate('2026-08-24') } })",
      dbName: 'analytics',
      viewType: 'chart',
      resultFullscreen: 'tab',
      result: result(documents, {
        chartConfig,
        explainStats: isMetrics
          ? collscan(documents.length, 3_650)
          : ixscan('ts_-1', documents.length)
      })
    })
  ]);
}

/**
 * Charts `orders`, a plain number. `DECIMAL_CHART` below charts `revenue`, a Decimal128.
 *
 * They are the two SHAPES a number arrives in, and relaxed EJSON wraps only one of them.
 */
export const CHART_VIEW = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders by day',
      code: 'db.daily_metrics.find({}).sort({ day: 1 })',
      dbName: 'analytics',
      viewType: 'chart',
      result: result(DAILY_METRICS, {
        explainStats: collscan(DAILY_METRICS.length, 3_650),
        chartConfig: {
          chartType: 'area',
          xAxisField: 'day',
          yAxisFields: ['orders'],
          aggregation: 'sum',
          title: 'Orders by day',
          showLegend: true,
          dateAggregation: { field: 'day', interval: 'day' }
        }
      })
    })
  ])
]);

/**
 * The same chart over the Decimal128 column, which is what someone charting money would pick.
 *
 * A fixture that spells BSON the way the wire does is the only thing that can catch a chart that
 * draws a flat line at zero: relaxed EJSON sends Decimal128 and Long WRAPPED, and plain numbers in
 * a fixture would hide it.
 */
export const DECIMAL_CHART = workspace([
  panel('panel-main', [
    queryTab({
      title: 'revenue by day',
      code: 'db.daily_metrics.find({}).sort({ day: 1 })',
      dbName: 'analytics',
      viewType: 'chart',
      result: result(DAILY_METRICS, {
        explainStats: collscan(DAILY_METRICS.length, 3_650),
        chartConfig: {
          chartType: 'area',
          xAxisField: 'day',
          yAxisFields: ['revenue'],
          aggregation: 'sum',
          title: 'Revenue by day',
          showLegend: true,
          dateAggregation: { field: 'day', interval: 'day' }
        }
      })
    })
  ])
]);

/**
 * Eight saved charts in one workspace, four across and two down, so the website can show what the
 * chart view draws. A real workspace: eight query tabs in the product's split layout, each with a
 * chart the wizard would write and `resultFullscreen: 'tab'`. It is a dense comparison workspace,
 * and the site should say so. The six chart types are bar, horizontal bar, line, pie, scatter and
 * area (FEATURES.md section 6); stacking is an option, not a seventh type.
 */
export const CHART_GRID = workspace(
  [
    chartPanel('chart-line', 'Orders by day', {
      chartType: 'line',
      xAxisField: 'day',
      yAxisFields: ['orders'],
      aggregation: 'sum',
      title: 'Orders by day',
      showLegend: true,
      dateAggregation: { field: 'day', interval: 'day' }
    }),
    chartPanel('chart-area', 'Revenue by day', {
      chartType: 'area',
      xAxisField: 'day',
      yAxisFields: ['revenue'],
      aggregation: 'sum',
      title: 'Revenue by day',
      showLegend: true,
      dateAggregation: { field: 'day', interval: 'day' }
    }),
    chartPanel('chart-dual', 'Revenue and visitors', {
      chartType: 'line',
      xAxisField: 'day',
      yAxisFields: ['revenue', 'visitors'],
      aggregation: 'sum',
      title: 'Revenue and visitors, dual axis',
      showLegend: true,
      dateAggregation: { field: 'day', interval: 'day' },
      dualAxis: { rightAxisIndices: [1] }
    }),
    // Revenue against visitors, not conversionRate against orders. The fixture computes
    // conversionRate as orders / (orders * 34 + 1), so it is near-constant by construction and
    // scattered into a flat line: a chart that showed the fixture's arithmetic rather than what a
    // scatter is for.
    chartPanel('chart-scatter', 'Revenue against visitors', {
      chartType: 'scatter',
      xAxisField: 'visitors',
      yAxisFields: ['revenue'],
      aggregation: 'sum',
      title: 'Revenue against visitors',
      showLegend: false
    }),
    chartPanel('chart-bar', 'Orders by channel', {
      chartType: 'bar',
      xAxisField: 'channel',
      yAxisFields: ['orders'],
      aggregation: 'sum',
      title: 'Orders by channel',
      showLegend: false
    }),
    chartPanel('chart-stacked', 'Revenue by channel', {
      chartType: 'area',
      xAxisField: 'day',
      yAxisFields: ['revenue'],
      aggregation: 'sum',
      title: 'Revenue by channel, stacked',
      showLegend: true,
      groupByFields: ['channel'],
      stacked: true,
      dateAggregation: { field: 'day', interval: 'week' }
    }),
    chartPanel(
      'chart-pie',
      'Events by name',
      {
        chartType: 'pie',
        xAxisField: 'name',
        yAxisFields: ['durationMs'],
        aggregation: 'count',
        title: 'Events by name',
        showLegend: true,
        showLabels: true
      },
      EVENTS
    ),
    chartPanel(
      'chart-hbar',
      'Events by country',
      {
        chartType: 'hbar',
        xAxisField: 'country',
        yAxisFields: ['durationMs'],
        aggregation: 'avg',
        title: 'Average duration by country',
        showLegend: false
      },
      EVENTS
    )
  ],
  {
    grid: [
      ['chart-line', 'chart-area', 'chart-dual', 'chart-scatter'],
      ['chart-bar', 'chart-stacked', 'chart-pie', 'chart-hbar']
    ],
    activePanelId: 'chart-line'
  }
);

// ── The chart editor (2.3.0 chart rework, P4b) ──────────────────────────────

/** A query tab on the Chart view of `documents`, with `chartConfig` saved or none. */
function chartTab(
  title: string,
  code: string,
  documents: MockDocument[],
  chartConfig?: NonNullable<QueryResult['chartConfig']>
) {
  return queryTab({
    title,
    code,
    dbName: 'analytics',
    viewType: 'chart',
    result: result(documents, {
      explainStats: collscan(documents.length, 3_650),
      ...(chartConfig && { chartConfig })
    })
  });
}

const DAILY_CODE = 'db.daily_metrics.find({}).sort({ day: 1 })';

/**
 * A month of daily totals with no chart saved: the editor draws the first suggestion at once, as
 * an unsaved draft, and the rail lists the other suggestions.
 */
export const CHART_SUGGESTED = workspace([
  panel('panel-main', [chartTab('daily metrics', DAILY_CODE, DAILY_METRICS)])
]);

/** Two measures on different scales, saved as a line with visitors on a second axis. */
export const CHART_DUAL = workspace([
  panel('panel-main', [
    chartTab('daily metrics', DAILY_CODE, DAILY_METRICS, {
      chartType: 'line',
      xAxisField: 'day',
      yAxisFields: ['orders', 'visitors'],
      aggregation: 'sum',
      dateAggregation: { field: 'day', interval: 'day' },
      dualAxis: { rightAxisIndices: [1] }
    })
  ])
]);

/** Revenue against visitors as a saved scatter with its trend line. */
export const CHART_SCATTER = workspace([
  panel('panel-main', [
    chartTab('daily metrics', DAILY_CODE, DAILY_METRICS, {
      chartType: 'scatter',
      xAxisField: 'visitors',
      yAxisFields: ['revenue'],
      aggregation: 'none',
      showTrendLine: true
    })
  ])
]);

/** Notes with free text and tags: nothing a chart can suggest from. */
const NOTES: MockDocument[] = Array.from({ length: 12 }, (_, i) => ({
  _id: { $oid: `66d1${String(i).padStart(2, '0')}00e4b0a9f3d1c4f0aa${String(i).padStart(2, '0')}` },
  body: `Call with the customer about the renewal of plan ${i}. They asked for an export of every invoice since the start of the year.`,
  tags: ['renewal', 'invoices', 'export'].slice(0, 1 + (i % 3))
}));

/** A result the editor has no suggestion for: empty pickers, and what to pick first. */
export const CHART_NO_SUGGESTION = workspace([
  panel('panel-main', [chartTab('notes', 'db.notes.find({})', NOTES)])
]);

/** 400 orders by 260 customers: a category X with more values than a chart can label. */
const CUSTOMER_ORDERS: MockDocument[] = Array.from({ length: 400 }, (_, i) => ({
  _id: {
    $oid: `66d2${String(i).padStart(4, '0')}e4b0a9f3d1c4f0${String(i % 100).padStart(2, '0')}`
  },
  customer: `customer-${String((i * 7) % 260).padStart(3, '0')}`,
  total: 20 + ((i * 37) % 180),
  status: ['paid', 'paid', 'refunded', 'paid', 'pending'][i % 5]
}));

/** A saved chart of the total by customer, with no limit: the editor warns about the X. */
export const CHART_MANY_CATEGORIES = workspace([
  panel('panel-main', [
    chartTab('orders by customer', 'db.orders.find({})', CUSTOMER_ORDERS, {
      chartType: 'bar',
      xAxisField: 'customer',
      yAxisFields: ['total'],
      aggregation: 'sum'
    })
  ])
]);

/** A query that matched nothing, on the Chart view. */
export const CHART_EMPTY_RESULT = workspace([
  panel('panel-main', [
    chartTab('daily metrics', "db.daily_metrics.find({ day: { $gt: ISODate('2030-01-01') } })", [])
  ])
]);

/**
 * The editor in a narrow panel, beside two saved charts: the suggestions are a row of chips
 * above the strip, and the strip wraps.
 */
export const CHART_SUGGESTED_NARROW = workspace(
  [
    panel('chart-narrow', [chartTab('daily metrics', DAILY_CODE, DAILY_METRICS)]),
    chartPanel('chart-line', 'Orders by day', {
      chartType: 'line',
      xAxisField: 'day',
      yAxisFields: ['orders'],
      aggregation: 'sum',
      dateAggregation: { field: 'day', interval: 'day' }
    }),
    chartPanel('chart-bar', 'Orders by channel', {
      chartType: 'bar',
      xAxisField: 'channel',
      yAxisFields: ['orders'],
      aggregation: 'sum'
    })
  ],
  { grid: [['chart-narrow', 'chart-line', 'chart-bar']], activePanelId: 'chart-narrow' }
);

// More chart kinds, saved and drawn on these rows: single number, histogram, heatmap, box
// plot, 100% stacked area, and bars with a line.

const EVENTS_CODE = "db.events.find({ ts: { $gte: ISODate('2026-08-24') } })";

/** One saved chart of `config` over `documents`, on a whole panel. */
const savedChart = (
  title: string,
  code: string,
  documents: MockDocument[],
  config: NonNullable<QueryResult['chartConfig']>
) => workspace([panel('panel-main', [chartTab(title, code, documents, config)])]);

/** Three totals of August, each with a trend line per day. */
export const CHART_SINGLE_NUMBER = savedChart('august totals', DAILY_CODE, DAILY_METRICS, {
  chartType: 'kpi',
  xAxisField: 'day',
  yAxisFields: ['orders', 'revenue', 'visitors'],
  aggregation: 'sum',
  dateAggregation: { field: 'day', interval: 'day' },
  title: 'August totals'
});

/** How the durations of sixty events spread. */
export const CHART_HISTOGRAM = savedChart('event durations', EVENTS_CODE, EVENTS, {
  chartType: 'histogram',
  xAxisField: 'durationMs',
  aggregation: 'count',
  title: 'Event duration (ms)'
});

/** The average duration in each cell of country by event name. */
export const CHART_HEATMAP = savedChart('events by country', EVENTS_CODE, EVENTS, {
  chartType: 'heatmap',
  xAxisField: 'country',
  yCategoryField: 'name',
  yAxisFields: ['durationMs'],
  aggregation: 'avg',
  showLabels: true,
  title: 'Average duration by country and event'
});

/** The events by weekday and hour of their time. */
export const CHART_HEATMAP_WEEKDAY_HOUR = savedChart('events by hour', EVENTS_CODE, EVENTS, {
  chartType: 'heatmap',
  xAxisField: 'ts',
  yAxisFields: ['ts'],
  aggregation: 'count',
  heatmapMode: 'weekday-hour',
  title: 'Events by weekday and hour'
});

/** The spread of the durations per country. */
export const CHART_BOXPLOT = savedChart('durations by country', EVENTS_CODE, EVENTS, {
  chartType: 'boxplot',
  xAxisField: 'country',
  yAxisFields: ['durationMs'],
  aggregation: 'none',
  title: 'Duration by country'
});

/** Each channel's share of the revenue, per week. */
export const CHART_PERCENT_STACKED = savedChart('revenue share', DAILY_CODE, DAILY_METRICS, {
  chartType: 'area',
  xAxisField: 'day',
  yAxisFields: ['revenue'],
  aggregation: 'sum',
  groupByFields: ['channel'],
  stacked: true,
  stackMode: 'percent',
  showLegend: true,
  dateAggregation: { field: 'day', interval: 'week' },
  title: 'Revenue share by channel'
});

/** Orders as bars and the conversion rate as a line on the right axis. */
export const CHART_BARS_WITH_LINE = savedChart('orders and rate', DAILY_CODE, DAILY_METRICS, {
  chartType: 'bar',
  xAxisField: 'day',
  yAxisFields: ['orders', 'conversionRate'],
  aggregation: 'sum',
  seriesTypes: ['bar', 'line'],
  dualAxis: { rightAxisIndices: [1] },
  showLegend: true,
  dateAggregation: { field: 'day', interval: 'day' },
  title: 'Orders and conversion rate'
});

/** A `$group` of the whole month into one row: the single number is the suggestion. */
export const CHART_ONE_ROW = workspace([
  panel('panel-main', [
    chartTab(
      'august totals',
      "db.daily_metrics.aggregate([{ $group: { _id: null, orders: { $sum: '$orders' }, visitors: { $sum: '$visitors' } } }])",
      [{ _id: null, orders: 5531, visitors: 196_284 }]
    )
  ])
]);
