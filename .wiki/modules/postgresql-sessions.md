---
title: PostgreSQL transaction sessions (src/sidecar/providers/postgresql/sessions/postgresqlSessions.ts)
type: module
covers:
  - src/sidecar/providers/postgresql/sessions/postgresqlSessions.ts @5c1a64b6f357
  - src/sidecar/providers/providerRuntime.ts @30e16586c78b
  - src/sidecar/providers/postgresql/sessions/postgresqlSessionRuns.ts @7684a8d5cce5
  - src/sidecar/providers/postgresql/sessions/postgresqlSessionCommit.ts @0bd8860c449b
  - src/sidecar/providers/postgresql/sessions/postgresqlSessionControl.ts @dc819c149c14
  - src/sidecar/query/providerTabs/providerTabsSession.ts @129f8ebd1357
  - src/renderer/features/sqlQuery/providerQuery.session.ts @0474e399b00d
  - src/renderer/features/mongodbQuery/queryToolbar/queryToolbarRunMenu.tsx @496d90996553
  - src/renderer/features/sqlQuery/toolbar/transactionBand.tsx @c887c6d671c4
  - src/sidecar/query/providerTabs/providerTabsRun.ts @b18f1092a27e
  - src/sidecar/query/providerTabs/providerTabsRunPlan.ts @1ed894d06d5c
  - src/renderer/workspace/providers/openSessions.ts @608f824f54d3
  - src/renderer/workspace/providers/leaveGuard.ts @b16a0686b2fe
  - src/renderer/hooks/useFlushOnClose.ts @3a718cd80286
  - src/shared/providers/sql/sqlSession.ts @e52eb2fbdcb6
  - src/sidecar/providers/postgresql/run/postgresqlScriptExecutor.ts @615509de4d8f
edges:
  - {type: related, target: postgresql-scripts.md}
  - {type: related, target: postgresql-leases.md}
  - {type: related, target: postgresql-writes.md}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/sessions/__tests__/postgresqlSessions.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/postgresqlSessions.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/sessions/__tests__/postgresqlSessionRuns.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/sessions/__tests__/postgresqlSessionCommit.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/postgresqlSessionRoute.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/__tests__/providerQuery.session.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/workspace/providers/__tests__/leaveGuard.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/toolbar/__tests__/providerToolbar.client.test.tsx}
last_verified: 2026-12-22
confidence: high
---

# PostgreSQL transaction sessions

A PostgreSQL tab in Manual commit mode holds one open transaction until the user commits or rolls
back. This page covers the sidecar's session core, a statement inside a session, COMMIT and
ROLLBACK, the routes, the window and the close of a tab. Read it before you change Manual commit.

The trap: nothing commits by itself. Every end that the user did not ask for rolls back, and a
COMMIT with no reply is `unknown` and must never be sent again.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/postgresql/sessions/postgresqlSessions.ts` | `PostgresqlSessions`: one session per tab, its lease, its idle timer and its end. |
| `src/sidecar/providers/postgresql/sessions/postgresqlSessionRuns.ts` | `runInSession`: one statement in the open transaction. |
| `src/sidecar/providers/postgresql/sessions/postgresqlSessionCommit.ts` | `commitSession`: the COMMIT and its receipt. |
| `src/sidecar/providers/postgresql/sessions/postgresqlSessionControl.ts` | `SqlRun.session`: the engine's part of the routes. |
| `src/sidecar/query/providerTabs/providerTabsSession.ts` | The routes `sessionState`, `sessionBegin`, `sessionCommit`, `sessionMode` and `sessionRollback`. |
| `src/sidecar/query/providerTabs/providerTabsRunPlan.ts` | `plannedTabRun` and `plannedTabScript`: when a Run joins or opens the transaction. |
| `src/sidecar/providers/postgresql/run/postgresqlScriptExecutor.ts` | `tabSessionScript`: Run all in the tab's transaction. |
| `src/shared/providers/sql/sqlSession.ts` | The snapshot, the end reasons and `SQL_SESSION_ERROR_CODES`. |
| `features/sqlQuery/providerQuery.session.ts` | `createProviderSession`: the tab's snapshot in the window. |
| `features/sqlQuery/toolbar/transactionBand.tsx` | The band with Roll back and Commit. |
| `workspace/providers/openSessions.ts` | The window's registry of open transactions. |
| `workspace/providers/leaveGuard.ts` | The question at a close of a tab or window. |

The renderer paths in the table are under `src/renderer/`.

## The core

`PostgresqlSessions` keeps one session per tab. `begin` takes a lease of the profile's database and
pins it to the tab. It sends `BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE` (READ ONLY for a
read-only profile) and a transaction-local `idle_in_transaction_session_timeout` one minute past the
app's own idle time.

- A second session of the tab is `SESSION_OPEN`. A third session of one profile is `SESSION_LIMIT`
  (`PG_SESSIONS_PER_PROFILE`, 2 of the profile's 4 leases).
- A BEGIN reserves its place before it connects (`opening`), so BEGINs at once keep the profile
  limit. A close while it connects cancels it. A BEGIN that fails ends its client and opens nothing.
- `PostgresqlSessions.active` counts a BEGIN on the wire. The move guard refuses a move then, and a
  Run planned outside a transaction that opened meanwhile is refused (`SESSION_OPENED_TEXT`).

The statements run one at a time. `take` waits for the run before it and gives the pinned lease as
a `HeldLease`. Its `done(true)` frees it and starts the idle timer again. `done(false)` ends the
session as `lost`, because the client's state is not known. While a statement runs, the idle timer
waits.

Nothing in the core commits. `end` rolls back: ROLLBACK and DISCARD ALL within the cancel grace,
then the client goes back clean. These events each end a session:

- The idle timer (`PG_SESSION_IDLE_MS`, ten minutes with no statement): `idle`.
- A client `error` or `end` event: `lost`.
- A generation close of the profile: `closed`.
- A closed tab, through the workspace's `forgetTab`: `tab-closed`.
- The shutdown: `shutdown`. It is the PostgreSQL sessions step of the runtime's close list, before
  the leases.

A forced end while a statement runs ends the client instead, and the server rolls the transaction
back. An end the user asks for is `SESSION_BUSY` then. While its COMMIT is out, a session stays,
marked `committing`: no run joins it and a rollback is refused. `detach` hands the pinned lease to
the caller that ends the transaction itself, such as a COMMIT, and `noteEnd` removes the session
after. `snapshot` says what the window shows: open (with busy), or none with the last end.

`cancelRun` matches a statement of a session and the one before it by the transaction's start. A
Stop cannot reach the next statement anyway, because the next statement takes the lease only after
the stopped run's cancel and cleanup settled. So the cancel match has no `query_start` term.

## A statement in a session

While the tab's transaction is open, the tab's Run plans with `session` (SET and SET LOCAL last, as
in a script in one transaction) and runs with `policy.session`. A run on open stays outside it. The
executor sends the statement to `runInSession`. In order, it does these steps:

1. `take` the pinned lease. It checks that the lease's connection and database match the
   statement's, else `SESSION_MOVED`.
2. `beginRunSession` again. Its settings are transaction-local, so each statement sets its formats,
   label and search path.
3. Set the statement's time limit and lock timeout, then run the version gate.
4. `SAVEPOINT monghoul_q<n>` (`nextSavepoint`, a name the session never used).
5. Run the statement with its values through `executeWriteStatement`. A read goes the same way and
   its rows are collected within the cap.
6. Check `client_encoding`.
7. Resolve the type names (`resolveInTransaction`) in the savepoint `monghoul_types`, so a failed
   read does not abort the transaction.
8. `RELEASE`.

A statement that fails, or a Stop, rolls back to its savepoint: the statement's changes go and the
transaction stays open. A write's result has the write outcome `pending` ("N rows affected, not
committed yet"), and the session adds its count. A session's results carry `inTransaction`, so an
assistant reads them with no rows (`assistantResult`). With bound values it also loses the request
digest.

A read of an open transaction runs read only inside its savepoint (`SET LOCAL
transaction_read_only`), and ROLLBACK TO the savepoint ends the mode. Therefore the server refuses a
write that a function makes, a TRUNCATE included, and error 25006 reads as `READ_WROTE`. SET and
RESET have no such mode, because they must last.

The transaction has one receipt (`transaction: true`). It registers under a new operation ID at the
first write and is marked `executing` before that write goes out. A receipt that cannot register
sends no write (`WRITE_NOT_RECORDED`). A statement has no receipt of its own.

## COMMIT and ROLLBACK

`commitSession` (`postgresqlSessionCommit.ts`) `detach`es the lease and ends the transaction the
way one write's commit boundary does: the final recheck of the profile, the receipt's
`commit-pending`, COMMIT, then the outcome. No await runs between the recheck and COMMIT. Every
cleanup around COMMIT runs within the grace. `noteEnd` then records the end.

| Reply to COMMIT | Receipt | Notes |
|---|---|---|
| Success | `committed` | Command TRANSACTION, with the sum of the counts. |
| An error reply, or the ROLLBACK tag of a failed transaction | `rolled-back` | A deferred constraint is an example. |
| No reply in time, or a lost link | `unknown` | The client ends. |

A rollback is the core's `end`, which settles the receipt `rolled-back` through `settleRolledBack`.

## The routes

`SqlRun.session` is the engine's part, `postgresqlSessionControl`. It is built in
`postgresqlRuntime.ts` and passed through `postgresqlRunDepsOf`. It has `snapshot`, `begin`,
`commit` and `rollback`. `begin` is READ ONLY on a read-only profile, and `commit` also runs the
write effects after a commit that wrote. The tab's routes are in `providerTabsSession.ts`. A session
refusal maps by its code (`SQL_SESSION_ERROR_CODES`).

- An assistant's draft cannot open a session and refuses Manual commit. MCP's `query_execute` runs
  outside it, and MCP's `tab_close` refuses a tab with an open transaction.
- The tab's connection and database stay while a transaction is open (`SESSION_MOVE_TEXT`).
- A grid prepare and apply wait while the transaction is open or opening.
- A refused run rolls back the empty transaction the route opened for it. A BEGIN still on the wire
  answers "run it again".
- The window does not call `sessionBegin`: a Run in Manual commit opens the transaction.

## The commit mode

Manual commit is a mode of the tab (`RunSubmissions.manualCommit`, in the window's memory), not an
action. The sidecar keeps each tab's mode too (`PostgresqlSessions.setManual`, the snapshot's
`manual`, the route `sessionMode`), so a reload or a move to another window keeps it. The window
takes the mode from every snapshot and drops a mode answer older than the last event.

A Run in Manual commit sends `manualCommit`. The route plans it as a session's statement:

- With no transaction open, a plain read runs alone, READ ONLY as in Auto-commit. So does a command
  that runs outside a transaction block, such as VACUUM (`opensNoSession`).
- Any other statement, such as a write, DDL, DO, CALL, SET or RESET, opens the tab's transaction
  after its review and runs in it (`opens` in `plannedTabRun`).
- A second Run that loses the race for BEGIN joins the transaction.
- A transaction the window learns of, such as after a reload, puts the tab in Manual commit.
- The mode stays after a commit or a rollback, so the next write opens a new transaction.
- Auto-commit waits while a transaction is open.

Run carries a joined chevron (`QueryToolbarRunMenu`) with three groups: Run all statements, Commit
(Auto-commit or Manual commit) and On error. While Manual commit is on, the chevron carries one dot
and its title says that a write waits until a commit. Explain stays on the row, as on a MongoDB
tab.

## Run all in the tab's transaction

Run all in Manual commit sends `session`. The route (`plannedTabScript`) plans the script as one in
one transaction, so SET LOCAL lasts and RESET ALL is refused. It runs the script in the tab's
transaction: the open one, or one that a script with a write opens after its review. A script of
plain reads with none open runs on its own.

- The script's policy says `inSession`, and its On error is Stop.
- Its review has its own subject (`script-session`) and says `script.session`, so the confirm says
  that nothing is saved until the user commits.
- The engine's `open` (`tabSessionScript`) gives each statement the policy `session` and
  `sessionTab`, because a statement of a script has no tab of its own. The executor runs it with
  `runInSession` on that tab.
- Each statement has its savepoint, so a failed one rolls back alone, the script stops, and the
  earlier statements wait in the transaction.
- Auto-commit with a transaction open refuses Run all (`SCRIPT_IN_SESSION_TEXT`), because a script
  in Auto-commit commits on its own.

A command outside a transaction block (VACUUM, the CONCURRENTLY forms, REINDEX SCHEMA) in Run all
with Manual commit: the plan as one transaction refuses it (`maintenanceInTransactionText`). With
no transaction open, the route plans the script again outside a transaction. When every statement
is a read or such a command (`opensNoSession`), the script runs on its own, opens no transaction,
and each command goes to `PostgresqlMaintenance`. A script that also writes, a plain ANALYZE
included, opens the transaction, so it keeps the refusal and nothing runs. An open transaction
refuses it with no second plan. `postgresqlCommandsScript.integration.test.ts` runs these cases on
real servers.

## The window

The sidecar sends `providerSession:changed` with the tab and its snapshot on every change. A change
is a BEGIN, a statement that starts or ends (busy), and each end. That includes the ends the sidecar
made: idle, lost and closed. `createProviderSession` holds the tab's snapshot. It reads
`sessionState` once the draft's engine is known (the client adapter's `sessions`), and then follows
the event. It drops a state answer or a rollback answer older than the last event.

- An end the user did not ask for shows a warning with its reason (`SESSION_END_TEXT`).
- A COMMIT toasts its outcome: committed with the count, rolled back with the server's message, or
  not known.
- The toolbar has no transaction control. The open transaction's one mark is the band under the
  toolbar (`TransactionBand`, a `ResultStrip`). It shows "Transaction open." with what the
  transaction changed (`transactionText`: no changes yet, the rows changed, or changes not
  committed for a DDL), Roll back and Commit.
- The band shows only while a transaction is open. Its buttons wait while a statement of the tab's
  run is on, so a Commit cannot land between two statements of Run all.
- The snapshot carries `affectedRows`, the rows that the transaction's data changes changed, for
  the band. It also says whether the transaction `wrote`.

## Closing a tab and quitting

Each draft registers its session in `openSessions`. The leave guard (`leaveGuard.ts`) asks at a
close when the tab's transaction wrote. The closes are "Closing the tab", "Closing the window", and
each tab of a close of several. The choices are "Roll back" (the default), "Commit", which is the
confirm's third button, and Cancel, which keeps the tab. The window keeps the tab when a commit at
its close was not sent.

A transaction with no write asks nothing, and the sidecar's `forgetTab` rolls it back. A move to
another window and a clone ask nothing, because the transaction stays with the tab.

At quit, `useFlushOnClose` counts the transactions that wrote. With any, the close stops and asks
"Quit and roll back". A yes closes the window again with the question answered. The sidecar's
shutdown rolls back every open transaction. The quit question runs in Tauri only, so no test
covers it.

## How to change the common things

- **Change the limits.** Edit `PG_SESSIONS_PER_PROFILE` or `PG_SESSION_IDLE_MS` in
  `postgresqlSessions.ts`. Keep the sessions within the profile's leases, because each session
  pins one.
- **Add an end reason.** Add it to the end type in `sqlSession.ts`, end the session with it, and
  add its text to `SESSION_END_TEXT` if the user did not ask for it.
- **Add a statement kind to a session.** Plan it in `plannedTabRun`, run it in `runInSession`, and
  keep the savepoint around it so a failure leaves the transaction open.
- **Add a session refusal.** Add the code to `SQL_SESSION_ERROR_CODES`, or the route answers it as
  an unknown error.

## Related

- [postgresql-scripts](postgresql-scripts.md): Run all, and the one-transaction plan of its script
- [postgresql-leases](postgresql-leases.md): the lease that a session pins
- [postgresql-writes](postgresql-writes.md): the commit boundary and the receipt
