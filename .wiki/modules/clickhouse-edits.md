---
title: Grid edits of a ClickHouse result
type: module
covers:
  - src/sidecar/providers/clickhouse/run/clickhouseExecutor.ts @f893765858d9
  - src/sidecar/providers/clickhouse/writes/clickhouseEditShape.ts @61d402730970
  - src/sidecar/providers/clickhouse/writes/clickhouseEditCapture.ts @72f653add952
  - src/sidecar/providers/clickhouse/writes/clickhouseEditTypes.ts @f5b5eeb2b880
  - src/sidecar/providers/clickhouse/run/clickhouseReads.ts @8ce61bcabfc3
  - src/sidecar/providers/clickhouse/writes/clickhouseValueLiteral.ts @6f84d92bba64
  - src/sidecar/providers/clickhouse/writes/clickhouseEditSnapshots.ts @078cae24df2f
  - src/sidecar/providers/clickhouse/writes/clickhouseEditStatements.ts @0f763e8891fc
  - src/shared/providers/clickhouse/clickhouseLimits.ts @e7208d1fa37b
  - src/sidecar/providers/sql/writes/sqlEditSnapshots.ts @7789f6064234
  - src/shared/providers/sql/sqlEdit.ts @fb1927449f62
  - src/sidecar/providers/sql/writes/sqlMutationStore.ts @760347675d32
  - src/sidecar/providers/clickhouse/writes/clickhouseMutations.ts @72f0c8d4cfe6
  - src/sidecar/providers/clickhouse/writes/clickhouseMutationApply.ts @2dfe5889bd8d
  - src/sidecar/providers/clickhouse/writes/clickhouseMutationStatus.ts @d485d8a0233d
  - src/sidecar/providers/clickhouse/writes/clickhouseMutationExecutor.ts @5946f100a219
  - src/sidecar/query/actions/providerMutations.ts @f1f2f557c902
  - src/renderer/workspace/providers/sql/sqlClientAdapters.ts @0ba9d82e8611
  - src/renderer/features/sqlQuery/edit/providerMutationDraft.ts @cbef792474cb
  - src/renderer/features/sqlQuery/edit/providerQuery.mutation.ts @ff5cd65c8725
  - src/renderer/features/sqlQuery/edit/draft/providerQuery.rebase.ts @4255af8cc7c6
  - src/renderer/features/sqlQuery/edit/providerQuery.edit.ts @946cdbb8a8d5
  - src/renderer/features/sqlQuery/edit/cell/providerQuery.cellMarks.ts @1917e79d6408
  - src/renderer/features/sqlQuery/edit/providerQuery.review.ts @0d87c95eb862
  - src/renderer/features/sqlQuery/edit/review/providerQuery.reviewView.ts @f1687a572c1d
  - src/renderer/features/sqlQuery/edit/review/providerQuery.partialOutcome.ts @ec6dae6458dd
  - src/renderer/features/modals/prompts/mutationReview/mutationReviewDialog.tsx @8ea93f9cfe99
  - src/renderer/features/sqlQuery/edit/providerChangeOutcomes.tsx @88f7e5b42951
edges:
  - {type: related, target: postgresql-edits.md}
  - {type: uses, target: clickhouse.md}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/writes/__tests__/clickhouseEditCapture.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/writes/__tests__/clickhouseEditShape.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/writes/__tests__/clickhouseMutationApply.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/writes/clickhouseMutationsApply.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/writes/clickhouseMutationsStatus.integration.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/clickhouseGridEdit.client.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/modals/prompts/mutationReview/__tests__/mutationReview.client.test.tsx}
last_verified: 2026-12-22
confidence: high
---

# Grid edits of a ClickHouse result

This page covers the edit of a ClickHouse result in the grid. It says which reads and rows can be
edited, and how the capture, the batch, the apply and the client work. The grid, the editor, the
review and the outcome are PostgreSQL's: see [postgresql-edits](postgresql-edits.md).

The trap: ClickHouse has no transaction, no row lock and no unique key. Each stage commits on its
own, and a statement by key changes each row that holds that key, also a row another session adds.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/clickhouse/writes/clickhouseEditShape.ts` | `clickhouseEditableSelect`: which SELECT can be edited. |
| `src/sidecar/providers/clickhouse/writes/clickhouseEditCapture.ts` | `captureClickhouseEdit`, `readEditTable`, `readRowPolicy`, `editFingerprint`. |
| `src/sidecar/providers/clickhouse/writes/clickhouseEditTypes.ts` | `EDIT_ENGINES`, `columnTypeFacts`, `engineColumns`. |
| `src/sidecar/providers/clickhouse/writes/clickhouseEditStatements.ts` | `buildClickhouseEditBatch`: the stages of a batch. |
| `src/sidecar/providers/clickhouse/writes/clickhouseMutations.ts` | `ClickhouseMutations.prepare` and the table facts read. |
| `src/sidecar/providers/clickhouse/writes/clickhouseMutationApply.ts` | `ClickhouseMutationWrites`: the apply on one lease. |
| `src/sidecar/providers/clickhouse/writes/clickhouseMutationStatus.ts` | `checkRows`, `holdsValue`, `insertBaselines`, `changeStatuses`. |
| `src/sidecar/providers/clickhouse/writes/clickhouseMutationExecutor.ts` | The executor of `row-changes`, the effects and the log row. |
| `src/sidecar/query/actions/providerMutations.ts` | The routes, which pick the engine of the tab's connection. |
| `src/renderer/workspace/providers/sql/sqlClientAdapters.ts` | `SqlGridEdits`: the engine's batch rules in the client. |
| `src/renderer/features/modals/prompts/mutationReview/mutationReviewDialog.tsx` | The review; its ClickHouse texts are in `reviewWords.ts` beside it. |

## The shared parts

- `src/shared/providers/sql/sqlEdit.ts` holds `SqlResultEdit` and the result, column and row
  refusals with their texts. PostgreSQL's names, such as `PgResultEdit`, are aliases of them.
- `SqlEditSnapshots` is generic over an engine's capture and its size. `ClickhouseEditSnapshots`
  adds `clickhouseCaptureSize`. The limits are 30 minutes, 20 snapshots and 32 MiB.
- A row that may not be edited goes on the wire in `rowRefusals`, by its token.
  `providerMutations.editState` answers from the store of the tab's engine.
- `columnTypeFacts` refuses JSON, Map and Tuple. Such a cell expands as a tree, but its node edits
  are off with the refusal `type`.

## Which reads can be edited

- Only a tab's read captures, so no route can reach the snapshot of a read with no tab.
- `readEditGate` in `clickhouseExecutor.ts` refuses before any capture: a read-only profile, and `shape` for an Explain or a read with query parameters.
- `clickhouseEditableSelect` takes one SELECT of one table, of any database, with `*` or plain
  column names. After the table it takes only WHERE, ORDER BY, LIMIT and OFFSET.
- DISTINCT, an alias, an expression, a join, a table function and a subquery anywhere are `shape`.
  A subquery can read other rows into the condition.
- FINAL, SAMPLE, PREWHERE, GROUP BY, HAVING, WINDOW, QUALIFY, SETTINGS, FORMAT, INTO, TOTALS and
  LIMIT ... BY outside brackets are `shape` too.

## The capture

`captureClickhouseEdit` runs after the rows, on the read's own lease, within 2 s
(`CLICKHOUSE_EDIT_BUDGET_MS`). Any error or a passed budget is `capture`. A Stop ends it as a stop.

- Each request has its own query ID, `<operation>:editN`, so the read's Stop ends it.
- Each request pins `CAPTURE_SETTINGS` from `clickhouseReads.ts`: `limit` and `offset` 0, empty
  `additional_table_filters` and `additional_result_filter`, and the overflow modes `throw`.
  A server user's profile could otherwise cut the probe or hide rows, and a shared key then reads
  as unique. A settings constraint that refuses one of them ends the capture.

The checks, in order:

1. A server user with `readonly` 1 or 2 is `read-only`, and nothing is sent.
2. Two result columns of one name, or a list of names that is not the result's, is `columns`.
3. `system.tables` with no row is `capture`. An engine out of `EDIT_ENGINES` is `engine`: the
   MergeTree family, with its Replicated and Shared forms.
4. `system.columns`: each result column must be a table column of the same name and type text.
5. The key is the sorting key, in its order. No sorting key, also `ORDER BY tuple()`, is `no-key`.
   A key column left out, or of a type with no exact comparison, is `key-columns`. A float (NaN,
   -0) and an aggregate state have no exact comparison.
6. `engineColumns` reads the engine's arguments: a Replacing version, a Collapsing sign, the
   summed columns. Arguments that do not name the table's columns are `engine`.
7. `readRowPolicy`: a policy `ON db.t`, or `ON db.*`, which the server shows with an empty table
   name, is `row-policy`. A policy can hide rows from the probe that an UPDATE by key changes too.
   A user with no SELECT on `system.row_policies` gets ACCESS_DENIED (497). That user may edit,
   and the capture keeps `rowPolicy: 'unread'` for the review.

Then each loaded row gets its refusal, and only that row is read-only:

- `ambiguous-key`: a String or FixedString key that starts with `\x` can be text or bytes. A key
  that is a bytes cell has no text. A DateTime key in the hour a clock change repeats names two
  instants (`repeatedLocalTime`, in the column's zone or the session's).
- `unknown-key`: a key cell that is NULL or cut has no literal. The row stays out of the duplicate
  check and the probe.
- `duplicate-key`: a key text that two loaded rows share, or a key that the probe finds in more
  rows: `SELECT keys, count() ... WHERE keys IN (...) GROUP BY keys HAVING n > 1`.
- A probe takes 1,000 keys (`CLICKHOUSE_EDIT_BATCH`) and 256 KiB at most. A smaller probe would need
  so many requests that a capture of some thousand rows on a remote server passes its 2 s. A key
  over 64 KiB is `capture`. A probe near `max_query_size` sends a larger one (`querySizeSettings`).

The column refusals, first match wins: `key`, `partition-key`, `computed`, `engine-column`,
`type`. A column of the sorting, primary or sampling key is `key`. A MATERIALIZED, ALIAS or
EPHEMERAL column is `computed`, and Add row's form leaves it out. A required column of a type the
form cannot take makes the form `required-column`.

## The snapshot and the values

- ClickHouse has no snapshot isolation. The snapshot keeps the read's own cells and the session
  time zone, so the apply compares what the user saw with what the server holds then.
- The fingerprint (`editFingerprint`) holds the engine, the keys and each column's facts, and no
  row count.
- A committed or unknown ClickHouse write ends each snapshot of its connection, because a
  statement can name any database. `sqlWriteEffects` calls `SqlEditSnapshots.endConnection`.
- A value is a literal in the text, because a mutation cannot take a bound parameter.
  `valueLiteral` checks each value by its type.
- An integer of 8 to 64 bits is bare, and a String or a FixedString is quoted with ClickHouse's
  escapes. Other types, an integer of 128 or 256 bits, and a float are `CAST('<text>' AS <type>)`.
  The server reads a bare number past 64 bits as a Float64, and a Float32 would round two times.
- `zonedType` casts and compares a DateTime with no zone of its own in the read's session zone, so
  the background mutation and the read agree on the instant.
- NULL is only for a Nullable column. DEFAULT is only in a new row, for a column with a default.
  An enum takes a value only by its label.

## The batch

`buildClickhouseEditBatch` is pure. It checks the staged changes against the snapshot and throws
`EditInputError` for anything that does not fit. `CH_MUTATION_LIMITS` allows 50 changes, 1 MiB a
value and 4 MiB a batch. The count is lower than PostgreSQL's 100, because one mutation rewrites
each data part that holds a changed row.

- The order is deletes, updates, inserts. Rows sort by key text and new rows by draft ID, in UTF-8
  byte order, so shuffled input gives the same batch and digest.
- The stages, each left out when it has no change, are these. The check read by key, the values
  read, the baseline read, one lightweight `DELETE`, one `ALTER TABLE ... UPDATE` with one command
  a change, one `INSERT ... VALUES`, and the read after.
- The values read is one row, `SELECT CAST(<literal> AS <type>) AS v0, ...`. Each change keeps the
  place of each of its cells in that row (`probes`). The baseline read gets the rows that hold a
  new row's key before the INSERT.
- Each UPDATE command names the key and the old text of each column it sets:
  `toString(col) = 'text'`, or `isNull(col)`. The DELETE is `WHERE (key = k1 AND <guards>) OR ...`,
  with the old text of each cell that is not a key, not computed and of an editable type.
- A Decimal guard is `col = CAST('2.00' AS Decimal(9, 2))`, because the read keeps trailing zeros
  and `toString` drops them. A FixedString guard is a CAST too, because of its NUL padding.
- A cut cell, or a DateTime with no zone when the read's zone is not known, has no guard. The
  change lists it in `unguarded`, and the read after checks it.
- Each write stage has one preview with `parameters: []` and its `changeIndexes`.

## Prepare

- `SqlMutationStore` holds the claim rules of each engine. A tab has one preview of 60 s, used
  once. The store keeps the claim, its retry, `MUTATION_CONSUMED` and the tab's pending count.
- The routes take the engine of the tab's connection (`SqlMutationEngine`). `discard` goes to each
  store. `setPending` gives the count to the tab's engine and 0 to the others, so the MCP check
  (`gridDrafts`) adds the stores.
- `ClickhouseMutations.prepare` builds the batch. Then `clickhouseTableFactsReader` reads the
  table's facts on a lease of the profile, within 5 s. Prepare writes nothing.
- A changed fingerprint is `SCHEMA_CHANGED`. A row policy made since the read is `SCHEMA_CHANGED`
  with the `row-policy` text. Policies that neither read could read give `rowPolicyUnread`.
- Over 10 GiB of active parts in `system.parts` (`LARGE_TABLE_BYTES`) gives `largeTable`. A
  failed size read leaves the note out.
- The answer names the table as `relation: { schema: database, name: table }`, because ClickHouse
  has no schema. It has `changes` too, because one statement is a stage of many changes.

## Apply

The route claims the preview and runs a `row-changes` request. `createClickhouseMutationExecutor`
registers the receipt and runs `ClickhouseMutationWrites` through `recordedWrite`, in this order
on one lease and under one deadline:

1. A server user with `readonly` is refused, and the receipt is `not-dispatched`.
2. The receipt moves to `executing`, and the fingerprint is read again (`SCHEMA_CHANGED`).
3. The check read gets each row a delete or an update names. `checkRows` compares each row with
   the read's cells. A row that is gone, doubled or changed, or another row count, is
   `ROW_CONFLICT`: the receipt is `rolled-back`, and no write went out. A doubled key also ends
   the read's snapshot, which can no longer find its rows.
4. The values read gives the server's text of each new value. The baseline read counts the rows
   that hold each new row's key and values (`insertBaselines`). A value that the server refuses
   here ends the batch `rolled-back` with the server's text, before any write.
5. The final recheck of the profile's revision, then `commit-pending`, with no `await` before the
   first send.
6. DELETE, ALTER UPDATE and INSERT go out in this order, each sent once by
   `ClickhouseWrites.sendOnLease`, with its own query ID for its KILL, such as `<operation>:update`.
   Each stage and each retry of one rechecks the Stop, the time limit and the profile first.
7. The read after the write, with 5 s of its own, also after a Stop. Then `changeStatuses`.

- A stage that the server refuses before it starts ends the batch. As the first stage, nothing
  changed, and the batch is `rolled-back` with the server's text and no `changeIndex`. A
  lightweight DELETE on a table with a projection is such a refusal (code 344).
- A Stop or the time limit between two stages sends no more stages.
- A mutation's wait that ends with no answer reads `system.mutations`. A queued mutation of the
  table gives an unknown stage with the queued notice. A writer with no grant on that table gets
  no notice, so the stop text adds `MUTATION_GOES_ON_TEXT`.
- A row with the same key that another session adds after the check is changed too. Each result
  that sent a DELETE or an UPDATE names this race in the notice `ROW_RACE_TEXT`.
- A row that another session changes between the check and the write matches no guard, so it
  keeps its values. The read after then says the row is still there or holds its old values.

## The status of each change

`SqlResult.changes` lists each change as `applied`, `not-applied` or `unknown`, with an app text
that quotes no value. It is a field, because the result schema allows no payload on an unknown.

- The read after compares only the key and the columns a change sets, because a merge in progress
  can change the rest.
- A cell compares with the server's text from the values read. So a DateTime64 typed with no
  fraction, an upper-case UUID, a long IPv6 and a short FixedString read as applied. With no values
  read, `holdsValue` compares a number and a boolean by value, so `9.90` holds `9.9`.
- `StageState` sets what a read that does not find a change means. A stage that did not go out, or
  that the server refused, gives `not-applied`.
- A `failed` stage is an INSERT that the server answered with an error, which can have saved a
  block. For `done` and `failed`, a change the read does not find is `not-applied`.
- An `unknown` stage ended at a time limit, a Stop, a lost answer, or a mutation's error, which the
  server tries again. Its change is `unknown` with `NOT_SEEN_DETAIL`.
- A new row of a `failed` or `unknown` INSERT is `applied` only when the read after finds more rows
  with its values than the baseline read. Else it is `unknown` with `OLDER_ROW_DETAIL`. A new row
  whose key the server fills cannot be read back: it is `applied` after a `done` INSERT, else
  `unknown`.
- When each change is `applied`, the receipt is `committed` with the count of changes as
  `affectedRows`. Else it is `unknown`, and the error says that each stage commits on its own.

## After the apply

- A committed or unknown batch ends each snapshot of the connection and broadcasts
  `providerData:changed` with no database, so a draft of any database turns stale. Each outcome
  sends `providerMutations:complete`.
- The log row is `mutation`, `apply`, `grid`. `placeholderSql` writes the head of each write stage,
  such as `ALTER TABLE db.t UPDATE ...;`, and no value. The row opens as a draft.
- The operation's message names the error code only, because a server message can quote a value.
  `operationResults.read` answers the run to MCP as `suppressed` (`ROW_CHANGES_COMMAND`).

## The client

The adapter's `gridEdits` (`SqlGridEdits`) holds what differs: no transaction, 50 changes a review,
and no DEFAULT in an update. A ClickHouse edit is always staged for review: the config schema
refuses `stageEdits`, and the form shows Stage edits on and off-limits (`stagesAlways`). The draft
asks for the edit facts of its read, as for PostgreSQL.

- `rowRefusalOf` refuses a change or a delete of a row in `rowRefusals`, with
  `ROW_EDIT_REFUSAL_TEXT`. A delete of several rows that holds such a row is refused whole.
- `markOf` gives the cells of such a row `rowReadOnly`: a grey tint, and a title with the reason.
  Delete Row is off on that row and says why.
- The draft refuses a change past the engine's count, and a change that removes one still works.
  `setCell` refuses DEFAULT in an update with `UPDATE_DEFAULT_TEXT`, and the editor offers none.
- Copy draft and a row's key text use `sqlName`, which puts a name in backticks, and `sqlLiteral`
  with ClickHouse's escapes.
- Reload rows (`rebaseDraft`) moves no change onto a key that two new rows share, or onto a row in the
  new `rowRefusals`. Such a change drops out, and the toast names it.
- A `Bool` column offers true and false, also inside a Nullable. An enum offers its labels.
- A Date, Date32, DateTime or DateTime64 opens the calendar. `sqlDateCodecOf` falls back to
  `clickhouseDateCodecOf`: the wall clock in the column's zone, with no offset. A DateTime64 keeps
  its fraction while its milliseconds match. The placeholder shows the form.

## The review and the outcome

- The review lists each change from `changes` and each stage from `statements`. Its line says
  "N changes in M stages. Nothing is written until you apply."
- One `AlertBox` titled `NO_TRANSACTION_TEXT` holds `STAGES_COMMIT_TEXT`, `ROW_RACE_REVIEW_TEXT`
  for a delete or an update, `LARGE_TABLE_TEXT` and `ROW_POLICY_UNREAD_TEXT`. `CHECK_TEXT` folds
  under it as "How Monghoul checks".
- "SQL (N stages)" puts a head such as `Stage 1 of 3: Update 2 rows` over each stage. A value
  shows as ClickHouse writes it, because the view names its `providerId`.
- A write-protected confirm cuts each stage at 2048 characters (`CONFIRM_SQL_CHARS`), because a
  stage holds its values as literals, up to 4 MiB.
- All applied: "N changes committed." with the server's notices. A refused first stage or a
  conflict: "Changes rolled back." with the server's text. Only a conflict names its row.
- Another outcome with `changes` is unknown with `partial`: "Write outcome unknown." and the
  server's text. `ChangeOutcomeList` lists each change as Applied, Not applied or Unknown, then
  the notices that the text does not hold.
- The draft then freezes with no Reload rows, because a part may be in. An unknown with no
  `changes`, such as a lost reply, says what PostgreSQL's says.

## How to change the common things

- **Allow another column type.** Add it to `columnTypeFacts`, give `valueLiteral` its literal, and
  add cases to `clickhouseEditTypes.unit.test.ts` and `clickhouseValueLiteral.unit.test.ts`.
- **Allow another clause in an editable read.** Edit `EDIT_CLAUSES` or `OTHER_CLAUSES` in
  `clickhouseEditShape.ts`, and add a case to `clickhouseEditShape.unit.test.ts`.
- **Change a batch limit.** Edit `CH_MUTATION_LIMITS`. The builder, the route and the client's
  `gridEdits` read it.
- **Add a review note.** Add the flag to the answer of `ClickhouseMutations.prepare` and to
  `PgPreparedMutation`. Copy it in `providerQuery.reviewView.ts`, and show it in the `AlertBox`.
- **Check a change on screen.** The scenes are `Tab Views/Clickhouse Edit ...` and
  `Modals/Clickhouse Mutation Review ...`, on `.storybook/fixtures/workspacesClickhouseEdits.ts`.

## Related

- [clickhouse](clickhouse.md): the map of the ClickHouse pages
- [clickhouse-writes](clickhouse-writes.md): one write, its receipt and the mutation wait
- [clickhouse-reads](clickhouse-reads.md): the read that a capture follows
- [postgresql-edits](postgresql-edits.md): the shared grid, editor, review and outcome
- [sqlite-writes](sqlite-writes.md): SQLite's grid edits on the same stores
