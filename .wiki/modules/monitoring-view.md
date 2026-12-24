---
title: Cluster Monitor view (the controller, the adapters, the Metrics view and the Operations view)
type: module
covers:
  - src/renderer/features/clusterMonitor/clusterMonitor.controller.ts @fa42d383706e
  - src/renderer/features/clusterMonitor/clusterMonitor.engine.ts @d25d06034e23
  - src/renderer/features/clusterMonitor/clusterMonitor.elapsed.ts @ab6fef73598a
  - src/renderer/features/clusterMonitor/clusterMonitor.adapter.ts @9a62fcec88c3
  - src/renderer/features/clusterMonitor/clusterMonitor.helpers.ts @58fbaba02068
  - src/renderer/features/clusterMonitor/clusterMonitor.widths.ts @fbb116f4f053
  - src/renderer/features/clusterMonitor/monitorModel.ts @af19114ae63d
  - src/renderer/features/clusterMonitor/metrics/monitorCharts.helpers.ts @b6d5fc67e49c
  - src/renderer/features/clusterMonitor/slowQueries/slowQueries.controller.ts @ba77f69f9b26
  - src/renderer/features/clusterMonitor/slowQueries/kill/slowQueries.kill.ts @2a8d8e7add5e
  - src/renderer/features/clusterMonitor/slowQueries/toolbar/slowQueriesModeControls.tsx @5e2c8df9be4d
  - src/renderer/features/clusterMonitor/slowQueries/operations/operationsPanel.tsx @8d09da986127
  - src/renderer/features/clusterMonitor/slowQueries/slowQueries.helpers.ts @5680fe095c56
  - src/renderer/features/clusterMonitor/slowQueries/slowQueries.history.ts @c6ac5ddb4ff7
  - src/renderer/features/clusterMonitor/slowQueries/slowQueries.signal.ts @22a79845d0c3
  - src/renderer/features/clusterMonitor/slowQueries/statements/slowQueries.statements.ts @b92acbf08def
  - src/renderer/features/clusterMonitor/slowQueries/queryLog/slowQueries.queryLog.ts @6eb263643ece
  - src/renderer/data/queries/monitoring.ts @06c649b04021
  - src/renderer/workspace/pollLoop.ts @90c98dc8613c
  - src/renderer/features/clusterMonitor/clusterMonitor.view.tsx @49c5aeb30c6c
  - src/renderer/features/clusterMonitor/metrics/metricsGrid.tsx @4574b31a300c
  - src/renderer/features/clusterMonitor/metrics/monitorHealth.tsx @edf3d8747755
  - src/renderer/features/clusterMonitor/metrics/monitorCharts.tsx @9ec27fdd324e
  - src/renderer/features/clusterMonitor/metrics/sparkline.tsx @231d4f5af04e
  - src/renderer/features/clusterMonitor/slowQueries/slowQueriesCells.tsx @9393c808d9df
  - src/renderer/features/clusterMonitor/slowQueries/slowQueriesDetail.tsx @06afd33013c9
  - src/renderer/features/clusterMonitor/slowQueries/slowQueriesSideDetail.tsx @2710196daca6
edges:
  - {type: uses, target: monitoring.md}
  - {type: uses, target: logic.md}
  - {type: related, target: ../pitfalls/olas-fixed-refetch-interval.md}
  - {type: related, target: ../guides/client-architecture.md}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/__tests__/clusterMonitor.controller.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/__tests__/clusterMonitor.lazyAdapter.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/__tests__/clusterMonitor.adapterFailure.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/metrics/__tests__/monitorCharts.helpers.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/slowQueries/__tests__/slowQueries.controller.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/slowQueries/__tests__/slowQueries.signal.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/metrics/__tests__/monitorHealth.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/__tests__/clusterMonitor.pin.client.test.tsx}
last_verified: 2026-12-23
confidence: high
---

# Cluster Monitor view

This page covers the renderer side that all engines share. That is the tab's controller and its
poll, the adapter that turns a sample into a model, the Metrics view. It also covers the Operations view with
its History and its stop of a row. Each engine's words, cards and chips are on its own page.

The trap: the poll interval is the tab's own state, so the controller polls with `pollLoop`. A
`refetchInterval` on a query spec belongs to the shared cache entry, so two tabs with two
intervals cannot both be right. No monitor query spec has one.

## Where the code is

| File | What it holds |
|---|---|
| `features/clusterMonitor/clusterMonitor.controller.ts` | The tab: the poll, the history, the rates, the chart points, the health alerts. |
| `features/clusterMonitor/clusterMonitor.engine.ts` | `createMonitorEngine`: the engine a tab watches, `SNAPSHOT_ENGINES`, and the load of its adapter. |
| `features/clusterMonitor/clusterMonitor.elapsed.ts` | `createElapsed`: the seconds the monitor ran, without its pauses. |
| `features/clusterMonitor/clusterMonitor.adapter.ts` | `adapterFor`, `loadAdapter`, `defaultMonitorAdapter`. |
| `features/clusterMonitor/monitorModel.ts` | `MonitorAdapter`, `MonitorModel`, the card, chart and operations specs. |
| `features/clusterMonitor/clusterMonitor.helpers.ts` | `MAX_HISTORY`, `POLL_OPTIONS`, `CHART_WINDOWS`, `appendChartPoint`, `readOptional`. |
| `features/clusterMonitor/slowQueries/slowQueries.controller.ts` | The Operations view: the modes, the filters, the sorts. |
| `features/clusterMonitor/slowQueries/kill/slowQueries.kill.ts` | `createOperationKill`: the two-click kill of every engine. |
| `features/clusterMonitor/slowQueries/toolbar/slowQueriesModeControls.tsx` | The mode switch and the controls of each mode. |
| `features/clusterMonitor/slowQueries/operations/operationsPanel.tsx` | The Live and History lists, their loading and error states. |
| `features/clusterMonitor/slowQueries/slowQueries.history.ts` | The History fold. |
| `features/clusterMonitor/slowQueries/slowQueries.signal.ts` | `createSessionSignals`: the stop of another engine's row. |
| `data/queries/monitoring.ts` | The query specs of the read procedures. |
| `features/clusterMonitor/metrics/monitorHealth.tsx` | The health panel. |
| `features/clusterMonitor/metrics/monitorCharts.tsx` | The trend charts above the cards. |

The renderer paths in the table are under `src/renderer/`.

## Which engine a tab watches

- `tab.get`, `tab.addClusterMonitor` and the `workspace:tab-added` push carry `providerId` for a
  connection that is not MongoDB (`ClusterMonitorTab.providerId`). The store does not keep it:
  `tab.get` adds it from the profile. A tab with no `providerId` is MongoDB's.
- The engines in `SNAPSHOT_ENGINES` (PostgreSQL, ClickHouse and Redis) poll `monitoring.snapshot`
  from the first fetch. MongoDB polls `getServerStatus`. So the tab never sends MongoDB's procedure
  for another engine's profile.
- A body with no `providerId` keeps the provider that the tab named before for the same
  connection. A new engine clears the history and the chart points, because one adapter cannot
  read another engine's sample.

## The adapters

- `MonitorAdapter` has `toModel`, `rateKeys`, an optional `computeRates`, `health`, `header`,
  `cards`, `pollOptions`, optional `charts`, `operations` and an optional `serverDetails`.
- `toModel` is pure and gives the same model object for the same wire object, so each sample
  converts one time.
- `operations: null` means no operations view, and the toolbar then has no Metrics and Operations
  switch.
- `serverDetails` names a window of every field the server reports, linked from the identity line.
  Only Redis has one.
- `adapterFor` throws for a provider with no monitor, and answers null while the module loads.
  MongoDB's adapter is in the logic root. `loadAdapter` imports the PostgreSQL, ClickHouse and Redis
  adapters with the first tab of the engine, one time, each in its own chunk. In `root.js` each one
  would add 25 KB to 33 KB to the first load.
- While a module loads, the tab holds `defaultMonitorAdapter` (MongoDB's). `snapshot`,
  `model`, `samples` and the Operations view wait for the engine's own adapter, so no sample is read
  with the wrong one.
- The poll does not wait: the first sample is in the history when the adapter comes, and
  `isLoading` stays true until then.
- A load that fails shows the error panel with "The Cluster Monitor of this database type did not
  load:" and the reason, not "Connecting". Its Retry loads the module again, because a failed load
  is not kept.

## The poll and the history

- `pollLoop` runs while the tab has a connection, is not paused and has no error. An error stops
  the poll until the user retries.
- The interval starts at the tab's `pollIntervalMs`, or 5 seconds. `POLL_OPTIONS` offers 1, 2,
  5, 10, 30 and 60 seconds. The monitor never changes the interval itself.
- A snapshot poll asks for `sections: 'slow'`. The server answers its kept copy of each slow
  section until that section's floor passes, so a fast poll stays cheap.
- `monitorSnapshotQuery` has `keepPreviousData`, so a new pick of the database keeps the cards on
  screen until the first sample of the new key lands.
- `history` keeps the last 30 samples (`MAX_HISTORY`). A sample with the same `collectedAt` is
  not added two times. A second copy gives each sparkline a flat step and makes each rate read 0.
- An adapter with its own `computeRates` leaves out a key with no valid rate, and the card prints
  a dash. Without one, the shared `computeRates` reads 0 there.
- The chart points are apart from the history, because a point is a few numbers and a sample is
  the whole wire object. `appendChartPoint` keeps 15 minutes and 900 points at most, each with the
  poll interval. The chart window is 1, 5 or 15 minutes, 5 by default, and is not saved with the
  tab.
- `chartableRates` gives MongoDB's rates to a chart only over a valid interval, because the shared
  rate reads 0 at the first sample and after a counter went down.

## The identity line and the health panel

- The adapter's `header` gives the host, a badge, the facts and `sampleMs`. The line shows
  "Sample N ms", and a notice when a sample took more than half the poll interval.
- The headline counts the critical and warning checks. A healthy chip has no colour, and only
  warn and critical take one.
- A check that the role cannot read is `unknown`: a dashed chip that says "Not available". An
  `unknown` chip or a `partial` one makes the all-well headline "No issues detected in what this
  role can read".
- Only the worst check's sentence shows, critical before warn before unknown. Its link "Show
  <card>" scrolls to the card that carries `data-monitor-card` and focuses its heading.
- The link shows only when that card is in the page, because a chip can warn before a slow read
  fills its card.
- The live region (`role="status"`) holds the headline and the worst check's name, never a value,
  so a poll that changes a value says nothing.
- A card that a warn or critical chip points at takes that tone on its edge. The worse tone wins.

## Charts and sparklines

- Each adapter's `charts` gives the chart specs and `read(model, rates)`. A chart with no value
  in its history is left out, as the cards leave out a section the server does not report.
- x is time over the window. A step is a gap when it is more than 2.5 times the longest of the
  intervals of the two points and the steps beside it. The steps count because the real cadence is
  the interval plus the time the sample took.
- Each chart is a `role="slider"` over time.
- A sparkline places its points by time, and `sparkBreaks` breaks it where a step is more than 2.5
  times the longer of the steps beside it. The first step after a change to a longer interval
  breaks until the next sample joins it.
- `sparkLabel` gives a screen reader the span, the latest value, the low and the high.

## The cards

- `MetricsGrid` renders the adapter's card spec. An item is a `row`, a `bar`, a `group`, a
  `notice`, a `list` or a `picker`. A members card has `rows` or `items`.
- A section in `unavailable` turns its card into a "Not available" notice with the server's hint,
  and the other cards still draw. A slow section that has no answer yet shows "Not read yet".
- A value the server did not report stays out of the gauges, and `readOptional` reads it as
  `null`, so a card prints a dash and not 0.

## The Operations view

- `slowQueriesController` attaches only in the Operations view, for an adapter with `operations`.
  Its key is the engine and the connection. A switch to Metrics disposes it, with the filters, the
  sort and the History.
- The modes are Live, History and a third mode: Profiler on MongoDB, Statements on PostgreSQL,
  Query log on ClickHouse, Slow log on Redis.
- With a `sessions` spec the Live list reads `monitoring.operations`. Without one it reads
  `getCurrentOps`. The search reads a `NeutralOperation` (`toNeutralOperation`).
- History records each row of 1 second or more (`DEFAULT_HISTORY_THRESHOLD_SECS`), 200 at most,
  and drops the oldest first. A row that leaves the Live list completes.
- A row that stays listed but whose duration fell under 1 second, or under the recorded one,
  completes under the key `<key>@<seenAt>`. A PostgreSQL session that went idle and a Redis client
  that stopped waiting stay listed, so their runs need this.
- A row with `fields` takes its state, wait and blockers from each sample. A MongoDB row has no
  `fields` and keeps its own. A later sample that lost the plan or the command keeps the recorded
  one.
- `kill.when` limits which rows have the stop button.
- `createSessionSignals` stops another engine's row. It reads the profile's safe view
  (`providerProfiles.get`). A write-protected profile gets one confirm with the protected words,
  and the call sends `bypassWriteProtection`.
- Terminate always asks the danger confirm, with the buttons Terminate Session and Keep Session.
  A Cancel on a protected profile asks "Cancel Query Anyway" or "Keep Running".
- The server's refusals are the toast. A `requested` answer says "Cancel requested for session
  N", and an `ended` answer says that the row had already ended.
- The Statements and Query log modes read their list when the mode opens. They poll at the tab's
  interval, but at most every 10 seconds, only while the mode shows and the tab is not paused.
- A click on another number column reads the list by that order, and a second click turns the
  direction over the same rows. Each list has its own bridge, so a poll renders that panel only.

## Layout of the Operations view

- The duration text has a 7ch slot and the bar a 160 px cap, so each bar starts at one x.
- From a panel of 1100 px (`OPERATIONS_SIDE_DETAIL_FLOOR`) the chosen row's `CommandDetail` sits
  in `OperationSideDetail` beside the table. It stays there until 10 px under the floor.
- `DetailEditor` wraps long lines and takes Monaco's content height, to 200 px in a row and 480 px
  in the side detail. A height from the line count would cut a long one-line query to two rows
  behind a sideways scroll bar.

## How to change the common things

- **Add an engine.** Write its `SqlMonitoringFeature`, put it in the runtime's `sqlMonitoring`
  map and register `'monitoring'`. Add the engine to `SNAPSHOT_ENGINES` and to `LOADERS`, and
  write its adapter.
- **Add a health chip.** Push it in the adapter's `health`, and give it a `card` whose key is a
  card's key, so the link and the tone find the card.
- **Add a chart.** Add a spec to the adapter's `charts.specs` and its value to `read`.
- **Change the History rule.** Edit `slowQueries.history.ts` and the bounds in
  `slowQueries.helpers.ts`.

## Related

- [monitoring](monitoring.md): the map and the shared rules
- [logic](logic.md): the controller pattern and `pollLoop`
- [olas-fixed-refetch-interval](../pitfalls/olas-fixed-refetch-interval.md): why no spec polls
- [client-architecture](../guides/client-architecture.md)
