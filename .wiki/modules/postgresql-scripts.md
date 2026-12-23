---
title: SQL scripts (src/sidecar/providers/sql/run/sqlScriptRunner.ts)
type: module
covers:
  - src/shared/providers/sql/sqlScript.ts @6c24f2676c1f
  - src/sidecar/providers/postgresql/contract/postgresqlScriptPlan.ts @fb859de696fd
  - src/sidecar/providers/sql/run/sqlScriptRunner.ts @984e80970606
  - src/sidecar/providers/sql/run/sqlScriptExecutor.ts @b19c0d022078
  - src/sidecar/providers/postgresql/run/postgresqlScriptExecutor.ts @615509de4d8f
  - src/renderer/features/sqlQuery/resultArea/providerQuery.script.ts @cd9ef4e06efe
  - src/sidecar/providers/clickhouse/run/clickhouseScriptPlan.ts @afb9fa810b54
  - src/sidecar/providers/clickhouse/run/clickhouseScriptExecutor.ts @078e5e9b2f2f
  - src/sidecar/query/providerTabs/providerTabsRun.ts @b18f1092a27e
  - src/sidecar/query/providerTabs/providerTabsScript.ts @3b1d010c0889
  - src/sidecar/providers/postgresql/writes/postgresqlWriteQuery.ts @10b2e6eb27f0
  - src/sidecar/providers/postgresql/contract/postgresqlRunPlan.ts @f5b5344e35ee
  - src/sidecar/providers/postgresql/run/postgresqlReads.ts @75c7481f7135
  - src/renderer/features/sqlQuery/resultArea/providerScriptResult.tsx @0e0ed3b0602e
  - src/renderer/features/sqlQuery/resultArea/providerScriptSteps.tsx @b9cfa2838a29
edges:
  - {type: related, target: postgresql-runs.md}
  - {type: related, target: postgresql-leases.md}
  - {type: related, target: postgresql-result.md}
  - {type: related, target: postgresql-writes.md}
  - {type: related, target: postgresql-sessions.md}
  - {type: related, target: query-run-coordinator.md}
  - {type: tested-by, target: ../../src/sidecar/providers/sql/run/__tests__/sqlScriptRunner.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/run/__tests__/clickhouseScriptPlan.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/run/clickhouseScriptRoute.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/resultArea/__tests__/providerQuery.script.client.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/contract/__tests__/postgresqlScriptPlan.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/run/__tests__/postgresqlScriptSession.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/run/postgresqlScriptRoute.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# SQL scripts

This page covers Run all statements: a script runs every statement of the selection, else of the
whole text, in order. PostgreSQL, ClickHouse and SQLite offer it. On PostgreSQL the statements
share one connection. MCP runs no script. Read it before you change how a script is planned, run,
stopped or shown.

The trap: the plan checks every statement before the first one runs, but the statements run one at
a time. A write whose commit is not known makes the whole script `SCRIPT_WRITE_UNKNOWN`, and no
code may offer "Run script again" for it.

## Where the code is

| File | What it holds |
|---|---|
| `src/shared/providers/sql/sqlScript.ts` | The bounds and the texts: `SQL_SCRIPT_MAX_STATEMENTS`, `SQL_SCRIPT_MAX_GRIDS`, `SQL_SCRIPT_MAX_MS`. |
| `src/sidecar/providers/postgresql/contract/postgresqlScriptPlan.ts` | `planPostgresqlScript`: the plan of every statement. |
| `src/sidecar/providers/sql/run/sqlScriptRunner.ts` | `runSqlScript`: the loop, the stop rules and the summary. |
| `src/sidecar/providers/sql/run/sqlScriptExecutor.ts` | `createSqlScriptExecutor`: the executor every SQL engine shares. |
| `src/sidecar/providers/postgresql/run/postgresqlScriptExecutor.ts` | The held lease, the reset after each statement and `tabSessionScript`. |
| `src/sidecar/providers/clickhouse/run/clickhouseScriptPlan.ts` | `planClickhouseScript`. |
| `src/sidecar/providers/sqlite/run/sqliteScriptPlan.ts` | `planSqliteScript`. |
| `src/sidecar/query/providerTabs/providerTabsScript.ts` | The routes `executeScript` and `prepareScriptReview`. |
| `src/sidecar/providers/postgresql/contract/postgresqlRunPlan.ts` | `contextRefusal`: where SET, DO, CALL and a maintenance command may run. |
| `src/renderer/features/sqlQuery/resultArea/providerQuery.script.ts` | `createProviderScript`: the window's script state. |
| `src/renderer/features/sqlQuery/resultArea/providerScriptResult.tsx` | The result area of a script. |

## The plan of a script

`planPostgresqlScript` plans every statement before any of them runs. It takes the statements that
`selectPostgresqlScript` picks and gives each one the checks of a single Run (`planPostgresqlRun`):
the class, the write switch and the `$n` values. A refusal names its statement, as in "Statement 2
of the script: ...". A known refusal stops the whole script before its first statement runs.

A script has at most `SQL_SCRIPT_MAX_STATEMENTS` (200) statements. A script allows a SET of the
safe list, DO and CALL, which a single Run refuses or limits (see "SET, DO and CALL").

## The run

`providerTabs.executeScript` runs the plan as one coordinator run of request kind `script`.
`createSqlScriptExecutor` is its executor, and it is the same for every SQL engine. The run holds
its tab, its Stop and its time limit, and it publishes one result. A script with a write holds its
tab as a write does: another Run of the tab is refused while it runs. The write checks run for the
whole script before any statement (`sqlWriteRefusal`), so a read-only profile runs no part of a
script that writes.

`runSqlScript` runs each statement as a run of its own through the coordinator. The statement's
run has its own operation ID, log row and write receipt, and no tab. Its owner is the script's
operation (`owner: job`), so its log row sits under the script's row in `parent_operation_id`. It
takes the script's signal as `parentSignal`, so a Stop of the script stops the statement with the
same reason.

Each statement has the profile's time limit. The script has that limit times its number of
statements, at most `SQL_SCRIPT_MAX_MS` (60 minutes) and at least one limit. A script with a
command outside a transaction block has the 60 minutes.

Before each statement it runs, `runSqlScript` calls `ctx.progress` with "Statement 3 of 12"
(`scriptProgressText`). The coordinator shows it on the script's operation row, and the window
reads that row from the operations feed. A skipped statement reports nothing. `OperationsModel`
throttles updates to one in 200 ms. It sends a held-back update at the end of the window, so a fast
statement cannot leave a stale text on the row.

## The session

An engine can open a session for the script (`SqlScriptRunnerDeps.open`). The PostgreSQL session
takes one lease and holds it for every statement as a `HeldLease`. [postgresql-leases](postgresql-leases.md)
explains the held lease.

- Each statement runs in its own transaction, as a single Run does, and keeps the session.
- After each statement the session runs RESET ALL (`SqlScriptSession.reset`), then the script's own
  SET and RESET statements again, in order. A `set_config` inside a statement does not reach the
  next one, and a SET of the script lasts to its end.
- The end of the script runs DISCARD ALL within the cancel grace and gives the client back.
- A statement that hands the lease back unclean, or a reset that fails, makes the session not
  usable. The client then ends when the script ends.

In Manual commit the script has no lease session of its own: `tabSessionScript` gives each
statement the policy `session` and the tab. The statements run in the tab's transaction
([postgresql-sessions](postgresql-sessions.md)). The plan of such a script uses the one-transaction
context (`transaction: true` in `planScript`), so SET LOCAL lasts in it and RESET ALL is refused.

## When a script stops

A script stops at the first statement that does not succeed. With `onError: 'continue'` it goes on
after a plain error only. A Stop, a write whose commit is not known and a session that is not
usable stop it always. The statements after the stop are `skipped`.

A command outside a transaction block in an Auto-commit script runs as its own run through
`PostgresqlMaintenance`. Its statement has the 60-minute limit and the script has the most. A
failed VACUUM is a plain error, `rolled-back`, so On error Continue goes on. A failed CREATE INDEX
CONCURRENTLY is `unknown` with its INVALID index named, so the script stops. A Stop of a waiting
VACUUM FULL cancels it on the server and skips the rest.

The summary's status follows one order:

1. A step whose write is not known makes the summary `SCRIPT_WRITE_UNKNOWN`, also before an earlier
   error, a Stop or the time limit. The reason is that "Run script again" could repeat a committed write. The
   window's Retry refuses it.
2. The script's time limit gives `QUERY_TIMEOUT`.
3. A Stop gives `cancelled` with its `cancellation` (the stop's reason, and the running statement's
   confirmation or `not-dispatched`) and no error, so the stored summary decodes. A Stop or a
   limit that comes after every statement succeeded changes nothing.
4. A session that did not open gives its error.
5. The first failed statement gives its error.
6. A session that became unusable with statements left is `SCRIPT_SESSION_LOST`, never a success.

A restart that finds a script's executing mark has no receipt of the script, because its
statements own the receipts. The mark records `script: 'read' | 'write'`
(`executionMark` in `createSqlScriptExecutor`). A script that can write comes back as
`SCRIPT_WRITE_UNKNOWN` with Inspect database and Copy SQL, never "Run it again". A script of reads
comes back as an interrupted read.

An assistant reads a script's summary through `assistantResult`. With bound values, each step's
error has the fixed text and each kept grid loses its digest, as the summary's own error does.

## The result

The script's result is a read: the summary of its statements. `script.steps` holds each
statement's place, command, status, time, counts, write outcome and error. `script.results` holds
its kept grids. A script keeps at most `SQL_SCRIPT_MAX_GRIDS` (20) grids and 8 MiB of their
payloads together (`SQL_RESULT_PAYLOAD_BYTES`). A later statement keeps its counts and no grid. A
kept result has no script of its own (`sqlResultSchemaOf`). See [postgresql-result](postgresql-result.md)
for its disk copy and its budget.

A success has the summary table as its payload: one line per statement, with the columns `#`,
`statement`, `status`, `rows`, `time_ms` and `message`. Any other status has no payload, by the
result's rule, so the steps say how each statement ended. The summary's error is the error of the
first statement that did not succeed, with its number. A stop at a write whose commit is not known
is `SCRIPT_WRITE_UNKNOWN`, because a read cannot carry `WRITE_OUTCOME_UNKNOWN`. A step status
`rolled-back` stays in the result type, because stored results can hold it. The script's log row
keeps its text and its summary. Each statement sends its own telemetry event, so the script sends
none.

## SET, DO and CALL

The classifier (`postgresqlClassify.ts`, `settingClass`) allows a SET or RESET of a safe list of
settings as a read with a `session` fact. The list holds the planner and memory settings
(`work_mem`, `enable_*`, `random_page_cost` and the like) and `search_path`, with a value, DEFAULT
or RESET, and RESET ALL. Each run sets its own time limits, encoding, time zone, output formats and
transaction mode. A SET of one of them, SET ROLE, SET SESSION AUTHORIZATION, SET TRANSACTION, a
dotted custom setting and SET ... FROM CURRENT stay refused, and the refusal names the setting.

The plan checks the place (`contextRefusal` in `postgresqlRunPlan.ts`):

- A single Run refuses SET and RESET, because each Run has its own session
  (`SETTING_ONLY_IN_SCRIPT_TEXT`). In Manual commit a SET or RESET opens the tab's transaction and
  lasts in it.
- SET LOCAL runs only in a script in one transaction (`SET_LOCAL_IN_SCRIPT_TEXT`).
- SET and RESET of `search_path` do not run on a tab that selects a schema, because each statement
  sets that schema.
- RESET ALL does not run in one transaction, which sets its own settings once.

The texts are in the shared `postgresqlAnalysis.ts`.

In a script that commits each statement, a SET runs once on the held lease with no transaction
(`PostgresqlReads.session`, policy mode `session`). `HeldLease.keep` gives it to the session, which
replays it after the RESET ALL that follows each statement. The step never sends the statement's
text. The classifier reads the value from the parsed constants. `settingCommand` sends
`set_config($1, $2, false)` with both bound, RESET of a safe name, or RESET ALL. Under
`standard_conforming_strings = off` the text could hide a second statement. A Stop ends a SET with
no answer at once and ends the client. A replay that fails makes the session not usable.

In one transaction a SET runs inside the transaction, so a rollback undoes it. The body sets the
run's `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` again before
each statement, so a statement's `set_config` cannot raise them for the next one.

DO and CALL run code Monghoul cannot read. They are writes with the review reason `opaque-code`, so
they always ask, and a read-only profile refuses them. Only the user's own draft runs them: the
route's Run and Run script pass `opaqueCode`. MCP's `query_execute`, a run on open and the tree's
actions do not (`OPAQUE_CODE_NOT_HERE_TEXT`). A procedure that COMMITs fails with "invalid
transaction termination", because every write runs inside BEGIN and a savepoint.

## The review

A script asks one review when one of its statements needs one (`needsWriteReview`).
`providerTabs.prepareScriptReview` answers the token and what the confirm shows: the whole text,
every value its statements bind, every reason, and how many statements write. Its schema names the
targets of the statements that write (`reviewSchemaOf`). It refuses while a write runs on the tab,
as `prepareWriteReview` does.

The token binds the script's text and place with a subject. A plain script has the subject
`script`, and a script in the tab's transaction has `script-session`. A Run's token never runs a
script, and each script token runs its own kind only.

## The window

The draft's controller reads the shown read once, as `readResult`, for the grid, the chart, the
plan, the menus and the references. Grid edits, the review of a grid draft and click-to-filter take
`editResult`, which is null for a script's summary. The summary is no table of the database, and its
place is the whole script, so a filter would wrap every statement.

Run script goes through the window's Run action, `execute(tabId, { script: true })`. See
[run-action](../flows/run-action.md) for its place, its On error choice, its review and its
refusal. Only an engine whose `SqlClientAdapter` has `scripts` offers it.

Run script is labeled "Run all statements". These start it:

- The item at the top of Run's chevron menu (`QueryToolbarRunMenu`).
- The key Alt+X (`query.runScript`).
- The tab menu's Run All Statements row.
- The command palette.

The menu's On error group is "Stop at the first error" or "Continue after an error". Only an engine
whose adapter has `scripts` shows the chevron (`hasRunMenu`). The chevron is absent while a run is
on, because Stop takes Run's
place. The toolbar's width table charges 16 pixels for the chevron at every tier.

`createProviderScript` is the window's script state. It reads the shown summary whatever its end,
because a failed script keeps its steps and its grids too.

- The tabs are Statements, then one tab per kept grid (`scriptTabsOf`).
- A success with grids opens on its first grid. Any other end opens on Statements
  (`defaultScriptTabOf`). A picked tab holds for one summary only.
- `shown` is the kept grid of the active tab. The controller's grid, chart, plan, menus and
  references show it in place of the summary (`shownResult`).
- `progress` is the text of the running operation's row once the script reported.
- `goToStep` selects a step's statement only while the draft is unchanged (`previous`).
- Retry runs the summary's own place at its revision, or the editor's place after an edit.

`providerScriptResult.tsx` shows the result. Its bar holds the tabs (MongoDB's `ModalTabBar` in its
compact size: one row that scrolls), the counts and Previous result. A script that did not succeed
gets a line under the bar:

- The first failure's message, with "Run script again".
- "The script was stopped. The statements after the stop did not run." for a stop.
- Inspect database and Copy SQL for `SCRIPT_WRITE_UNKNOWN`, which never offers a run.

The Statements tab (`providerScriptSteps.tsx`) reads `script.steps`, so a failed script shows it
too. It shows each statement's number, command, status, rows, time and message. It also shows "(grid not
kept)" for a grid past the limits, Open result for a kept grid, and Show in query while the draft is
unchanged. A kept grid is `ReadResult` with `readOnly`: no edit, no Export and no Load more. While
a script runs, the spinner says its progress. The live region says "Script: " and the counts when
it ends.

`tests/clientIntegration/providerQueryScript.client.integration.test.ts` runs it over the real sidecar and PostgreSQL
18, including Stop during `pg_sleep` with "Statement 2 of 3" on screen.

## ClickHouse scripts

`planClickhouseScript` plans every statement of the selection, else of the whole text
(`selectClickhouseScript` in `clickhouseStatements.ts`), with the checks of a single Run
(`planClickhouseStatement`). A refusal names its statement.

`createClickhouseScriptExecutor` is the shared script executor with no session. ClickHouse has no
transaction here, so each statement is its own request and each write has its own receipt. Each
statement's client deadline adds `CH_CLIENT_DEADLINE_EXTRA_MS`, as a Run's does, so the server's
`max_execution_time` ends a slow statement first. The summary's columns are `UInt64` and `String`
in ClickHouse's shape (`clickhouseSummaryColumn`), and the log names the database
(`clickhouseTarget`). No On error, Stop, review or result rule differs from PostgreSQL's.

## SQLite scripts

`planSqliteScript` and `createSqliteScriptExecutor` have the same shape as ClickHouse's: each
statement gets the checks of a single Run (`planSqliteStatement`), and the executor opens no
session. So each statement commits on its own. The summary's columns are `INTEGER` and `TEXT`.

## How to change the common things

- **Raise a bound.** Edit the constant in `sqlScript.ts`. A bigger grid count or payload budget
  changes the stored result, so read [postgresql-result](postgresql-result.md) first.
- **Allow another setting in a script.** Add it to `SAFE_SETTINGS` in `postgresqlClassify.ts`. Keep
  the run's own settings (limits, encoding, time zone, formats) off the list.
- **Add a status to the summary.** Add its place in the order of `summaryOf` in
  `sqlScriptRunner.ts`, and its Retry rule in `providerScriptResult.tsx`.
- **Give another engine scripts.** Plan with its own `plan...Script`, pass `createSqlScriptExecutor`
  with or without `open`, and set `scripts` on its `SqlClientAdapter`.

## Related

- [postgresql-sessions](postgresql-sessions.md): the tab's transaction that a Manual commit script joins
- [postgresql-leases](postgresql-leases.md) and [postgresql-writes](postgresql-writes.md): the held lease, the write runner
- [postgresql-result](postgresql-result.md): the stored result and its budget
- [run-action](../flows/run-action.md) and [query-run-coordinator](query-run-coordinator.md): the Run action and the run
