# ExplainView

The plan view of every engine: MongoDB's `explain()`, and the plans of PostgreSQL, ClickHouse and
SQLite. A MongoDB explain draws in the same shell as a SQL plan, so a person learns one view.

## What it draws

The look is a plain tree, colour for state only, sans names and mono
identifiers and numbers, 28px rows, and no line under a label.

1. **A header**: "Plan" and one sentence of the mode and what ran ("Analyze with buffers. The
   query ran in a read-only transaction to measure it."), the history menu and Copy.
2. **A readout**: the plan's totals as label and value pairs, each number one time, and one
   sentence when a step holds half or more of the steps' own time.
3. **The findings**: the leading finding as one line with Show step, and "N more".
4. **A tree-table**: one row per step: Step, Self time, Share (a neutral bar and the percent),
   Rows, Est. rows, Loops, and each engine's columns (MongoDB's Returned, Examined and Keys).
5. **The step panel**: the title, two to four key numbers, the conditions, the findings with each
   statement to copy and, on MongoDB, Create index, then closed sections for the rest.
6. **Under the table**: the plan's own facts and, on MongoDB, the rejected plans with Compare
   candidates.

## Where the code is

The model, the readers and the rules are pure and live in `src/shared/providers/plan/` (and
`src/shared/providers/mongodb/mongodbExplain.ts` for MongoDB's reader). The logic of this view is in
`src/renderer/results/views/explainView/`:

| File | What it holds |
|---|---|
| `explainView.controller.ts` | The document's plan model, MongoDB's index reads and offers, Compare candidates, Create index. |
| `explainView.planView.ts` | The table's state: selection, closed rows, filter, the findings strip. |
| `explainView.indexes.ts` | The index offers less the ones a collection's indexes cover. |
| `explainView.history.ts` | A MongoDB query tab's plan history, over the SQL tab's `createPlanHistory`. |
| `planModel/planDocument.ts` | The plan model of a document, for every engine. |
| `planModel/planTable.ts`, `planFormat.ts`, `planText.ts`, `planStrip.ts`, `planCompare.ts` | The columns and rows, the words and numbers, the copies, the strip's order, the compare. |
| `planModel/explainView.postgresql.ts`, `.clickhouse.ts`, `.sqlite.ts` | The document the view gets for each SQL engine's plan, and its scan badge. |

This folder holds the presentation:

| File | What it holds |
|---|---|
| `index.tsx` | The error-bounded entry point; it attaches to the member the result viewer owns. |
| `explainView.bridge.ts` | Pushes the props in, and adds MongoDB's commands to the plan section's controller. |
| `planView.bridge.ts` | The plan table's signals as plain values. |
| `queryTabExplain.tsx` | A MongoDB query tab's view with its plan history. |
| `explainView.view.tsx` | The plan section, or a line for a result that holds no plan. |
| `components/planSection.tsx` and the `plan*.tsx` beside it | The header, the strip, the tree-table (`planTreeGrid.tsx`, its cells and columns in `planGridCells.tsx`), the step panel, the rejected plans. |

The wiki pages are `.wiki/modules/sql-plan-model.md` (the model, the rules, the table, MongoDB's
part) and `.wiki/pitfalls/explain-shape-realities.md` (what MongoDB's explain really holds).

## How to change the common things

- **A MongoDB rule:** add a function of a stage pair to `planFindings.mongodb.ts`, name it `mg.`
  and a word, put each threshold in a named constant, and add the case and the non-case to
  `src/shared/providers/plan/__tests__/planFindings.mongodb.client.test.ts`.
- **A column:** see `sql-plan-model.md`, "Add a column". MongoDB's columns are gated on
  `PlanColumns.mongodb`, so a SQL plan's table does not change.
- **A new explain shape:** capture it from a real server, add it to
  `tests/fixtures/mongodbExplains/`, and read it in `mongodbExplain.ts`.
