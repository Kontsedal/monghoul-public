---
title: The chart view (the editor, the suggestions, the chart kinds)
type: module
covers:
  - src/shared/chart/chartConfig.ts @d0a531103814
  - src/shared/chart/chartKinds.ts @9ea5572b68ed
  - src/shared/chart/chartProfile.ts @3adf11214f3e
  - src/shared/chart/chartProfileScan.ts @8b4f02c032ac
  - src/shared/chart/chartValueRead.ts @33f3cd94e1e6
  - src/shared/chart/chartFieldRank.ts @b41a89ee1aa3
  - src/shared/chart/chartRecommend.ts @613c011e1528
  - src/shared/chart/chartRecommendContext.ts @b0547635fd00
  - src/shared/chart/chartRecommendKinds.ts @538bb7bdb5f4
  - src/shared/chart/chartDateKeys.ts @5762f1efcbf9
  - src/shared/chart/chartExactness.ts @c8cea81607f5
  - src/renderer/results/views/chartView/chartView.controller.ts @384cb126e711
  - src/renderer/results/views/chartView/components/chartEditor.controller.ts @dc60a1ccdbee
  - src/renderer/results/views/chartView/chartDraft.ts @ecdbd27d63cc
  - src/renderer/results/views/chartView/chartWords.ts @2806d72d049d
  - src/renderer/results/views/chartView/chartFields.ts @eb17d791cd84
  - src/renderer/results/views/chartView/chartData/chartData.ts @377aed234cae
  - src/renderer/results/views/chartView/helpers.ts @db475300c623
  - src/renderer/results/views/chartView/chartData/chartDates.ts @5e3bed116f5f
  - src/renderer/results/views/chartView/chartData/chartCategories.ts @0b295c8bb0b0
  - src/renderer/results/views/chartView/chartOption/buildChartOption.ts @505b76ee87f7
  - src/renderer/results/views/chartView/chartOption/chartCartesianSeries.ts @2af271e86ca5
  - src/renderer/results/views/chartView/chartOption/chartPieOption.ts @6c67526b7e47
  - src/renderer/results/views/chartView/chartOption/chartZoom.ts @925ff6e30611
  - src/renderer/results/views/chartView/chartOption/chartAxis.ts @c5788e74c4ee
  - src/renderer/results/views/chartView/chartData/chartScatter.ts @34bcbaf1533a
  - src/renderer/results/views/chartView/chartData/chartPercent.ts @b436acf5c819
  - src/renderer/results/views/chartView/chartData/chartKpi.ts @f73b74be4f8f
  - src/renderer/results/views/chartView/chartData/chartHistogram.ts @39ad9a08f2eb
  - src/renderer/results/views/chartView/chartData/chartHeatmap.ts @3be0216ca404
  - src/renderer/results/views/chartView/chartData/chartBoxplot.ts @be42cb54e367
  - src/renderer/results/views/chartView/chartData/chartSummary.ts @9ada7b575845
  - src/renderer/results/views/chartView/chartRoundingNote.ts @3b33f97459af
  - src/renderer/results/views/chartView/constants.ts @e828145f7918
  - src/renderer/results/views/chartView/chartView.view.tsx @052938d3454e
  - src/renderer/results/views/chartView/components/chartEditor.view.tsx @9718f96f0d17
  - src/renderer/results/views/chartView/components/chartEditorStrip.tsx @a4e0cd90e410
  - src/renderer/results/views/chartView/components/chartEditorOptions.tsx @7b903d03feaa
  - src/renderer/results/views/chartView/components/chartEditorParts.tsx @f0c78cb25ad0
  - src/renderer/results/views/chartView/components/chartDisplay.tsx @40678c9d8503
edges:
  - {type: related, target: postgresql-runs-result-views.md}
  - {type: related, target: ../flows/exact-result-types.md}
  - {type: related, target: mcp-tools.md}
  - {type: related, target: ../decisions/a-fresh-result-draws-its-first-suggestion.md}
  - {type: related, target: ../pitfalls/a-spread-into-math-min-overflows-the-stack.md}
  - {type: tested-by, target: ../../src/shared/chart/__tests__/chartProfile.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/chart/__tests__/chartRecommend.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/chart/__tests__/chartKinds.unit.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/views/chartView/__tests__/chartDraft.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/views/chartView/components/__tests__/chartEditor.controller.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/views/chartView/__tests__/chartEndToEnd.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/views/chartView/components/__tests__/chartEditorWork.client.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/chartView.client.integration.test.ts}
  - {type: related, target: ../pitfalls/a-bucket-count-does-not-prove-a-bucket-each.md}
  - {type: documented-in, target: ../../FEATURES.md}
last_verified: 2026-12-22
confidence: high
---

# The chart view

This page covers the Chart view of a result: the result profile, the suggestions, the chart
editor, the saved chart, and the code that turns rows into an ECharts option. The view is
MongoDB's, and a SQL draft and a Redis console use the same controller.

The trap: a per-kind rule belongs in `chartKinds.ts`. The editor, the draft and the saved config
all read the registry. A rule written beside a kind's id in a view or in `chartDraft.ts` is a
second source, and the two drift apart.

## Where the code is

| File | What it holds |
|---|---|
| `shared/chart/chartConfig.ts` | `ChartConfig` and `CHART_TYPE_IDS`, the one list the three zod schemas read. |
| `shared/chart/chartKinds.ts` | `CHART_KINDS`: each kind's slots, roles, value count and options. |
| `shared/chart/chartProfile.ts`, `chartProfileScan.ts` | `profileResult`: the field roles, the sample, `preAggregated`. |
| `shared/chart/chartValueRead.ts` | The value readers that the profile and the chart share. |
| `shared/chart/chartFieldRank.ts` | `rankFields`: a score and a reason code per field and slot. |
| `shared/chart/chartRecommend.ts`, `chartRecommendContext.ts`, `chartRecommendKinds.ts` | `recommendCharts`: the templates and the warnings, and `fieldIntervalFor`. |
| `shared/chart/chartDateKeys.ts` | `formatDateByInterval`, the bucket key of a date in local time, and `keepsDatesApart`. |
| `shared/chart/chartExactness.ts` | What a chart rounds. See [exact-result-types](../flows/exact-result-types.md). |
| `chartView/chartView.controller.ts` | The view's state: the profile, the suggestions, the saved chart, the editor member. |
| `chartView/components/chartEditor.controller.ts` | The editor: the draft, the re-run rule, Undo, the chart `computed`. |
| `chartView/chartDraft.ts` | The pure changes of the draft, `invalidReason`, `savedConfigOf`, `fieldOptions`. |
| `chartView/chartWords.ts` | Every word of the editor and of the saved chart's header. |
| `chartView/chartFields.ts` | The field list off the profile, `chartFieldKinds`, the declared SQL types. |
| `chartView/chartData/chartData.ts` | `buildChartData` and `chartOptionInputOf`: the seam. `dataInputOf`, `lookInputOf`, `exactnessInputOf`: the parts of a config. |
| `chartView/helpers.ts` | `aggregateChartData`, `scatterChartData`, `categoryText`, `sameChartConfig`, `keepEqualValue`. |
| `chartView/chartData/chartDates.ts`, `chartCategories.ts` | `parseDate`, the date buckets and their fill, and the X keys of the heatmap and the box plot. |
| `chartView/chartOption/buildChartOption.ts`, `chartAxis.ts` | The ECharts option, the axis labels and names. |
| `chartView/chartOption/chartCartesianSeries.ts`, `chartPieOption.ts`, `chartZoom.ts` | The line, area and bar series, the pie, and the zoom of many labels. |
| `chartView/chartData/chartScatter.ts`, `chartPercent.ts`, `chartKpi.ts`, `chartHistogram.ts`, `chartHeatmap.ts`, `chartBoxplot.ts`, and `chartView/chartOption/chartKpiOption.ts`, `chartHistogramOption.ts`, `chartHeatmapOption.ts`, `chartBoxplotOption.ts` | The data and the option of each kind that has its own. |
| `chartView/chartData/chartSummary.ts` | `chartTotal` and `pieSeriesNote`. |
| `chartView/chartRoundingNote.ts` | `chartRounding`: the fields and the note for one result. |
| `chartView/components/chartEditor*.tsx` | The editor's view, strip, More options and suggestion parts. |
| `chartView/components/chartDisplay.tsx` | The saved chart, its header and its PNG export. |

`chartView/` in the table is `src/renderer/results/views/chartView/`.

## How a result reaches the chart

- A MongoDB query tab: `resultViewerController` builds `chartViewController` as a member of its
  `views` collection while the view is Chart. The bridge pushes `data` and `chartConfig`, and
  `handleChartConfigSave` in `resultViewer.documentActions.ts` saves the config on the tab.
- A SQL draft: `createProviderChart` in `providerQuery.chart.ts` makes one document a row with
  `sqlChartDocuments` and declares the column types with `declareChartColumnTypes`. The profile
  takes a declared type as given, so a text column of digits stays text.
- A Redis console: `createProviderChart` with `documents: redisChartDocuments`. It declares no
  types, so the profile reads the values.
- The declared types live in a `WeakMap` keyed by the documents array, so the profile cannot read
  the types of one result with the rows of another.

## The profile and the suggestions

- `profileResult` reads up to 5,000 rows (`PROFILE_LIMITS`): a result of up to 5,000 rows whole,
  a larger one as its first 2,000 and an even stride over the rest. It finds a field in every
  sampled row. It records at most 200 paths, at most 6 segments deep.
- A field's role is `id`, `time`, `measure`, `dimension`, `freeText`, `array` or `other`
  (`roleOf`). A number with an id name and unique values is an `id`, and no template sums one.
- A name that names a measure wins over the sequence rule and the few-values rule
  (`measureNamed`). So `amount` of 1 to 30 in row order is a measure. An
  ID name or ID-shaped values still win, because the `id` rule comes first.
- An epoch number is a date only when 98% of the values sit in an epoch range and the last word of
  the name is a time word (`TIME_WORDS`). A field reads its text as numbers when 98% of its values are numbers,
  the native ones and the text that matches `CANONICAL_NUMBER` counted together.
  `CANONICAL_NUMBER` refuses a leading zero, a plus and a space.
- The profile and the chart read a date with one parser, `parseIsoDate`, through `parseDate` in
  the renderer. A date or a time with no zone is local time, because the buckets are local.
- `preAggregated` is a unique key over at most 1,000 rows: one or two fields, or all the `_id`
  fields of a `$group`. Outside the key there must be a number, and only numbers, arrays and empty
  fields, with no identifier. The draft then takes the aggregation `none`, which the UI calls
  Value (`aggregationFor`).
- A time field of a grouped result keeps its distinct sampled dates (`distinctDates`).
  `fieldIntervalFor` takes the interval of the span only when `keepsDatesApart` finds a bucket for
  each of those dates. Else it takes the first finer interval that keeps them apart, or none. The
  reason is on
  [a-bucket-count-does-not-prove-a-bucket-each](../pitfalls/a-bucket-count-does-not-prove-a-bucket-each.md).
- `recommendCharts` fills fixed templates from `rankFields` and returns at most five charts, best
  first, each with a reason code and its facts. Only the title is text. `chartWords.ts` words the
  reasons (`reasonWords`), so a reason can change its words without a change to the rules.
- No template suggests a 100% stack, because a profile cannot see a question about shares.

## The editor and its draft

- `chartViewController` keeps `localConfig`, the saved chart, and `isEditing`. Its `editor` is a
  0-or-1 collection that exists while the editor is open or no chart is saved. It does not read
  the rows, so a re-run with no rows keeps the draft.
- The draft is one `ChartConfig` that may hold empty slots (`''`). On a fresh result it is the
  first suggestion, drawn at once and not saved. The reasons are on
  [a-fresh-result-draws-its-first-suggestion](../decisions/a-fresh-result-draws-its-first-suggestion.md).
- A re-run gives an untouched fresh draft the new first suggestion. A touched draft and the draft
  of a saved chart stay. `appliedIndex` is derived, so the marked suggestion follows both.
- A suggestion that replaces a draft of the user's own keeps it for one Undo. Any other change
  drops it.
- Each change is a pure function of `chartDraft.ts` (`withChartType`, `withX`, `withValue`, …).
  `withChartType` keeps what fits the new kind by the registry. A split moves to the rows of a
  heatmap and back, and a histogram takes the first value as its X.
- `savedConfigOf` drops the empty slots, `presetId`, the legacy `yAxisField`, and each look option
  the kind does not apply. It keeps every key the data reads: the values, the split, the date
  interval of the X, the sort and the limit. So a saved chart that the editor opens and saves with
  no change draws the same data. `chartDraft.client.test.ts` checks this over every kind.
- A change of type or of a field drops a data key the new chart does not read (`withChartType`,
  `withX`). `withSort` and `withLimit` drop their key on a type that has no sort or limit.
- `savedConfigOf` passes on a key it does not know, but the storage schema drops it. So a config
  of a newer version does not keep its own keys through an edit. The editor only opens it.
- An external change of the config, such as `chart_set`, closes the editor only when the value
  differs (`sameChartConfig`). The reason is on
  [olas-write-vs-replace](../pitfalls/olas-write-vs-replace.md).

## From the rows to the drawn chart

- `buildChartData(rows, config, fieldKinds)` gives the labels, the series and any notes. A
  histogram, a single number, a heatmap and a box plot each have their own data function. A
  scatter of a numeric X gives one point per row (`scatterChartData`). The rest go through
  `aggregateChartData`, and a 100% stack then goes through `percentStack`.
- `chartOptionInputOf(config, data, theme, extras)` gives the input of `buildChartOption`. The X
  axis gets its interval only when the date aggregation groups the X field.
- The editor's chart, the saved chart and its PNG export all call this seam, so a new kind or a
  new key changes `chartData.ts` and not the three callers.
- Each step reads its own part of the config: `dataInputOf` for `buildChartData`, `lookInputOf`
  for the option, and `exactnessInputOf` for the rounding scan. The editor and `ChartDisplay` keep
  each part with `keepEqualValue` while its JSON value stays the same. So a title, a legend, the
  labels or a width draws the chart again from the data it has, and the rows are not read again.
  `chartEditorWork.client.test.ts` counts the calls.
- `chartEndToEnd.client.test.ts` is the place for a test from the rows through the profile and the first
  suggestion to the drawn data.
- In `aggregateChartData`, an empty bucket is 0 for `sum` and `count` and `null`, a gap, for the
  rest (`bucketValue`). A date axis gets every bucket between its first and last date
  (`bucketKeysBetween`), up to 2,000 buckets. Past that it keeps only the buckets with rows. An hour moves by elapsed time, so the walk passes the night the clock
  goes back. A limit
  with no sort ranks by the first series, largest first. A sort skips a date axis, which keeps its
  time order.
- The group key of a row is a JSON array of its group values, so two groups whose values join to
  the same text stay apart. Each value carries its kind, so the number 1 and the text "1" are two
  groups, and `buildSeriesNames` names the second "1 (2)". A Long, a Decimal128 and a number are
  one kind.
- On X the key is the label (`categoryText`), so the number 1 and the text "1" are one category.
  An object or an array is its JSON text, as a group and on X.
- With the aggregation `none`, a bucket that holds more than one value shows the first.
  `aggregateChartData` and the heatmap count such buckets into a `values-merged` note.
- No `Math.min(...)` or `Math.max(...)` in the chart code takes a data-sized array (a search over
  `chartView/` and the `chart` files of `shared/`). The spreads in `chartProfile.ts` and
  `chartRecommendContext.ts` take a list of kinds or of measures. See
  [a-spread-into-math-min-overflows-the-stack](../pitfalls/a-spread-into-math-min-overflows-the-stack.md).
- A note of the data is a code with facts (`ChartNote` in `types.ts`), and `noteWords` words it.
  A code the words do not know shows nothing.

## Where the words live

- `chartWords.ts` holds the words of the suggestions, the field facts, the warnings and the notes.
  `stripWords` gives the strip of each kind, and `chartSentenceWords` the one line of the narrow
  editor. `chartTitleWords` gives the title a chart builds from its fields, and `chartHeaderLine`
  the saved chart's header line.
- `constants.ts` holds the labels of the aggregations, the date intervals and the limits.
- `chartKinds.ts` holds each kind's label and description for the type picker.

## How to change the common things

- **Add a chart kind.** Add the id to `CHART_TYPE_IDS`, an entry to `CHART_KINDS` and an icon to
  `chartIcons.tsx`. Add a data branch in `buildChartData` and a case in `buildChartOption`. Add
  strip words in `chartWords.ts` if the kind does not read as X and Y. The typecheck fails until the
  registry and the icon have the kind.
- **Add an option.** Add the key to `ChartConfig` and to the three schemas: `schemas.ts`,
  `chartTools.ts` and `favoriteTools.ts`. Add a `ChartOptionKey` with its keys in `OPTION_KEYS`,
  and the kinds that take it in `CHART_KINDS`. Add a line in `savedConfigOf` and a control in
  `chartEditorOptions.tsx`. A key missing from `chartConfigSchema` is stripped on save.
- **Change a suggestion.** Edit its template in `chartRecommend.ts` or `chartRecommendKinds.ts`,
  and its words in `reasonWords`.

## Not built

- A click on a mark does nothing. It does not show the mark's rows and does not copy the mark as
  a filter.
- A histogram of a date field is not offered. Date text that is not ISO, such as
  "March 3, 2024", is text to the profile, so the editor offers it no date interval.
- `chart_set` works on MongoDB query tabs only. It checks the fields it names against the
  profile's field list, so it takes every field the editor offers.

## Related

- [postgresql-runs-result-views](postgresql-runs-result-views.md): the chart of a SQL draft
- [exact-result-types](../flows/exact-result-types.md): what a chart rounds, and its note
- [mcp-tools](mcp-tools.md): `chart_set`
- [olas-write-vs-replace](../pitfalls/olas-write-vs-replace.md): why the sync compares values
