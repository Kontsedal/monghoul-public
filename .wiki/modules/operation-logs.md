---
title: Operation logs and the canonical activity model (src/sidecar/operations/)
type: module
covers:
  - src/shared/activity.ts @74eb8a9de5c2
  - src/sidecar/operations/operationLogsService.ts @faab64ac5111
  - src/sidecar/operations/operationLogsModel.ts @f306da19be4c
  - src/sidecar/operations/operationLogsRepository.ts @2323139b7bf3
  - src/sidecar/operations/operationLogs.ts @eefec515461c
  - src/sidecar/operations/logChanges.ts @b9f3e346fd7c
  - src/sidecar/operations/outerOperation.ts @8338e53394a8
  - src/sidecar/operations/activity/activitySchema.ts @4976790ca7fc
  - src/sidecar/operations/activity/activityDecoder.ts @f1301723aa43
  - src/sidecar/operations/activity/activityRepository.ts @1f77a9699c70
  - src/sidecar/operations/activity/activityFilter.ts @565c44b62bbb
  - src/sidecar/operations/activity/activityReads.ts @085db7eba8d5
  - src/sidecar/operations/activity/activityCounts.ts @5ca49b0eac97
  - src/sidecar/operations/activity/activityGroups.ts @2d06ecc97049
  - src/sidecar/operations/activity/activityExport.ts @932e68458bdb
  - src/sidecar/operations/activity/logId.ts @a08254bd11b5
  - src/sidecar/operations/activity/mongoTarget.ts @09eb1494ffd1
  - src/sidecar/operations/activity/postgresqlTarget.ts @9dac18f47a48
  - src/sidecar/operations/activity/clickhouseTarget.ts @6fb8f53e23d5
  - src/sidecar/operations/activity/sqliteTarget.ts @badd8b052b3b
  - src/sidecar/operations/activity/transferFacts.ts @50308bb4c7e0
  - src/sidecar/providers/profile/secretText.ts @d954da974dd9
  - src/sidecar/providers/sql/run/sqlBoundValues.ts @004f3059dd9b
  - src/sidecar/providers/command/commandRedaction.ts @8ce9bfd3c550
  - src/sidecar/providers/clickhouse/statements/clickhouseRedaction.ts @c0d436ba6d9d
  - src/sidecar/providers/mongodb/catalog/adminWrite.ts @d422f46de99f
  - src/sidecar/dataTransfer/export/resultExportSource.ts @25051c110ce4
  - src/sidecar/query/previewProcedures.ts @b26d5dec1ddf
  - src/sidecar/query/loggedRequestText.ts @85234a86eb87
  - src/sidecar/platform/storage/stages/operationLogsActivity.ts @4d81178426f5
  - src/sidecar/platform/storage/stages/legacyLogRedaction.ts @74f71578a387
edges:
  - {type: uses, target: storage.md}
  - {type: uses, target: query-run-coordinator.md}
  - {type: related, target: logs-modal.md}
  - {type: related, target: connection-log.md}
  - {type: related, target: mcp.md}
  - {type: documented-in, target: ../guides/db-guide.md}
  - {type: tested-by, target: ../../src/sidecar/operations/__tests__/operationLogsService.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/operations/__tests__/outerOperation.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/operations/activity/__tests__/logWriters.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/__tests__/activityContracts.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/operations/activity/__tests__/activityReads.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/__tests__/activityCounts.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/platform/storage/stages/__tests__/operationLogsActivityStage.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/platform/storage/stages/__tests__/legacyLogRedactionStage.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Operation logs and the canonical activity model

The app keeps a log of what it did, such as a query, a write, an export or a connect. One
`operation_logs` row is the record of one operation, of any database engine. This page covers the
row, the `OperationActivity` model, the one owner, what a row keeps of a request and an error, the
routes and the groups. The Logs window is on [logs-modal](logs-modal.md).

The trap: only `ActivityRepository` may insert or update a log row, through
`OperationLogsService`. `logWriters.unit.test.ts` reads the source tree and fails on any other writer.

## Where the code is

| File | What it holds |
|---|---|
| `src/shared/activity.ts` | `OperationActivity`, `SafeActivityTarget`, `ActivityFilter`, `ACTIVITY_BOUNDS`. |
| `src/sidecar/operations/activity/activitySchema.ts` | The strict schemas, `ACTIVITY_ACTIONS`, `ACTIVITY_SOURCES`, `ACTIVITY_PHASES`. |
| `src/sidecar/operations/operationLogsService.ts` | The owner: `begin`, `phase`, `finish`, and the startup sweep. |
| `src/sidecar/operations/outerOperation.ts` | `runOuterOperation`, `OuterActivity` and `finishOf`. |
| `src/sidecar/operations/activity/activityReads.ts` | `ActivityReads`: the list snapshot, the detail and the steps. |
| `src/sidecar/operations/activity/activityGroups.ts` | The terminal groups that a delete, a clear and retention remove. |

## The stored row

- Stage 14, `p01-operation-logs-activity`, rebuilds `operation_logs`. The DDL is in
  `schemaSql.ts`, and the stages are on [store-stages](store-stages.md).
- `status` takes `queued`, `running` (the active states), `success`, `error`, `cancelled`,
  `unknown` and `interrupted`.
- The activity columns are `provider_id`, `provider_request`, `operation_id`,
  `parent_operation_id`, `activity_version`, `category`, `action`, `source`, `target_snapshot`,
  `started_at`, `finished_at` and `activity_metadata`. A row from before 2.1 has them NULL. A new
  row leaves the legacy columns NULL, such as `operation_type`, `query_code` and `result_metadata`.
- `created_at`, `started_at` and `finished_at` are whole seconds. `operation_id` has a unique
  index. `operation_log_steps` holds the phases of one operation, with times in ms and `sequence`
  from 1 to 64, and a step goes with its row through `ON DELETE CASCADE`.
- `newLogId` starts with the creation time in ms. The list breaks a `created_at` tie by the ID,
  so a burst inside one second lists in the order it began.
- Stage 15, `p01-legacy-log-redaction`, redacted the rows from before 2.1 in place, because a
  search runs in SQL over the stored text. It cut the paths of `result_metadata` to base names.

## The model

- `OperationActivity` has a state, a start and an end, a `SafeActivityTarget`, a summary, and an
  optional error, counts, write outcome, `command`, `transfer`, `renamedTo`, `reason` and
  `attempt`. A count is decimal text, because it can exceed a JavaScript number.
- A target is `saved`, `unsaved-test` or `app`. A saved target keeps the profile ID after the
  profile is deleted, and holds no secret, no endpoint and no absolute local path.
- A saved target's native part is MongoDB's database and collection, or the locator of
  PostgreSQL or ClickHouse. A SQLite target has none, so no row holds the file's path.
- `ACTIVITY_BOUNDS`: 256 bytes for a label, 4 KiB for a message, 32 KiB for the metadata, and
  64 steps of 32 KiB in all.
- `begin` refuses an action that `ACTIVITY_ACTIONS` does not list for its category. A stored
  record with another action stays readable.
- The metadata holds no SQL, value, credential or token. `command` describes an administration
  write in short and opens no draft.
- A MongoDB request of a selection Run keeps its place as `selection` offsets. The strict
  `mongoRequestSchema` names the field, or such a row could not begin.
- `toActivity` reads a row and writes nothing. A legacy row (`activity_version` NULL) takes its
  category and action from `operation_type` through `LEGACY_KINDS`, and its source is `legacy`,
  or `mcp` for an MCP origin. Its end is `created_at`, and its start is that less `duration_ms`.
- Any other version, or a target or metadata that does not decode, reads with
  `detailUnavailable` and the columns that still read.

## The owner

- `OperationLogsModel.owner` holds the one `OperationLogsService`, and the writers take it there.
- `begin` is idempotent on the operation ID. The same identity answers the stored row, and
  another identity throws `ActivityConflictError`. A row whose profile is gone stores
  `connection_id` NULL, and its target keeps the ID.
- `ActivityBegin.startedAt` starts a row before its begin: a MongoDB reconnect starts at the ping
  that found the loss. A time after the begin counts as the begin.
- `phase` numbers the steps. Past the step caps it sets `stepsTruncated` and stores nothing.
- `finish` is one compare-and-set: it changes the row only while it is active, so a late cancel
  or cleanup cannot replace a terminal state. It merges into the metadata stored at that moment,
  so a `stepsTruncated` mark set during its await stays.
- `finish` cuts a transfer's `fileName`, the destination's `label` and each `renamedTo` name to
  256 bytes and sets `truncated.label`. A long name is cut and not refused, so the end is stored.
- A connection row whose stage is not in `CONNECTION_STAGES` ends with the stage `unknown` and a
  warning in the sidecar log, so it does not stay `running`.
- A `finish` that changed the row runs `cleanupOldEntries`. `capResponse` replaces a response over
  `maxSizeKb` (10 by default) with `{ _truncated: true, _originalSize }`.

## What a row keeps of a request

- A MongoDB text passes `redactQueryText`, a PostgreSQL or SQLite text `redactSqlText`, and a
  ClickHouse text `redactClickhouseText`. `ActivityBegin.command` passes `redactQueryText` and is
  cut to 4 KiB.
- `redactClickhouseText` reads the statement's tokens. It blanks the strings of a table function
  or engine that reaches another server, by the start of its name, and of any function in a
  table's place except `SAFE_TABLE_FUNCTIONS`. It blanks each string after `BY` or `SALT` of an
  `IDENTIFIED` clause or after `PASSWORD`, a secret setting, and a URL's user and password.
- A SQL request keeps no bound value. Each parameter keeps its name and type, and its text is null.
- A command engine's text passes `redactCommandText`. An engine with no redaction keeps only the
  byte count.

## What a row keeps of an error

`begin` holds the values that an error can echo, and `finish` frees them before any check. The
service holds them for 1,000 operations at most (`SECRETS_HELD`), and the oldest go first. The
message the user sees keeps the server's words.

- **Bound values.** `hideBoundValues` hides each value of `boundValuesOf` where it is quoted or in
  brackets at any length, and anywhere from four characters. PostgreSQL quotes a bad value, as
  in `invalid input syntax for type integer: "abc"`, and a key, as in `Key (id)=(7)`. A value of
  one to three characters in prose stays, and so does a value the server writes in another form.
- **ClickHouse secrets.** A ClickHouse error echoes its statement as prose, which the SQL rules
  can misread. `finish` hides the values of `clickhouseSecrets` and does not parse the message.
  A request the tokenizer cannot read, or one this process did not begin, takes the SQL rules.
- **Command arguments.** `commandSecrets` holds each argument of two characters or more, the first
  too, because Redis echoes an unknown command with its arguments. An argument over 1,024 characters
  is not held, because a held secret of 1 MiB makes each scrub take seconds.
- **Redis's echo.** `withoutEchoedArgs` cuts a message at `, with args beginning with:`, because
  Redis cuts a long echoed argument and still closes its quote, a form `hideSecrets` cannot match.
- **Connection secrets.** `ActivityBegin.secrets` holds a connection's host, user and password.
- `hideSecrets` hides a value where the echo quotes it, where a cut echo stops inside it
  (`'TOPSECR...`), and anywhere for an unusual value. A word in `MESSAGE_WORDS`, or a value under
  8 word characters, stays in the prose, so the message stays readable.
- Then `redactQueryText`, `redactSqlText` and `withoutFolders` apply. The last keeps the base
  name of a local path: `open 'C:\Users\me\orders.json'` is stored as `open 'orders.json'`.
  The message is cut to 4 KiB.

## The outer operation owns the row

`runOuterOperation` takes an `activity` option of the type `OuterActivity`: the owner, the begin
fields, and an optional `finish` function for the entry's own end fields.

- The row begins when the operation registers, in the state `running`. A registration that stops
  at once still begins the row and ends it `cancelled`.
- The row ends once, after the cleanups, through `finishOf(outcome, fields)`. Only a failure gets
  an error, with the code `OPERATION_FAILED`. A stop is `cancelled` with a NULL error. The
  entry's fields apply last and may change the state.
- A failed begin or end is logged and changes no outcome. When the end fails, or the entry's
  `finish` throws, the helper ends the row again with the outcome only, so it does not stay
  `running`. The query run coordinator does the same.
- The duration comes from `performance.now()`, as in the query run coordinator, so a change of the
  wall clock does not change it.

## Who writes a row

- The query run coordinator begins a run's row when it registers the run, and ends it once. See
  [query-run-coordinator](query-run-coordinator.md).
- `runAdminWrite` writes an `administration` row from an `AdminLog`. The action is `create`,
  `drop`, `rename`, `index`, `users` or `other`. The source is `sidebar` for a collection or
  database write and `tab` for an index, validation, users or roles write.
- A rename sets `renamedTo` when the write completes. The database rename is an `administration`
  `rename` row. A stop after its source drop ends `error` with `OPERATION_STOPPED_LATE`.
- The exports, imports, copies and generations are outer operations of the category `transfer`,
  with the action `export`, `import`, `copy` or `generate`, from the `sidebar`, a `tab` or `mcp`.
- Generate Data writes `generate` with the written count, for MongoDB and SQL. MongoDB's names
  its skipped duplicates, and a stop with a write in flight sets the write outcome `unknown`.
- `transferFacts` keeps the format, the counts, a copy's destination, and the base name of the
  file or folder. A Redis import also keeps `endText`: its counts and lines to fix, with no key.
- The export of loaded rows (`resultExportSource.ts`) begins and ends its own row. The grid write
  (`executeGenerated`) is `mutation` `apply` from the `grid`. Its request keeps the first 64 KiB of
  the code and the tail "... (cut, N bytes in all)" (`loggedRequestText`), because a staged MongoDB
  apply can be megabytes. The digest and the run take the whole code.
- A read preview or an explain writes no row. One whose code names a write
  (`detectDestructiveOperations`: a `$out` or `$merge` stage, or a write method) writes a `query`
  `execute` row from the `editor` through `inlineActivity`. Its target names the collection the
  run wrote, and a write the server finished before a stop ends `success`. A run whose write
  outcome is not known ends `unknown`.

## The startup sweep

- `app.ts` calls `endInterruptedLogs` with the write receipts. One transaction (`endAllActive`)
  ends each active row with the reason `restart` and no duration. Nothing runs again.
- A row with a write receipt ends as `recoveredPhase` reads it: committed as `success`, rolled
  back as `error` with `RECORDED_ROLLED_BACK_TEXT`, and unknown as `unknown`. A receipt that only
  registered, or no receipt, gives `interrupted`. The metadata gets `writeOutcome`.
- A run marks its row (`markWriteSent`, the metadata key `writeSent`) before a write goes out. A
  marked row that no receipt decides ends `unknown`.
- Metadata that does not decode stays as it is, and that row gets the state only. A sweep failure
  is logged, and the app starts.

## The activity routes

The routes of `operationLogs.ts` read through `ActivityReads`, and `delete`, `bulkDelete`,
`clear` and `clearActivities` remove groups.

- **The window.** Each read takes an optional `window`, a count of rows. The visible scope is every
  active row and the newest `window` terminal rows. No route sets a window, so each route reads
  every row. A window deletes nothing. It bounds the rows before the filter, so a filtered count
  sees no hidden older row.
- **The filter.** One strict schema (`activityFilter.ts`) serves the list, the counts, the facets,
  the export and the clear. A legacy row matches through `LEGACY_KINDS`, `db_name` and
  `collection_name`. The `user` origin also matches a NULL origin.
- The text matches the label, the database, the collection, the category and action, the request
  text, an administration `command` and the stored error. `%` and `_` match themselves.
- The mode is `roots` by default, so a child shows under its parent. Each JSON read checks
  `json_valid` first, so a damaged row reads as NULL and fails no list.
- **The snapshot.** The first page takes the newest row's key as the boundary, the floor (the
  oldest of the newest window terminal rows), and the active rows below the floor. The set of rows
  then does not change between pages, also when an active row ends.
- `ActivityReads` keeps the newest 256 snapshots in memory and gives the client an ID. An unknown
  ID answers `BAD_REQUEST`, and the client reads the first page again.
- The list orders by `created_at` and then the log ID, both descending. A cursor carries the
  snapshot ID, the last key and the digest of the normalized filter. A cursor for another filter,
  window or boundary answers `BAD_REQUEST`.
- A list row carries the first 512 characters of its request (`requestPreview`) and `children`:
  how many visible children it has, how many failed and how many still run. One read through
  `idx_operation_logs_parent` answers the page.
- The counts and the facets read at the boundary, or now. Each group leaves out only its own
  field, so an option shows how many rows it would add.
- `getActivity` answers the record, the request and the response as the capture flags allow. The
  parent is its log ID when visible, else `unavailable`. A row outside the scope is `NOT_FOUND`.
- A visibility check counts at most window newer ended rows. A check that sorts each ended row
  would make a large export hold the sidecar for many seconds.
- `tests/perf/activityLargeHistory.perf.ts` reads 100,000 rows and is no gate: a first page over
  100 ms or counts over 500 ms there is a regression.

## Groups: delete, clear and retention

- A row's group is the row and every row under it by `parent_operation_id`. A delete removes a
  group whole, and only when each of its rows is terminal, so active work stays.
- A group with a row outside the window stays whole, so a clear removes no row the user cannot
  see. Write receipts and `mcp_activity` are other tables and stay.
- The walk is three recursive queries that each visit a row once. A walk from each start row
  would visit shared rows again, and a long history would take seconds.
- Retention keeps the newest `logRetentionLimit` terminal root groups by the root's end:
  `finished_at`, or `created_at` for a legacy row, so a long run that ends late is kept. An
  active group does not go and does not count. With no more terminal rows than the limit, it
  skips the walk.
- The limit is 500 by default. `setRetentionLimit` takes -1 for unlimited or a whole number up to
  10,000, and refuses 0, because `LIMIT 0` would delete every row on each insert.

## The change event and the export

- The owner sends `operationLogs:changed` with the IDs it wrote: the changes of 250 ms as one
  event, and an end at once.
- `exportActivities` writes the whole filtered result inside the window to the granted file, in
  pages of 200 from one snapshot, with one steps query a page. It yields between two pages and
  stops when its request closes.
- JSON holds each row with its steps. CSV holds one line a row, with `operationId`,
  `parentOperationId`, `attempt` and `reason`, so a flat file ties each attempt to its run.
- A request goes in only with `includeRequests`. A CSV cell that starts with `=`, `+`, `-`, `@`,
  a tab or a return gets a leading `'`.

## How to change the common things

- **Add an action.** Add it to `ACTIVITY_ACTIONS` in `activitySchema.ts`, which the filter reads.
- **Log a new feature's work.** Wrap it in `runOuterOperation` with `activity`, and take the begin
  fields from `mongoActivity` or the engine's `*Target.ts`. Do not write the table.
- **Store a new fact.** Add the field to `activityMetadataSchema`, to `ActivityFinish`, to the
  merge in `finish`, and to `canonicalActivity` in the decoder.
- **Change the stored message's redaction.** Edit `storedMessage` in `operationLogsService.ts`.
  Keep `withoutEchoedArgs` first and the 4 KiB cut last.

## Related

- [logs-modal](logs-modal.md): the Logs window that reads these routes
- [connection-log](connection-log.md): the connection attempts and their child rows
- [query-run-coordinator](query-run-coordinator.md): the query run's row
- [mcp](mcp.md): the MCP log tools and the AI Access trail's own redaction
