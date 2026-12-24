---
title: The look of the plan view (colour roles, verdict, group rows, the step panel)
type: module
covers:
  - src/renderer/results/views/explainView/planModel/planColor.ts @ac76d125bbd4
  - src/renderer/results/views/explainView/components/planTones.tsx @7e5e2e9f9bf2
  - src/renderer/results/views/explainView/planModel/planStrip.ts @78be2db4a813
  - src/renderer/results/views/explainView/planModel/planGroups.ts @8ae15af0c2a4
  - src/renderer/results/views/explainView/components/planGroupMembers.tsx @4ec3d5593dfb
  - src/renderer/results/views/explainView/components/planFindingsStrip.tsx @ca9a75b54850
  - src/renderer/results/views/explainView/components/planHeader.tsx @d302e6644587
  - src/renderer/results/views/explainView/components/planNodePanel.tsx @1c87a43c06e7
  - src/renderer/results/views/explainView/planModel/planAccess.ts @a84e044b37e1
  - src/shared/providers/plan/planStops.ts @bbad1b2c1be8
  - src/renderer/results/views/explainView/components/planAccessLine.tsx @5d3c2425b301
  - src/shared/providers/plan/planDetail.ts @d62d3f831eba
edges:
  - {type: part-of, target: sql-plan-model.md}
  - {type: related, target: plan-time-view.md}
  - {type: tested-by, target: ../../src/renderer/results/views/explainView/planModel/__tests__/planGroups.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The look of the plan view

The plan view draws a query plan in the Explain view of a result: a header, a verdict line, a table
of the steps and a panel for one step. This page says which colour and which words each part takes
and why, and what holds at a narrow width. Read it before you change how any part of a plan looks.
The model behind the view is on [sql-plan-model](sql-plan-model.md), and the drawing by time is on
[plan-time-view](plan-time-view.md).

The trap: colour carries state only. A colour for a step's type, a green index name or a red heavy
step tells the reader about a problem that is not there.

The files are in `src/renderer/results/views/explainView/`.

## The access line

The first question of a reader is "an index, which one, or a full scan". The access line answers it
with one chip for each read.

- **The reads.** `accessOf` (`planAccess.ts`) gives one read for each read operator, in plan order.
  `accessClassOf` classes the operators of each engine: `read`, `lookup`, `part` (a Bitmap Index
  Scan), `chain`, `none` and `unknown`. The `chain` class is FETCH, OR, SORT_MERGE, AND_HASH,
  AND_SORTED, BitmapAnd and BitmapOr. An `unknown` operator makes no chip. A test classes every
  operator of the repository's plan fixtures.

| Engine | Its read operators |
|---|---|
| PostgreSQL | Seq Scan, Index Scan, Index Only Scan, Bitmap Heap Scan |
| MongoDB | COLLSCAN, IXSCAN, IDHACK, the express and clustered scans, COUNT_SCAN, DISTINCT_SCAN, the geo and text scans. EQ_LOOKUP, EQ_LOOKUP_UNWIND and `$lookup` are lookups. |
| SQLite | SCAN and SEARCH. A SCAN through an index is a full scan that names the index, and `sq.full-scan` skips it. |
| ClickHouse | ReadFromMergeTree and LazilyReadFromMergeTree |

- **A read joins its index steps through its own chain only.** The table's name alone would give a
  wrong answer. ModifyTable would make a "Full scan". A subquery's Index Scan of the outer table
  would hide the outer Seq Scan. An OR of IXSCANs with no FETCH would make two chips.
- **The index it names.** A ClickHouse read names the index that pruned, from the node's `pruning`,
  and a `$lookup` names its `indexesUsed`.
- **Partitions join.** The partitions of one table make one chip with a count, the index family
  (`events_p01_kind_idx` to `events_kind_idx`) or "N indexes", and the costliest partition to
  select. `accessShown` shows the reads of three tables.
- **Green is for a direct index read that no warning names**, because it is the one good sign a plan
  gives. A lookup is never green, even through an index. `says` lists the good signs a chip says
  (`pg.uses-index`, `mg.index-used`). `planVerdictOf` drops those by rule and step only, so a note
  on the step stays.
- **The words.** The chip has one form for every engine: method, table, index. The engine's own word
  is in the tooltip and the accessible name (`accessWords`), because "Index scan IXSCAN" says one
  thing twice.
- **ClickHouse's granule pruning is no index scan.** A read that left granules out is a `pruned`
  read, "Pruned read · t · 130 of 1,952 granules", with its indexes in the tooltip. One that left
  none out is a full scan. `ch.skip-index-idle` is a warning when its read holds 50% or more of the
  time (`HEAVY_READ_SHARE`), else a note.

**The result bar draws no scan badge and no time over a plan.** `resultHeader.tsx` checks
`planShown`. While the plan shows, the access line says the scan and the readout says the time, and
a second badge could contradict them. The round trip stays in the timing popover on a clock mark.
The Raw view keeps both.

## Five colour roles

Colour is never the only signal: the number, the bar's length, the mark or the word stays beside it.
`planColor.ts` is the one pure mapping, and `planTones.tsx` is the one place that maps a role to a
theme token.

1. **Heat**, by a step's own share of the plan's time, else of its cost. It is quiet under 10%, warm
   from 10% (`WARM_SHARE`) and the top level from 50% (`HOT_SHARE`). The section on heat below has
   the rules.
2. **Bad**, the warning token, only where a rule's warning is. That is the verdict's triangle, a
   chip's triangle and the name of a scan or a spill (`NAME_RULES`). It is also the Examined ratio,
   the panel's read words (`EXAMINED_RULES`), a misestimate, and the readout value a rule is about. A
   misestimate has two levels: `MISESTIMATE_FACTOR`, and 10 times it. There is no other threshold.
3. **Good**, the success token: a compare's "better", and the check of a direct index read's chip. A
   good sign's mark and the verdict's check take the secondary text colour, and no index name is
   green. The verdict's step link is the text colour with a solid underline, because a green link
   beside "No problem found." reads as praise.
4. **Identifiers**, the result viewer's JSON key and boolean colours, in the step panel's header
   only. On every row they would be the loudest colour of a healthy plan.
5. **Neutral**: the rest. A step name such as FETCH or Hash Join takes no colour for its type.

- **A compare** colours a step's measure and a readout value that moved by 25% or more
  (`CHANGE_RATIO`), and a time also by 0.5 ms or more (`CHANGE_MIN_MS`). Better is in the good tone
  and worse in the bad. "new", "Gone" and the rejected plans stay neutral. A compare draws every bar
  quiet.
- **A filter** sets the roles back to the text tokens on the rows it dims and on a match's path
  (`PLAN_ROLES_OFF`).
- **Contrast.** The bad, good and table-name tones are mixed 15% toward the text colour, and a
  selected row mixes them further (`PLAN_ROLES_SELECTED`). That keeps every role at 4.5:1 on every
  ground of the built-in themes.
- **The ground is a token, `--plan-ground`.** The plan section and the step panel's sticky header
  paint `var(--plan-ground, var(--color-background))`. A SQL tab's result area sets it to the
  secondary token. Do not read the ground from a painted ancestor at mount: that value does not
  follow a theme switch.

## Heat

- The fill carries the heat (`LEVEL` and `ROLE_TOKENS` in `planTones.tsx`). In the Time view the own
  part takes the level and the rest stays quiet.
- Every level is the text colour over the ground, with no hue. The top level takes no red, because
  one step with most of the time is the normal shape of a plan. The plan view does not use the error
  token. A cheap step is never green.
- `heatMixOf` picks the shares for the theme on screen, and the plan section sets them as
  `--plan-quiet-share`, `--plan-quiet2-share`, `--plan-warm-share` and `--plan-hot-share`.

| Level | The share that `heatMixOf` picks |
|---|---|
| quiet | The least that stands 1.1:1 from the ground. |
| warm | The least that stands 2:1 from quiet, with the text at 4.5:1 on it. Where no share gives both, 1.5:1, as in themes with a soft text colour. |
| top | The least from 60% that stands 3:1 from warm, with its label, the ground colour, at 4.5:1 on it. |

- `planHeatContrast.client.test.ts` holds these ratios in every built-in theme on both grounds.
- Amber is the one alarm colour, and a finding takes it the same way in each place. On a warm or top
  fill a bar's mark sits on a small chip of the ground, because amber on the top fill itself is
  under 2:1.

## The verdict and the readout

- **The readout leads.** It has 18 px mono values with 12 px secondary labels on one baseline, with
  the run's time before its rows. The mode is a few secondary words beside "Plan" (`modeShort`),
  with `modeSentence` as the title.
- **The verdict is one line under the access line.** `planVerdictOf` (`planStrip.ts`) gives the
  first problem, with its triangle in amber. Else it gives the most-time step (`mostStepOf`) and
  then "No problem found.", such as "Most time: Seq Scan on sales.orders o, 4.61 ms, 46%. No problem
  found." The step's name is a link that selects the step and opens its panel.
- A check mark stands on that line only when no chip of the access line has the green check.
- A plan that ran nothing starts with "Plan only: nothing ran, so nothing is measured." and then
  names its most-cost step, or its first finding when it has none.
- There is no most-time step when fewer than two steps have a share, because the readout already
  says the one step's time.
- The notes and good signs wait behind a count in words (`restWordsOf`), such as "2 notes and 1 good
  sign".
- A compare with no problem answers the compare (`compareVerdictOf`), such as "Execution 5.0×
  faster: 10.4 ms → 2.10 ms."
- A sharded aggregate's merge sentence is a secondary note under the readout (`readoutNote`).
- Space divides the readout from the verdict, and one hairline opens the table.

## Group rows

- `planGroups.ts` folds four or more siblings (`GROUP_MIN`) of one kind on one table family into a
  group row. The family is the table's name without its partition suffix (`familyOf`: `events_p01`
  to `events`).
- A group's ID is `group:<parent>:<kind>:<family>`, with `:2` for a second shape of one family. Its
  metrics are the members' sums.
- A member with a finding, heat or the selection anywhere under it stays a row of its own.
- A filter opens every step above a match, also one that matches itself (`holds`). The Time view
  opens a group that holds a match or the selection.
- `groupingOf` draws no groups while a compare is on. The most-time step skips the groups. A zoom of
  a group is its parent's.
- `explainView.planView.ts` caches the grouping by the kept IDs. So `plan.roots` is a stable object,
  and the filter does not close on each state change.
- The step panel of a group lists its members (`planGroupMembers.tsx`).

## The row

- **The finding's mark is beside the step's name**, in the Step cell, so the reader sees which step
  it names. A row and a Time view bar draw the mark of a warning or a note only (`markOf`). The
  green chip already says a good sign.
- **The key detail** follows the name in the secondary text. `planDetailOf`
  (`src/shared/providers/plan/planDetail.ts`) calls one pure function for each engine
  (`planDetail.<engine>.ts`). It gives a join's condition, the keys of a sort or a group, and a scan's index
  condition or filter. It also gives a MongoDB stage's main argument, a SQLite SEARCH's key columns, a ClickHouse
  step's keys. A group row has none. The Step cell's title holds the whole detail with the sentence
  of `planDescriptions.*.ts`.
- **PostgreSQL's text** goes through `plainSqlCondition`. It removes the casts and the outer
  brackets, keeps string literals whole, and returns the server's text for a shape it does not know.
- **Small numbers are quiet.** A share under 1%, a time that rounds to 0 and a count of 0 take the
  secondary text (`quietShare`, `quietCount`).
- **A selected row** mixes the text colour into its secondary text, because the secondary token on
  the dark selection ground is under 4.5:1.
- A 1 px guide in the border token runs down the Step column for each level.

## Estimates against zero and under a Limit

- `misestimateAsideOf` gives words in place of a multiplier against 0 rows, so the cell reads "12
  expected, 0 came".
- `stoppedEarlyOf` (`src/shared/providers/plan/planStops.ts`) finds the steps that a Limit stopped
  early. The cell, the panel and the PostgreSQL misestimate rule read it.
- The stop goes down only through steps that give rows as they go, and it ends at a blocking one. In
  PostgreSQL those are Sort, Hash, a plain or hashed Aggregate and a hashed SetOp, and the hash
  join's outer input goes on. In MongoDB they are SORT, GROUP, `$sort`, `$group`, `$bucket` and
  `$bucketAuto`. In ClickHouse they are Sorting, Aggregating, MergingAggregated and CreatingSets.

## The narrow plan

- **The columns drop in one order** as the table narrows. Total goes first (under `ROOMY_PX`, 900).
  Then go Est. rows, the key detail and the share bar, and the narrow tier keeps the percentage. The
  percentage and Rows go last (under `PLAN_SMALL_PX`, 400).
- The section takes the columns from the width the table keeps with the panel beside it, open or
  not. So the columns do not change when the panel opens.
- Under `PLAN_SMALL_PX`, `stepPartsShown` drops a part (table, index, join word, key detail) that
  would show under six characters, and every part after it. A 260 px row is the name and its self
  time.
- **The header is a container.** Under 480 px the readout is a two-column grid of 12 px values, and
  Copy is an icon with `aria-label="Copy"`.
- The step panel's number grid stacks under 260 px. A value is `whitespace-nowrap`, so it never
  breaks inside a number.
- The `Postgresql Draft Plan Narrow*` scenes hold the case of a 260 px plan.

## The step panel

- `planNodePanel.tsx` draws one component wherever the panel shows. A sticky header row holds the
  name, the mark and Close, on `--plan-ground`.
- The step's findings come first. A finding's title is semibold on its own line, and its detail is a
  paragraph under it in the secondary text. The findings list shows titles only.
- `keyRowsOf` (`planPanel.ts`) gives the numbers as rows of a label, a value, words under it and a
  share. A count of 0 gets no row unless the step returned 0.
- `PlanCode` (`planCode.tsx`) is the one code style. Its ground is 5% of the text colour over the
  panel's ground, because the secondary token draws no block on a SQL tab's ground. A copy button
  shows on hover and focus. `shellLinesOf` prints a MongoDB condition in the shell's style, in the
  result viewer's JSON colours.

## Patterns the plan view avoids

These rules apply [ui-guide](../guides/ui-guide.md) to the plan view:

- **No accent line on one edge.** A bar with a finding has its mark and its tooltip. A filter's
  match keeps full contrast. A selected bar takes a ring on all sides. A plain 1 px separator in the
  border colour between sections is allowed.
- **A chip is the app's small control.** The access chip is the secondary `Button` at `xs`
  (`planAccessLine.tsx`) and not a tinted pill. Only its mark carries the tone.
- **Amber once in each place.** "1 problem" is semibold in the text colour, and the triangle before
  it is amber.
- **"~" marks an estimate** wherever one is drawn: the table, the panel, the bars and the width
  line. "about" is for tooltip sentences and accessible names (`timeValueText(..., 'words')`).
- **No filler words.** A label says "A candidate" and not where the candidate came from. The error
  fallback says what to open.
- **The app's own icons.** The info mark is the one the app uses for that meaning elsewhere. The
  verdict has a plain check.
- **Nothing decorative.** There is no gradient but the bar's own-part split, and no glow, coloured
  shadow, blur, emoji or uppercase. The error fallback has the shape of the result viewer's empty
  state.
- **The app's shapes.** There is no box in a box. Bars are `rounded-sm`, tooltips `rounded`, chips
  `rounded-md`, and the share bar is `rounded-full`. Dividers stand only between sections.
- **Motion** is the row's hover colour and the findings chevron's 150 ms turn, which `motion-reduce`
  stops.
- **Every plan tooltip opens on keyboard focus too.** The full text of a cut cell is in the step
  panel, which Enter opens.
