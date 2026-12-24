---
title: The script of a query export has no time limit
type: decision
covers:
  - src/sidecar/providers/mongodb/script/streamFeature.ts @9c7aa4b5c022
  - src/sidecar/providers/mongodb/script/worker/scriptWorkerMain.ts @890ce4668040
edges:
  - {type: related, target: ../modules/dataTransfer-mongodb.md}
  - {type: related, target: ../modules/script-worker.md}
  - {type: related, target: mongodb-scripts-run-in-a-worker.md}
last_verified: 2026-12-22
confidence: high
---

# The script of a query export has no time limit

The export of a query tab's results runs the tab's code again in a script worker, with the result
limits dropped, and writes every document to a file (`StreamFeature`). This page says why no time
limit ends that run. Read it before you give an export a deadline. The connection's time
limit bounds only the synchronous part of that code: `scriptWorkerMain.ts` passes it to
`runInContext` as `timeout`. Nothing bounds the part that awaits, and nothing bounds the read of
the cursor the code returns. Stop ends both, because the export's signal terminates the worker and
closes the handle.

## Why the read is unbounded

An export of a large collection reads for minutes or hours. A query run in a tab must answer
within the connection's time limit. But an export is a job the user starts and watches, with its
own progress and its own Stop. The SQL and Redis exports have a 4-hour ceiling instead
(`SQL_EXPORT_LIMIT_MS`, see [dataTransfer-sql-export](../modules/dataTransfer-sql-export.md)). A
MongoDB export has none.

## Why the script part is not bounded on its own either

It looks sound to give the code that builds the cursor the connection's time limit and leave only
the read unbounded, since `db.orders.find(...)` returns at once. It is not sound, because the
script part can be the read:

- A tab whose code ends in `.toArray()`, or awaits documents in a loop, reads every document inside
  the script. The export drops `.limit()`, `.skip()` and an outer `$limit` or `$skip`, so that read
  is the whole collection. `StreamFeature` writes the array the code returns, as it writes a
  cursor.
- The tab's own run of the same code can finish within the time limit while the export's run,
  with no limits, cannot. A bound on the export's script part would end these exports at the time
  limit, although they can finish without it.
- The `map` functions of a returned cursor run in the worker while the sidecar reads the cursor.
  So they belong to the read and cannot have a bound of their own either.

A bound on the script part would therefore turn a working export into a timeout. And it would
protect against little: a script that never ends shows a running export with no progress, and
Stop ends it.

## How to apply

- Leave the export's script without a deadline. If a ceiling is wanted, make it one for the whole
  export, as the SQL exports have, and name it in the export's progress.
- Stop must keep ending the worker and the read at any point. The test is
  `tests/integration/query/scriptWorkerLifetime.integration.test.ts` (an export whose `map` never
  returns).
