---
title: PostgreSQL write executor (receipts, transaction, outcomes, restart, maintenance)
type: module
covers:
  - src/sidecar/providers/writes/providerWriteReceiptsModel.ts @ab66052b9a31
  - src/sidecar/providers/writes/providerWriteReceiptsRepository.ts @a29d85a3f48f
  - src/shared/providers/writeReceipts.ts @aeb25e67cb45
  - src/sidecar/providers/postgresql/writes/postgresqlWrites.ts @e557d847a456
  - src/sidecar/providers/postgresql/writes/postgresqlWriteQuery.ts @10b2e6eb27f0
  - src/sidecar/providers/postgresql/run/postgresqlExecutor.ts @9537c155c4fc
  - src/sidecar/providers/sql/writes/sqlRecordedWrite.ts @c1e3ceefcc08
  - src/sidecar/providers/sql/writes/sqlWriteRules.ts @b5d703d16427
  - src/sidecar/providers/sql/writes/sqlWriteEffects.ts @d93d1d9cd4a4
  - src/sidecar/providers/writes/writeReceiptResult.ts @147dcdb8fdb9
  - src/sidecar/providers/postgresql/run/postgresqlMaintenance.ts @6582e7bb073f
  - src/sidecar/providers/postgresql/run/postgresqlIndexProbe.ts @4c4bc459503d
  - src/sidecar/providers/postgresql/statements/postgresqlClassify.ts @c1f0cb2706a2
  - src/sidecar/providers/postgresql/contract/postgresqlRunPlan.ts @f5b5344e35ee
  - src/shared/providers/postgresql/postgresqlAnalysis.ts @d9e2c2b0432c
  - src/sidecar/providers/run/queryRunCoordinator.ts @2a0f7f04a0de
  - src/sidecar/workspace/tabs/providerTabRuns.ts @dfa07aa8fbb7
  - src/sidecar/operations/operationLogsService.ts @faab64ac5111
  - src/sidecar/query/providerTabs/providerTabs.ts @4bbf81165bdf
edges:
  - {type: uses, target: postgresql-writes.md}
  - {type: uses, target: postgresql-leases.md}
  - {type: uses, target: postgresql-result.md}
  - {type: related, target: postgresql-reads.md}
  - {type: related, target: storage.md}
  - {type: related, target: query-run-coordinator.md}
  - {type: related, target: postgresql-runs.md}
  - {type: related, target: postgresql-edits.md}
  - {type: related, target: postgresql-sessions.md}
  - {type: tested-by, target: ../../src/sidecar/providers/writes/__tests__/providerWriteReceipts.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/writes/__tests__/writeReceiptResult.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/sql/writes/__tests__/sqlWriteEffects.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/writes/__tests__/postgresqlWritesBranches.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/run/__tests__/postgresqlMaintenance.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/run/__tests__/postgresqlIndexProbe.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/writes/postgresqlWrites.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/writes/postgresqlWriteCleanup.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/run/postgresqlCommandsRoute.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/run/postgresqlCommandsScript.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# PostgreSQL write executor

This page covers how one PostgreSQL write runs on the server: the receipt, the transaction, the
outcomes, a repeated operation ID, the restart and the invalidation. It also covers the commands
outside a transaction block. The review is on
[postgresql-writes-review](postgresql-writes-review.md). Read it before you change what happens
between BEGIN and the stored outcome of a write.

The trap: the final recheck, the `commit-pending` receipt write and the COMMIT go out with no
`await` between them. An `await` there lets a Stop or a profile change slip in after the check.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/writes/providerWriteReceiptsModel.ts` | The phase graph, `register`, `settle`, `recoverAfterRestart`, `createWriteReceipts`. |
| `src/sidecar/providers/postgresql/writes/postgresqlWrites.ts` | `PostgresqlWrites.run`: one write in one transaction, `RollBack`, `RECEIPT_AFTER_COMMIT_TEXT`. |
| `src/sidecar/providers/postgresql/writes/postgresqlWriteQuery.ts` | `executeWriteStatement`, `RunBody` and `RunBodyTools`. |
| `src/sidecar/providers/postgresql/run/postgresqlExecutor.ts` | `executeWrite`, the executor's `refuse`, `writeBusy` and `recorded`. |
| `src/sidecar/providers/sql/writes/sqlRecordedWrite.ts` | `recordedWrite`: register the receipt, then run the write. |
| `src/sidecar/providers/sql/writes/sqlWriteRules.ts` | `sqlWriteRefusal`, `profileRecheck`, `requesterOf`, `submissionOf` and their texts. |
| `src/sidecar/providers/writes/writeReceiptResult.ts` | `receiptResult` and `storedReceiptResult`: a result from a receipt alone. |
| `src/sidecar/providers/sql/writes/sqlWriteEffects.ts` | The events and the cache marks after a write. |
| `src/sidecar/providers/postgresql/run/postgresqlMaintenance.ts` | `PostgresqlMaintenance`: a command with no BEGIN. |
| `src/sidecar/providers/postgresql/run/postgresqlIndexProbe.ts` | The INVALID indexes a failed CONCURRENTLY command leaves. |

## The receipts

`ProviderWriteReceiptsModel` is the one writer of `provider_write_receipts`, over
`ProviderWriteReceiptsRepository`. A write registers before it is accepted. Each move is a
compare-and-set on the phase in one SQLite transaction, written before the remote action it
allows.

| From | To | Written before |
|---|---|---|
| `registered` | `executing` or `not-dispatched` | the statement goes out |
| `executing` | `commit-pending`, `rolled-back` or `unknown` | the COMMIT goes out |
| `commit-pending` | `committed`, `rolled-back` or `unknown` | success is reported |

- Only `commit-pending` leads to COMMIT. A Redis receipt goes from `executing` to `committed`
  (`NO_COMMIT_STEP`), because a Redis command commits when the server runs it.
- A terminal outcome stands. `settle` with the same outcome answers `true`, another outcome
  answers `false`, so an older callback cannot change `committed`.
- `register` answers the stored receipt when the operation ID has one, and overwrites nothing.
  A storage failure throws, and `recordedWrite` answers `WRITE_NOT_RECORDED` with nothing sent.
  The `fault` option fails a receipt write in a test, before its row is written.
- A receipt holds no statement text. `register` writes no command and no count. `settle` keeps a
  command tag that matches `COMMAND` (upper-case words) and a count of decimal digits only.
- `requester_id` is `user` or `mcp`, and `register` refuses another value. A stored value that is
  not `user` reads as `mcp`, the less trusted principal.
- A deleted profile sets `connection_id` to NULL. The target columns stay, and no history clear
  deletes a receipt.
- `unfinished()` writes the phases as SQL literals. SQLite uses the partial index
  `idx_provider_write_receipts_unfinished` only when the condition is the index's own text, and a
  bound parameter is not.
- A transaction of several statements has one receipt with `transaction: true`. The tab's open
  transaction registers it at its first write, and its committed command is `TRANSACTION`
  ([postgresql-sessions](postgresql-sessions.md)).

## One write in one transaction

`PostgresqlWrites.run` takes a lease from the same `PostgresqlLeases` as the reads, then:

1. `BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE`, then transaction-local settings. The
   `statement_timeout` is the time left, and `lock_timeout` is `PG_LOCK_TIMEOUT_MS`, 5 s, or less.
   The `idle_in_transaction_session_timeout` is `PG_IDLE_IN_TRANSACTION_MS`, 30 s.
2. `beginRunSession` with the run label and the tab's schema as the search path, the version
   gate, and `SAVEPOINT monghoul_run`.
3. The receipt moves to `executing`. A receipt that cannot move, or a receipt write that throws,
   stops the write with `WRITE_NOT_RECORDED`, and the outcome is `not-dispatched`.
4. `executeWriteStatement` sends the statement once in the extended protocol and reads its whole
   response, with the plan's values for `$n`.
5. The type names of the RETURNING columns come from `PostgresqlTypeNames.resolveInTransaction`,
   in the savepoint `monghoul_types`. A failed type read gives no names and does not abort the
   write with 25P02.
6. The envelope is built and fitted to `SQL_RESULT_PAYLOAD_BYTES` before COMMIT. An envelope that
   is too large rolls the write back.
7. `pg_advisory_unlock_all()`, then the commit boundary. A Stop or the deadline rolls back. A
   reason from `beforeCommit` rolls back with `WRITE_NOT_COMMITTED`. A failed `commit-pending`
   move rolls back with `WRITE_NOT_RECORDED`. COMMIT then goes out once, and `onCommitSent` calls
   `ctx.committing()`, which turns the operation's Cancel off.

- RETURNING rows go through a `TabularCollector` as they come, and `pg` keeps no row of its own.
  Rows past the cap or the byte budget are counted and dropped, and the response is read to
  CommandComplete. A cap does not stop a write.
- A RETURNING that returned no row keeps its columns. A statement with no columns gives a
  `command` payload. The rows do not ask for a rerun (`asWrite`), because a rerun is another write.
- A SELECT with a data-modifying CTE has `affectedRows: null` and `countUnavailable`, because its
  command tag holds no count of the write.
- With a `held` lease the run uses its caller's lease and keeps the session, with no DISCARD ALL.
- `PostgresqlWriteRun.body`, a `RunBody`, runs a grid batch or an import batch in place of one
  statement. It runs its queries as steps, so Stop cancels it, and answers one output. A
  `RollBack` it throws names the reason, and an error with a `changeIndex` names its change.
- `executeWriteStatement` takes `into`, so the statements of a batch share one collector and one
  budget ([postgresql-edits](postgresql-edits.md)).

## The outcomes

After COMMIT goes out:

- No cancel goes out, and a Stop is ignored. The tag `COMMIT` is `committed`. Another tag, or a
  server error reply such as a deferred 23503, is `rolled-back`.
- Only a server ErrorResponse, which has a severity, is a reply. A socket error such as EPIPE has
  no severity, so it is a lost link. A SQLSTATE of class 08, 57P01 or 57P02 is a lost link too.
- A lost link, or no reply within the time left or 2 s (`PG_CANCEL_GRACE_MS`), whichever is
  longer, is `unknown`: `WRITE_OUTCOME_UNKNOWN`, `retryable: false`, no payload, and the client
  ends.
- The receipt moves to its outcome before success is reported. A receipt write that fails after
  an acknowledged COMMIT keeps the committed result and adds `RECEIPT_AFTER_COMMIT_TEXT` as a
  WARNING notice. A DISCARD ALL that fails ends the client and changes no outcome.

Before COMMIT:

- A failure or a stop rolls back as a read cleans up: `ROLLBACK TO SAVEPOINT monghoul_run`, the
  advisory unlock, ROLLBACK and DISCARD ALL, each within the grace. A step that fails ends the
  client. The receipt is `rolled-back` once the statement went out, else `not-dispatched`.
- 40001 and 40P01 are `WRITE_CONFLICT`. Each write error has `retryable: false`, so nothing
  retries a write for the user. A time limit says "Its changes were rolled back."
- `recordedWrite` catches a throw past the point of no return. It settles the receipt `unknown`
  and answers the receipt's result.

## The executor's checks

- `refuse` runs before any lease. A write with a row offset is `CAPABILITY_UNAVAILABLE`, because
  only a read pages. A command outside a transaction with no runner is refused.
- `sqlWriteRefusal` checks again what the route checked. The class must be `dml` or `ddl`. An
  executor with no write path gives `CAPABILITY_UNAVAILABLE`. A read-only
  profile gives `WRITE_DISABLED`. An unreviewed write on a protected profile gives
  `WRITE_DISABLED`, and an unreviewed destructive write `STATEMENT_NOT_SUPPORTED`.
- `executeWrite` registers the receipt through `recordedWrite`: the execution digest, the
  submitted digest, the requester, the target and the tab.
- The submitted digest is `submissionOf`: the policy's digest, else `sqlSubmissionDigest` of the
  request, the requested cap and offset, the presentation, the tab and the request revision. A
  profile edit does not change it, so the same ID does not turn into a conflict.
- `beforeCommit` is `profileRecheck` over the profile's revision, read with no await. A deleted
  profile gives `PROFILE_DELETED_TEXT` and a new revision `PROFILE_CHANGED_TEXT`.
- The coordinator does not supersede a write (`queryRunCoordinator.ts`). Another run of its tab
  is refused with `WRITE_IN_PROGRESS` and `WRITE_BUSY_TEXT`, and touches nothing.
- `providerTabs.updateRequest` refuses a move to another connection, database or schema with
  CONFLICT while `writeRunning(tabId)`. A text edit saves.

## A repeated operation ID

- `recorded` answers an ID the registry does not know, or no longer keeps, from its receipt.
  The same submitted digest, requester, target connection and database answer `receiptResult`.
  Any other input is `REQUEST_CONFLICT`. Nothing runs again.
- `receiptResult` holds the outcome, the command tag and the count, and no row. A rolled-back
  receipt says `RECORDED_ROLLED_BACK_TEXT`, a not-sent one `RECORDED_NOT_SENT_TEXT`, and an
  unfinished one reads as the restart would settle it (`recoveredPhase`).
- The result's class follows the engine's classifier. PostgreSQL's DDL tags are CREATE, ALTER,
  DROP, COMMENT, TRUNCATE, ANALYZE, REINDEX, REFRESH and CLUSTER.
- For ClickHouse, TRUNCATE, RENAME, EXCHANGE and OPTIMIZE are DDL, and a mutation (`ALTER TABLE
  UPDATE` or `DELETE`) is a data change. A ClickHouse receipt uses its own words:
  `CLICKHOUSE_RECORDED_UNKNOWN_TEXT` and `CLICKHOUSE_RECORDED_REFUSED_TEXT`.
- A receipt with no command takes the class of the run that wrote it, which `recordedWrite` passes.
  This way a DDL that ended past the point of no return still marks the catalog.
- A reader of a stored receipt takes `storedReceiptResult`. It answers no result for an engine
  this build does not know: MCP then answers unknown, and a lost tab run reads as interrupted.

## What a write invalidates

- `afterWrite` runs after a `committed` or `unknown` outcome. An unknown result has no command,
  so the executor passes the planned one.
- `sqlWriteEffects` ends the database's edit snapshots and broadcasts `providerData:changed`
  with the profile, the database and the operation ID.
- After DDL it marks the profile's catalog scopes stale, removes the stored Browse parts
  (`SqlDescriptionStore.forgetProfile`) and broadcasts `providerCatalog:invalidate` with
  `ddl: true`. The sidebar then lists the connection's open levels again.
- A maintenance command is DDL to the classifier but changes no object (`isMaintenanceCommand`:
  ANALYZE, VACUUM, REINDEX, CLUSTER, REFRESH, OPTIMIZE). It sends `providerData:changed` only. The
  driver's tag keeps the first word only, so REFRESH MATERIALIZED VIEW reads `REFRESH`.
- A ClickHouse write's event names no database (`wholeConnection`). A write can name another
  database, and a materialized view can write on to a third one.

## After a restart

- `ProviderTabRuns.sweep` first calls `recoverAfterRestart`. `registered` settles as
  `not-dispatched`, and `executing` and `commit-pending` as `unknown`. A receipt that fails to
  settle stays for the next start.
- An `executing` receipt of a transaction settles as `rolled-back`: its COMMIT did not go out,
  and the server rolls back a transaction whose client is gone.
- A receipt keeps no class, so a write settled as unknown may have been DDL. `createWriteReceipts`
  marks the catalog stale through the receipt's own engine's cache, so that engine's palette
  snapshot moves, and drops the stored Browse parts.
- The sweep then gives a lost write's tab the result its receipt holds, and not "Run it again".
- `endInterruptedLogs` ends a write's log row by its receipt: committed is a success, rolled back
  an error, unknown is unknown, and a write that was not sent is interrupted.

## Commands outside a transaction

VACUUM, REINDEX ... CONCURRENTLY, REINDEX SCHEMA, REFRESH MATERIALIZED VIEW CONCURRENTLY, and
CREATE and DROP INDEX CONCURRENTLY cannot run in a transaction block. The classifier marks them
`noTransaction` with the class `ddl`. `executeWrite` hands them to `PostgresqlMaintenance` with the
same receipt registration.

- The runner sends no BEGIN. It sets `statement_timeout` and `lock_timeout` for the session, and
  `beginRunSession` runs with `local: false`.
- It reads `pg_backend_pid()` again before the send. A pooler that moves statements between
  server processes would leave the settings and the run label on another process, so a new
  process refuses the run with `POOLED_TEXT`.
- The Stop check and the final recheck run before `markExecuting`, because nothing can stop the
  command after it goes out.
- On success the receipt moves `executing`, `commit-pending` and `committed`, with no count, and
  the result has `noTransaction: true`. The run ends with DISCARD ALL, or RESET ALL on a held
  lease. A restart settles an `executing` receipt of such a command as `unknown`.
- A failure or a stop after the send has no transaction to roll back. VACUUM, a plain REINDEX
  SCHEMA and REFRESH ... CONCURRENTLY are `rolled-back`, because what they did is harmless.
- The index forms of CONCURRENTLY can leave an INVALID index, so they are `unknown`. A link that
  broke is `unknown` too.
- An unknown result has the status `unknown` and `WRITE_OUTCOME_UNKNOWN`. Its message starts with
  the server's message or the stop, then names what may remain.
- `indexProbeOf` reads the probe from the statement. CREATE INDEX gives the table and the index,
  DROP INDEX the index, and REINDEX ... CONCURRENTLY the table, the index or the schema.
- After a failure or a stop, the runner lists the INVALID indexes on the run's own connection,
  before the reset. The result names each with its `DROP INDEX CONCURRENTLY IF EXISTS`, or says
  `NO_INVALID_INDEX_TEXT`. A failed probe gives `MAINTENANCE_PARTS_TEXT`.
- Stop cancels the command by its run label. The identity has the transaction start `0`, so
  `cancelRun` matches `application_name`. The reset clears it, so a late cancel cannot reach
  another run.

Where they run (`maintenanceRefusal` in `src/sidecar/providers/postgresql/contract/postgresqlRunPlan.ts`):

- The user's draft Run, Run all and a table dialog pass `all`. A run on open and a tree action
  pass none, which refuses them with `MAINTENANCE_NOT_HERE_TEXT`.
- MCP's `query_execute` and an approval's claim pass `light`: a plain VACUUM or VACUUM ANALYZE
  only (`plainVacuum`). FULL, FREEZE and each other option are refused with
  `MAINTENANCE_LIGHT_TEXT`. An assistant's plain VACUUM follows AI Access as any write does.
- An open Manual-commit transaction refuses them (`maintenanceInTransactionText`). With Manual
  commit and no transaction open, the plan marks `alone`, and the command runs on its own.
- VACUUM FULL and CLUSTER give the review reason `rewrite`. REINDEX DATABASE, REINDEX SYSTEM and
  CLUSTER with no table are refused with a text.
- Each route gives such a command `SQL_MAINTENANCE_MS` (60 minutes), or the profile's limit when
  that is longer. A script with one gets `SQL_SCRIPT_MAX_MS` (60 minutes).

## How to change the common things

- **Add a receipt phase.** Add it to `WriteReceiptPhase` and `NEXT`, and to
  `UNFINISHED_WRITE_PHASES` when a restart must settle it. A new partial index needs a new
  migration stage. Add a case to `src/sidecar/providers/writes/__tests__/providerWriteReceipts.unit.test.ts`.
- **Add a check before COMMIT.** Put it in `beforeCommit` or the commit boundary of `onLease`.
  Keep it synchronous, with no `await` before the `commit-pending` move.
- **Add a DDL tag.** Add it to `DDL_COMMANDS` in `writeReceiptResult.ts`, and to
  `MAINTENANCE_COMMAND` in `sqlWriteEffects.ts` when it changes no object.
- **Add a command outside a transaction.** Mark it `noTransaction` in `postgresqlClassify.ts`.
  Give it a probe in `indexProbeOf` when a failure can leave an index.
- **Prove a lost COMMIT reply.** Use `scripts/lib/fixtures/commitDropProxy.ts` in a live case. It closes
  the client's socket at the first reply byte of a simple-query COMMIT, so the server commits
  and the client does not hear it.

## Related

- [postgresql-writes](postgresql-writes.md): the map of the write pages
- [postgresql-writes-review](postgresql-writes-review.md): the review that lets a write pass
- [postgresql-writes-results](postgresql-writes-results.md): how a write's outcome shows