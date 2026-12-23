---
title: A spread of a data-sized array into Math.min overflows the stack
type: pitfall
covers:
  - src/renderer/results/views/chartView/chartData/chartScatter.ts @34bcbaf1533a
  - src/renderer/results/views/chartView/helpers.ts @db475300c623
  - src/renderer/results/views/chartView/chartData/chartHistogram.ts @39ad9a08f2eb
edges:
  - {type: related, target: ../modules/chart-view.md}
  - {type: tested-by, target: ../../src/renderer/results/views/chartView/chartOption/__tests__/buildChartOption.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/views/chartView/__tests__/helpers.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# A spread of a data-sized array into Math.min overflows the stack

`Math.min(...values)` passes each value as one argument. The engine puts every argument on the
call stack, so an array past the stack's limit throws `RangeError: Maximum call stack size
exceeded`. In the app's WebView the limit is about 125,000 values. A test worker has a larger
stack and throws between 200,000 and 500,000, so a test with a few thousand values passes. Read this
page before you reduce an array of rows to one number.

A chart is where it bites, because a scatter carries one point per row and one aggregation bucket
can hold every row. So `chartScatter.ts` finds the trend line's X range in a loop.
`applyAggregation` in `helpers.ts` uses `vals.reduce((a, b) => Math.min(a, b))`, and the histogram,
which can read 500,000 rows, keeps its values in a `Float64Array` and loops over it.

## The rule

- Do not spread an array whose length follows the data into the arguments of a function. This
  holds for `Math.min`, `Math.max`, `Array.prototype.push(...items)` and
  `String.fromCharCode(...codes)`.
- Use a loop or a `reduce`. A loop that finds the minimum and the maximum in one pass is the
  cheaper of the two.
- A test of the fix needs an array past the test worker's limit, not the app's.
  `buildChartOption.client.test.ts` fits a trend line on 500,000 points for this reason.
