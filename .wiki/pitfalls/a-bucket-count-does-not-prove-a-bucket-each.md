---
title: A bucket count over a span does not prove each row has its own bucket
type: pitfall
covers:
  - src/shared/chart/chartRecommendContext.ts @b0547635fd00
  - src/shared/chart/chartDateKeys.ts @5762f1efcbf9
  - src/shared/chart/chartProfile.ts @3adf11214f3e
  - src/renderer/results/views/chartView/chartDraft.ts @ecdbd27d63cc
  - src/renderer/results/views/chartView/helpers.ts @db475300c623
edges:
  - {type: related, target: ../modules/chart-view.md}
  - {type: tested-by, target: ../../src/renderer/results/views/chartView/__tests__/chartEndToEnd.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# A bucket count over a span does not prove each row has its own bucket

A grouped result has one row per date, and the chart draws it with the aggregation `none`, which
the editor calls Value. Value shows the first value of a bucket and drops the others. So a date
interval on such a result is safe only when no two of its dates fall in one bucket.

The trap is to check this with arithmetic: take an interval when the span holds at least as many
buckets as the result has dates. That count says the dates could each have a bucket. It does not
say that they do: dates bunch, and a span of 30 days has 30 day buckets whether its three dates
are on three days or on one.

| Date | Total |
|---|---|
| 1 January, 12:00 | 10 |
| 1 January, 12:01 | 20 |
| 31 January, 12:00 | 30 |

A count rule takes a daily interval here. The two dates of 1 January share one bucket, and the
chart draws 10 and 30 and drops 20.

## The rule

- Check a bucket rule on the values, not on a count. `keepsDatesApart` in `chartDateKeys.ts`
  forms the bucket key of each date and compares the number of keys with the number of dates.
- The profile keeps the distinct sampled dates of a grouped result's time field
  (`distinctDates`), so the rule has the values to check. `fieldIntervalFor` in
  `chartRecommendContext.ts` takes the interval of the span only when its keys keep the dates
  apart, then tries each finer interval, and with none takes no interval. The suggestions and the
  editor's `intervalFor` both read it.
- Keep a net in the data for a config that a rule did not make, such as a saved chart. With
  Value, `aggregateChartData` and the heatmap count the buckets that hold more than one value.
  They add a `values-merged` note: "Value shows the first of several rows in 1 bucket, up to 2 rows in
  one. Pick Sum or Average, or a finer interval."
- A test of such a rule needs dates that bunch inside the span. `chartEndToEnd.client.test.ts` holds the
  three rows above.
