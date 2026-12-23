---
title: The Time view of a query plan, bars as wide as their time or cost
type: module
covers:
  - src/renderer/results/views/explainView/planModel/planTime.ts @78ed9a167832
  - src/renderer/results/views/explainView/components/planTimeView.tsx @c5008e43117f
  - src/renderer/results/views/explainView/planViewMemory.ts @2969c4f9be00
  - src/renderer/results/views/explainView/components/planRowStyles.tsx @70d097103ba7
  - src/renderer/results/views/explainView/planModel/planTimeFold.ts @e1e23f782b66
edges:
  - {type: part-of, target: sql-plan-model.md}
  - {type: tested-by, target: ../../src/renderer/results/views/explainView/planModel/__tests__/planTime.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/views/explainView/__tests__/planTimeView.client.test.tsx}
last_verified: 2026-12-22
confidence: high
---

# The Time view of a plan

The Explain view can draw a query plan in two ways: as a table (the switch calls it Steps), or as
the Time view. The Time view is an icicle. Each step is a bar as wide as its time, and the steps it
reads from sit under it. When no step was timed, the width is the planner's cost. Read this page
before you change the bars, their labels, the zoom or the time axis. The table and the plan model
are on [sql-plan-model](sql-plan-model.md).

The trap: the left-to-right order is plan order and not run order. A bar's width is its time with
the steps under it, so its own time is only the part before its first child.

## Where the code is

| File | What it holds |
|---|---|
| `planModel/planTime.ts` | `timeLayout`, `ownRegionOf`, `barTextOf`, `timeWidthLine`, `timeTicks`: the layout and the words, pure. |
| `planModel/planTimeFold.ts` | `foldTimeGroups` and `foldTimeChains`. |
| `components/planTimeView.tsx` | The view: plain DOM bars with percent positions. |
| `components/planRowStyles.tsx` | The text tokens of a row and of a path. |
| `planViewMemory.ts` | The chosen drawing and the last plan state. |

The paths are under `src/renderer/results/views/explainView/`.

## The width of a bar

- The plan has one measure for each bar: `totalMs` when a step has a time, else `costTotal`
  (`timeMeasureOf`). A plan with neither, and a compare, have no Time view.
- A step with no such value takes the sum of its children. A pipeline stage's measure is its own
  time, except `$cursor`. The `Pipeline` root is "Whole pipeline" at the elapsed time.
- `timeOwner` moves a CTE (a `WITH` query) under its owner.
- A child's width is its share of the parent's measure inside the parent's span, so a scale reaches
  the whole subtree.
- Children that sum over their parent are scaled to fit and marked approximate, with their subtree.
- A parent that rounds to 0 over measured work takes the children's sum (`summed`). A step with no
  measure is a marker, a sliver at the end of the parent's span.
- A plan with `Shard` nodes is one band for each shard, on one scale. A band is as wide as the
  shard's elapsed time, else as the sum of its stages' estimated times (`shardTime`).
- A zoom lays the step out at the full width under its ancestors. Each ancestor keeps the next bar
  of the path as its child.
- `timeWidthLine` gives the line over the bars. It says only a width that is not the default: a
  cost, a zoom's full width, or the bands of a sharded plan. For a run with no timed step it says
  that the steps were not timed. For the default it returns `undefined`, and the "?" legend explains
  the width.

## The own part and the label

- **The own part is at the bar's left.** `layTree` starts the children after it, and the markers
  stay at the end. An own part at the right, after the children, hides the nesting. `ownRegionOf`
  gives the part from the bar's start to the first child.
- **The fill carries the heat.** The own part takes its heat level and the rest stays quiet
  (`heatBarBackground` in `planTones.tsx`). A label on a hot own part takes the ground colour
  (`heatLabelColor`). The levels and their contrasts are on [plan-view-look](plan-view-look.md).
- **The label starts at the bar's start.** `barTextOf` is the one label rule. The time and the share
  follow the name when the own part is 10% of the plan or more, or when the bar is a leaf. When they
  do not fit, the label is the name and the share, which cannot read as a total. Else it is the
  name.
- A label on a top-level fill is the ground colour, so it must fit in the own part. The view clamps
  it there when a font measures wider than the estimate. A quiet or warm label may run onto the
  bar's track, never past its end.
- The `Pipeline` root shows its total.
- Two sibling bars of one name take the short name of their relation (`nameSiblings`).
- The tooltip starts with "name · own · with the steps under it · share". The keyboard's step opens
  it too.

## A CTE that is read twice

The CTE's steps sit under the reader that ran it, the one with the largest time (`ownCtes` in
`planModel.postgresql.ts`). The other readers say in their tooltip that they read the CTE's stored
rows (`cteReaderNote`), by the CTE of their own scope (`cteProducer` on the node). A test checks
that each bar's own part is its self time within 2%, so the heat and the width read one quantity on
one scale.

## Folded bars

- `foldTimeGroups` folds a run of four or more sibling bars of one group into one bar, when each is
  under 4 pixels wide. The table's group row does the same. The label is the group row's words, such
  as "28 partitions".
- `foldTimeChains` folds a chain of two steps or more, each with one child as wide as itself, into
  one bar, such as "3 steps". The bar has the first step's ID. A click or Down opens it. The
  selection of that first step or a filter's match inside keeps it open.

## The key, the legend and the axis

- A key of two fills, "Own time" and "Steps under it", stands at the right above the axis when the
  width is time. The own fill is the top level's when a step has it.
- The "?" legend's rows for the Time view are Width, Own time, Steps under it, N steps and Zoom. The
  Width row says that left to right is plan order.
- The axis is a container. Under 360 px it keeps 0, the end and the middle one of five ticks, so two
  labels never meet.

## State, keys and colours

- `planViewMemory` belongs to the owner of the view. The drawing holds for the tab, and the plan
  state comes back for the same result document after a switch to JSON and back.
- The active step is `plan.selectedId`, the one source for the keyboard, a click and Show step.
- The bars are memoized. A bar takes the layout's `measure` and not the layout, so a new fold keeps
  the memo of each unchanged bar. The hover is a small store that only the tooltip reads.
- Escape belongs to the plan section, through `dismiss` and an Escape claim. It closes the zoom,
  then the panel, then the filter. `drawingOf` finds the focus target of the drawing for the table
  and the Time view.
- A row's text tokens come from the section's `--plan-fg*` copies, so a selected path row makes no
  cycle of variables.
- A path bar of the filter takes the 5% ground, because the secondary text on the 14% tone measured
  3.93:1, under the 4.5:1 floor.

## Tests

`planTime.client.test.ts` lays out random trees and checks the widths and the labels, in the whole
plan and in a zoom.
