---
title: Query domain (src/sidecar/query/)
type: module
covers:
  - src/sidecar/query/
  - src/sidecar/providers/mongodb/script/mongoKernel.ts @f704f67ea9cd
  - src/sidecar/providers/mongodb/script/mongoQueryExecutor.ts @082bb2309f84
  - src/sidecar/providers/mongodb/script/worker/compileUserCode.ts @0253d094baa3
  - src/sidecar/providers/mongodb/script/sandbox.ts @516c2afdd338
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxy.ts @2410bf474fb9
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyCollection.ts @ff99dc42d285
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyAdmin.ts @1bc11df584e6
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyShell.ts @ee8863ffbce1
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyNotes.ts @b25a996ca096
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyCursor.ts @7971e7445ef2
  - src/sidecar/providers/mongodb/script/dbProxy/sourceDocuments.ts @98f51a66e0be
  - src/sidecar/providers/mongodb/script/dbProxy/writeGuard.ts @e5c3ea716986
  - src/sidecar/providers/mongodb/script/previewFeature.ts @275e56ba5172
  - src/sidecar/providers/mongodb/script/streamFeature.ts @9c7aa4b5c022
  - src/sidecar/query/previewProcedures.ts @b26d5dec1ddf
  - src/sidecar/providers/mongodb/script/sandboxGlobals.ts @1790b0cdc6b2
  - src/sidecar/providers/mongodb/script/bsonNumerics.ts @f836206dbf91
  - src/sidecar/providers/mongodb/script/explainStats.ts @eec3924ed99b
  - src/sidecar/query/mongodbTabs.ts @0a839453a49c
edges:
  - {type: uses, target: connections.md}
  - {type: uses, target: write-protection.md}
  - {type: uses, target: workspace.md}
  - {type: uses, target: api-composition.md}
  - {type: uses, target: ../entities/MongoKernel.md}
  - {type: related, target: query-run-coordinator.md}
  - {type: related, target: ../flows/query-execution.md}
  - {type: related, target: ../pitfalls/user-code-wrapping.md}
  - {type: related, target: ../pitfalls/explain-shape-realities.md}
  - {type: related, target: ../pitfalls/connection-pool-two-signal-tiers.md}
last_verified: 2026-12-22
confidence: high
---
# Query domain (`src/sidecar/query/`)

This page covers the server's part of a query tab: the `tab` router, and the script runtime that
runs the user's JavaScript against MongoDB. The router is in `src/sidecar/query/`, beside the tab
routes of the other engines. The runtime is in `src/sidecar/providers/mongodb/script/`. Read this
page before you change what a script can call, how much of a cursor is read, or how a write is
refused.

The trap: every path that runs user code goes through `compileUserCode.ts` and `dbProxy`. A new path
that skips them loses the write guard, the result caps and the close of the cursors.

## The execution stack

`mongodbTabs.ts` and `previewProcedures.ts` are in `query/`. Each other file below is in
`providers/mongodb/script/` or in its `worker/` and `dbProxy/` folders. The code runs in a worker
thread ([script-worker](script-worker.md)).

```
mongodbTabs.ts               router: tab.execute, with mongodbTabsOpen and mongodbTabsView
  └─ providers/run/queryRunCoordinator.ts   the owner of a run's lifecycle
       └─ mongoQueryExecutor.ts         the MongoDB executor: text scan, pool, log row, telemetry
            └─ mongoKernel.ts           runMongoKernel: the native half of a run
                 ├─ worker/scriptHost   runScript: the script's worker thread
                 │    ├─ compileUserCode    wrap the user's source into an async IIFE
                 │    └─ sandboxGlobals     the globals of the worker's vm context
                 ├─ sandbox             the result caps, cursor reads and log capture
                 ├─ dbProxy             the `db` object the user actually touches
                 │    ├─ dbProxyCollection, dbProxyAdmin, dbProxyShell   the guarded doors of `db`
                 │    ├─ dbProxyCalls   issueCall: every driver call, with the signal, held
                 │    ├─ dbProxyCursor  the cursor wrapper (caps, observations, reshape hooks)
                 │    ├─ cursorLimits   which cursors carry the script's own limit
                 │    ├─ sourceDocuments  reads the proxy report: are the rows stored documents
                 │    └─ writeGuard     the enforcement boundary for write protection
streamFeature.ts             StreamFeature: the export stream of a query, on the runtime's pool
  └─ worker/scriptHost, dbProxy (bypassLimits): the same parts, without the kernel
previewProcedures.ts         tab.executePreview and tab.executeGenerated, merged into tab.*
  └─ previewFeature.ts       PreviewFeatures: the preview, Explain and generated writes
       └─ mongoKernel.ts     the same kernel, on the runtime's pool
```

**A tab is an output of a run, not an input to one.** A run has an optional `tabId` and answers its
own `result`. A run with no `tabId` persists nothing and hands the payload back. The payload is
built once in both cases, so an MCP query with no tab and a tab give the same caps, `hasMore`,
`explainStats` and captured logs. The call is `QueryRunCoordinator.run`, and the MCP caller is
`mcp/tools/query/mongoQueryExecute.ts` ([modules/mcp](mcp.md) says when it runs with no tab). The
coordinator, the executor and the kernel are in
[modules/query-run-coordinator](query-run-coordinator.md).

**The preview, the Explain and the generated writes are features.** `tab.executePreview` and
`tab.executeGenerated` come from `createPreviewProcedures` (`previewProcedures.ts`). Each route
resolves its feature (`mongodb.preview` or `mongodb.generated`) and runs inside `runOuterOperation`
with the kind, the title, the revision and the tab. `PreviewFeatures` (`previewFeature.ts`) borrows
that operation's signal and runs the code through `runMongoKernel` on the runtime's connection pool,
with `explainVerbosity` and `capUserLimited`. A failed or stopped run throws `AdhocRunFailed`, which
carries the answer, so the outer operation settles the row and the route still answers inline. No
feature builds its own sandbox or registers its own operation.

**The export stream is a feature.** `StreamFeature.open` (`streamFeature.ts`) runs the tab's code
for the "export all matching" scope on the runtime's pool, under the borrowed signal, with
`bypassLimits`, and settles the operations the code leaves pending. It answers a handle with the
documents, the collection name and an idempotent `close`. The route `export.exportQuery`
(`dataTransfer/export/exports.ts`) refuses a tab whose query waits for the user's review, runs one
`runOuterOperation`, and closes the handle in a registered cleanup. The operation log has a row for
done, failed and cancelled. See [modules/providers](providers.md) and
[modules/dataTransfer](dataTransfer.md).

**A write confirm is a digest, not a flag.** The routes take `confirmedWrite: { digest }`. The server
computes `writeConfirmationDigest` (`@shared/writeConfirmation`) from the connection, its
configuration revision, the database and the code, and bypasses write protection only when the
digests match. A confirm authorizes the exact code it showed. See
[modules/write-protection](write-protection.md).

**A generated write logs one row through the outer operation's `activity`.** The row is a `mutation`
`apply` from the `grid`, with origin `user` and the generated code. A write whose outcome is not
known logs `unknown`. A write also marks its collections stale through `catalog.collectionWritten`,
as a query does. A preview or Explain logs a row only when its code names a write.

**`compileUserCode.ts` is the definition of "a query" in this app.** Every execution path goes
through it: `tab.execute`, the aggregation-builder preview, app-generated writes and the streaming
export. So all of them agree on what user code is and how its last expression becomes the result.
[pitfalls/user-code-wrapping](../pitfalls/user-code-wrapping.md) covers what that wrapping does to a
`return`, a trailing semicolon, and a top-level `await`.

**A run closes every cursor its code opened.** `createDbProxy` records each cursor and change stream the code opens. Those are the `find` and `aggregate` cursors and their clones (`wrapCursor` gets `onOpened`). They are also the cursor or change stream another method returns, such as `listCollections`, `listIndexes`, `watch` or `runCursorCommand`. It returns `closeOpened`, which closes all of them and skips one the driver reports `closed`. A close that fails is ignored. `runMongoKernel` calls it in its `finally`, after the answer is read, and `StreamFeature` calls it when the export stream closes. See [pitfalls/a-cursor-a-script-leaves-open](../pitfalls/a-cursor-a-script-leaves-open-stays-on-the-pooled-client.md).

**`sandbox.ts` owns the caps.** `DEFAULT_RESULT_CAP` is 1000 documents read from a cursor. The
preview of an aggregation stage has its own, lower one. A cap is not a page size: the cursor stops
there. A cursor that carries the script's own limit is read to its end, but only to
`USER_LIMITED_RESULT_BUDGET` (100,000 documents, `cursorLimits.ts`).

**`writeGuard.ts` is an enforcement boundary, not a check.** It sits at the driver proxy. So a
destructive method reaches it however the user calls it: `db.collection('x').drop()`,
`db.dropDatabase()`, a method held in a variable, or a helper the user wrote. A regex over the
source text cannot do that, so the renderer's regex
([modules/write-protection](write-protection.md)) is a preview and not the enforcement.
`setProfilingLevel` is a guarded `Db` method too.

**Cancellation is an injected `AbortController`.**
[entities/MongoKernel](../entities/MongoKernel.md) has the table of error categories.
[pitfalls/connection-pool-two-signal-tiers](../pitfalls/connection-pool-two-signal-tiers.md)
explains why an abort at the pool and an abort at the request are different.

## `sandboxGlobals.ts`: the globals of a script

MongoDB shell-compatible constructors that work with **and without** `new`
(`ObjectId`, `ISODate`, `NumberLong`, `NumberInt`, `NumberDecimal`, `BinData`, `UUID`,
`Timestamp`, `MinKey`, `MaxKey`, `DBRef`), the `id()` shorthand, `tojson()` and `sleep()`. So do the bundled libraries (`faker`, `luxon`, `dayjs`, `_`, `_fp`, `z`,
`BSON`, `toEJSON`). `print()` and `printjson()` come from `createLogCapture`
(`script/sandbox.ts`), which writes to the run's log buffer and never to the sidecar's stdout.

**The Monaco type declarations in the renderer mirror this runtime shape by hand.** A global with no
declaration there works but shows as an error in the editor.

## `bsonNumerics.ts`: one path writes numbers

One place turns typed text into a BSON number. With two, `42` could be an `int` from one path and a
`double` from another. `documentCodegen` emits calls to the shell constructors, which route here.

## `explainStats.ts`

It reads the main execution numbers out of an explain result, in the `find` and the `aggregate`
shape.

The explain document has several shapes. See
[pitfalls/explain-shape-realities](../pitfalls/explain-shape-realities.md).

## The `tab` router

`createTabsRouter` (`mongodbTabs.ts`) has the procedures for tab CRUD, execution, results, chart
configuration, closed-tab restore and search. The tab records are in the workspace domain
([modules/workspace](workspace.md)). `tabRowDecoder.ts` turns a stored row back into one.

## Related

- [flows/query-execution](../flows/query-execution.md) — the whole path, end to end.
- [entities/MongoKernel](../entities/MongoKernel.md).
- [modules/write-protection](write-protection.md) — the shared predicate and the two places it runs.
- [modules/workspace](workspace.md) — where a tab is stored.
