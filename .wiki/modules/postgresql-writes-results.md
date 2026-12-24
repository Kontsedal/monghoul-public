---
title: PostgreSQL write results (the draft's result, an assistant's write, logs, the demo)
type: module
covers:
  - src/renderer/results/views/visualView/index.tsx @72c1f34da5d9
  - src/renderer/features/sqlQuery/resultArea/providerWriteCard.tsx @1dbfcc9e83c4
  - src/renderer/features/sqlQuery/resultArea/providerResultError.tsx @08785249e926
  - src/renderer/features/sqlQuery/resultArea/providerReadResult.tsx @9584716f8c13
  - src/renderer/features/sqlQuery/resultArea/providerResultArea.tsx @58a691840c39
  - src/renderer/features/sqlQuery/resultArea/providerQuery.result.ts @521dbf7ee554
  - src/renderer/features/sqlQuery/providerQuery.copy.ts @91dbd65c020e
  - src/renderer/features/sqlQuery/toolbar/providerQuery.toolbar.ts @247bc566a6dc
  - src/renderer/features/sqlQuery/grid/providerQuery.grid.ts @e0ae8a3b026b
  - src/sidecar/mcp/tools/query/sqlQueryExecute.ts @5cb268426a46
  - src/sidecar/providers/sql/sqlApprovals.ts @7071cb9c666b
  - src/sidecar/providers/run/operationResults.ts @1653f0c799a8
  - src/shared/mcp/mcpActivity.ts @851bc38fed6d
  - src/renderer/features/modals/system/aiActivityModal/aiActivityDetailSections.view.tsx @41111507ae91
  - src/sidecar/operations/operationLogsService.ts @faab64ac5111
  - src/renderer/features/modals/system/logsModal/logsModal.helpers.ts @02033c5dea94
  - src/sidecar/dataTransfer/export/sqlResultExport.ts @05cde133bfce
  - scripts/dev/demo-commit-drop.ts @13b4dbc0995a
  - scripts/lib/fixtures/commitDropProxy.ts @5e2757b97053
  - .storybook/fixtures/workspacesPostgresqlWrites.ts @812eb5182230
edges:
  - {type: uses, target: postgresql-writes.md}
  - {type: uses, target: postgresql-writes-executor.md}
  - {type: related, target: postgresql-result.md}
  - {type: related, target: mcp.md}
  - {type: related, target: operation-logs.md}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/resultArea/__tests__/providerQuery.result.client.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/mcp/postgresqlMcpWrites.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/mcp/postgresqlMcpCommands.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/operationResults.unit.test.ts}
last_verified: 2026-12-23
confidence: high
---

# PostgreSQL write results

This page covers what a person and an assistant see of a SQL write: the draft's result area and
the assistant's review and answers. It also covers the log row, export and copy, and the demo and
the scenes that show each state. Read it before you change a write's card, its error panel or an
assistant's write. The run itself is on
[postgresql-writes-executor](postgresql-writes-executor.md).

The trap: a write has no rerun. Load more, Refresh Results and Retry would send the write again,
so a write's result offers none of them, and an unknown outcome offers no run at all.

## Where the code is

| File | What it holds |
|---|---|
| `views/visualView/index.tsx` | `SqlWriteResultView`: MongoDB's write card for a SQL write. |
| `features/sqlQuery/resultArea/providerWriteCard.tsx` | `WriteCard`: the card under MongoDB's `ResultHeader`, and the restored case. |
| `features/sqlQuery/resultArea/providerResultError.tsx` | The error panel of a rolled-back, not-sent or unknown write. |
| `features/sqlQuery/resultArea/providerQuery.result.ts` | `resultOutcome`, `affectedText`, `errorTitleOf`, `statusParts`, `WRITE_NOT_SAVED_TEXT`. |
| `features/sqlQuery/providerQuery.copy.ts` | Copy SQL and Inspect database. |
| `src/sidecar/mcp/tools/query/sqlQueryExecute.ts` | An assistant's SQL statement: plan, refusals, review, run. |
| `src/sidecar/providers/run/operationResults.ts` | `operationResults.read`: an answer from a receipt. |

`views/` is under `src/renderer/results/`. The other renderer paths are under
`src/renderer/`.

## The draft's result of a write

- A committed write with no returned rows is `WriteCard`. It shows `SqlWriteResultView`: the
  command, "Committed", the affected rows or "Not counted", and the time.
- The card sits under MongoDB's `ResultHeader` with the count, the notices badge and Previous
  result, and no view switch, export or chart. The count says "rows affected", or "statement run"
  when the server gave no count.
- A command outside a transaction (`noTransaction`) says Completed and not Committed, because
  nothing committed.
- A write with RETURNING rows is the table with MongoDB's header. The count says "rows returned",
  and a badge says how many rows changed (`affectedText`).
- `statusParts` says "N rows affected; M returned", with "(limited)" when the row cap cut it. A
  RETURNING write with no rows says "The write returned no rows."
- `affectedText` says "Affected rows not counted" when the count is not known. A statement in the
  tab's open transaction adds "not committed yet".
- A write has no `rerunPlace`, so it has no Load more and no Refresh Results.

## The error panel

- `errorTitleOf` titles the panel: "Changes rolled back" (ClickHouse: "Nothing changed"), "Write
  not sent", or "Write outcome unknown". A write that did not commit offers "Review and run
  again", which is a new write with a new ID.
- A write that passed its time limit keeps the title "Query timed out", and its message says that
  its changes were rolled back.
- An unknown outcome has the warning tone, no code pill and no Retry. It offers Inspect database
  and Copy SQL.
- A write stopped before COMMIT says "Its changes were rolled back."
- Inspect database opens a new read draft on the write's connection, database and schema, with
  the write's SQL as comments, so nothing in it runs. Each CR, LF or CRLF starts a new comment
  line, because PostgreSQL ends a `--` comment at CR as at LF.
- The draft starts with `WRITE_OUTCOME_UNKNOWN_TEXT`. A window may not have run the write, after a restart or in another window.
  In such a window the draft holds its saved text under "The draft's text
  (it holds the write that ran)".
- Copy SQL copies the statement the shown result ran, else the draft's saved text.

## A restored write and Committing

- A restored write whose returned rows stayed off disk shows `WriteCard` with Committed and its
  count, `WRITE_NOT_SAVED_TEXT` under it, Inspect database and Copy SQL. Its Inspect database
  draft starts with `WRITE_NOT_SAVED_TEXT`.
- A command write has no rows to withhold, so `resultOutcome` shows its card whole after a
  restart.
- While COMMIT is out, the run's operation has Cancel off, the phase is `committing`, and the
  toolbar's Stop is off and says Committing (`stopLabel`).

## An assistant's write

- `query_execute` plans an assistant's statement with writes allowed and `maintenance: 'light'`.
- A read-only profile refuses a write with `WRITE_DISABLED` before any review.
- A destructive write and a write on a write-protected profile open a review in each case. Any other
  write and a read follow AI Access, and a write with no review runs at once.
- The review is MongoDB's banner and card: the risk `destructive` or `write`, the reason labels
  as `destructiveHints`, and the protection notice, whose card button waits for the override.
- The receipt keeps the call's `sqlReviewDigest` as its submitted digest and the requester `mcp`,
  also for the user's approved run. `modified_by_user` comes from the claim.
- The approved run's policy has `reviewed`, on a protected profile only with the override, the
  review's submitted digest and the edit.
- A retry of an ID the registry no longer knows answers from its receipt, with no second review
  and no draft. Another request under the ID is `REQUEST_CONFLICT`.
- The user's own write under an ID is not an assistant's to answer: it gives `REQUEST_CONFLICT`.
- An ID of an earlier runtime passes `checkClientId` for SQL. The receipt of the same request
  answers it through `operationAnswer`, and another request conflicts. With no receipt,
  `SQL_OPERATION_EXPIRED_TEXT` says to check the database first.
- `operationResults.read` answers a write that no outcome and no tab hold from its receipt, so
  `operation_get` and `result_get` answer an expired write ID. The answer has
  `payloadAvailability: 'expired'`, because its rows are gone.
- A deleted profile's write answers nothing from its receipt.
- An assistant's answer carries the receipt's identity: the submitted digest, the executed
  digest when the user did not edit it, and `modifiedByUser`. A user's own write carries none.
- The audit records a lost COMMIT reply as `unknown` (`MCPActivityOutcome`), apart from success
  and error. The AI Activity detail titles it "Outcome unknown".

## Logs and other consumers

- A write's log row names its command tag. The executor's `logStart` gives the plan's command, so
  a rolled-back or unknown write has it too. `logFinish` adds `counts.affected` and the
  `writeOutcome`.
- The Logs modal shows a query row's command under Result Metadata (`detailMetadata`), and keeps
  the Command block for an administration write. The modal has no Retry of a row.
- A RETURNING write's export, copy and chart read its loaded rows as a read's do.
  `sqlResultExport.ts` reads the stored result.
- A command-only write has no rows. The window offers no export, and the route answers
  PRECONDITION_FAILED.
- A favorite and Ctrl+K open a write as a draft through `openFavorite`, which runs nothing.

## The demo and the scenes

- The demo's `demo_writer` role writes in `shop.scratch` only, with a trigger, a deferred foreign
  key and row-level security.
- `bun run demo:commit-drop` puts `scripts/lib/fixtures/commitDropProxy.ts` on 54098 in front of the
  PostgreSQL demo on 54099, so each COMMIT through it ends unknown. `--clickhouse` uses 58098.
- [demo-queries-postgresql-writes](../guides/demo-queries-postgresql-writes.md) has the steps in its
  sections "Writes" and "Commands outside a transaction".
- The scenes `PostgresqlWrite*` in `src/renderer/stories/tabViews.stories.tsx` draw each state
  from `.storybook/fixtures/workspacesPostgresqlWrites.ts`. The confirms call `sqlWriteConfirm`,
  and the Committing scene serves an operation row whose Cancel is off.

## How to change the common things

- **Change what a write's card shows.** Edit `SqlWriteResultView` and `WriteCard`, then shoot
  `bun run shot 'Tab Views/Postgresql Write Command'` and the other `PostgresqlWrite*` scenes.
- **Change an outcome's title.** Edit `errorTitleOf`, with a case in
  `src/renderer/features/sqlQuery/resultArea/__tests__/providerQuery.result.client.test.ts`.
- **Change what an assistant may write.** Edit the gates in `executeSqlQuery` and the matching
  sentences in `src/sidecar/mcp/instructions.ts`.

## Related

- [postgresql-writes](postgresql-writes.md): the map of the write pages
- [postgresql-writes-review](postgresql-writes-review.md): the user's review
- [postgresql-result](postgresql-result.md): the result type
- [mcp](mcp.md): the assistant's tools and reviews
- [operation-logs](operation-logs.md): the log rows
- [demo-queries-postgresql-writes](../guides/demo-queries-postgresql-writes.md): the demo's steps
