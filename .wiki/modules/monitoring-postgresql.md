---
title: Cluster Monitor on PostgreSQL (the sample, the Live list, Cancel and Terminate, Statements)
type: module
covers:
  - src/sidecar/providers/postgresql/monitor/postgresqlMonitoring.ts @56c7919d3569
  - src/sidecar/providers/postgresql/monitor/postgresqlMonitor.ts @fd59e27d61cd
  - src/sidecar/providers/postgresql/monitor/postgresqlMonitorSql.ts @515840767530
  - src/sidecar/providers/postgresql/monitor/postgresqlMonitorRows.ts @ea7bcb1ec8d0
  - src/sidecar/providers/postgresql/monitor/postgresqlMonitorSignal.ts @ab0e28f7d368
  - src/sidecar/providers/postgresql/monitor/postgresqlMonitorStatements.ts @a4c8a8748bd3
  - src/renderer/features/clusterMonitor/postgresql/postgresql.monitorAdapter.ts @a486a7ecfe2a
  - src/renderer/features/clusterMonitor/postgresql/postgresql.monitorModel.ts @b9280e7b4c93
  - src/renderer/features/clusterMonitor/postgresql/postgresql.monitorCards.ts @ece02ddac2d7
  - src/renderer/features/clusterMonitor/postgresql/postgresql.monitorCardParts.ts @c251aa383985
  - src/renderer/features/clusterMonitor/postgresql/postgresql.monitorTables.ts @c2c984f29e7c
  - src/renderer/features/clusterMonitor/postgresql/postgresql.monitorMembers.ts @f7b243551fca
  - src/renderer/features/clusterMonitor/postgresql/postgresql.monitorCharts.ts @edde1c714801
  - src/renderer/features/clusterMonitor/postgresql/postgresql.monitorOperations.ts @93da0c698e7b
  - src/renderer/features/clusterMonitor/slowQueries/statements/slowQueries.statements.ts @b92acbf08def
  - src/renderer/features/clusterMonitor/slowQueries/statements/slowQueriesStatements.tsx @171d9979adfe
edges:
  - {type: uses, target: monitoring.md}
  - {type: uses, target: monitoring-view.md}
  - {type: uses, target: postgresql-leases.md}
  - {type: uses, target: postgresql-connections.md}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/monitor/__tests__/postgresqlMonitor.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/monitor/__tests__/postgresqlMonitorSql.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/monitor/__tests__/postgresqlMonitorSignal.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/monitor/__tests__/postgresqlMonitorStatements.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/postgresqlMonitor.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/postgresqlMonitorStatements.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/postgresql/__tests__/postgresql.monitorAdapter.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/postgresql/__tests__/postgresql.monitorOperations.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/slowQueries/statements/__tests__/slowQueries.statements.client.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/clusterMonitorPostgresql.client.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Cluster Monitor on PostgreSQL

The Cluster Monitor is a tab that shows a server's health, metrics and running operations. This page
covers PostgreSQL's: the sample and its slow sections, the Live list, Cancel and Terminate, the
Statements mode, and the adapter with its chips and cards. The rules that all engines share are on
[monitoring](monitoring.md).

The trap: a sample shares the two metadata slots of a database with the catalog. A statement that
blocks or runs long takes a slot from the tree, so each statement is bounded and runs after a
savepoint.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/postgresql/monitor/postgresqlMonitoring.ts` | `postgresqlMonitoringFeature`: the map entry, the read-only refusal, the words of a stop. |
| `src/sidecar/providers/postgresql/monitor/postgresqlMonitor.ts` | `PostgresqlMonitor`: the sample, the slow sections, the Live list, the Statements read. |
| `src/sidecar/providers/postgresql/monitor/postgresqlMonitorSql.ts` | Each statement, the session limits, the mark, `monitorSqlProfile`. |
| `src/sidecar/providers/postgresql/monitor/postgresqlMonitorRows.ts` | The rows as the wire, `unavailableOf`, the hints. |
| `src/sidecar/providers/postgresql/monitor/postgresqlMonitorSignal.ts` | `signalSession`: Cancel and Terminate. |
| `src/sidecar/providers/postgresql/monitor/postgresqlMonitorStatements.ts` | The Statements SQL and `StatementTexts`. |
| `features/clusterMonitor/postgresql/postgresql.monitorAdapter.ts` | The model, the rates, the health chips, the header. |
| `features/clusterMonitor/postgresql/postgresql.monitorOperations.ts` | `postgresqlOperations`: the words of the Operations view. |

The renderer paths in the table are under `src/renderer/`. The feature sits in the adapters' folder,
because `acquisitionAudit.unit.test.ts` lets only the runtime and the profiles import that folder.

## Where a sample runs

- A sample runs on a metadata client of the profile's generation (`withMetadataClient`). The
  tunnel, the revision floor, the refusal on delete and the close on an edit come with it.
- A sample never takes one of the four data leases, but it shares the two metadata slots of a
  database with the catalog. The monitor opens no pool of its own.
- The transaction is READ ONLY with a 3-second `statement_timeout`
  (`MONITOR_STATEMENT_LIMIT_MS`). `MONITOR_SESSION_LIMITS_SQL` sets `lock_timeout` to 1 second,
  `idle_in_transaction_session_timeout` to 10 seconds and the `application_name`.
- The `application_name` is `Monghoul Monitor` and a random token of the monitor
  (`monitorApplicationName`). A user session with the plain name stays in the Live list.
- `markStatement` puts `MONITOR_STATEMENT_MARK` after the first word of each statement, and the
  transaction's own BEGIN, SET LOCAL and COMMIT carry it too. A comment before the first word is not
  enough, because PostgreSQL 18 leaves it out of the text that pg_stat_statements keeps.

## The sample

- A tick sends one statement for each of these: the server and its settings, the activity, the
  database totals, the checkpoint counters, `pg_stat_wal` and the replication.
- Each statement runs after a savepoint. A failed one rolls back to it, and its sections become
  `unavailable` with a reason (`unavailableOf`). An abort of the signal fails the whole sample.
- `42501` is `privilege` with the `pg_monitor` hint. `42P01`, `42703` and `42883` are `version`.
  Any other error is `failed`.
- No statement of the sample reads the query text of a session.
- The probe of `server_version_num` and `pg_read_all_stats` runs one time for each profile
  revision. `forget` drops what the monitor keeps when the profile's generation closes.
- `monitorSqlProfile` picks the statements by major version. 15 and 16 read `pg_stat_bgwriter`,
  17 and 18 read `pg_stat_checkpointer`, and 18 has no write and sync columns in `pg_stat_wal`. A
  major newer than 18 takes the 18 statements, and one older than 15 takes the 15 statements.
- A lock wait counts from the `waitstart` of the session's ungranted lock in `pg_locks`, not from
  `state_change`, because a statement can run for a minute before it waits. `waitstart` is NULL
  for a short time, so `waitSeconds` can be `null`.
- The activity statement reads `pg_locks` one time, and only when a session waits: an `EXISTS`
  gate keeps the scan out of the plan on a quiet server. It also gives
  `longestIdleInTransactionSeconds`, from `state_change`.
- A role without `pg_read_all_stats` sees its own sessions only. The other rows have no
  `backend_type`, so the sample counts them as `hidden` and adds `otherSessions` to
  `unavailable` with the hint to grant `pg_monitor`.
- On a standby, the WAL receiver row of such a role has each field NULL. `replicationOf` counts
  it in `replication.hidden`, and the sample adds `replicationDetails`. A standby with no receiver
  has `receiver: null` and no notice.
- The replication read gives `replayBacklogBytes`, the received WAL not yet replayed.

## The slow sections

- A sample with `sections: 'slow'` adds three sections. `SLOW_FLOORS_MS` gives the floor after
  which each is read again. It is 60 s for the database sizes, 60 s for the pg_stat_statements probe
  and 30 s for the table statistics of the picked database.
- The table statistics read the picked database on that database's own metadata client. An
  unknown database (`3D000`) is `missing`, and a database the role may not connect to is
  `privilege`. Only that section goes.
- `listMonitorDatabases` lists the databases the role may connect to, 500 at most.
- The extension's row does not prove that pg_stat_statements is ready, because a role without
  `pg_read_all_settings` reads NULL for `shared_preload_libraries`. So the probe then calls the
  schema-qualified `pg_stat_statements(false)` with `LIMIT 1`, after a savepoint.
- `false` means that the server reads no query text. `55000` (not preloaded) is `missing` with
  the preload steps, and `42501` is `privilege`.
- A slow read reserves its cache key before its first await. A second sample at the same time
  finds the reservation, ends its own transaction, and waits for the read under its own signal. So
  one read serves both, and an abort of the waiting sample stops only that sample.
- The reservation keeps the time of the attempt. A read that a cancel stopped is not tried again
  before its floor, and with no older answer the section says so (`SLOW_STOPPED_HINT`).

## The Live list

- `monitoring.operations` sends one statement after the session limits (`SESSIONS_SQL`). It lists
  the client sessions that are not idle, the longest first, 500 at most (`SESSIONS_LIMIT`).
- A session's duration is its time in its state: from `query_start` when active, and from
  `state_change` when idle in a transaction.
- The statement filters, sorts and cuts the sessions first, and calls `pg_blocking_pids` only for
  the lock waiters among the rows it keeps. Each call takes the lock manager's shared state for a
  moment.
- The query text is cut to 4000 characters and is shown as MongoDB shows its command.
- The statement leaves out its own backend and each read of the monitor, by the token. `hidden`
  counts the sessions of other roles that the role cannot read.

## Cancel and Terminate

- `monitoring.cancelOperation` takes the pid, the `backend_start` that the Live list showed, and
  the action `cancel` or `terminate`.
- `postgresqlMonitoringFeature` reads the profile first. A read-only profile refuses with
  `READ_ONLY_SIGNAL_TEXT` before any statement.
- `signalSession` reads the backend of the pid as the role sees it (`SIGNAL_TARGET_SQL`). No
  backend, or another start, is a session that ended. A backend the role cannot read is denied.
  The monitor's own session, by its token or as the reading backend, is refused.
- PostgreSQL write protection is one flag for the profile. A protected profile refuses without
  `bypassWriteProtection`, in the words of `assertNotWriteProtected` with the session's own
  database.
- The match and the signal are one statement (`CANCEL_SESSION_SQL`, `TERMINATE_SESSION_SQL`)
  after a savepoint. `42501` is `deniedSignalText`, which names `pg_signal_backend`.
- The signal runs after `pg_stat_clear_snapshot()`, so it reads the activity again and not the
  transaction's first read. A narrow race stays: PostgreSQL signals by pid only, and a pid can pass
  to a new backend between that read and the signal.
- In the renderer, Cancel is the row's two-click stop on a running row only (`kill.when`).
  Terminate session is in the row menu.

## The Statements mode

- `monitoring.statements` runs the slow section's readiness probe first. When the extension is
  not created, not preloaded or not allowed, the answer has no statements and `unavailable`
  carries the steps.
- `statementCountersSql` reads `pg_stat_statements(false)` in the extension's schema: the first
  200 entries by the order the user picked, with no text, and the database and the role by name.
- `statementTextsSql` reads `pg_stat_statements(true)` only for entries with no kept text,
  because that call reads the server's whole text file. `StatementTexts` keeps each text, cut to
  2000 characters, for the profile revision, 5000 texts at most.
- One read of an order serves each caller for `STATEMENTS_FLOOR_MS` (10 s), Refresh and other
  windows too. The shared read runs on a signal the monitor owns. The last caller to leave ends a
  read still running, and that read is not kept.
- A failed text read is `textUnavailable`, the rows say "Text not read", and the monitor reads no
  text for a minute (`TEXT_RETRY_MS`).
- An entry is named by four values: the query ID, the database, the role and `toplevel`. The same
  statement at the top level and inside a function are two rows. An extension older than 1.9 has no
  `toplevel`, and each of its entries is top-level.
- `statementColumns` follows the extension's version, not the server's: 1.8 named the times
  `*_exec_time`, and 1.11 renamed the block times to `shared_blk_*_time`. A cluster that a major
  upgrade moved keeps its older extension until `ALTER EXTENSION ... UPDATE`.
- A statement of another role that the role may not read has no ID and no text. `hidden` counts
  such rows.
- The list leaves out the entries whose kept text holds the mark, by the four-part key, so another
  role's entry of the same query ID stays.
- The mark is a heuristic. pg_stat_statements keeps one entry for statements of one structure,
  with the text of the first one it saw. When the user's statement came first, the monitor's runs
  add to it and it stays. When the monitor's came first, the user's runs add to the marked entry,
  and the list leaves it out.
- The renderer's columns are Calls, Total, Mean, Rows and Read. The search box filters by the
  text, the database and the user.

## The adapter

- `postgresqlMonitorAdapter` has its own `computeRates`. A rate needs both counters in two samples
  of one generation, time that moves forward, and a counter that does not go down (`rateBetween`).
- A generation is the server's start and the statistics reset of its group: the database, the
  WAL and the checkpoint counters. A sparkline starts again after the last invalid interval
  (`rateSpark`).
- The health chips, with their warn and critical levels:

| Chip | Warn | Critical |
|---|---|---|
| Cache Hit, over the last interval, else since the reset | under 99% | under 90% |
| Connections, against `ordinaryConnectionLimit` | over 60% | over 80% |
| Max Lag, the longest walsender lag or a standby's delay | over 10 s | over 30 s |
| Blocked, the sessions that wait for a lock | over 0 | over 5 |
| Idle in Transaction, the longest | over 60 s | over 600 s |

- A chip whose section could not be read shows "Not available" and not nothing, so the panel never
  says "No issues" about a check that did not run.

- `ordinaryConnectionLimit` is `max_connections` less the superuser slots and the 16+
  `reserved_connections`. The connections bar takes the same 60 and 80.
- Max Lag shows no chip with no replica. A standby with no backlog has no lag. With a backlog, the
  time since the last replayed transaction is the lag, and with no WAL stream the lag is unknown.
- A role without `pg_monitor` gets " (own sessions)" on the Blocked and Idle in Transaction chips,
  and they are `partial`.
- The cards are Connections, Transactions, Cache, Locks and Waits in the lead, then Tuples, Temp
  Files, WAL, Checkpoints, Autovacuum, Tables, Databases, Memory Settings and pg_stat_statements.
- `otherSessions` adds "Your own sessions only" to the Connections card. The pg_stat_statements card
  shows the server's steps to enable the extension, and Monghoul never runs them.
- The Tables card holds the picker of the database (`pickDatabase`), whose list is
  `listMonitorDatabases`.
- The members card lists this server, its walsenders or its WAL receiver, and the replication slots.
  A primary with no walsender and no slot has no members card.
- The Operations view has the columns Database, Duration, Wait and Blocked by, and the switches
  "Idle in tx" and Blocked. Its detail shows the PID, the state, the user and the statement as SQL.
- A role without `pg_read_all_stats` gets the notice "Showing your own sessions only".
- A blocked-by link opens the blocker's row and clears a filter that hides it. A link to a session
  outside the Live list drops the server filters, reads again and opens the row, or says why it is
  not there.
- A row's key is the pid, the start of its statement and its phase (`run` or `idle`). So History
  records a new statement, or a statement that went idle, as a new row.
- `formatSessionDuration` keeps the fraction (`750ms`, `1m 1s`). An unknown duration is a dash, and
  `None` shows only when a read found nothing.

## How to change the common things

- **Support a new major version.** Add a profile to `PROFILES` in `postgresqlMonitorSql.ts` and
  run the live suite against it.
- **Add a statement to the tick.** Add it to the snapshot in `postgresqlMonitor.ts` with
  `readSection`, and to `everyMonitorSql`, so `postgresqlMonitorSql.unit.test.ts` checks that it only
  reads.
- **Change a chip's level.** Edit the constants in `postgresql.monitorModel.ts` or
  `postgresql.monitorAdapter.ts`.

## Related

- [monitoring](monitoring.md): the map and the shared rules
- [monitoring-view](monitoring-view.md): the shared view, History and the stop of a row
- [postgresql-leases](postgresql-leases.md): the metadata clients and their slots
- [postgresql-connections](postgresql-connections.md): the profile and its target
