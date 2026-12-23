---
title: Query execution
type: flow
covers:
  - src/sidecar/providers/run/queryRunCoordinator.ts @2a0f7f04a0de
  - src/sidecar/providers/run/runLifecycle.ts @5a8a63bfc663
  - src/sidecar/providers/run/runPublisher.ts @76ddadbc2bb0
  - src/sidecar/providers/mongodb/script/mongoQueryExecutor.ts @082bb2309f84
  - src/sidecar/platform/exactTypes.ts @e5e07d67e27b
  - src/sidecar/providers/mongodb/script/mongoKernel.ts @f704f67ea9cd
  - src/sidecar/providers/mongodb/script/worker/compileUserCode.ts @0253d094baa3
  - src/sidecar/providers/assistant/providerApprovals.ts @50231faf3f2f
  - src/sidecar/query/mongodbTabs.ts @0a839453a49c
  - src/sidecar/providers/mongodb/script/previewFeature.ts @275e56ba5172
  - src/shared/writeConfirmation.ts @687dfeb0fe2f
  - src/sidecar/providers/mongodb/script/sandboxGlobals.ts @1790b0cdc6b2
  - src/sidecar/providers/mongodb/script/streamFeature.ts @9c7aa4b5c022
  - src/sidecar/query/previewProcedures.ts @b26d5dec1ddf
  - src/sidecar/providers/mongodb/script/worker/scriptHost.ts @7808729c04b4
  - src/sidecar/providers/mongodb/script/worker/scriptWorkerMain.ts @890ce4668040
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxy.ts @2410bf474fb9
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyCalls.ts @30c8eee5f200
  - src/sidecar/providers/mongodb/script/dbProxy/cursorLimits.ts @90a495ef8dfe
  - src/sidecar/operations/operations.ts @7894df818a95
  - src/renderer/features/mongodbQuery/
edges:
  - {type: uses, target: ../modules/services.md}
  - {type: uses, target: ../entities/MongoKernel.md}
  - {type: uses, target: ../modules/query-run-coordinator.md}
  - {type: related, target: run-action.md}
  - {type: documented-in, target: ../guides/telemetry-tracking.md}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/tabRunSupersede.unit.test.ts}
last_verified: 2026-12-23
confidence: high
---

# Query execution

This page follows the code of a MongoDB query tab from the Run button to the stored result. Read it
when a run gives the wrong result, does not stop, or before you change any step of a run.

A MongoDB query is JavaScript that the user wrote. The sidecar, the Bun process behind the window, runs
it in a worker thread of its own, inside a `node:vm` context. The code holds no real connection: each
database call goes as a message to the sidecar, which sends it through a pooled client with an abort
signal. See [modules/script-worker](../modules/script-worker.md).

The run coordinator owns the life of every run, for `tab.execute` and for the MCP `query_execute`
tool alike. The MongoDB executor does the provider work, and the MongoDB kernel runs the code. See
[modules/query-run-coordinator](../modules/query-run-coordinator.md). A PostgreSQL draft runs
through `providerTabs.execute` and the PostgreSQL executor on the same coordinator. See
[modules/postgresql-runs](../modules/postgresql-runs.md).

The trap: the worker keeps the sidecar's objects out of a script's reach, and the sidecar can always
stop it, but it is not a security sandbox.

## The path

1. **Renderer.** The user starts a Run from the toolbar, the keyboard, the tab strip, Load more or
   the Run button of a stopped auto-run. Each one calls `execute` of the Run action in
   `src/renderer/workspace/providers/runSubmissions.ts`. The action sends `tab.execute` with
   `{ id, operationId }`. It adds `confirmedWrite: { digest }` when the user confirmed a protected
   write. It adds `selection: { startUtf16, endUtf16, text }` for a Run of a selection. The router
   reads the code off the stored tab, so the action first waits for the tab's code lane to save the
   editor's text. When the save fails or meets a conflict, the Run stops with the toast "The query
   was not run". See [flows/run-action](run-action.md) and [flows/tab-save-lanes](tab-save-lanes.md).
2. **Router to `QueryRunCoordinator.run`** (`tab.execute` in `src/sidecar/query/mongodbTabs.ts`). The router
   builds the input with `mongoRunInput` and passes the policy: the sandbox origin, the log origin
   and the write-protection bypass. The router decides the bypass from the `confirmedWrite` digest.
   - With a `selection`, the router runs its `text` only when the stored code holds that text at
     that place. Otherwise it answers `CONFLICT` with "The query changed; run it again". The
     digest is of that text. An auto-run with a selection is a `BAD_REQUEST`.
   - The request carries the place (`MongoRequest.selection`). The executor writes it into the
     result as `QueryResult.selection`, so Load more runs the same part.
   - A tab whose query waits for an assistant's review cannot run here. The router fails with
     `FORBIDDEN` and `UNDER_REVIEW_TEXT`. That query runs only through
     `providerApprovals.approveAndExecute`, which uses the review's own operation ID. See
     [flows/mcp-approval](mcp-approval.md).
   - Before anything registers, the MongoDB executor scans the source text
     (`checkWriteProtection`). A refusal registers no operation and stops no older run. When the tab
     does not show the refusal because a run of the tab is in flight, the router answers
     `FORBIDDEN` with the denial.
3. **Mark executing.** The coordinator calls `workspaceModel.setTabExecuting`, which flips the
   tab's result to `{ executing: true, startedAt }`. It calls `operationsModel.register(operationId,
   ...)` to wire the operation ID to an abort callback.
4. **Pooled connection.** The executor calls `connectionPool.getOrCreate(profile, signal)` on the
   pool of the provider runtime. The pool returns a long-lived Mongo client for each connection.
   The connect is cancellable, so a Stop works during the connect phase. The warm connect of
   `tab.activate` uses the same pool, which `TabsDeps.connectionPool` injects.
5. **Sandbox.** `runMongoKernel` makes the guarded `createDbProxy` wrapper and hands the code to
   `runScript` (`scriptHost.ts`), which takes a warm worker. In the worker, `vm.createContext` runs
   over a sandbox from `buildQuerySandbox`. Its `db` is a stand-in that sends each call to the
   proxy in the sidecar. The sandbox also holds `abortSignal` and the shell globals
   `ObjectId`, `faker`, `dayjs`, `_`, `_fp`, `luxon`, `z`, `BSON` and `getShellGlobals()`. The full
   inventory is in [entities/MongoKernel](../entities/MongoKernel.md). The proxy issues
   every driver call through `issueCall` (`dbProxyCalls.ts`). It puts `{ signal }` into the
   method's options (`COLLECTION_OPTIONS_INDEX`, `DB_OPTIONS_INDEX`), so an abort ends the call on
   the client and on the server. It also holds a returned promise for `settlePending()`. A method with no options argument takes no signal, so a Stop only ends the wait for it (`untilAborted`). An admin
   command runs on the admin database, because `Admin.command` takes no signal in driver 7.9. The `admin()` helpers that are one command each, such as `ping` and `serverStatus`, run that
   way too (`ADMIN_COMMAND_HELPERS`).
6. **Execute.** In the worker, `compileUserCode` wraps the code as a single expression when it is
   one and as a statement body otherwise. `runInContext(context, { timeout })` runs it. The kernel's
   `settlePending()` then
   waits for the driver calls that the code started and never awaited. The log capture in
   `src/sidecar/providers/mongodb/script/sandbox.ts` records `console.log`, `print` and `printjson`, capped at
   `MAX_LOGS_PER_EXECUTION` (500). It never writes to the sidecar's stdout, which the shell reads. See [pitfalls/user-code-wrapping](../pitfalls/user-code-wrapping.md).
7. **Materialize.** `materializeCursor` reads cursor results up to the result cap and sets
   `hasMore` if more remain.
   - The cap stands aside when the returned cursor carries the script's own limit. That is a `limit`
     option, a `.limit()` other than 0, a `$limit` in its outer pipeline, or a clone made after
     one (`cursorLimits.ts`). The kernel asks `isUserLimited(result)`, so a limit on another
     cursor of the script does not count. No regex over the source decides it.
   - Such a cursor is still read only to `USER_LIMITED_RESULT_BUDGET` (100,000 documents). Past
     it, the result says there is more. `.skip()` and `$skip` are not limits.
   - When the code returns a cursor, the kernel collects an `executionStats` explain from a clone
     of it. It skips the explain when `autoExplain` is off, the code already calls `.explain(`, or
     the pipeline has a write stage (`$out` or `$merge`).
   - The kernel then closes every cursor the code opened, the returned one included
     (`closeOpened`). See
     [pitfalls/a-cursor-a-script-leaves-open-stays-on-the-pooled-client](../pitfalls/a-cursor-a-script-leaves-open-stays-on-the-pooled-client.md).
8. **Write back.** The run is `ran`, then `publishing` (`runLifecycle.ts`). `publishRun`
   (`runPublisher.ts`) stores the serialized result on the tab. A failed store keeps the
   executor's verdict, and the outcome's `publication` names the step that failed. See
   [the life of a run](../modules/query-run-coordinator.md#the-life-of-a-run).
   - The kernel reads a cursor that the script returned with the driver's value promotion off
     (`readCursorRaw`). This applies only to an unread cursor with no `map` transform and every
     promotion option at its default. A script that set `useBigInt64` or `promoteLongs: false` gets
     what it asked for.
   - `serializeResultExact` (`src/sidecar/platform/exactTypes.ts`) promotes those raw documents back
     by a BSON round trip with the bson defaults, as the driver does. A result that was not read
     raw needs no such step. In both cases `value` is relaxed EJSON.
   - `exactTypes` lists by path what that text loses. It loses a whole-number Double, -0, a Long shown as a
     number, a field that is undefined, and a one-key `$` object that reads as a wrapper. A Long
     keeps its exact digits, also inside an object the script built. The list holds at most
     `MAX_EXACT_TYPES` (10,000) entries. Past that the result sets `exactTypesTruncated`.
   - The module knows a BSON value by the bson version symbol of its class (`isBsonValue` in
     `providers/mongodb/client/bsonTagKey.ts`). An `instanceof` fails, because the driver and this
     module hold two copies of bson. A user's document may have a field named `_bsontype`. The storage-off strip drops the marks. The session overlay keeps
     them. Edit and copy read them.
   - `workspaceModel.setTabResult` stores the result, and only for the newest run of the tab. The
     write goes through `WorkspaceRepository.updateTabResult` in the tab's update chain, stores the
     build's payload version and refuses a closed tab. The renderer observes the result through the
     tab's workspace state. An error sets `{ error }` instead.
   - A successful MongoDB run also carries `source`. It holds the profile, the database of the one
     collection the run read, the operation ID and the configuration revision. It also says whether
     the rows are stored documents. The kernel reports the database. The proxy reports what the run did
     (`reshaped`, `operations`), and `sourceDocuments.ts` reads the report. The rows are stored
     documents only when the script returned what the proxy answered. The result menus use the
     stamp. See [result-menus-binding](result-menus-binding.md).
9. **Log row and telemetry.** The coordinator began the log row when the run registered, from the
   executor's `logStart`. It ends the row once, from the executor's `logFinish`. A log write that
   fails does not fail the run. See [modules/operation-logs](../modules/operation-logs.md). The
   executor then tracks `query:executed`, `query:failed` or `query:cancelled` (a stopped run) with
   the `origin`, the duration and the document count buckets. After the run, the executor reports
   the collections the run wrote, even when the code threw after a write.
10. **Settle.** The publisher completes, fails or marks `unknown` the operation once. The
    coordinator returns the run's own result to its caller, with its `verdict` and `publication`.

## Preview, Explain and generated writes

These three do not go through the coordinator and store nothing on a tab. `tab.executePreview`
serves the aggregation builder's stage preview and the toolbar's Explain. `tab.executeGenerated`
serves the document actions and the inline edit. Both routes come from `createPreviewProcedures`
(`src/sidecar/query/previewProcedures.ts`), which `mongodbTabs.ts` merges into `tab.*`.

1. `tab.executePreview` first refuses a tab whose assistant query waits for review, with
   `FORBIDDEN` and `UNDER_REVIEW_TEXT`. The kernel evaluates the code before it explains the
   cursor, so an insert in an Explain would run before the approval. Every renderer caller sends
   its tab ID: the toolbar's Explain, the builder's stage preview and Profile candidates. A caller
   outside a tab sends none and is not checked.
2. The route resolves its feature (`mongodb.preview` or `mongodb.generated`) and checks the
   renderer's `confirmedWrite` digest against the code. There is no `bypassWriteProtection` input.
   `tab.executeGenerated` also takes the `configRevision` that the grid read, and refuses an older one
   with `STALE_REVISION`.
3. `runOuterOperation` registers the operation, with kind `preview`, `explain` or `generatedWrite`,
   the connection revision and the tab. Closing the tab stops it.
4. `PreviewFeatures` (`previewFeature.ts`) gets the client from the runtime's pool and calls
   `runMongoKernel` with the preview cap (the standard cap for `noLimit`), `capUserLimited` and,
   for Explain, `explainVerbosity`. A failed or stopped run throws `AdhocRunFailed`, and the route
   answers the failure inline.
5. A generated write logs one row through the outer operation's `activity` option, with origin
   `user`, category `mutation`, action `apply` and source `grid`. A preview gets a row only when its
   code names a write. The feature marks the written
   collections stale. A write that finished before a late stop keeps its success answer, and the
   renderer does not roll it back.

## Auto-run on open

A tab with the auto-run on open setting runs its query when it opens, with no click. The setting is
on by default. Only an explicit off is stored (`auto_run_on_open = 0`, as `autoExplain`), and no
value is on. The renderer calls the Run action with `origin: 'autoRun'`, which sends no write
confirmation. The controller (`queryTab.controller.ts`) reads the setting as off until the profile
list is loaded. `tab.execute` refuses an auto-run of a connection with the setting off
(`PRECONDITION_FAILED`, `AUTO_RUN_SKIPPED_TEXT`). The window shows nothing for that refusal. Such a
run has limits that a Run does not have.

- Every target is protected, whatever the connection setting says. No bypass applies.
- The sandbox withdraws the network globals. Their error is `AUTO_RUN_NETWORK_DENIED_MESSAGE`,
  which tells the user to press Run. When the query does not catch it, the result is
  `autoRunStopped` with that text, so the tab shows the same Run button.
- The run stops at the first refused write. The text scan can refuse before the run starts, and
  the driver guard can refuse a call during the run. The result is `autoRunStopped` with the text
  `AUTO_RUN_STOPPED_TEXT`. A query that caught the refusal and went on still ends this way.

The stored result keeps `autoRunStopped` when documents are stripped. The result view then shows
`AutoRunStoppedPrompt`: the stopped text and a "Run" button, which is an ordinary Run. See
[modules/write-protection](../modules/write-protection.md) and
[modules/query-run-coordinator](../modules/query-run-coordinator.md).

## The proxy is the only route to the driver

`db.client` and `db.s` both throw, for every query and not only a protected one. The driver's `Db`
carries a public `client` property. If the proxy forwarded it, `db.client.db(n).collection(n).deleteMany({})`
would reach the driver with no write guard, no abort signal, no scope check and no observation.
A boundary that exists under one setting is the wrong boundary, because write protection would
promise something that a different spelling walks around. `getSiblingDB` is the supported route to
another database and returns a wrapped handle.

`Collection.db` is the same hole, because the driver's `Collection` carries a raw `Db`. The proxy
answers it with the query's own wrapped `Db`. `setProfilingLevel` is a guarded `Db` method. Only
`dropCollection`, `createCollection`, `renameCollection` and `createIndex` pass their first
argument to the guard as a collection name (`COLLECTION_NAMING_DB_METHODS`).

## A permitted write is still cancellable

A destructive method that the write guard permits takes the same abort signal and the same
settlement tracking as every other call. Without this, Stop cannot cancel the write and the query
reports finished while the write is in flight. Protection on one database must not remove these
from the other databases of the connection.

## Cancellation

- User Stop goes `stop(tabId)` of the Run action, then `tab.stopOperation`, then
  `queryRunCoordinator.stop`, then `operationsModel.stop(operationId)`, which fires the registered
  abort callback. `trpc.operations.cancelTask` (`src/sidecar/operations/operations.ts`) is an
  equivalent entry that calls `operationsModel.requestCancel`.
- A timeout (`connection.timeout ?? DEFAULT_TIMEOUT_MS`, 30 seconds) aborts the same controller. See
  [the limits of each engine](../modules/query-run-coordinator.md#the-default-time-limits). The
  coordinator owns the timer. The connect does not wait on that controller: it waits on
  `ctx.stopSignal`, which the deadline does not abort, and ends on the driver's server selection
  timeout, the same number. So a refused connection reads as refused, not as a query timeout. The
  preview (`previewFeature.ts`) connects on its caller's signal for the same reason.
- On abort, `materializeCursor` stops between iterations and the injected signal makes the driver
  close the connection of the running command. No `killOp` is sent. The kernel ends the script's worker with `terminate()`,
  so a loop that never yields stops too. It reports a stopped run as `cancelled`, also when the
  code touched no driver call. The log row status is `cancelled`.
- A stop counts only when it cut the run. The kernel throws on a stop that came before the
  script ended and its calls settled. A stop after that point cuts at most the reading of the
  result. A run that wrote then keeps its success, with what was read and `hasMore`. A read-only run
  is `cancelled`. A stop that lands once the result is read changes nothing
  (`src/sidecar/providers/mongodb/script/worker/__tests__/kernelStopVerdict.unit.test.ts`).
- A run that sent a call that may write before the stop is `unknown`, not `cancelled`: its text
  adds "It sent a write first, so some changes may be saved. Check the database before you run it
  again." A cancel would invite a retry that writes twice. The tab result carries
  `outcome: 'unknown'`, and its panel shows Unknown outcome in the warning tone. The log row ends
  `unknown`, and the operation row says Unknown.
- A preview or a generated write answers its run's own verdict over the stop's
  (`previewProcedures.ts`). A write the server finished stays a success. A run cut after a
  write is unknown, with its log row.
- A run whose tab result could not be stored ends the tab's executing mark with a text. The text says
  what the run did and that its result could not be saved (`setUnsaved` in `runPublisher.ts`).
- A Stop that arrives after the executor answered stops nothing (`setSettling`). The run ends as
  its verdict says, also while its result is being stored.
- Cancelled queries are excluded from the `query:failed` telemetry event.

## Two runs on one tab

Only the newest run on a tab writes the tab's result. The coordinator keeps the newest run of each
tab, by operation ID. The rule holds across transports, because an MCP run and a user's Run of the
same tab compete in the same map.

- A newer run stops the older one through `operationsModel.stop` with the reason `superseded`, and
  marks it `superseded`. Its operation row says "Replaced by a newer run".
- An older run that had not registered yet stops itself right after `register`.
- The older run settles `cancelled`. Its log row keeps the status `cancelled` and carries
  `resultMetadata.reason = 'superseded'`, so it does not read as "Cancelled by user".
- A MongoDB run that has sent a call that may write is not superseded. It called `ctx.writing()`,
  so it holds the tab as a write does, and the newer Run is refused with "A write still runs on
  this tab. Wait until it ends." The script finishes its writes, and its result reaches the tab.
- The older run writes nothing to the tab, so the sidecar broadcasts no `tab:execute-complete` for
  it. The older run still gets its own result back, and the MCP answer uses it.
- A refused run (the text scan, or a provider the build cannot run) writes its reason to the tab
  only when no run of that tab is in flight.

Runs overlap when `query.execute` (Mod+Enter) fires during a run, because the shortcut has no
guard. They also overlap when a Run follows a Load More, which is a `tab.execute` with a
`resultLimit`. The row is the only path a result has to the grid
([pitfalls/a-result-reaches-the-renderer-only-through-storage](../pitfalls/a-result-reaches-the-renderer-only-through-storage.md)),
so the sidecar decides which run wins. `src/sidecar/providers/run/__tests__/tabRunSupersede.unit.test.ts` pins it.

The `tab.execute` router does not settle an approval. An assistant's approved query is settled by
its own run, in `providerApprovals.approveAndExecute`. That function reads the run's own `result`
and not the tab, because a later run of the tab must not answer for it. `tab:execute-complete`
carries the `operationId` of the run that wrote. The Run action matches it to its own submissions
by that ID, so Stop keeps the newer run's ID. A completion with no ID ends only the runs that the
window saw through events. See [flows/run-action](run-action.md).

## The export of a query's results

An export of all matching rows runs the tab's code again. It is not a coordinator run.
`export.exportQuery` (`src/sidecar/dataTransfer/export/exports.ts`) refuses
a tab whose query waits for review (`UNDER_REVIEW_TEXT`, as `tab.execute` does). It then resolves
the `stream` feature and calls `StreamFeature.open` (`src/sidecar/providers/mongodb/script/streamFeature.ts`). The
feature runs the code with `runScript` in a worker, as the kernel does, on the pool of the
provider runtime, and settles pending operations. With `bypassLimits` it drops the script's own
limits, because the user asked for all rows. It does not
use `runMongoKernel`, because it does not cap or materialize the result. It answers a handle. The
export route owns the one outer operation and closes the handle in a cleanup. See
[modules/dataTransfer](../modules/dataTransfer.md).

## Errors

`query:failed` categorizes the error message with `errorCategory()` in
`src/sidecar/telemetry/events.ts`: `permission`, `auth`, `timeout`, `network`, `syntax`,
`cancelled`, `other`. See [telemetry-tracking](../guides/telemetry-tracking.md) for the pattern
table.

## Related

- [modules/query-run-coordinator](../modules/query-run-coordinator.md), [entities/MongoKernel](../entities/MongoKernel.md), [modules/services](../modules/services.md).
- [modules/telemetry](../modules/telemetry.md) for the event surface.
