---
title: The MongoDB kernel, what compiles and runs the user's code
type: entity
covers:
  - src/sidecar/providers/mongodb/script/mongoKernel.ts @f704f67ea9cd
  - src/sidecar/providers/mongodb/script/previewFeature.ts @275e56ba5172
  - src/sidecar/providers/mongodb/script/streamFeature.ts @9c7aa4b5c022
  - src/sidecar/providers/mongodb/script/worker/compileUserCode.ts @0253d094baa3
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxy.ts @2410bf474fb9
  - src/sidecar/providers/mongodb/script/sandboxGlobals.ts @1790b0cdc6b2
edges:
  - {type: related, target: ../flows/query-execution.md}
  - {type: related, target: ../modules/query-run-coordinator.md}
  - {type: related, target: ../modules/query.md}
  - {type: documented-in, target: ../guides/telemetry-tracking.md}
  - {type: related, target: ../pitfalls/user-code-wrapping.md}
last_verified: 2026-12-22
confidence: high
---

# The MongoDB kernel

The kernel, `runMongoKernel`, runs the user's JavaScript against MongoDB. This page covers how the
code is compiled, what the db proxy observes, the sandbox, the Explain and cancellation.
[modules/query](../modules/query.md) is the page for the code around it.

The trap: a change to the compile step, the proxy or the sandbox changes every caller. The export
stream calls `createDbProxy` itself, with `bypassLimits`, and runs the code in a script worker,
which builds the same sandbox.

## How the user's code is compiled

`compileUserCode` (`providers/mongodb/script/worker/compileUserCode.ts`) is the single owner of the
wrap. The script worker (`worker/scriptWorkerMain.ts`) calls it for the kernel and the export
stream. It tries EXPRESSION mode, `(async () => { return await (\n<code>\n) })()`, and falls back to
STATEMENT mode, `(async () => {\n<code>\n})()`, where every statement runs and only an explicit
`return` produces a value. `isExpression` comes back with the script. The explain does not read it,
because the explain runs on a clone of the cursor (see below).

Do not remove a clause of that helper. The odd ones cover a trailing `;`, an unbalanced `(`, and the
fact that `new vm.Script` does not check syntax under Bun.
[pitfalls/user-code-wrapping](../pitfalls/user-code-wrapping.md) has the list.

## What the db proxy observes

The kernel calls `createDbProxy` for a tab run, a preview, an Explain and a generated write.
`StreamFeature.open` calls it for the export stream. `Collection.db` answers the query's own wrapped `Db`,
not the driver's raw `Db`, so `db.orders.db.collection('x')` takes the same guarded path as
`db.collection('x')`. Only `dropCollection`, `createCollection`, `renameCollection` and
`createIndex` pass their first argument to the guard as a collection name. The other guarded `Db`
methods are database-wide, and `setProfilingLevel` is one of them.

`createDbProxy` returns `getObservations()` alongside the proxy. It reports what the query
did rather than what its source text looks like. It says whether `.explain()` was called,
whether a pipeline carried a real `$out` / `$merge` stage, and whether the run sent a call that
is not a known read (`mayHaveWritten`). The write stage exempts a writing aggregation from the
auto-explain RE-RUN, which would otherwise write twice. Whether the result cap applies is asked
of the returned cursor (`isUserLimited`, `cursorLimits.ts`), not of the whole script.
It also reports `reshaped`: an aggregation stage that does not keep documents whole, a database-level pipeline, or a cursor `map`. It reports the database of each collection the code opened (`getCollectionSource`). `providers/mongodb/script/dbProxy/sourceDocuments.ts` reads the report, and the kernel returns `source`. The cursor wrapper is in `dbProxyCursor.ts`. The proxy also keeps its answers (`isAnswer`: a cursor it wrapped, a `toArray` array, a `findOne` document). A find projection that computes marks `reshaped`. The driver gets a copy of each pipeline, so a stage changed after the call is not run past the guard. Under a guard the copy is the sent form (`sentForm.ts`), else `copyPipeline`. See [flows/result-menus-binding](../flows/result-menus-binding.md).

Do not answer these with a regex over the user's code. A regex fails in two ways: it counts a
mention inside a comment or a string, and it misses a stage that the code builds at run time.

## Sandbox shape

The script worker builds it with `buildQuerySandbox` (`providers/mongodb/script/sandboxGlobals.ts`), for the kernel and the export stream. It holds `db` (a stand-in that sends each call to the tracked proxy in the sidecar), `abortSignal`, `faker`, `luxon`, `dayjs`, lodash (`_` and `_fp`), `z`, `BSON` and the sandbox timers. It also holds the `getShellGlobals()` set: the shell constructors and helpers, and web APIs such as `fetch`, `URL`, `TextEncoder` and `crypto`. The `console` and `print` capture comes from `createLogCapture`. It keeps at most `MAX_LOGS_PER_EXECUTION` = 500 entries (`providers/mongodb/script/sandbox.ts`) and writes nothing to the sidecar's stdout.

The `origin` argument changes the set. An MCP run and an auto-run replace `fetch` (the `NETWORK_GLOBALS` list) with a function that refuses. This raises the cost of an exfiltration step and does not close it. See the comments in `sandboxGlobals.ts`.

## Explain runs on a clone of the cursor

`runMongoKernel` keeps `result.clone()` before it materializes, and `collectExplainStats` calls
`.explain('executionStats')` on that clone. The clone carries the same filter and options and has
not been started. The stats come from the same query, and none of the user's code is evaluated
again.

The explain never re-runs the code. A re-run would run every statement before the cursor a second
time: `(await db.c.insertOne(doc), db.c.find())` would insert two documents for one execution.
`isExpression` is not part of the admission, so a statement body that returns a cursor gets stats
too. The kernel skips the explain when `observed.hasWriteStage` is set, because that flag reads
the pipeline the query built.

## Cancellation

- `operations.cancelTask({ operationId })` and `tab.stopOperation` end in `operationsModel.stop`, which runs the stop function the coordinator registered and aborts the run's `AbortController`.
- The aborted signal, injected via `createDbProxy`, makes the driver stop waiting and close the connection of the running command. No `killOp` is sent. The kernel and the export stream also end the script worker with `terminate()`, which ends the user's code.
- Timeouts abort the same controller. The coordinator owns the timer.
- A newer run on the same tab stops the older run, and only the newest run writes the tab's
  result. The coordinator owns that rule. See "Two runs on one tab" in
  [flows/query-execution](../flows/query-execution.md).
- A run that was stopped reports `cancelled`, even when its code touched no driver call. The kernel
  checks the signal after the code returns and throws the abort reason. A run that sent a write and
  was stopped before that check reports `unknown` (`endedOutcome`, `providers/run/abortReasons.ts`),
  because a `cancelled` answer would invite a retry that writes twice. A stop that cuts only the
  reading of the result leaves such a run its success.

Cancelled queries are excluded from `query:failed`.

**`vm`'s `timeout` bounds the synchronous run and nothing after the first `await`.** The script
runs in a worker of its own ([modules/script-worker](../modules/script-worker.md)), so CPU work in
a continuation holds that worker's event loop and not the sidecar's. The abort timer fires, and the
kernel ends the worker with `terminate()`.

- `runMongoKernel` compares the time against `deadlineAt` after the script resolves and throws
  `QueryTimeoutError` when it overran. It does this after `settlePending`, so a write in flight is
  awaited or cancelled first.
- `query/eventLoopStall.ts` measures a probe timer's lateness in the sidecar and logs which query
  was running.

## Error categorization

On error, the message is classified by `errorCategory()` (`src/sidecar/telemetry/events.ts`) into one of: `permission`, `auth`, `timeout`, `network`, `syntax`, `cancelled`, `other`. This category becomes the `error_category` property of `query:failed`.

## Who uses these parts

- The run coordinator's MongoDB executor calls `runMongoKernel` for the `tab.execute` route and the MCP
  `query_execute` tool.
- `PreviewFeatures` calls `runMongoKernel` for a preview, an Explain and a generated write.
- `StreamFeature` runs the export stream itself. `export.exportQuery` (`dataTransfer/export/exports.ts`)
  opens it, and `ExportService.exportQueryStream` reads its handle.

## Related

- [flows/query-execution](../flows/query-execution.md) — full execution walkthrough.
- [modules/query-run-coordinator](../modules/query-run-coordinator.md): the coordinator, the MongoDB executor and the kernel. It runs the tab run and the MCP query run.
- [telemetry-tracking](../guides/telemetry-tracking.md): the telemetry properties.
