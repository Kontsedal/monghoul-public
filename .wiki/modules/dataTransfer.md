---
title: Data transfer, the map of its pages and the rules they share
type: module
covers:
  - src/sidecar/dataTransfer/export/partFile.ts @cefe43d9d9be
  - src/sidecar/dataTransfer/
  - src/sidecar/dataTransfer/workers/
  - src/sidecar/dataTransfer/grantedPaths.ts @289f0ff4cf4c
  - src/sidecar/dataTransfer/import/progress.ts @eaab0e7f1d93
  - src/sidecar/dataTransfer/collectionFileNames.ts @9ff1f1ffcd5d
  - src/sidecar/dataTransfer/export/exports.ts @f451fbeee3eb
  - src/sidecar/dataTransfer/export/exportWriters.ts @17cb25c9fc4a
  - src/sidecar/dataTransfer/export/queryResultExportService.ts @002a0502cac0
  - src/sidecar/operations/activity/transferFacts.ts @50308bb4c7e0
edges:
  - {type: uses, target: dataTransfer-mongodb.md}
  - {type: uses, target: dataTransfer-sql-export.md}
  - {type: uses, target: dataTransfer-sql-import.md}
  - {type: uses, target: dataTransfer-sql-generate.md}
  - {type: uses, target: redis-data-transfer.md}
  - {type: uses, target: workers.md}
  - {type: uses, target: ../entities/OperationsModel.md}
  - {type: uses, target: api-composition.md}
  - {type: uses, target: operation-logs.md}
  - {type: related, target: ../flows/dialog-grant.md}
  - {type: related, target: ../flows/operation-lifecycle.md}
  - {type: related, target: ../pitfalls/dialog-paths-are-windows-paths.md}
  - {type: related, target: ../decisions/boot-critical-path.md}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/__tests__/collectionFileNames.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/export/__tests__/exportCancelCleanup.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/dataTransfer/dataTransfer.integration.test.ts}
last_verified: 2026-12-23
confidence: high
---

# Data transfer

Data transfer moves rows in and out of a database: an export to a file, an import from a file,
Generate Data and a copy. It serves MongoDB, PostgreSQL, ClickHouse and SQLite. This page is the
map of the parts and holds the rules that all of them share. Read it before you change any export,
import or generation. Redis's Export keys and Import keys
are on [redis-data-transfer](redis-data-transfer.md).

The trap: a route that touches a file takes a dialog grant and not a path. It redeems the grant
after its other checks and before any operation, worker or file access.

## Which page to open

| To change or understand | Open |
|---|---|
| A MongoDB collection or database export, import, copy or generation, the query export, the export of loaded rows, the streaming readers, the type coercion | [dataTransfer-mongodb](dataTransfer-mongodb.md) |
| The export of a SQL table, a SQL database, a SQL draft's query or a SQL draft's loaded result | [dataTransfer-sql-export](dataTransfer-sql-export.md) |
| Import into Table for PostgreSQL, ClickHouse and SQLite, the file reader, the batch loop | [dataTransfer-sql-import](dataTransfer-sql-import.md) |
| Generate Data into a SQL table | [dataTransfer-sql-generate](dataTransfer-sql-generate.md) |
| Export keys and Import keys of Redis | [redis-data-transfer](redis-data-transfer.md) |
| The worker threads, their protocol and the worker target | [workers](workers.md) |

From a source file, `bun run wiki:for <path>` names the page.

## Where the code is

| Directory | What it holds |
|---|---|
| `src/sidecar/dataTransfer/` | The routers, the services, the file readers and writers of every engine. |
| `src/sidecar/dataTransfer/workers/` | The MongoDB worker runners and their protocol. |
| `src/sidecar/connections/databaseTransfer.ts` | MongoDB's Export Database and Duplicate Database routes. |
| `src/sidecar/providers/sql/transfer/` | The engine contracts: `sqlTableReader.ts`, `sqlTableWriter.ts`, `sqlTableEntry.ts`. |
| `src/sidecar/providers/postgresql/`, `clickhouse/`, `sqlite/` | Each SQL engine's reader, writer and generation facts. |
| `src/shared/providers/sql/` | What the window and the sidecar share: limits, the import map, the generation checks. |
| `src/renderer/features/modals/dataTransfer/` | The windows. A SQL or Redis part sits beside the MongoDB controller. |

## The rules every part shares

- **A grant, not a path.** A file route takes `grant`, the grant the host's file dialog gave for
  the picked path. `redeemGrant` in `grantedPaths.ts` turns it into the path. The purpose is
  `write` for an export file, `read` for an import file and `directory` for a folder. A refused
  grant answers `BAD_REQUEST` with the store's text, which holds no path. The services take the
  redeemed path. A copy and a generation take no file, so they take no grant.
- **The engine first.** Each route resolves the profile's engine and its feature (`transfer`, or
  `stream` for the MongoDB query export) before any client, worker, tunnel or file. A profile of
  another engine is refused first.
- **One outer operation.** Each transfer is one `runOuterOperation` with the caller's operation
  ID, started without a wait, so the route answers at once and the run goes on. It names the
  connection and its revision, has Stop, and sets `quiet: false`, so a failure shows a toast. An
  export of loaded rows is the exception: the route writes the file and then answers, with no
  operation and no Stop.
- **Progress stops at 99.** `OperationsModel.updateProgress` completes the row at 100. A reader
  reads ahead. A report of 100 from inside a loop would therefore settle the row before the last
  batch is written. Clamp each report in a loop with `inProgressPercent` (`progress.ts`).
  `TransferFeature` caps a worker's progress the same way, and only the outer operation completes
  the row.
- **One log row.** The `activity` option of the outer operation writes one operation log row,
  category `transfer`, for done, failed and cancelled. The action is `export`, `import`,
  `generate` or `copy`. `transferFacts` keeps the base name of a file and the name of a folder,
  and drops the folders above it. A log row that cannot be written does not fail the transfer.
- **An export writes a part file first.** `writeThroughPart` (`export/partFile.ts`) writes
  `<name>.<id>.part` and renames it when it is whole.
- **The Mac App Store build writes the part file in the temp folder.** The sandbox opens the picked
  file only, and refuses a new file beside it. `movePart` then copies the part over the picked file.
- **A removal is tried more than once.** `removePartialFile` in `partFile.ts` tries 5 times, 300 ms apart, because Windows refuses to delete
  a file that a closing thread still holds open.
- **The file is whole at `close`.** Under Bun, `finish` can come before the bytes reach the disk.
  The writers wait for the file stream's `close` (`fileClosed`, `awaitFileClosed`). Excel writes
  through `xlsx.write` into its own file stream, because `xlsx.writeFile` resolves on `finish`.
- **One writer counts a MongoDB batch.** `writeDocumentBatch` (`documentBatchWriter.ts`) writes for
  the import, the collection copy and the database copy. Do not count from `writeErrors` yourself.
  For a lost connection or a missing right the driver gives an empty `writeErrors`, so a count made
  from it calls every document written. The writer throws `BatchStoppedError` then.
- **Heavy libraries load on demand.** `exceljs`, `csv-stringify`, `csv-parse` and Faker are dynamic
  imports. The runtime builds the services at boot, and most of the sidecar's boot is the evaluation
  of its module graph. See [boot-critical-path](../decisions/boot-critical-path.md).

## What a stopped or failed export leaves

| Export | After a Stop | After a failure |
|---|---|---|
| MongoDB collection (`startCollectionExport`) | the part file is removed, and the chosen name stays as it was | the same |
| MongoDB Export Database | the finished files stay, and the part file of the collection in work is removed | the same |
| MongoDB query (`exportQueryStream`) | the part file is removed, and the chosen name stays as it was | the same |
| SQL table (`startTableExport`) | the part file is removed, and the chosen name stays as it was | the same |
| SQL database | the finished files stay, and the part file of the table in work is removed | the same |
| SQL query, Redis keys | the part file is removed, and the chosen name stays as it was | the same |
| Loaded rows of each engine | no Stop | the part file is removed, and the chosen name stays as it was |

A part file that is whole and could not take its name stays, and the error names it
(`PartKeptError`).

## File names in a folder

MongoDB's and SQL's Export Database name each file with `fileNameOfCollection`
(`collectionFileNames.ts`). A collection name can hold `/`, `..` and `:`, which would write
outside the folder or into an NTFS stream.

- The function percent-encodes `%`, `< > : " / \ | ? *`, the control characters, a leading dot, a
  trailing dot or space, and the first character of a device name. The device names are CON, PRN,
  AUX, NUL, COM1 to COM9 and LPT1 to LPT9, in any case, with or without an extension.
- Windows and macOS compare file names with no case. The caller passes the set of names it used.
  On a clash, each character but the digits is encoded, so `Users` and `users` get two files.
- A name whose encoded form passes 200 bytes is cut on whole escapes and gets `~` and 16 hex
  digits of its SHA-256.
- `collectionOfFileName` decodes `%XX` for MongoDB's Import Database. A name with a `%` that is no
  valid escape reads as written.

## Tests

- `tests/integration/routers/dataTransfer/dataTransfer.integration.test.ts` and `tests/integration/workers/` drive the
  MongoDB routes and workers against a real server.
- The SQL parts have unit tests in the `__tests__` folders of `export/`, `import/` and `generate/`. Their live tests are in each
  engine's folder of `tests/integration/providers/`.
- `tests/clientIntegration/dataTransferModals.client.integration.test.ts` drives the windows against a sidecar.

## Related

- [workers](workers.md): the worker dispatcher, the runners and the worker target
- [OperationsModel](../entities/OperationsModel.md): the registry each transfer appears in
- [operation-logs](operation-logs.md): the log rows and their owner
- [dialog-grant](../flows/dialog-grant.md): how a picked path becomes a grant
- [dialog-paths-are-windows-paths](../pitfalls/dialog-paths-are-windows-paths.md): the native
  dialog gives a Windows path
- [operation-lifecycle](../flows/operation-lifecycle.md): the window's half of a
  long task
