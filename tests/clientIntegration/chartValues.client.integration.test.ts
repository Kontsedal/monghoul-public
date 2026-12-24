/**
 * What the chart makes of the VALUES, and of time.
 *
 * `chartView.client.integration.test.ts` drives the editor and the option builder. This file is the layer
 * underneath them: the result profile (`chartFields.ts` over `@shared/chart/chartProfile`) and the
 * date pipeline of `helpers.ts`, which between them decide which fields the editor offers, what
 * kind each one is, which interval a date chart suggests and which bucket every document lands
 * in. That layer is where the branches are, as in `queryTab/utils` (`bsonValues.client.integration.test.ts`).
 *
 * **S is the whole point of it being here.** Every value below is what the sidecar's own
 * serializer produced from a real MongoDB document, so `extractRawValue` sees an ObjectId as
 * `{$oid: …}`, a 2021 date as `{$date: "…"}` and a 1969 date as `{$date: {$numberLong: …}}`:
 * three different shapes for what a fixture author would have written as one. The first case
 * MEASURES that, because the rest of the file depends on it (trap 21's rule, applied to a second
 * consumer).
 *
 * Two cases guard the classifier: a text field whose NAME ends in `at` (`format`, `chat`,
 * `seat`) is text, not a Date, and a field that holds an object in some documents is not offered
 * as one `[object Object]` category.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and
 * `bun run test:client:integration`. Nothing here saves a chart.
 */

import { ViewType } from '@renderer/results/values/resultTypes';
import type { ChartViewApi } from '@renderer/results/views/chartView/chartView.controller';
import type { ChartEditorApi } from '@renderer/results/views/chartView/components/chartEditor.controller';
import type { FieldMetadata } from '@renderer/results/views/chartView/types';
import type { DateInterval } from '@shared/types';
import {
  arrangeConnection,
  type ConnectedCollection,
  executeQueryTab,
  openCollectionTab,
  queryTabMember
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { type SeededCollection, seedCollection } from '@tests/clientIntegration/mongo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const COLLECTION = 'readings';
const DB_COLLECTION = `db.collection('${COLLECTION}')`;
const DAY_MS = 24 * 60 * 60 * 1000;
const BASE = Date.UTC(2021, 2, 1, 6, 0, 0);

/**
 * Six date SPANS, four documents each — because the interval suggestion is a function of the
 * span the RESULT covers, and the only honest way to move it is to ask for a different result.
 * A `bucket` filter is what selects one span, so the same collection answers for each. The
 * editor takes the interval `recommendCharts` takes (`dateIntervalFor`): the one whose bucket
 * count is closest to 30, within 6 to 120.
 */
const SPANS = [
  { bucket: 0, days: 0.5, interval: 'hour' },
  { bucket: 1, days: 30, interval: 'day' },
  { bucket: 2, days: 120, interval: 'week' },
  { bucket: 3, days: 365, interval: 'month' },
  { bucket: 4, days: 1000, interval: 'month' },
  { bucket: 5, days: 1900, interval: 'quarter' }
] as const;

/**
 * The four documents of a span, in a deliberately SHUFFLED date order (a third of the span,
 * then the end, then the start, then two thirds). The classifier tracks a min and a max as it
 * walks, and an ascending fixture only ever moves the max — so the third document, which is
 * earlier than everything before it, is what makes the min real.
 */
const OFFSETS = [1 / 3, 1, 0, 2 / 3];

let ord = 0;
const SEED = SPANS.flatMap(({ bucket, days }) =>
  OFFSETS.map((offset, i) => ({
    // The visit order, so a case can `sort({ ord: 1 })` rather than trust natural order.
    ord: ord++,
    bucket,
    amount: 10 * (i + 1) + bucket,
    createdAt: new Date(BASE + offset * days * DAY_MS),
    // Before 1970, which is what makes this a `{$date: {$numberLong: …}}` rather than a
    // `{$date: "…"}` — the two shapes have different arms in `extractRawValue`.
    legacyAt: new Date(Date.UTC(1969, 6, 16 + i)),
    // Text, in a field whose NAME ends in `at`. The regression test for a fixed bug: a name
    // alone never makes a date.
    format: ['csv', 'json', 'ndjson'][i % 3] as string,
    // A date field that is only sometimes a date, which is what a real collection looks like
    // after a schema change. The first document by `ord` parses, so the field IS a date.
    mixedAt: i === 3 ? 'n/a' : new Date(BASE + i * DAY_MS).toISOString(),
    // ISO-SHAPED and unparseable, in a field whose name says nothing — the one combination
    // that lands on `categorical` after the date parse has already been attempted.
    code: '2026-13-45',
    kind: bucket % 2 === 0 ? 'text' : 'iso',
    label: bucket % 2 === 0 ? `alpha-${i}` : `2026-03-0${i + 1}`,
    // Null in one document of every span, so a NESTED path has to survive its parent being
    // null — and so `meta` itself is a path that holds an object.
    meta: i === 1 ? null : { region: ['eu', 'us', 'apac'][(i + bucket) % 3] }
  }))
);

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;

function viewer() {
  return queryTabMember(harness, tabId).resultViewer;
}

function chartApi(): ChartViewApi {
  const member = viewer()
    .views.items.peek()
    .find((m) => m.key === ViewType.CHART);
  if (!member) throw new Error('no chart member');
  return member.api as ChartViewApi;
}

/**
 * Run `code` and hand back a chart member built over THAT result.
 *
 * Two traps. **The result type does not tell two executions apart** (trap 22), and neither does
 * a document count that several of these queries share, so the wait is on the record's own
 * `code`: `tab:execute-complete` carries the whole tab, which is what says which execution a
 * result belongs to. And **`data` is a pushed input** (trap 34): a chart member that survives the
 * execution keeps the documents it was constructed with, because headless nothing plays the
 * bridge. Leaving the view and coming back is the app's own way of handing the chart the new
 * result, and it is what makes every case below read a member that describes what is actually on
 * screen.
 */
async function chartFor(code: string, documentCount: number): Promise<ChartViewApi> {
  const view = viewer();
  const before = view.tab.peek().result?.value;
  await executeQueryTab(harness, tabId, {
    code,
    until: () => {
      const record = view.tab.peek();
      return (
        record.code === code &&
        record.result?.executing === false &&
        record.result?.value !== before &&
        view.documentCount.peek() === documentCount
      );
    },
    label: `${documentCount} documents for ${code}`
  });

  view.onViewChange(ViewType.TREE);
  await waitFor(() => !view.views.items.peek().some((m) => m.key === ViewType.CHART), {
    label: 'the previous chart member disposed'
  });
  view.onViewChange(ViewType.CHART);
  await waitFor(() => view.views.items.peek().some((m) => m.key === ViewType.CHART), {
    label: 'the chart member'
  });
  return chartApi();
}

/** The editor of a fresh result: no chart is saved here, so it is open. */
async function editorOf(chart: ChartViewApi): Promise<ChartEditorApi> {
  await waitFor(() => chart.editor.items.peek().length === 1, { label: 'the editor member' });
  return chart.editor.items.peek()[0]!.api;
}

/** The option the editor's chart draws now. */
function optionOf<T>(editor: ChartEditorApi): T {
  const chart = editor.chart.peek();
  if (!chart?.ok) throw new Error('the editor draws no chart');
  return chart.option as unknown as T;
}

const byPath = (chart: ChartViewApi): Map<string, FieldMetadata> =>
  new Map(chart.fields.peek().map((f) => [f.path, f]));

beforeAll(async () => {
  fixture = await seedCollection('chartvalues', COLLECTION, SEED);
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'chart-values',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('the classifier, over what the sidecar actually sends', () => {
  it('measures every value shape a real document carries', async () => {
    const chart = await chartFor(`${DB_COLLECTION}.find().sort({ ord: 1 })`, SEED.length);
    const fields = byPath(chart);

    // The walk offers scalars and descends into plain objects. `meta` is COLLECTED as a path
    // too — it is null in six documents, and a null is a chartable value — but it is dropped
    // before the list, because nothing in it ever classified as anything (see the `meta` case
    // below). What is left is the path underneath it.
    expect([...fields.keys()].sort()).toEqual([
      '_id',
      'amount',
      'bucket',
      'code',
      'createdAt',
      'format',
      'kind',
      'label',
      'legacyAt',
      'meta.region',
      'mixedAt',
      'ord'
    ]);

    // An ObjectId reaches the classifier as `{$oid: …}` — the arm of `extractRawValue` that a
    // string `_id` (which is what every other chart fixture uses) never takes. Unwrapped it is
    // the hex string, so the field is categorical with one value per document, and the profile
    // reads it as an identifier; NOT unwrapped it would have been one repeated `[object Object]`.
    expect(fields.get('_id')?.type).toBe('categorical');
    expect(fields.get('_id')?.stats?.uniqueCount).toBe(SEED.length);
    expect(chart.profile.peek().fields.find((f) => f.path === '_id')?.role).toBe('id');

    // A 2021 date is `{$date: "2021-03-01T06:00:00Z"}`; a 1969 one is
    // `{$date: {$numberLong: "-…"}}`, because relaxed extended JSON only spells a date as an
    // ISO string inside [1970, 9999]. Both have to come out as the same kind of field.
    expect(fields.get('createdAt')?.type).toBe('date');
    expect(fields.get('legacyAt')?.type).toBe('date');
    expect(fields.get('legacyAt')?.stats?.dateRange?.[0]?.toISOString()).toBe(
      new Date(Date.UTC(1969, 6, 16)).toISOString()
    );
    expect(fields.get('legacyAt')?.stats?.dateRange?.[1]?.toISOString()).toBe(
      new Date(Date.UTC(1969, 6, 19)).toISOString()
    );

    // The range is a min AND a max, which is only visible on a fixture whose dates do not
    // arrive in order: the earliest document is the third of every span.
    const range = fields.get('createdAt')?.stats?.dateRange;
    expect(range?.[0]?.toISOString()).toBe(new Date(BASE).toISOString());
    expect(range?.[1]?.toISOString()).toBe(new Date(BASE + 1900 * DAY_MS).toISOString());

    // A string that LOOKS like a date is parsed before it is believed: `2026-13-45` matches
    // the ISO shape, fails the parse, and the field name says nothing — so it is text.
    expect(fields.get('code')?.type).toBe('categorical');

    // A name never makes a date: `format` ends in `at`, and it is text, because none of its
    // values is a date. A field that is only SOMETIMES a date is mixed in the profile, the editor
    // shows the type of its largest group, and its range covers the values it could read.
    expect(fields.get('format')?.type).toBe('categorical');
    expect(fields.get('format')?.stats?.uniqueCount).toBe(3);
    expect(fields.get('mixedAt')?.type).toBe('date');
    expect(fields.get('mixedAt')?.stats?.dateRange?.[0]?.toISOString()).toBe(
      new Date(BASE).toISOString()
    );
    expect(fields.get('mixedAt')?.stats?.dateRange?.[1]?.toISOString()).toBe(
      new Date(BASE + 2 * DAY_MS).toISOString()
    );

    // A path that holds an OBJECT in some documents and null in the rest is not offered at all.
    // Offered, it would show the Unknown badge and one distinct value, `[object Object]`: the path
    // is collected because a null is chartable. Its children are what you chart.
    expect(fields.has('meta')).toBe(false);

    // The nested path survives its parent being null in six of the twenty-four documents —
    // the walk stops at the null rather than throwing, and counts it as a missing value.
    expect(fields.get('meta.region')?.type).toBe('categorical');
    expect(fields.get('meta.region')?.stats?.nullCount).toBe(SPANS.length);
    expect(fields.get('meta.region')?.stats?.uniqueCount).toBe(3);

    expect(fields.get('amount')?.type).toBe('numeric');
    expect(fields.get('kind')?.type).toBe('categorical');
  }, 60_000);

  it('suggests only a row count when the result has neither a date nor a number', async () => {
    // A projection is a real user action and the cheapest way to take fields AWAY: with only
    // text left there is no time to trend and no measure to add up, so every suggestion counts
    // the rows of a category, and none is a line over time.
    //
    // It is a `$project` rather than `find({}, {…})` because the sandbox is the DRIVER, not
    // the shell: `find`'s second argument is the driver's options bag, so mongosh's projection
    // form is silently ignored and the query comes back with every field (filed).
    const chart = await chartFor(
      `${DB_COLLECTION}.aggregate([{ $project: { kind: 1, code: 1, _id: 0 } }])`,
      SEED.length
    );
    expect([...byPath(chart).keys()].sort()).toEqual(['code', 'kind']);

    const suggestions = chart.recommendations.peek();
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions.every((r) => r.config.aggregation === 'count')).toBe(true);
    expect(suggestions.some((r) => r.config.chartType === 'line')).toBe(false);
    expect(suggestions[0]?.config.xAxisField).toBe('kind');
    // The editor draws the first one at once, and its value picker reads it as the row count.
    const editor = await editorOf(chart);
    expect(editor.rowCount.peek()).toBe(true);
  }, 60_000);
});

describe('the date pipeline', () => {
  it('suggests an interval from the span the result actually covers', async () => {
    for (const span of SPANS) {
      const chart = await chartFor(`${DB_COLLECTION}.find({ bucket: ${span.bucket} })`, 4);
      const editor = await editorOf(chart);

      // Choosing a date X is what turns date grouping on, and the interval it proposes is a
      // function of the range the PROFILE measured off these four documents. (Moving off it
      // first, because the first suggestion may already be on `createdAt`.)
      editor.setX('format');
      editor.setX('createdAt');
      expect(editor.isDateX.peek()).toBe(true);
      expect(editor.config.peek().dateAggregation).toEqual({
        field: 'createdAt',
        interval: span.interval
      });
    }
  }, 120_000);

  it('buckets the same dates six ways, and each interval has its own spelling', async () => {
    const chart = await chartFor(`${DB_COLLECTION}.find()`, SEED.length);
    const editor = await editorOf(chart);
    editor.setChartType('line');
    editor.setX('createdAt');
    editor.setValue(0, 'amount');
    editor.setAggregation('sum');

    const labelsFor = (interval: DateInterval): string[] => {
      editor.setInterval(interval);
      return optionOf<{ xAxis: { data: string[] } }>(editor).xAxis.data;
    };

    // Every interval writes its own canonical key, and the keys are what the chart sorts on —
    // so the spelling is load-bearing, not cosmetic. (Local time, hence a shape rather than a
    // literal: the runner's zone decides which hour a UTC instant falls in.)
    expect(labelsFor('hour').every((l) => /^\d{4}-\d{2}-\d{2} \d{2}:00$/.test(l))).toBe(true);
    expect(labelsFor('day').every((l) => /^\d{4}-\d{2}-\d{2}$/.test(l))).toBe(true);
    expect(labelsFor('week').every((l) => /^\d{4}-W\d{2}$/.test(l))).toBe(true);
    expect(labelsFor('month').every((l) => /^\d{4}-\d{2}$/.test(l))).toBe(true);
    expect(labelsFor('quarter').every((l) => /^\d{4}-Q[1-4]$/.test(l))).toBe(true);
    expect(labelsFor('year').every((l) => /^\d{4}$/.test(l))).toBe(true);

    // A coarser interval can only merge buckets, never split them… A date axis is filled from
    // the first date to the last, up to 2,000 buckets. The 1,900 days by the hour pass that, so
    // the hour axis keeps only the hours that hold rows, and it is left out of the order.
    const counts = (['day', 'week', 'month', 'quarter', 'year'] as const).map(
      (i) => labelsFor(i).length
    );
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(counts[0]).toBeGreaterThan(counts[4]!);
    expect(labelsFor('hour').length).toBeLessThanOrEqual(SEED.length);

    // …and no document is lost on the way: every bucketing of the same result totals the same.
    const total = SEED.reduce((sum, d) => sum + d.amount, 0);
    for (const interval of ['hour', 'day', 'week', 'month', 'quarter', 'year'] as const) {
      editor.setInterval(interval);
      const option = optionOf<{ series: { data: number[] }[] }>(editor);
      expect(option.series[0]?.data.reduce((a, b) => a + b, 0)).toBe(total);
    }
  }, 60_000);

  it('charts a text field named like a date as text', async () => {
    const chart = await chartFor(`${DB_COLLECTION}.find()`, SEED.length);
    const editor = await editorOf(chart);

    // On the editor: a text field whose name ends in `at` turns nothing on and charts its own
    // values. As a Date field it would enable date aggregation, drop every document in `parseDate`
    // and draw an empty chart the user had no obvious way out of.
    editor.setChartType('bar');
    editor.setX('format');
    expect(editor.isDateX.peek()).toBe(false);
    expect(editor.config.peek().dateAggregation).toBeUndefined();

    editor.setValue(0, 'amount');
    expect(editor.invalid.peek()).toBeNull();
    const option = optionOf<{ xAxis: { data: string[] } }>(editor);
    expect(option.xAxis.data).toEqual(['csv', 'json', 'ndjson']);
  }, 60_000);

  it('keeps the rows it can read when a date field is only sometimes a date', async () => {
    const chart = await chartFor(`${DB_COLLECTION}.find()`, SEED.length);
    const editor = await editorOf(chart);

    // `mixedAt` is an ISO string in three documents of every span and `n/a` in the fourth — a
    // collection mid-migration. It IS a date, so grouping by an interval turns on…
    editor.setChartType('line');
    editor.setX('mixedAt');
    expect(editor.isDateX.peek()).toBe(true);
    editor.setInterval('day');
    editor.setValue(0, 'amount');
    editor.setAggregation('sum');

    // …and the rows it cannot parse are dropped rather than bucketed under a bogus date: three
    // days of data, and a total that is exactly the documents that had one.
    const option = optionOf<{ xAxis: { data: string[] }; series: { data: number[] }[] }>(editor);
    expect(option.xAxis.data).toHaveLength(3);
    const readable = SEED.filter((d) => d.mixedAt !== 'n/a');
    expect(readable).toHaveLength(SEED.length - SPANS.length);
    expect(option.series[0]?.data.reduce((a, b) => a + b, 0)).toBe(
      readable.reduce((a, d) => a + d.amount, 0)
    );
  }, 60_000);

  it('re-targets an existing aggregation when the x-field moves to another date', async () => {
    const chart = await chartFor(`${DB_COLLECTION}.find()`, SEED.length);
    const editor = await editorOf(chart);

    editor.setChartType('line');
    editor.setX('createdAt');
    editor.setInterval('quarter');
    expect(editor.config.peek().dateAggregation).toEqual({
      field: 'createdAt',
      interval: 'quarter'
    });

    // Moving to a SECOND date field is neither an enable nor a clear: the interval the user
    // chose survives and only the field it points at changes. (A fixture with one date field
    // cannot tell this arm from the enable above it.)
    editor.setX('legacyAt');
    expect(editor.config.peek().dateAggregation).toEqual({
      field: 'legacyAt',
      interval: 'quarter'
    });

    editor.setValue(0, 'amount');
    expect(optionOf<{ xAxis: { data: string[] } }>(editor).xAxis.data).toEqual(['1969-Q3']);
  }, 60_000);

  it('shows the interval when a field the user already chose becomes a date', async () => {
    // `label` is text in the even buckets and an ISO date in the odd ones, so the SAME path
    // changes type between two results. The editor reads the result through its parent's
    // signals, so the re-run reaches an editor the user left open with the X standing still.
    const isoChart = await chartFor(`${DB_COLLECTION}.find({ kind: 'iso' })`, 12);
    expect(byPath(isoChart).get('label')?.type).toBe('date');
    const isoDocs = isoChart.dataArray.peek();

    const chart = await chartFor(`${DB_COLLECTION}.find({ kind: 'text' })`, 12);
    expect(byPath(chart).get('label')?.type).toBe('categorical');
    const editor = await editorOf(chart);
    editor.setX('label');
    expect(editor.isDateX.peek()).toBe(false);
    expect(editor.config.peek().dateAggregation).toBeUndefined();

    // The push is the bridge's own (`setData`), which is how a re-run reaches the chart view.
    chart.setData(isoDocs);

    // The X is a date now, so the strip offers its interval. The editor groups by one only when
    // the user picks it, or picks the X again: it does not change a draft the user touched.
    expect(editor.isDateX.peek()).toBe(true);
    expect(editor.config.peek().dateAggregation).toBeUndefined();
    // Four dates over three days: 73 hours is the count of buckets nearest 30 within 6 to 120.
    editor.setX('label');
    expect(editor.config.peek().dateAggregation).toEqual({ field: 'label', interval: 'hour' });
  }, 60_000);
});
