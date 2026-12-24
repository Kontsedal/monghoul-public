---
title: A fresh result draws its first suggestion as an unsaved draft
type: decision
covers:
  - src/renderer/results/views/chartView/components/chartEditor.controller.ts @dc60a1ccdbee
  - src/renderer/results/views/chartView/chartView.controller.ts @384cb126e711
  - src/shared/chart/chartRecommend.ts @613c011e1528
  - src/renderer/results/views/chartView/components/chartEditorStrip.tsx @a4e0cd90e410
edges:
  - {type: related, target: ../modules/chart-view.md}
  - {type: tested-by, target: ../../src/renderer/results/views/chartView/components/__tests__/chartEditor.controller.client.test.ts}
  - {type: documented-in, target: ../../FEATURES.md}
last_verified: 2026-12-22
confidence: high
---

# A fresh result draws its first suggestion as an unsaved draft

The Chart view of a query result suggests charts. This page says why it draws the first suggestion
at once and does not start from an empty form. Read it before you change what the view opens with.

## The rule

When the Chart view opens on a result with no saved chart, the editor's draft is the first
suggestion of `recommendCharts`, and the editor draws it at once. The draft is not saved. Beside
Save chart the editor says "Suggested, not saved", and only Save chart stores the chart on the tab.

With no suggestion, the draft is `EMPTY_DRAFT`: the pickers are empty, and the chart area says
what to pick (`invalidReason` and `invalidDetailWords`).

A re-run of the query gives an untouched fresh draft the new first suggestion. A draft the user
changed, and the draft of a saved chart, stay as they are (`chartEditor.controller.ts`, the
effect over `recommendations`).

## What was rejected

A wizard of chart presets was rejected. In it a person must pick a preset, an X field and a value
field before the first chart draws.

## Why

- A result already says most of what a chart needs: which field is a date, which is a category,
  which is a number. The profile reads it, so asking the person to say it again is a cost with no
  gain.
- A chart on screen at once shows the person what the Chart view can do. An empty form shows them
  only work.
- The first suggestion is the simplest true chart for the result. The template scores put a
  single number first for one row, and a plain time trend before a split for rows that are not
  grouped (`timeScores` in `chartRecommend.ts`).
- The draft is not saved, so a suggestion the person does not want costs nothing. The tab keeps
  no chart until the person saves one, and leaving the Chart view drops the draft.

## What it costs

- A wrong first guess is on screen before the person picks anything. The reason line under each
  suggestion and the field facts in the pickers say why the editor picked it, and one click on
  another suggestion replaces it.
- A re-run can change the draft under the person while they read it. Only an untouched draft
  changes: the effect over `recommendations` returns early once `touched` is set.
