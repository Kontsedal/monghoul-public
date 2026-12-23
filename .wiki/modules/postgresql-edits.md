---
title: Grid edits of a SQL result, the map of its pages and the rules they share
type: module
covers:
  - src/shared/providers/postgresql/postgresqlEdit.ts @88c89df962b3
  - src/shared/providers/sql/sqlEdit.ts @fb1927449f62
  - src/sidecar/query/actions/providerMutations.ts @f1f2f557c902
  - src/sidecar/providers/postgresql/writes/postgresqlEditCapture.ts @192fd6c53a6f
  - src/sidecar/providers/sql/writes/sqlEditSnapshots.ts @7789f6064234
  - src/sidecar/providers/sql/writes/sqlMutationStore.ts @760347675d32
  - src/renderer/workspace/providers/sql/sqlClientAdapters.ts @0ba9d82e8611
  - src/renderer/features/sqlQuery/edit/providerQuery.mutation.ts @ff5cd65c8725
  - src/renderer/features/sqlQuery/edit/providerQuery.edit.ts @946cdbb8a8d5
  - src/renderer/features/sqlQuery/edit/providerQuery.review.ts @0d87c95eb862
edges:
  - {type: uses, target: postgresql-edits-server.md}
  - {type: uses, target: postgresql-edits-editor.md}
  - {type: uses, target: postgresql-edits-draft.md}
  - {type: uses, target: postgresql-reads.md}
  - {type: uses, target: postgresql-parser.md}
  - {type: related, target: postgresql-runs.md}
  - {type: related, target: postgresql-writes.md}
  - {type: related, target: clickhouse-edits.md}
  - {type: tested-by, target: ../../tests/clientIntegration/providerGridEdit.client.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/writes/providerMutationsApply.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Grid edits of a SQL result

A SQL result grid can stage changes to the rows of one table and apply them in one batch. The user
edits a cell, deletes a row or adds one, reviews the statements, and applies. This page is the map
of the grid edit pages and holds the rules that all of them share. The pages carry PostgreSQL's
name, but ClickHouse and SQLite use the same window code and the same stores.

The trap: the window never sees a row version. It holds opaque row tokens, and the sidecar keeps
the versions in a session-only snapshot. Code that stores the edit facts, or sends a token to a
log, an export or an assistant, breaks the rule that makes an apply safe.

## Which page to open

| To change or understand | Open |
|---|---|
| Which read may be edited, the capture, the snapshots, the batch, prepare, apply, the receipt | [postgresql-edits-server](postgresql-edits-server.md) |
| The editor over a cell, its keys, the layer's place, a scroll, the edit of a JSON node | [postgresql-edits-editor](postgresql-edits-editor.md) |
| The draft, stale, the menus, Add row, the strip, the review dialog, the outcomes, Reload rows, the guards | [postgresql-edits-draft](postgresql-edits-draft.md) |
| ClickHouse's capture, stages and partial outcome | [clickhouse-edits](clickhouse-edits.md) |

From a source file, `bun run wiki:for <path>` names the page.

## Where the code is

| Directory | What it holds |
|---|---|
| `src/sidecar/providers/postgresql/writes/` | `postgresqlEdit*.ts` and `postgresqlMutation*.ts`: the shape, the capture, the statements, prepare and apply. |
| `src/sidecar/providers/sql/writes/` | The stores every engine shares: `sqlEditSnapshots.ts`, `sqlMutationStore.ts`, `editInputError.ts`. |
| `src/sidecar/query/actions/providerMutations.ts` | The routes. Each takes the engine of the tab's connection. |
| `src/shared/providers/postgresql/postgresqlEdit.ts` | The change types, the limits, the prepared batch. `src/shared/providers/sql/sqlEdit.ts` holds the edit facts. |
| `src/renderer/features/sqlQuery/edit/` | The draft, the edit, the node edit, the review, the layer over the grid, the strip and the Add row panel. |
| `src/renderer/results/grid/anchoredEditor/` | The anchored editor, which MongoDB's views share. |
| `src/renderer/features/modals/prompts/mutationReview/` | The review dialog. |

## How a grid edit flows

1. A tab's read of an editable SELECT captures the table's facts and each row's version in the
   read's own transaction. The sidecar keeps them as an edit snapshot.
2. The window reads the facts with `providerMutations.editState`: the row tokens, the column facts
   and the insert descriptor, or why the result cannot be edited.
3. Each stage changes the draft in the window and writes nothing.
4. Review or Apply calls `providerMutations.prepare`, which builds the statements and a single-use
   preview of 60 s. It writes nothing and holds no lock.
5. `providerMutations.applyBatch` claims the preview one time and runs the batch in one
   transaction. Each statement must change exactly one row, or the batch rolls back.
6. A committed batch ends the read's snapshot, and the draft's read runs again.

With Stage edits off, steps 3 to 5 run for each saved edit: the one change stages, and the apply
follows at once with no dialog ([postgresql-edits-draft](postgresql-edits-draft.md)).

## The rules every page shares

- **Tokens and not versions.** A row token is 128 random bits. The row versions and the fingerprint
  stay in the sidecar.
- **Nothing is stored.** The edit facts and the draft are session-only. A restored tab and a
  restarted sidecar have no edit authority, and the user runs the read again.
- **One draft for one read.** The draft keys each change by the row token or a draft ID. It turns
  stale when its read is no longer the shown one.
- **The same limits on both sides.** `PG_MUTATION_LIMITS` holds 100 changes, 1 MiB a value and 4 MiB
  a batch. The draft refuses an intent over them, and the server refuses the batch. The window reads
  the engine's count from `sqlClientAdapters.ts`, so ClickHouse takes 50.
- **The server checks the values.** The draft does not parse a value. `codecRefusal` at prepare, and
  the type's input function at apply, refuse a bad one.
- **No value in a log or an MCP answer.** A batch's result names `ROW CHANGES`, and an assistant's
  read of it is `suppressed`. The log keeps the placeholder SQL.
- **One UI for every engine.** The editor, the strip and the review are the same for PostgreSQL,
  ClickHouse and SQLite. An engine's differences live in its client adapter's `gridEdits`:
  `transaction`, `changes`, `updateDefault` and `booleans`.
- **No grid batch in an open transaction.** A tab with a Manual-commit transaction refuses prepare
  and apply, because a grid batch commits on its own.

## Tests, scenes and the demo

- The scenes are `Tab Views/Postgresql Edit Grid ...`, `Tab Views/Postgresql Edit Json ...`,
  `Tab Views/Postgresql Edit Conflicts ...` and `Modals/Postgresql Mutation Review ...`. They draw
  from `.storybook/fixtures/workspacesPostgresqlEdits.ts`, whose world answers `editState`,
  `prepare` and `applyBatch`.
- The design scenes `Components/Anchored Editor` are in the pixel gate.
- The PostgreSQL demo seed `docker/postgresql-demo/seed.sql` has tables that `demo_writer` can edit.
  `scratch.tickets` has each kind of cell, and `scratch."Shift Plan"` has a composite key of quoted
  names. `scratch.inbox` is empty, and `scratch.profiles` has JSON to edit by node.
- [demo-queries-postgresql-writes](../guides/demo-queries-postgresql-writes.md), "Grid edits", walks through them and forces a
  conflict from outside the app.
- `tests/clientIntegration/providerGridEdit.client.integration.test.ts` drives the whole flow against a real sidecar.

## Related

- [postgresql-reads](postgresql-reads.md): the read whose transaction the capture uses
- [postgresql-parser](postgresql-parser.md): the parse tree that `editableSelect` reads
- [postgresql-writes](postgresql-writes.md): the write path that the apply takes
- [postgresql-runs](postgresql-runs.md): the run coordinator and the result views
- [clickhouse-edits](clickhouse-edits.md): grid edits of a ClickHouse result
- [sqlite](sqlite.md): SQLite, which takes the same grid edits
