---
title: The query run coordinator, the MongoDB executor and the kernel
type: module
covers:
  - src/sidecar/providers/run/queryRunCoordinator.ts @2a0f7f04a0de
  - src/sidecar/providers/run/queryRunTypes.ts @08135d3e4f2e
  - src/sidecar/providers/run/runLifecycle.ts @5a8a63bfc663
  - src/sidecar/providers/run/runPublisher.ts @76ddadbc2bb0
  - src/sidecar/query/runErrors.ts @bb8859ec4ca7
  - src/sidecar/providers/run/queryRunPhases.ts @c4248696c080
  - src/sidecar/providers/run/queryRunEarlyStops.ts @424ff0af6d25
  - src/sidecar/providers/run/providerTabResults.ts @42e2d7da8482
  - src/sidecar/providers/run/admissionWait.ts @feed2d1ae29f
  - src/sidecar/providers/clickhouse/run/clickhouseExecutors.ts @cc30661d4219
  - src/sidecar/providers/mongodb/script/mongoQueryExecutor.ts @082bb2309f84
  - src/sidecar/providers/mongodb/script/mongoKernel.ts @f704f67ea9cd
  - src/shared/providers/queryRun.ts @58a803e83749
  - src/shared/providers/postgresql/postgresqlLimits.ts @6217fb517849
  - src/shared/providers/clickhouse/clickhouseLimits.ts @e7208d1fa37b
  - src/shared/providers/sqlite/sqliteLimits.ts @703f68956dfe
  - src/shared/providers/redis/redisLimits.ts @4d2e8acc9af9
  - src/sidecar/connections/connectionsModel.ts @5c561c8e1083
  - src/shared/writeConfirmation.ts @687dfeb0fe2f
  - src/sidecar/query/mongodbTabs.ts @0a839453a49c
  - src/sidecar/query/previewProcedures.ts @b26d5dec1ddf
  - src/sidecar/providers/assistant/providerApprovals.ts @50231faf3f2f
  - src/sidecar/providers/mongodb/script/sandboxGlobals.ts @1790b0cdc6b2
  - src/sidecar/operations/operationLogsService.ts @faab64ac5111
edges:
  - {type: uses, target: providers.md}
  - {type: uses, target: query.md}
  - {type: uses, target: workspace.md}
  - {type: uses, target: operation-logs.md}
  - {type: uses, target: query-run-coordinator-operations.md}
  - {type: related, target: mcp.md}
  - {type: related, target: write-protection.md}
  - {type: related, target: ../flows/query-execution.md}
  - {type: related, target: ../entities/MongoKernel.md}
  - {type: related, target: ../entities/OperationsModel.md}
  - {type: related, target: ../pitfalls/a-result-reaches-the-renderer-only-through-storage.md}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/queryRunCoordinator.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/queryRunCoordinatorWrites.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/queryRunPhases.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/script/__tests__/mongoQueryExecutor.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/script/__tests__/mongoKernel.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/tabRunSupersede.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/runLifecycle.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/runPublisher.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/queryRunCrossCases.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/__tests__/sqlExecutorContract.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The query run coordinator, the MongoDB executor and the kernel

This page covers the life of one query run: the coordinator that owns it for each provider, and
the MongoDB executor and kernel. `tab.execute`, the MCP `query_execute` tool and the SQL and Redis
routes call the same coordinator, so both transports share one path. Read it before you change how
a run starts, stops, settles or is stored.

The trap: only the newest run of a tab writes the tab. A caller reads the run's own `result` in
the outcome and not the tab, because a newer run can replace what the tab shows.

| Page | What it holds |
|---|---|
| This page | The run's lifecycle, the tab, stops, the log row, the MongoDB executor and kernel. |
| [query-run-coordinator-operations](query-run-coordinator-operations.md) | Operation IDs, kept outcomes, run authorization, the tab's stored result and `result_get`. |

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/run/queryRunCoordinator.ts` | `QueryRunCoordinator`: admission, the tab's ownership, and the calls to the executor and the publisher. It reads no MongoDB field. |
| `src/sidecar/providers/run/runLifecycle.ts` | `RunState`, `RUN_TRANSITIONS` and `advance`: the states of one run and the legal moves. |
| `src/sidecar/providers/run/runPublisher.ts` | `publishRun`: the tab result, the log row, the telemetry and the operation row of a run with a verdict. |
| `src/sidecar/providers/run/queryRunTypes.ts` | `QueryRunInput`, `QueryExecutor`, `ExecutorOutcome`, `Verdict`, `Publication`, `CoordinatedOutcome`, `RunTarget`. |
| `src/sidecar/query/runErrors.ts` | `throwUnshownRefusal` and `runErrorToTRPC`, which every tab's Run route asks. |
| `src/sidecar/providers/run/queryRunPhases.ts` | `RunPhases`: the `queued`, `cancelling` and `committing` steps of the log row. |
| `src/sidecar/providers/run/queryRunEarlyStops.ts` | `EarlyStops`: a stop that comes before the run registers. |
| `src/sidecar/providers/run/admissionWait.ts` | `watchAdmission`: the wait for an admission slot. |
| `src/sidecar/providers/mongodb/script/mongoQueryExecutor.ts` | `createMongoQueryExecutor` and `mongoRunInput`. |
| `src/sidecar/providers/mongodb/script/mongoKernel.ts` | `runMongoKernel`: the part of a run that is MongoDB itself. |
| `src/shared/providers/queryRun.ts` | `MongoRequest`, `MongoRunPolicy`, `RunOwner`, `RunAuthorization`. |
| `src/shared/writeConfirmation.ts` | `writeConfirmationDigest`: the proof of a confirmed write. `STALE_REVISION`: the refusal of a generated write for an old revision. |
| `src/sidecar/query/mongodbTabs.ts` | `tab.execute` and `tab.stopOperation`. |

## When a run ends as "Unknown outcome"

The app shows "Unknown outcome" for a run that sent a write and got no reply that says how it ended.
The write may be saved or not.

- **What causes it.** The run sent a call that may write, and then a Stop, a newer run or the time
  limit ended it. A connection that closed before the reply causes it too.
- **What the user does.** Check the database, then decide on a new run. The app does not run the
  write again by itself.
- **What is not unknown.** A run that stopped before it sent a write is cancelled. A write that the
  server refused, such as a duplicate key, is failed.
- **Where it shows.** The status is `unknown`. The logs say "Unknown outcome", and AI activity and the
  Redis inspector say "Outcome unknown". The Redis console and a SQL edit say "Write outcome
  unknown".
- **Where it is set.** `endedOutcome` in `abortReasons.ts` sets it for MongoDB. Each engine's page
  has its own rule: [PostgreSQL](postgresql-writes-executor.md#the-outcomes),
  [ClickHouse](clickhouse-writes.md#the-outcome), [SQLite](sqlite-writes.md#how-one-write-runs) and
  [Redis](redis-writes.md#after-an-unknown-outcome).

## The three layers

- The coordinator owns the lifecycle: the refusal, the registration, the deadline, the ownership
  of the tab, the executing mark, the publication, the log row and the settlement.
- The executor owns the native work of one provider. The MongoDB executor runs the text scan, gets
  the pooled client, calls the kernel and builds the tab payload one time. It also gives the log
  row, the telemetry, the written collections and the `source` stamp of the result.
- The kernel (`runMongoKernel`) takes a client the caller already holds. It owns the db proxy and
  the write guard. It owns the script's worker, where the code compiles and runs in a `vm` context.
  It also owns the settle of pending work, the cursor cap, the explain clone, the serialize and the
  close of each cursor the code opened. See [script-worker](script-worker.md).
- The kernel registers no operation, writes no tab or log row, tracks nothing and sends no event.
  It returns `success`, `error`, `cancelled` or `unknown` and does not throw.
- The kernel answers `unknown`, and not `cancelled` or a timeout, for a stopped run that sent a
  write, because those two would invite a retry that writes twice. A write that ended in a
  `MongoNetworkError` is `unknown` too.
- `vm`'s `timeout` bounds only the synchronous part of the code. Stop and the deadline end the
  worker at any point. A run that ends after `deadlineAt` is a timeout, after the kernel settles
  its pending work.
- The worker and its `vm` context are not an isolation boundary. See
  [the worker decision](../decisions/mongodb-scripts-run-in-a-worker.md).
- `explainVerbosity` explains the returned cursor and answers the plan. `capUserLimited` caps a
  cursor at `resultLimit` also when the code limited it. The preview features use both.
- The kernel answers `source`: the database of the one collection the run read, and whether the
  rows are its stored documents. It is undefined when the run read no collection or several.

## The life of a run

`QueryRunCoordinator.run(input)` admits a run in `runAny`, then drives it through the states of
`runLifecycle.ts` in `runAdmitted`. `advance` throws on a move the table does not hold.

```
  refuse ──▶ (rejected: no state, nothing registered)

  admitted ──▶ running ──▶ ran ──▶ publishing ──▶ settled
     │            │         ▲
     │            ▼         │
     │         stopping ────┘
     └──────────────────────────────────────────▶ settled   (the executing mark failed)
```

1. `runAny` finds the executor by `request.providerId` and `request.kind`, else by the provider.
2. It asks `authorize` for an ID that is new or a pending review.
3. An executor with `recorded` answers an unknown or expired ID from its durable record.
4. `registry.admit` takes the ID with `executor.digest(input)`. A known ID answers its own run.
5. `executor.refuse(input)` runs, then `takeTab`. Either answers a refusal, and nothing registers.
6. `admitted`: the run owns its tab, and `markExecuting` sets the tab's executing mark.
7. `running`: `registerRun` registers the operation with an `AbortController`, a deadline timer,
   the run's `owner` and `quiet: true`, and begins the log row. `executeRun` runs the executor
   inside the run's attempt scope.
8. `stopping`: a Stop, a newer run, a parent's abort or the deadline. Only a `running` run moves.
9. `ran`: the executor answered its verdict. `setSettling` makes a later Stop a no-op, so a
   finished run is never marked cancelled while it stores its result.
10. `publishing`: `publishRun` stores the tab result, ends the log row, calls `executor.track`
    and settles the operation row.
11. `settled`. A run that left the states early, by a throw, settles its operation as failed.

- No executor, or a profile of another provider, answers `PROVIDER_MISMATCH_TEXT` and releases the
  ID. This way a reserved review ID blocks no rotation.
- An authorization denial releases the ID and refuses. An ID that already ran is not asked, so a
  refusal cannot write over its result.
- A `recorded` answer runs nothing and publishes nothing. An expired ID checks the authorization
  before it reads the record.
- A refusal registers no operation, stops no older run and answers `state: 'rejected'`. It shows
  on the tab only for a `query-result` run while no run and no write of the tab is in flight.
- `executor.execute` does not throw by contract. A throw still becomes one failed outcome.
- The answer is `state: 'completed'` with `status`, `verdict`, `publication`, `result`,
  `operationLogId`, `published` and `target`. `published` is false when a newer run or a closed
  tab kept the result off the tab.
- `verdict` is what the executor said the database did. Publication never changes it.
  `publication` says what was stored, and names the step that failed: "the write succeeded, and
  its result could not be saved".
- `status` is what the caller, the log row and the operation row report. It is the verdict, except
  for a run whose tab result could not be stored, that may not have written and is not `unknown`.
  That run reports failed, with the executor's `failedResult`, because the user got nothing.
- Every tab's Run route, the MongoDB, SQL and SQL script tabs and the Redis console, answers
  `FORBIDDEN` with the denial when a refusal did not reach the tab (`throwUnshownRefusal`). A
  refused Run leaves Stop on the run that still goes.
- The MCP immediate answer reads `result`, so a user's Run that replaces an assistant's run cannot
  change what the assistant reads.
- An outcome's status can be `unknown`: a write went out and no reply said how it ended. The
  operation row settles `unknown` (`markAsUnknown`), the log row ends `unknown`, and the ID keeps
  the outcome and does not run again. No step turns `unknown` into failed or succeeded.

## The tab and its writes

- The newest run of a tab, across both transports, is the only run that writes the tab. A newer
  run stops the older one with the reason `superseded`. Its row says "Replaced by a newer run".
- A run that has not registered yet checks again right after it registers.
- The run gives up its place as the newest run in `publish`, before it writes the tab. A failed
  executing mark also gives up the place, so a later refusal still reaches the tab.
- An executor marks a write with `isWrite`. A newer run does not supersede a write. While the
  write runs, another run of its tab is refused with `writeBusy` (`WRITE_BUSY_TEXT`).
- The MongoDB executor gives no `isWrite`, because the text does not say whether a script writes.
  It calls `ctx.writing()` before the first call that may write. From there the run holds its tab
  as a write does, so a newer Run is refused and does not stop a script between its writes.
  `ctx.writing()` also marks the log row `writeSent`, which the startup sweep reads.
- The MongoDB executor's `wrote` answers after the run from `observations.mayHaveWritten`: the
  proxy sent a call that is not a known read, or a write stage. Such a run keeps its verdict when
  its result cannot be stored.
- `writeRunning(tabId)` tells a route that a move of the tab's target must wait.
- `ctx.committing()` marks the operation not cancellable as COMMIT goes out
  (`setNotCancellable`). After that a stop has no effect.
- `ctx.sent()` marks a ClickHouse write that went out (`setStopOnRequestOnly`). A Stop still ends
  it, and a tab close or a profile edit waits for its answer. A disconnect, a delete or the
  shutdown makes the write KILL itself on the server (`clickhouseWrites.ts`).
- An executor may give `tabResults` (`ProviderTabResults`), `refusalResult` and `failedResult`.
  Without them the coordinator uses the MongoDB query tab's writes and its plain error result.

## Stops, the deadline and the wait for a slot

- A timeout aborts the same controller that a Stop does. `ctx.stopSignal` is that signal less the
  deadline: Stop, a newer run, the parent run and the shutdown abort it. The MongoDB executor
  connects on it, so a refused or an unreachable server ends the connect with its own error at the
  driver's server selection timeout. The deadline would come first and call it a slow query. A
  run that connects after the deadline runs nothing and reports the timeout.
- `stopAll` at the shutdown calls each run's stop function whatever the run's state, so the stop
  function asks `stoppable` (`runLifecycle.ts`) before it moves the run to `stopping`.
- The abort is a `QueryCancelledError`. Its `stopReason` is `superseded`, `profile-change`,
  `shutdown` or `user`. A profile edit and a stricter protection give `profile-change`.
- MongoDB reads only the error class. The PostgreSQL read records the reason in its cancellation.
- `stop(operationId)` keeps a stop of an expected run that is not registered yet (`earlyStops`).
  The run stops when it registers, so a target change in that time does not leave the spinner.
- A route that plans a run first, such as a table dialog's design, calls `earlyStops.expect`.
- A run's `parentSignal` is the signal of the run that owns it. Its abort stops the run with the
  same reason, also when it came before the run registered.
- At registration the coordinator registers the run's wait under its abort signal
  (`watchAdmission`). A PostgreSQL or ClickHouse queue that takes the signal calls `start` and
  `end`. The row then says "Waiting for a slot" (`setWaitingForSlot`).
- A run with a `parentSignal` also reports its wait to the parent's wait, because the tab reads
  the parent's row. A signal wrapped by `AbortSignal.any` has no wait, so it waits with no mark.
- MongoDB has no admission queue, so a MongoDB run does not wait.
- `ctx.progress(done, total, text)` shows how far a run of several parts got. The percentage stays
  at 99 or below, because `updateProgress` settles a row at 100 and only the outcome settles a run.

### The default time limits

Each engine stops a query after 30 seconds unless the connection says otherwise. The user changes it in
the connection's settings.

| Engine | Setting | Range | Default in the code | What enforces it |
|---|---|---|---|---|
| MongoDB | Timeout Duration | 1 to 3600 s | `DEFAULT_TIMEOUT_MS`, `src/sidecar/connections/connectionsModel.ts` | The coordinator's timer. The driver's server selection and socket limits take the same number. |
| PostgreSQL | Query timeout | 1 to 600 s | `PG_QUERY_TIMEOUT_MS`, `postgresqlLimits.ts` | `statement_timeout` on the server. |
| ClickHouse | Query timeout | 1 to 600 s | `CH_QUERY_TIMEOUT_MS`, `clickhouseLimits.ts` | `max_execution_time` on the server. The client gives up 2 s later. |
| SQLite | Query timeout | 1 to 600 s | `SQLITE_QUERY_TIMEOUT_MS`, `sqliteLimits.ts` | The app ends the host process. It is also the `busy_timeout`. |
| Redis | Command time limit | 1 to 600 s | `RD_QUERY_TIMEOUT_MS`, `redisLimits.ts` | The client. A read of the key browser gets 15 s at most. |

The four `…Limits.ts` files are in the engine's folder under `src/shared/providers/`.

## The log row

- The coordinator holds the log owner as `deps.operationLogs`: the `begin`, `finish` and `phase`
  of `OperationLogsService`. See [operation-logs](operation-logs.md).
- `beginLog` runs at registration. The executor's `logStart(input)` gives the provider, the
  origin, the target, the native request and a SQL write's command tag. The coordinator adds the
  operation ID, the parent operation ID of a `job` owner and the connection ID.
- The identity is `query` `execute`, from `mcp`, `editor` or `background`. A `mutation-receipt`
  run is `mutation` `apply` from the `grid`. A tree action's `input.activity` gives its
  `administration` category, its action and the `sidebar` source.
- A rename's `activity.renamedTo` goes to the row at `finish`, only when the run succeeded.
- `activity: 'none'` gives no row, as for an import's batch, whose import holds the one row.
- `ephemeral: true` keeps no outcome and frees the identity when the run settles. Thousands of
  import batches then fill no registry, and the batch's receipt answers a repeat.
- `publishRun` gives `logFinish(input, outcome, { durationMs, superseded })` to the owner's
  `finish`, one compare-and-set. `durationMs` comes from `performance.now()`. The deadline keeps wall time.
- A superseded run settles `cancelled`, or `unknown` when it had sent a write, and its row keeps
  `reason: 'superseded'`.
- At start, the sweep ends a row a stopped app left running (`endInterruptedLogs`). A write's
  receipt answers first. A row with no receipt and `writeSent`, which a MongoDB run sets, ends
  `unknown`. Any other row ends `interrupted`.
- A log write that fails does not fail the run. A failed `begin` gives no row and no
  `operationLogId`. A failed `finish` ends the row with the plain state, so it does not stay
  `running`.
- `RunPhases` writes the `queued`, `cancelling` and `committing` steps one time, before the row
  ends. A run that does not wait, stop or commit writes no step. A write whose outcome is
  `unknown` keeps its `committing` step open.

## The MongoDB executor

- `createProviderRuntime` builds it with `createMongoQueryExecutor` and the runtime's pool. The
  warm connect of `tab.activate` takes the same pool through `TabsDeps.connectionPool`.
- `refuse` runs the source-text scan (`checkWriteProtection`). The driver guard in the kernel is
  the boundary under it and refuses a write that the text did not spell.
- `onCollectionsWritten` runs when the run ends, also for a run that threw after a write. The
  runtime marks the stored schema as changed.
- `mongoRunInput(run)` builds the coordinator input on the server. The result cap is the caller's,
  else the connection's `resultCap`, else `DEFAULT_RESULT_CAP`.
- `MongoRunPolicy` holds these separate values: `sandboxOrigin`, `logOrigin` and
  `bypassWriteProtection`. `sandboxOrigin` is `user`, `mcp` or `autoRun`, and `logOrigin` is `user`
  or `mcp`.
- An approved MCP query runs in the user sandbox, because a person answered the prompts. It is
  logged as `mcp`, because an assistant wrote it. `providerApprovals` sets the policy so.
- A user's Run of a tab that an assistant wrote has `logOrigin: 'mcp'`.
- A selection Run carries its place in `MongoRequest.selection`. The executor adds the text, and
  the result keeps `selection`, so Load more runs the same part.

## Who decides the write bypass, and the auto-run

- The server decides `bypassWriteProtection`. `tab.execute` takes no bypass flag from the renderer.
- `confirmedWrite: { digest }` is what the confirm showed. `writeConfirmationDigest` is the
  SHA-256 of the JSON array `[1, connectionId, configRevision, database, code]`.
- The server computes the same digest from the stored tab and sets the bypass only when the two
  are equal. Code changed after the confirm then does not run under it.
- `tab.executePreview` and `tab.executeGenerated` use the same check in `confirmsWrite`
  (`src/sidecar/query/previewProcedures.ts`). They do not go through the coordinator. A generated
  write may take the window's `operationId`, so a Stop of a staged MongoDB apply names it
  (`operations.cancelTask`).
- An assistant's approved query has its own route. `approveAndExecute` sets the bypass only when
  the review carried a protection notice and the user ticked the override on the card.
- `tab.execute` refuses a tab whose review is pending with `UNDER_REVIEW_TEXT`. A Run there would
  run code that the user did not approve.
- An auto-run is `origin: 'autoRun'` from the renderer and `sandboxOrigin: 'autoRun'` on the
  server. It takes no bypass, whatever proof comes with it.
- `tab.execute` refuses an auto-run with `AUTO_RUN_SKIPPED_TEXT` when the connection's
  `autoRunOnOpen` is off. It also refuses an auto-run of a selection.
- An auto-run protects each target, whatever the connection's setting. The sandbox withdraws the
  network globals with `AUTO_RUN_NETWORK_DENIED_MESSAGE`.
- When the text scan or the driver guard refuses a write, the run ends in the auto-run stopped
  state: `QueryResult.autoRunStopped` is true and the error is `AUTO_RUN_STOPPED_TEXT`. A run that
  reached for the network ends the same way, with the network text.
- This holds also when the query code caught the refusal, because the guard's `onRefuse` sets
  `observations.refusedWrite`. See [write-protection](write-protection.md).

## Request kinds, mutation receipts and scripts

- An executor may name its `requestKind`. The coordinator keys it by the provider and the kind. A
  second executor for one key throws.
- `row-changes` is a grid apply, and `table-import-batch` is an import's batch. PostgreSQL,
  ClickHouse and SQLite each have both. Each engine's runtime registers its own, through
  `registerEngines`.
- Their runs have `publication: 'mutation-receipt'`. Such a run holds its tab as a write does, but
  takes no newest-run ownership and no executing mark.
- A mutation-receipt run does not write the tab's result and does not show a refusal on the tab.
  It is refused while a run of the tab is in flight.
- A SQL script is the executor of `script`. Its run holds its tab and publishes the summary. Each
  statement runs as a run of its own with `owner: job` and no tab. See
  [postgresql-scripts](postgresql-scripts.md).

## What runs outside the coordinator

- The aggregation preview, the Explain and the generated writes run in `PreviewFeatures`
  (`src/sidecar/providers/mongodb/script/previewFeature.ts`). It calls the kernel on the runtime's pool and borrows the
  signal of its outer operation.
- The export stream runs in `StreamFeature` (`src/sidecar/providers/mongodb/script/streamFeature.ts`). It does not use
  the kernel. It runs the code in a script worker of its own (`runScript`) and reads the returned
  cursor in the sidecar, on the same pool.

## How to change the common things

- **Add a provider's executor.** Implement `QueryExecutor` from `queryRunTypes.ts`. Give it
  `tabResults`, `refusalResult` and `failedResult` when its result type is its own.
  Register it in `providerRuntime.ts`, and add its digest to `requestDigest.ts`.
- **Add a request kind.** Give the executor a `requestKind` and register it. Use
  `publication: 'mutation-receipt'` for a run that must not write the tab's result.
- **Add a stop reason.** Add it to `StopReason` in `operationsModel.ts`. Map it in
  `cancelReasonOf` in `queryRunCoordinator.ts`.
- **Prove a supersede.** Add a case to `src/sidecar/providers/run/__tests__/tabRunSupersede.unit.test.ts`, which runs
  two runs of one tab.
- **Add a state or a move.** Change `RUN_TRANSITIONS`, then the table test in
  `src/sidecar/providers/run/__tests__/runLifecycle.unit.test.ts` names every legal move.
- **Prove an interaction.** Stop, ownership and publication meet in
  `src/sidecar/providers/run/__tests__/queryRunCrossCases.unit.test.ts`.
- **Add a SQL engine.** Add it to `ENGINES` in `src/sidecar/providers/__tests__/sqlExecutorContract.unit.test.ts`.

## Where the Redis console shares this, and where it stops

- The Redis console's Run (`redisTabsRun.ts`) runs through the same coordinator, so its tab
  ownership, supersede, stop, publication and log row are this page's.
- Its own parts stay its own: the statement picked from the console's text, the write review and
  its single-use token, and the `RedisRunAnswer` with the statement's offsets.

## Related

- [query-run-coordinator-operations](query-run-coordinator-operations.md): IDs and results
- [providers](providers.md): the runtime that builds the coordinator
- [query](query.md): the query routes and the preview features
- [postgresql-runs](postgresql-runs.md): the PostgreSQL executor and its route
- [postgresql-writes](postgresql-writes.md): writes, receipts and `recorded`
- [clickhouse-edits](clickhouse-edits.md): ClickHouse's executors
- [redis](redis.md): the Redis console's executor
- [query-execution](../flows/query-execution.md): the path from Run to result
- [MongoKernel](../entities/MongoKernel.md): what runs the code
