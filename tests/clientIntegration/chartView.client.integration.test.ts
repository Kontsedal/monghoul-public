/**
 * The chart view and its editor.
 *
 * The chart subtree touches **no dep and no procedure** past the theme: it is a pure state
 * machine over the documents the tab already loaded. So this is the **T** mechanism at full size,
 * with one exception that is worth the file being an integration test rather than a unit one:
 *
 *  - **S**: the field classification runs over documents that came off `mongodb-plain` through
 *    the app's own serializer, so `{$date: …}` / `{$numberDecimal: …}` reach `extractRawValue`
 *    in the shape production hands it, not in the shape a fixture author imagines. A save goes
 *    through `tab.saveChartConfig` to the sidecar's tab record.
 *
 * **The bridge is played in one place, named.** The chart's `onConfigSave` is a pushed command
 * (`chartView.bridge.ts`), so headless nothing is wired and a save silently does nothing. It is
 * wired to the SAME target the app's view hands it, `resultViewer.onChartConfigSave`, so a save
 * travels the app's own path all the way to the tab record. The editor needs no push: the chart
 * view hands it its save when it builds it.
 *
 * The palette is derived from `deps.theme.current()`, so `chartTheme.ts` moves the real theme.
 *
 * **`chartValues.client.integration.test.ts` is this file's other half**: the classifier and the date pipeline
 * underneath the editor (what a field's type is, which interval a span suggests, which bucket a
 * document lands in).
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and
 * `bun run test:client:integration`.
 */

import { ViewType } from '@renderer/results/values/resultTypes';
import { intervalFor, ROW_COUNT } from '@renderer/results/views/chartView/chartDraft';
import type { ChartViewApi } from '@renderer/results/views/chartView/chartView.controller';
import type { ChartEditorApi } from '@renderer/results/views/chartView/components/chartEditor.controller';
import {
  arrangeConnection,
  type ConnectedCollection,
  executeQueryTab,
  openCollectionTab,
  queryTabMember
} from '@tests/clientIntegration/arrange';
import { resetTheme, setThemeColors } from '@tests/clientIntegration/chartTheme';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { type SeededCollection, seedCollection } from '@tests/clientIntegration/mongo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const COLLECTION = 'orders';
const DB_COLLECTION = `db.collection('${COLLECTION}')`;
const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_DAY = Date.UTC(2026, 0, 5);

/**
 * 40 documents, shaped so the real classification has something of every kind to answer for: a
 * date (whose NAME also matches the `/at$/` heuristic), two numerics, two categoricals, a
 * boolean, a nested object (a dotted path), an array (not a chartable path) and a field that is
 * null in every fifth document.
 */
const SEED = Array.from({ length: 40 }, (_, i) => ({
  _id: `o${i}`,
  region: ['eu', 'us', 'apac'][i % 3] as string,
  status: i % 4 === 0 ? 'open' : 'closed',
  revenue: (i + 1) * 10,
  units: (i % 5) + 1,
  flagged: i % 2 === 0,
  // 40 documents three days apart — a 117-day span, which the interval suggester calls a week.
  createdAt: new Date(FIRST_DAY + i * 3 * DAY_MS),
  meta: { channel: i % 2 === 0 ? 'web' : 'retail' },
  tags: ['a', 'b'],
  note: i % 5 === 0 ? null : `note ${i}`
}));

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;

function viewer() {
  return queryTabMember(harness, tabId).resultViewer;
}

/** The chart member, which the view switch builds. */
function chartApi(): ChartViewApi {
  const member = viewer()
    .views.items.peek()
    .find((m) => m.key === ViewType.CHART);
  if (!member) throw new Error('no chart member');
  return member.api as ChartViewApi;
}

/** The live editor. The chart view builds it with its own save, so nothing is pushed here. */
async function editor(): Promise<ChartEditorApi> {
  const chart = chartApi();
  await waitFor(() => chart.editor.items.peek().length === 1, { label: 'an editor member' });
  return chart.editor.items.peek()[0]!.api;
}

/** The editor open over the saved chart, or the open one. */
async function openEditor(): Promise<ChartEditorApi> {
  const chart = chartApi();
  if (!chart.isEditing.peek() && chart.localConfig.peek()) chart.onEdit();
  return editor();
}

type Option = {
  grid: { left: number; right: number; bottom: number; top: number };
  legend?: { itemWidth?: number; show?: boolean };
  title?: { text?: string };
  xAxis: any;
  yAxis: any;
  series: any[];
  dataZoom?: any[];
  tooltip: { valueFormatter: (value: unknown) => string; backgroundColor: string };
};

/**
 * The draft cleared of what a suggestion brought with it: one value, no split, no stack, no
 * sort, no limit, no second axis. The editor starts from a suggestion, and a change of the
 * chart type or the X keeps the rest of the draft, as it should for a person.
 */
function blank(e: ChartEditorApi): void {
  while (e.draft.peek().yAxisFields!.length > 1) e.removeValue(1);
  while ((e.draft.peek().groupByFields ?? []).length > 0) e.removeSplit(0);
  e.setStacked(false);
  e.setSort('none');
  e.setLimit(0);
  e.setDualAxis(false);
}

/** The interval the editor gives a date X: the one `recommendCharts` takes for this profile. */
const intervalOf = (path: string) => intervalFor(chartApi().profile.peek(), path);

/** The option the editor's chart draws now. */
function optionOf(e: ChartEditorApi): Option {
  const chart = e.chart.peek();
  if (!chart?.ok) throw new Error('the editor draws no chart');
  return chart.option as unknown as Option;
}

beforeAll(async () => {
  fixture = await seedCollection('chartview', COLLECTION, SEED);
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'chart-view',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);

  const view = viewer();
  await executeQueryTab(harness, tabId, {
    code: `${DB_COLLECTION}.find()`,
    until: () => view.documentCount.peek() === SEED.length
  });
  view.onViewChange(ViewType.CHART);
  await waitFor(() => view.views.items.peek().some((m) => m.key === ViewType.CHART), {
    label: 'the chart member'
  });
  // The chart's own inputs, as `chartView.bridge.ts` pushes them: the data is the result the tab
  // already holds, and `onConfigSave` is the ResultViewer's own persist command.
  chartApi().setOnConfigSave((config) => view.onChartConfigSave(config));
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
  resetTheme();
});

describe('the fields the chart offers, classified off real documents', () => {
  it('walks every value shape the result carries', async () => {
    const chart = chartApi();
    expect(chart.dataArray.peek()).toHaveLength(SEED.length);

    const byPath = new Map(chart.fields.peek().map((f) => [f.path, f]));
    expect([...byPath.keys()].sort()).toEqual([
      '_id',
      'createdAt',
      'flagged',
      'meta.channel',
      'note',
      'region',
      'revenue',
      'status',
      'units'
    ]);
    // `tags` is absent: an array is not a chartable path, so the walk neither descends into it
    // nor offers it. `meta.channel` IS offered, because a plain object is descended into.
    expect(byPath.has('tags')).toBe(false);

    expect(byPath.get('revenue')?.type).toBe('numeric');
    expect(byPath.get('region')?.type).toBe('categorical');
    expect(byPath.get('flagged')?.type).toBe('boolean');
    expect(byPath.get('meta.channel')?.type).toBe('categorical');
    // The date arrives as the app serializes it, not as a `Date` — this is the half a unit
    // fixture cannot prove.
    expect(byPath.get('createdAt')?.type).toBe('date');

    const revenue = byPath.get('revenue')?.stats;
    expect(revenue?.min).toBe(10);
    expect(revenue?.max).toBe(400);
    expect(revenue?.uniqueCount).toBe(40);
    // Every fifth document has `note: null`, and a null is counted rather than sampled.
    expect(byPath.get('note')?.stats?.nullCount).toBe(8);
    expect(byPath.get('region')?.stats?.uniqueCount).toBe(3);

    const range = byPath.get('createdAt')?.stats?.dateRange;
    expect(range?.[0]?.toISOString()).toBe(new Date(FIRST_DAY).toISOString());
    expect(range?.[1]?.toISOString()).toBe(new Date(FIRST_DAY + 39 * 3 * DAY_MS).toISOString());

    // The editor's pickers read the same profile: the array is offered last, as not useful.
    const e = await editor();
    const xOptions = e.xOptions.peek();
    expect(xOptions.at(-1)).toMatchObject({ path: 'tags', group: 'Not useful here' });
    expect(xOptions.find((o) => o.path === 'createdAt')?.group).toBe('Dates');
  });

  it('holds the editor, unrendered, when the result is empty', async () => {
    const view = viewer();
    // The `until` asks for the settled EMPTY ARRAY, not for `documentCount === 0`. That count is
    // zero whenever `resultValue` is falsy, so `tab:execute-start` clearing the tab satisfies it
    // mid-flight. An array is a state only `tab:execute-complete` can produce.
    const emptyResult = () => {
      const value = view.tab.peek()?.result?.value;
      return Array.isArray(value) && value.length === 0;
    };
    await executeQueryTab(harness, tabId, {
      code: `${DB_COLLECTION}.find({ region: 'nowhere' })`,
      until: emptyResult,
      label: 'the empty result settled on the tab body'
    });
    expect(view.documentCount.peek()).toBe(0);
    view.onViewChange(ViewType.CHART);
    await waitFor(() => view.views.items.peek().some((m) => m.key === ViewType.CHART), {
      label: 'the chart member for the empty result'
    });

    // The member SURVIVES the execute — `viewType: 'chart'` persisted in `beforeAll`, so the
    // view-reset effect keeps the chart selected across results and never disposes it. The live
    // value arrives the way it does in the app: `chartView.bridge.ts` pushes every data change.
    const chart = chartApi();
    chart.setData(view.tab.peek()?.result?.value);
    expect(chart.dataArray.peek()).toEqual([]);
    expect(chart.fields.peek()).toEqual([]);
    // Editing is open (there is no config yet), and the editor member is STILL THERE: the draft
    // is the editor's own signals, so disposing the member on an empty result would empty it.
    // The view is what shows the empty state instead — this member is alive and unrendered.
    expect(chart.isEditing.peek()).toBe(true);
    expect(chart.editor.items.peek()).toHaveLength(1);
    // And there is nothing to cancel BACK to, so the editor gets no Cancel at all.
    expect(chart.onCancel.peek()).toBeUndefined();
    expect((await editor()).onCancel).toBeUndefined();

    // Back to the real result for everything below — pushed into the surviving member the
    // way the bridge would, wired command included.
    await executeQueryTab(harness, tabId, {
      code: `${DB_COLLECTION}.find()`,
      until: () => view.documentCount.peek() === SEED.length
    });
    view.onViewChange(ViewType.CHART);
    await waitFor(() => view.views.items.peek().some((m) => m.key === ViewType.CHART), {
      label: 'the chart member again'
    });
    chartApi().setData(view.tab.peek()?.result?.value);
    chartApi().setOnConfigSave((config) => view.onChartConfigSave(config));
  });
});

describe('the editor', () => {
  it('draws the first suggestion of the real result at once, and saves nothing', async () => {
    const chart = chartApi();
    const e = await editor();
    const [first] = chart.recommendations.peek();
    expect(first).toBeDefined();
    // The untouched draft followed the re-run back to the forty documents.
    expect(e.config.peek()).toEqual(first?.config);
    expect(e.appliedIndex.peek()).toBe(0);
    expect(e.chart.peek()?.ok).toBe(true);
    // A suggestion is not a saved chart.
    expect(chart.localConfig.peek()).toBeUndefined();
    expect(viewer().tab.peek().result?.chartConfig).toBeUndefined();
  });

  it('walks the strip to a config, draws it, and persists it', async () => {
    const view = viewer();
    const chart = chartApi();
    const e = await editor();

    blank(e);
    e.setChartType('bar');
    e.setX('region');
    e.setValue(0, 'revenue');
    e.setAggregation('sum');
    e.setTitle('Revenue by region');
    expect(e.invalid.peek()).toBeNull();

    // The chart is the real aggregation: three regions, summed revenue, one series.
    const option = optionOf(e);
    expect(option.xAxis.data).toEqual(['apac', 'eu', 'us']);
    expect(option.series).toHaveLength(1);
    expect(option.series[0]?.type).toBe('bar');
    const euSum = SEED.filter((d) => d.region === 'eu').reduce((a, d) => a + d.revenue, 0);
    expect(option.series[0]?.data[1]).toBe(euSum);
    // The editor draws the chart as the saved chart shows it: the title is the header's.
    expect(option.title).toBeUndefined();

    // Save: the editor calls the chart's `onSave`, which closes the editor and hands the config
    // to the pushed `onConfigSave` — the ResultViewer's persist, over the wire.
    e.onSave();
    expect(chart.isEditing.peek()).toBe(false);
    expect(chart.localConfig.peek()).toEqual({
      chartType: 'bar',
      xAxisField: 'region',
      yAxisFields: ['revenue'],
      aggregation: 'sum',
      title: 'Revenue by region'
    });
    // And the sidecar really stored it: the record comes back with the chart on it.
    await waitFor(() => view.tab.peek().result?.chartConfig?.xAxisField === 'region', {
      label: 'tab.saveChartConfig round trip'
    });
    expect(view.tab.peek().result?.chartConfig).toMatchObject({ title: 'Revenue by region' });
    expect(view.tab.peek().result?.chartConfig?.presetId).toBeUndefined();

    // The editor is closed — and `onCancel` exists now, because a chart exists to cancel back to.
    expect(chart.editor.items.peek()).toHaveLength(0);
    expect(chart.onCancel.peek()).toBeTypeOf('function');
  });

  it('re-seeds itself from the saved chart when the editor re-opens', async () => {
    const e = await openEditor();
    expect(e.draft.peek()).toEqual({
      chartType: 'bar',
      xAxisField: 'region',
      yAxisFields: ['revenue'],
      aggregation: 'sum',
      title: 'Revenue by region'
    });
    expect(e.unsaved.peek()).toBe(false);
    expect(e.onCancel).toBeTypeOf('function');
  });

  it('suggests an interval from the real date range and aggregates by it', async () => {
    const e = await openEditor();
    e.setChartType('line');
    e.setX('createdAt');
    // A date X groups by the interval `recommendCharts` takes for the span: about 30 buckets,
    // a week over 117 days. These forty orders have a unique `_id` with text, a boolean and a
    // date beside it, and the profile reads them as rows, not as a grouped result whose dates
    // may never share a bucket (it read them grouped, and gave a day, until 2.3.0).
    expect(e.isDateX.peek()).toBe(true);
    expect(intervalOf('createdAt')).toBe('week');
    expect(e.draft.peek().dateAggregation).toEqual({ field: 'createdAt', interval: 'week' });

    e.setInterval('week');
    const option = optionOf(e);
    // Weekly buckets over 117 days, ordered by the date sort rather than lexically.
    expect(option.xAxis.data.length).toBeLessThan(SEED.length);
    expect(option.xAxis.data.length).toBeGreaterThan(10);
    expect(option.series[0]?.type).toBe('line');
    // Every document lands in exactly one bucket, so the totals still add up.
    const total = SEED.reduce((a, d) => a + d.revenue, 0);
    expect(option.series[0]?.data.reduce((a: number, b: number) => a + b, 0)).toBe(total);

    e.setInterval('month');
    expect(optionOf(e).xAxis.data.length).toBeLessThan(option.xAxis.data.length);

    e.onSave();
    expect(chartApi().localConfig.peek()?.dateAggregation).toEqual({
      field: 'createdAt',
      interval: 'month'
    });
  });

  it('plots one numeric against another, and lets the data decide the legend', async () => {
    const e = await openEditor();
    e.setChartType('scatter');
    e.setX('units');
    e.setValue(0, 'revenue');

    const option = optionOf(e);
    // A numeric x-axis makes the scatter a real value/value plot: each point carries its own x,
    // instead of the category index a string x-field would give it.
    expect(option.xAxis.type).toBe('value');
    expect(option.series[0]?.type).toBe('scatter');
    expect(option.series[0]?.data[0]).toHaveLength(2);
    // One point per row: 40 rows over five values of `units`.
    expect(option.series[0]?.data).toHaveLength(SEED.length);
    expect(new Set(option.series[0]?.data.map(([x]: [number]) => x))).toEqual(
      new Set([1, 2, 3, 4, 5])
    );
    // No legend choice made, and one series, so the builder draws none.
    expect(option.legend).toBeUndefined();
  });

  it('draws the row count, stored as a count of X, as a pie', async () => {
    const e = await openEditor();
    e.setChartType('pie');
    e.setX('region');
    e.setValue(0, ROW_COUNT);
    expect(e.rowCount.peek()).toBe(true);
    expect(e.config.peek()).toMatchObject({ yAxisFields: ['region'], aggregation: 'count' });

    const option = optionOf(e);
    expect(option.series[0]?.type).toBe('pie');
    expect(option.series[0]?.data.map((d: { name: string }) => d.name)).toEqual([
      'apac',
      'eu',
      'us'
    ]);
    expect(option.series[0]?.data.reduce((a: number, d: { value: number }) => a + d.value, 0)).toBe(
      SEED.length
    );
  });

  it('stacks one field inside another, which is what a split is', async () => {
    const e = await openEditor();
    blank(e);
    e.setChartType('bar');
    e.setX('region');
    e.setValue(0, 'revenue');
    e.setAggregation('sum');
    e.addSplit();
    e.setSplit(0, 'status');
    e.setStacked(true);

    const option = optionOf(e);
    // With one value the series are named by the SPLIT alone — `status` has two values, so two
    // series over the three regions. (A second value would name them `split - value`.)
    expect(option.series.map((s) => s.name)).toEqual(['closed', 'open']);
    expect(option.xAxis.data).toEqual(['apac', 'eu', 'us']);
    expect(option.series.every((s) => s.data.length === 3)).toBe(true);
    expect(option.series.every((s) => s.stack === 'total')).toBe(true);
    const charted = option.series
      .flatMap((s) => s.data as number[])
      .reduce((a: number, b: number) => a + b, 0);
    expect(charted).toBe(SEED.reduce((a, d) => a + d.revenue, 0));
    const openApac = SEED.filter((d) => d.status === 'open' && d.region === 'apac').reduce(
      (a, d) => a + d.revenue,
      0
    );
    expect(option.series[1]?.data[0]).toBe(openApac);
    e.removeSplit(0);
    e.setStacked(false);
  });

  it('manages the value and split lists, and saves no empty slot', async () => {
    const e = await openEditor();
    e.setChartType('bar');
    e.setValue(0, 'revenue');
    e.addValue();
    expect(e.draft.peek().yAxisFields).toEqual(['revenue', '']);
    // An empty slot is left out of what the chart draws and saves.
    expect(e.config.peek().yAxisFields).toEqual(['revenue']);
    e.setValue(1, 'units');
    expect(e.config.peek().yAxisFields).toEqual(['revenue', 'units']);

    e.addSplit();
    e.setSplit(0, 'region');
    expect(e.config.peek().groupByFields).toEqual(['region']);
    e.removeSplit(0);
    expect(e.config.peek().groupByFields).toBeUndefined();

    e.removeValue(1);
    expect(e.config.peek().yAxisFields).toEqual(['revenue']);
  });

  it('manages the date interval as X moves', async () => {
    const e = await openEditor();
    e.setX('createdAt');
    // The draft re-opened on the SAVED interval (`month`) two cases ago; a move to another X
    // and back suggests from the span again.
    e.setInterval(null);
    expect(e.config.peek().dateAggregation).toBeUndefined();
    e.setX('region');
    expect(e.isDateX.peek()).toBe(false);
    expect(e.config.peek().dateAggregation).toBeUndefined();
    e.setX('createdAt');
    expect(e.config.peek().dateAggregation).toEqual({
      field: 'createdAt',
      interval: intervalOf('createdAt')
    });
    e.setInterval('week');
    expect(e.config.peek().dateAggregation).toEqual({ field: 'createdAt', interval: 'week' });
  });

  it('draws every chart type it offers, and the two an older version saved', async () => {
    const e = await openEditor();
    blank(e);
    e.setX('region');
    e.setValue(0, 'revenue');
    e.setAggregation('sum');

    const seriesOf = (type: Parameters<typeof e.setChartType>[0]) => {
      e.setChartType(type);
      return optionOf(e).series[0] as { type: string; stack?: string; areaStyle?: unknown };
    };
    expect(seriesOf('bar')?.type).toBe('bar');
    expect(seriesOf('hbar')?.type).toBe('bar');
    expect(seriesOf('line')?.type).toBe('line');
    // An area chart is a line with a fill; a stacked one also carries the stack key.
    expect(seriesOf('area')).toMatchObject({ type: 'line' });
    expect(seriesOf('area')?.areaStyle).toBeDefined();
    expect(seriesOf('stackedArea')?.stack).toBe('total');
    expect(seriesOf('stackedBar')?.stack).toBe('total');
    expect(seriesOf('pie')?.type).toBe('pie');
    expect(seriesOf('scatter')?.type).toBe('scatter');

    // A horizontal bar swaps the axes — the category axis is the Y one.
    e.setChartType('hbar');
    const horizontal = optionOf(e);
    expect(horizontal.yAxis.data).toEqual(['apac', 'eu', 'us']);
    expect(horizontal.xAxis.type).toBe('value');
  });

  it('carries More options into the chart and the saved config', async () => {
    const view = viewer();
    const e = await openEditor();
    blank(e);
    e.setChartType('bar');
    e.setX('region');
    e.setValue(0, 'revenue');
    e.setAggregation('sum');
    e.addValue();
    e.setValue(1, 'units');
    e.setTitle('Two metrics');

    // Two values on very different scales is what the second axis is for. Turning it on with no
    // choice made puts the LAST value on the right, which is the useful default.
    e.setDualAxis(true);
    expect(e.draft.peek().dualAxis).toEqual({ rightAxisIndices: [1] });
    e.setRightAxis(0, true);
    expect(e.draft.peek().dualAxis).toEqual({ rightAxisIndices: [0, 1] });
    e.setRightAxis(0, false);
    expect(e.draft.peek().dualAxis).toEqual({ rightAxisIndices: [1] });

    e.setShowLabels(true);
    e.setShowLegend(false);
    e.setSort('desc');
    e.setLimit(2);
    chartApi().setIsSmall(true);

    const option = optionOf(e);
    // Two value axes, the second series pinned to the right one.
    expect(option.yAxis).toHaveLength(2);
    expect(option.series[1]?.yAxisIndex).toBe(1);
    // Sorted by value descending and cut to two categories.
    expect(option.xAxis.data).toHaveLength(2);
    expect(option.series[0]?.label?.show).toBe(true);
    chartApi().setIsSmall(false);

    e.onSave();
    const config = chartApi().localConfig.peek();
    expect(config).toEqual({
      chartType: 'bar',
      xAxisField: 'region',
      yAxisFields: ['revenue', 'units'],
      aggregation: 'sum',
      title: 'Two metrics',
      showLabels: true,
      showLegend: false,
      sortBy: { field: 'value', direction: 'desc' },
      dataLimit: 2,
      dualAxis: { rightAxisIndices: [1] }
    });
    // `stacked` and `showTrendLine` are written only when they apply and are on, so an untouched
    // toggle leaves the key off the record rather than storing a false.
    expect(config?.stacked).toBeUndefined();
    expect(config?.showTrendLine).toBeUndefined();
    await waitFor(() => view.tab.peek().result?.chartConfig?.dataLimit === 2, {
      label: 'the More options round trip'
    });
  });

  it('lays a chart out differently in a small panel and past thirty categories', async () => {
    const e = await openEditor();
    e.setX('region');
    e.setValue(0, 'revenue');
    e.setLimit(0);
    e.setSort('none');
    e.setDualAxis(false);
    // The saved config turned the legend off; the sizes below are legend sizes.
    e.setShowLegend(true);

    // The responsive gauge is a pushed input of the chart view (the panel's width, measured by
    // the view), and it reaches every size in the option: fonts, legend items, grid margins.
    chartApi().setIsSmall(true);
    const small = optionOf(e);
    chartApi().setIsSmall(false);
    const large = optionOf(e);
    expect(small.legend?.itemWidth).toBeLessThan(large.legend?.itemWidth ?? 0);

    for (const type of ['hbar', 'line', 'pie', 'scatter'] as const) {
      e.setChartType(type);
      chartApi().setIsSmall(true);
      expect(e.chart.peek()?.ok).toBe(true);
      chartApi().setIsSmall(false);
      expect(e.chart.peek()?.ok).toBe(true);
    }

    // Past thirty categories a chart stops being readable at once, so the builder adds a zoom
    // slider and tilts the labels. `_id` is unique per document, which is 40 of them.
    e.setChartType('bar');
    e.setX('_id');
    const zoomed = optionOf(e);
    expect(zoomed.xAxis.data).toHaveLength(SEED.length);
    expect(zoomed.dataZoom).toBeDefined();
    expect(zoomed.xAxis.axisLabel?.rotate).toBe(45);

    // And with the legend off the plot claims the space the legend would have taken.
    e.setShowLegend(false);
    const noLegend = optionOf(e);
    e.setShowLegend(true);
    expect(noLegend.grid.bottom).toBeLessThan(optionOf(e).grid.bottom);

    e.setX('region');
  });

  it('takes its palette from the theme in force, light or dark', async () => {
    const e = await openEditor();
    e.setChartType('pie');
    e.setX('region');
    e.setValue(0, 'revenue');

    const tooltipBackground = () => optionOf(e).tooltip.backgroundColor;

    // The default theme is dark, and it is the one every case above ran under. `18181c` is its
    // own `--color-background`: the tooltip is that surface at 95%.
    expect(tooltipBackground()).toBe('rgba(24, 24, 28, 0.95)');

    // `chart` reads `deps.theme.current()` inside the computed, so publishing a theme is enough
    // on its own for the chart to follow.
    setThemeColors({ background: '#ffffff', foreground: '#111827' });
    expect(tooltipBackground()).toBe('rgba(255, 255, 255, 0.95)');

    // A second dark theme, to separate "follows the background" from "is dark".
    setThemeColors({ background: '#0b1020', foreground: '#e5e7eb' });
    expect(tooltipBackground()).toBe('rgba(11, 16, 32, 0.95)');

    resetTheme();
    expect(tooltipBackground()).toBe('rgba(24, 24, 28, 0.95)');
  });

  it('refuses to save an incomplete draft and draws nothing', async () => {
    const chart = chartApi();
    // The case before left its draft open on a pie, and the change to pie kept one value in
    // that draft. The draft is not the saved config, and a Cancel drops it.
    expect(chart.localConfig.peek()?.yAxisFields).toEqual(['revenue', 'units']);
    chart.onCancel.peek()?.();
    await waitFor(() => chart.editor.items.peek().length === 0, { label: 'the draft closed' });
    const e = await openEditor();
    expect(e.config.peek().yAxisFields).toEqual(['revenue', 'units']);

    const before = chart.localConfig.peek();
    e.setX('');
    expect(e.invalid.peek()).toBe('Pick a field for X');
    expect(e.chart.peek()).toBeNull();
    e.onSave();
    expect(chart.localConfig.peek()).toBe(before);
    expect(chart.isEditing.peek()).toBe(true);

    // A trend line is a SCATTER feature. It adds one series per value, so the two values the
    // saved config seeded give four, each trend naming its source.
    e.setX('region');
    e.setChartType('scatter');
    e.setShowTrendLine(true);
    expect(optionOf(e).series.map((s) => s.name)).toEqual([
      'revenue',
      'units',
      'revenue trend',
      'units trend'
    ]);
    expect(optionOf(e).series[2]?.type).toBe('line');
  });
});

describe('the chart’s own state machine', () => {
  it('takes an external config as an override that closes the editor', async () => {
    const chart = chartApi();
    if (!chart.isEditing.peek()) chart.onEdit();
    expect(chart.isEditing.peek()).toBe(true);

    // What an MCP `chart_set` (or another window) does: a new config arrives as a pushed input.
    // The editor closes and the config is adopted.
    chart.setChartConfig({
      chartType: 'pie',
      xAxisField: 'status',
      yAxisField: 'revenue',
      aggregation: 'count',
      presetId: 'distribution-analysis'
    });
    expect(chart.isEditing.peek()).toBe(false);
    expect(chart.localConfig.peek()?.chartType).toBe('pie');
    await waitFor(() => chart.editor.items.peek().length === 0, { label: 'the editor closed' });

    // Pushing the SAME config again is not an external change, so an editor the user just
    // re-opened is not slammed shut by a re-render.
    const same = chart.localConfig.peek()!;
    chart.onEdit();
    chart.setChartConfig(same);
    chart.setChartConfig({ ...same });
    expect(chart.isEditing.peek()).toBe(true);

    // Cancel exists only while there is a config to fall back to, and it just closes the editor.
    chart.setChartConfig({
      chartType: 'bar',
      xAxisField: 'region',
      yAxisField: 'units',
      aggregation: 'sum'
    });
    chart.onEdit();
    chart.onCancel.peek()?.();
    expect(chart.isEditing.peek()).toBe(false);
  });
});

/**
 * The option builder, driven through the editor that produces it.
 *
 * `buildChartOption` answers a different shape for each combination of its inputs — the layout
 * half of the chart. Every case here goes through the editor's `chart`, so the inputs are the
 * ones the app passes rather than ones a unit test could invent.
 */
describe('the option the builder hands ECharts', () => {
  /** One category axis, one value, every switch off — the baseline each case moves ONE step from. */
  async function baseline(): Promise<ChartEditorApi> {
    const e = await openEditor();
    while (e.draft.peek().yAxisFields!.length > 1) e.removeValue(1);
    while ((e.draft.peek().groupByFields ?? []).length > 0) e.removeSplit(0);
    e.setChartType('bar');
    e.setX('region');
    e.setValue(0, 'revenue');
    e.setAggregation('sum');
    e.setTitle('');
    e.setStacked(false);
    e.setSort('none');
    e.setLimit(0);
    e.setShowLegend(true);
    e.setShowLabels(false);
    e.setShowTrendLine(false);
    e.setDualAxis(false);
    chartApi().setIsSmall(false);
    return e;
  }

  const revenueOf = (predicate: (d: (typeof SEED)[number]) => boolean): number =>
    SEED.filter(predicate).reduce((a, d) => a + d.revenue, 0);

  it('opens a config written before yAxisFields existed', async () => {
    // The state machine above left a config with `yAxisField` and no `yAxisFields` — the shape
    // an older save (or an MCP write) still has. The draft widens it into the list the editor
    // works in, or the editor would open on an empty value and read as data loss.
    const chart = chartApi();
    expect(chart.localConfig.peek()?.yAxisFields).toBeUndefined();
    const e = await openEditor();
    expect(e.draft.peek().yAxisFields).toEqual(['units']);
    expect(e.invalid.peek()).toBeNull();
  });

  it('aggregates the same field five ways, and a field it cannot add at all', async () => {
    const e = await baseline();
    const values = () => optionOf(e).series[0].data as number[];
    const perRegion = (fn: (revenues: number[]) => number) =>
      ['apac', 'eu', 'us'].map((r) => fn(SEED.filter((d) => d.region === r).map((d) => d.revenue)));

    expect(values()).toEqual(perRegion((xs) => xs.reduce((a, b) => a + b, 0)));
    e.setAggregation('avg');
    expect(values()).toEqual(perRegion((xs) => xs.reduce((a, b) => a + b, 0) / xs.length));
    e.setAggregation('min');
    expect(values()).toEqual(perRegion((xs) => Math.min(...xs)));
    e.setAggregation('max');
    expect(values()).toEqual(perRegion((xs) => Math.max(...xs)));

    // A value that is not a number contributes nothing to any bucket, and an empty bucket is
    // zero rather than a gap — so a category axis stays intact and the chart is flat.
    e.setAggregation('sum');
    e.setValue(0, 'status');
    expect(values()).toEqual([0, 0, 0]);

    // …except under `count`, which ignores the value and counts the documents that had one.
    e.setAggregation('count');
    expect(values()).toEqual(
      ['apac', 'eu', 'us'].map((r) => SEED.filter((d) => d.region === r).length)
    );
  });

  it('sorts categories by value in both directions', async () => {
    const e = await baseline();
    const byValue = ['apac', 'eu', 'us']
      .map((region) => ({ region, total: revenueOf((d) => d.region === region) }))
      .sort((a, b) => a.total - b.total)
      .map((r) => r.region);

    e.setSort('asc');
    expect(optionOf(e).xAxis.data).toEqual(byValue);
    e.setSort('desc');
    expect(optionOf(e).xAxis.data).toEqual([...byValue].reverse());
    // The sort is by the FIRST series' value, not by the label.
    expect(optionOf(e).xAxis.data).not.toEqual(['apac', 'eu', 'us']);
    // By the label it is the names in order.
    e.setSortField('label');
    e.setSort('asc');
    expect(optionOf(e).xAxis.data).toEqual(['apac', 'eu', 'us']);
  });

  it('names a split series after both halves when there are two values', async () => {
    const view = viewer();
    const e = await baseline();
    e.addValue();
    e.setValue(1, 'units');
    e.addSplit();
    e.setSplit(0, 'status');

    // Two split values × two values: the split alone no longer identifies a series, so the
    // value is appended.
    expect(optionOf(e).series.map((s) => s.name)).toEqual([
      'closed - revenue',
      'closed - units',
      'open - revenue',
      'open - units'
    ]);

    // And the save writes only what is switched ON: a split, and no sort, no limit and no
    // second axis, because none of those is set.
    e.onSave();
    const config = chartApi().localConfig.peek();
    expect(config).toMatchObject({
      xAxisField: 'region',
      yAxisFields: ['revenue', 'units'],
      groupByFields: ['status']
    });
    expect(config?.yAxisField).toBeUndefined();
    expect(config?.sortBy).toBeUndefined();
    expect(config?.dataLimit).toBeUndefined();
    expect(config?.dualAxis).toBeUndefined();
    expect(config?.title).toBeUndefined();
    await waitFor(() => view.tab.peek().result?.chartConfig?.groupByFields?.[0] === 'status', {
      label: 'the grouped config round trip'
    });
  });

  it('drops a document with no x-value, but names one with no split value', async () => {
    const e = await baseline();
    const missing = SEED.filter((d) => d.note === null);
    expect(missing.length).toBeGreaterThan(0);

    // Split by a field that is null in every fifth document, the gap becomes a series of its
    // own — a user can see how much of the total has no value at all.
    e.addSplit();
    e.setSplit(0, 'note');
    const names = optionOf(e).series.map((s) => s.name) as string[];
    expect(names).toContain('(null)');
    const nullSeries = optionOf(e).series.find((s) => s.name === '(null)');
    expect((nullSeries.data as number[]).reduce((a, b) => a + b, 0)).toBe(
      missing.reduce((a, d) => a + d.revenue, 0)
    );

    // As the X the same gap is not a category: a document with no x-value is skipped outright.
    e.removeSplit(0);
    e.setX('note');
    const labels = optionOf(e).xAxis.data as string[];
    expect(labels).toHaveLength(SEED.length - missing.length);
    expect(labels).not.toContain('(null)');
    e.setX('region');
  });

  it('lays a horizontal bar out on its own rules', async () => {
    const e = await baseline();
    e.setChartType('hbar');

    // A horizontal bar has no zoom slider along the bottom, so its grid answers to the legend
    // alone — and with the legend off the plot takes the space back.
    expect(optionOf(e).grid.bottom).toBe(40);
    e.setShowLegend(false);
    expect(optionOf(e).grid.bottom).toBe(8);

    // Stacked, the label goes INSIDE the bar and shrinks with the panel; unstacked it sits to
    // the right of it.
    e.setShowLabels(true);
    e.setStacked(true);
    const stacked = optionOf(e).series[0];
    expect(stacked.stack).toBe('total');
    expect(stacked.itemStyle.borderRadius).toBe(0);
    expect(stacked.label).toMatchObject({ position: 'inside', fontSize: 10 });
    chartApi().setIsSmall(true);
    expect(optionOf(e).series[0].label.fontSize).toBe(8);
    chartApi().setIsSmall(false);
    e.setStacked(false);
    expect(optionOf(e).series[0].label.position).toBe('right');
    expect(optionOf(e).series[0].itemStyle.borderRadius).toEqual([0, 3, 3, 0]);

    // Past thirty categories it grows a slider too — a vertical one, pinned to the value axis.
    e.setX('_id');
    expect(optionOf(e).dataZoom?.[0]).toMatchObject({ type: 'slider', yAxisIndex: 0, width: 18 });
    e.setX('region');
    expect(optionOf(e).dataZoom?.[0]).toEqual({ type: 'inside' });
  });

  it('centres a pie when its legend is off', async () => {
    const e = await baseline();
    e.setChartType('pie');

    expect(optionOf(e).legend).toBeDefined();
    expect(optionOf(e).series[0].center).toEqual(['40%', '50%']);
    e.setShowLegend(false);
    expect(optionOf(e).legend).toBeUndefined();
    // Nothing is reserved on the right any more, so the pie sits in the middle of the panel.
    expect(optionOf(e).series[0].center).toEqual(['50%', '50%']);
  });

  it('fills under a stacked line, more faintly than an area chart', async () => {
    const e = await baseline();
    e.setChartType('line');
    expect(optionOf(e).series[0].areaStyle).toBeUndefined();

    // A line offers no Stacked box, but a config an older version or `chart_set` wrote can stack
    // a line, and the editor keeps it. A stack has to be readable through its own layers, so a
    // stacked LINE gets the fill an area chart gets, at a lower opacity.
    e.setStacked(true);
    const stackedFill = optionOf(e).series[0].areaStyle as { opacity: number };
    expect(stackedFill.opacity).toBe(0.12);
    e.setStacked(false);
    e.setChartType('area');
    const areaFill = optionOf(e).series[0].areaStyle as { color: string; opacity: number };
    expect(areaFill.opacity).toBe(0.16);
    expect(areaFill.color).toBe(optionOf(e).series[0].lineStyle.color);
  });

  it('puts a bar label inside the bar once the bars are stacked', async () => {
    const e = await baseline();
    e.setShowLabels(true);
    expect(optionOf(e).series[0].label).toMatchObject({ position: 'top', fontSize: 10 });

    e.setChartType('stackedBar');
    expect(optionOf(e).series[0].label).toMatchObject({
      position: 'inside',
      fontSize: 10,
      color: '#fff'
    });
    chartApi().setIsSmall(true);
    expect(optionOf(e).series[0].label.fontSize).toBe(8);
    chartApi().setIsSmall(false);
    e.setShowLabels(false);
    expect(optionOf(e).series[0].label).toBeUndefined();
  });

  it('fits a second axis and its name inside the plot box', async () => {
    const e = await baseline();
    e.addValue();
    e.setValue(1, 'units');

    // The margins are pixels, and ECharts shrinks the plot until the labels and the axis names
    // fit, so a second axis needs no margin of its own.
    expect(optionOf(e).grid).toMatchObject({
      left: 12,
      right: 16,
      outerBoundsMode: 'same',
      outerBoundsContain: 'all'
    });
    chartApi().setIsSmall(true);
    expect(optionOf(e).grid).toMatchObject({ left: 8, right: 12 });
    e.setDualAxis(true);
    expect(optionOf(e).grid).toMatchObject({ left: 8, right: 12 });
    chartApi().setIsSmall(false);
    // Each axis is named after the measure it carries.
    expect(optionOf(e).yAxis.map((axis: { name: string }) => axis.name)).toEqual([
      'revenue',
      'units'
    ]);
  });

  it('fits a trend line to a numeric axis, and gives up on a single point', async () => {
    const e = await baseline();
    e.setChartType('scatter');
    e.setX('units');
    e.setShowTrendLine(true);

    // A numeric x-axis makes the regression a real fit: two endpoints, at the smallest and
    // largest x the data has.
    const series = optionOf(e).series;
    expect(series.map((s) => s.name)).toEqual(['revenue', 'Trend']);
    const trend = series[1].data as [number, number][];
    expect(trend).toHaveLength(2);
    expect(trend.map(([x]) => x)).toEqual([1, 5]);
    expect(trend[0]![1]).not.toBe(trend[1]![1]);

    // A scatter draws its rows, so a limit does not apply: the editor drops it from a scatter's
    // config, and all 40 rows stay.
    e.setLimit(1);
    expect(e.config.peek().dataLimit).toBeUndefined();
    expect(optionOf(e).series[0].data).toHaveLength(SEED.length);
    e.setLimit(0);

    // One point is not a line. Split by `_id`, every series is one row, and no trend is drawn
    // flat through it.
    e.addSplit();
    e.setSplit(0, '_id');
    const single = optionOf(e).series;
    expect(single).toHaveLength(SEED.length);
    expect(single.every((s) => s.type === 'scatter' && s.data.length === 1)).toBe(true);
    e.removeSplit(0);
  });

  it('formats the numbers it hands back to ECharts', async () => {
    const e = await baseline();

    const tooltip = optionOf(e).tooltip.valueFormatter;
    expect(tooltip(1_500_000)).toBe('1.5M');
    expect(tooltip(-2_400_000)).toBe('-2.4M');
    expect(tooltip(2_500)).toBe('2.5K');
    expect(tooltip(999)).toBe('999');
    // Under a thousand it is the LOCALE's number — two decimals at most, and a separator this
    // assertion must not assume.
    expect(tooltip(12.3456)).toMatch(/^12[.,]35$/);
    expect(optionOf(e).yAxis.axisLabel.formatter(12_345)).toBe('12.3K');

    // The horizontal bar prints the value on the bar itself, through the same formatter.
    e.setChartType('hbar');
    e.setShowLabels(true);
    expect(optionOf(e).series[0].label.formatter({ value: 1234 })).toBe('1.2K');
  });

  it('rebuilds a saved chart when the view comes back to it', async () => {
    const view = viewer();
    // Leaving the chart disposes its member, and with it an open draft. Coming back builds a NEW
    // member from the tab record — the only path on which the config exists BEFORE the
    // controller does.
    view.onViewChange(ViewType.TABLE);
    await waitFor(() => !view.views.items.peek().some((m) => m.key === ViewType.CHART), {
      label: 'the chart member disposed'
    });
    view.onViewChange(ViewType.CHART);
    await waitFor(() => view.views.items.peek().some((m) => m.key === ViewType.CHART), {
      label: 'a rebuilt chart member'
    });

    const rebuilt = chartApi();
    rebuilt.setOnConfigSave((config) => view.onChartConfigSave(config));
    // It opens SHOWING the saved chart rather than editing it.
    expect(rebuilt.isEditing.peek()).toBe(false);
    expect(rebuilt.localConfig.peek()).toMatchObject({ groupByFields: ['status'] });
    expect(rebuilt.editor.items.peek()).toHaveLength(0);
    expect(rebuilt.onCancel.peek()).toBeTypeOf('function');
  }, 60_000);

  it('opens a config whose preset is gone, and writes no preset id', async () => {
    const chart = chartApi();
    chart.setOnConfigSave((config) => viewer().onChartConfigSave(config));

    // A preset id the build no longer has — any chart an older version saved from a preset.
    chart.setChartConfig({
      chartType: 'bar',
      xAxisField: 'region',
      yAxisField: 'revenue',
      aggregation: 'sum',
      presetId: 'category-breakdown'
    });
    let e = await openEditor();
    expect(e.draft.peek()).toEqual({
      chartType: 'bar',
      xAxisField: 'region',
      yAxisFields: ['revenue'],
      aggregation: 'sum'
    });
    e.onSave();
    expect(chart.localConfig.peek()?.presetId).toBeUndefined();

    // A config with nothing chosen yet opens on the empty X, and saving it is a no-op.
    chart.setChartConfig({ chartType: 'bar', xAxisField: '', aggregation: 'sum' });
    e = await openEditor();
    expect(e.invalid.peek()).toBe('Pick a field for X');
    const before = chart.localConfig.peek();
    e.onSave();
    expect(chart.localConfig.peek()).toBe(before);
    expect(chart.isEditing.peek()).toBe(true);
  });
});
