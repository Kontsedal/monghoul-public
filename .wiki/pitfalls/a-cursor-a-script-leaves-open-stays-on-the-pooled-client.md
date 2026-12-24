---
title: A cursor a script leaves open stays on the pooled client
type: pitfall
covers:
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxy.ts @2410bf474fb9
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyCursor.ts @7971e7445ef2
  - src/sidecar/providers/mongodb/script/mongoKernel.ts @f704f67ea9cd
  - src/sidecar/providers/mongodb/script/streamFeature.ts @9c7aa4b5c022
edges:
  - {type: uses, target: ../modules/query.md}
  - {type: related, target: ../modules/query-run-coordinator.md}
  - {type: tested-by, target: ../../tests/integration/query/kernelCursors.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/query/scriptWorkerLifetime.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# A cursor a script leaves open stays on the pooled client

The user's MongoDB scripts run on pooled driver clients. A driver cursor registers itself on its
client, and the pool keeps the client for the life of the app. A script can open a cursor, read one
document, and return something else. The cursor then stays open. Its first batch stays in memory on
the client and on the server. So closing only the cursor that the script returns is not enough. Read this page before you change
the db proxy or give a script a new way to open a cursor.

## The rule

The db proxy records every cursor and change stream the code opens:

- the `find` and `aggregate` cursors and their clones (`wrapCursor` calls `onOpened`);
- the cursor or change stream that another method returns, such as `listCollections`,
  `listIndexes`, `watch` or `runCursorCommand`, and its clones (`guardedResult`). It is also
  sealed (`sealHandle`), because its `parent` or `db` field holds the raw driver handle.

`createDbProxy` returns `closeOpened`. It closes all of them and skips one the driver reports
`closed` or `killed`. A close that fails is ignored.

- `runMongoKernel` calls it in its `finally`, after the answer is read.
- `StreamFeature` calls it when the export stream closes.

A stopped cursor is the trap. Each cursor takes the run's signal, and on an abort the driver
closes the cursor itself and sends `killCursors` without awaiting it. That cursor is `killed`,
but it is not `closed` while documents are left in its batch. A second `close` ends the cursor's
session before the `killCursors` goes out, and the driver drops the command without a word. The
server then keeps the cursor until its idle timeout, 10 minutes by default. Driver 7.10.1 does
this. `tests/integration/query/scriptWorkerLifetime.integration.test.ts` finds the cursor with
`$currentOp` and `idleCursors`.

## What to do

A new way for a script to get a cursor must pass through the proxy and reach `guardedResult` or
`onOpened`. A cursor the proxy does not record leaks. `tests/integration/query/kernelCursors.integration.test.ts`
covers a partly read `find` and aggregation cursor, a failed run, `listIndexes` and the export stream.
Do not close a cursor the signal already ended: check `killed` first.
