---
title: MongoDB data transfer (export, import, copy, generation)
type: module
covers:
  - src/sidecar/dataTransfer/export/partFile.ts @cefe43d9d9be
  - src/sidecar/dataTransfer/export/exports.ts @f451fbeee3eb
  - src/sidecar/dataTransfer/import/imports.ts @3119a2fbe864
  - src/sidecar/dataTransfer/generate/generate.ts @bedc9f7d01e8
  - src/sidecar/dataTransfer/transferFeature.ts @dde91700ce18
  - src/sidecar/dataTransfer/workerTargets.ts @0640f4841a69
  - src/sidecar/dataTransfer/collectionCopyEntry.ts @50290b91d87a
  - src/sidecar/dataTransfer/collectionFileNames.ts @9ff1f1ffcd5d
  - src/sidecar/dataTransfer/export/exportService.ts @1009d6d41a28
  - src/sidecar/dataTransfer/import/importService.ts @216e80bee50e
  - src/sidecar/dataTransfer/import/importFile.ts @c643a4017bab
  - src/sidecar/dataTransfer/import/documentSource.ts @9c70c13b5d93
  - src/sidecar/dataTransfer/import/excelCell.ts @68123a2f189c
  - src/sidecar/dataTransfer/documentBatchWriter.ts @a8ee7f1f0712
  - src/sidecar/dataTransfer/generate/generateService.ts @8c5bb5079850
  - src/sidecar/dataTransfer/export/queryResultExportService.ts @002a0502cac0
  - src/sidecar/dataTransfer/export/resultExportSource.ts @25051c110ce4
  - src/sidecar/dataTransfer/export/exportWriters.ts @17cb25c9fc4a
  - src/sidecar/dataTransfer/import/jsonValueStream.ts @281ad9235cc3
  - src/sidecar/dataTransfer/import/csvRowStream.ts @d774ebe323d2
  - src/sidecar/dataTransfer/import/jsonImportFile.ts @f80888440ee9
  - src/sidecar/dataTransfer/import/importTypeCoercion.ts @036f22cefbda
  - src/sidecar/dataTransfer/generate/dataGenerator.ts @e31035bc421b
  - src/sidecar/dataTransfer/workers/
  - src/sidecar/connections/databaseTransfer.ts @ee66b643831f
  - src/sidecar/providers/mongodb/script/streamFeature.ts @9c7aa4b5c022
  - src/sidecar/mcp/tools/cloneDataTools.ts @bd6e64318033
edges:
  - {type: uses, target: dataTransfer.md}
  - {type: uses, target: workers.md}
  - {type: uses, target: connections.md}
  - {type: uses, target: ../entities/OperationsModel.md}
  - {type: uses, target: operation-logs.md}
  - {type: uses, target: write-protection.md}
  - {type: related, target: ../pitfalls/deliberate-duplication-in-dataTransfer.md}
  - {type: related, target: ../pitfalls/generated-data-must-satisfy-the-collection.md}
  - {type: related, target: ../flows/exact-result-types.md}
  - {type: related, target: ../decisions/secrets-key-in-os-keychain.md}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/__tests__/transferFeature.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/import/__tests__/importService.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/import/__tests__/importFile.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/__tests__/documentBatchWriter.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/workers/importFailures.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/export/__tests__/exportWriters.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/import/__tests__/jsonValueStream.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/generate/__tests__/dataGenerator.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/dataTransfer/dataTransfer.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/dataTransfer/databaseTransfer.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/dataTransfer/resultExport.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/dataTransfer/exportQuery.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/workers/transferRoutes.integration.test.ts}
last_verified: 2026-12-23
confidence: high
---

# MongoDB data transfer

This page covers what moves MongoDB documents. A collection has export, import, copy and
generation, and a database has export, duplication and import. A query's results and the rows a
window holds have an export too. Read this page before you change one of these. The rules that all
engines share are on the hub [dataTransfer](dataTransfer.md).

The trap: a collection transfer runs in a worker thread on the raw driver, out of reach of the
sandbox's write guard. Each route that writes must check write protection itself.

## Where the code is

| File | What it holds |
|---|---|
| `export/exports.ts` | The `export` router, `startCollectionExport`, `startQueryStreamExport`. |
| `export/partFile.ts` | `writeThroughPart`: the chosen name gets a whole file or none. |
| `import/imports.ts` | The `import` router: the collection imports, `scanDirectory`, `importDatabase`. |
| `generate/generate.ts` | `generateDataV2` and `generatePreviewV2`. |
| `transferFeature.ts` | `TransferFeature`, the `transfer` feature that runs the workers and the database transfers. |
| `collectionCopyEntry.ts` | `startCollectionCopy`, shared by the copy route and an MCP tool. |
| `connections/databaseTransfer.ts` | `exportDatabase`, `duplicateDatabase`, `startDatabaseCopy`, `copiesOntoItself`. |
| `export/resultExportSource.ts` | The source check and the log row of an export of loaded rows. |
| `export/exportService.ts`, `import/importService.ts`, `generate/generateService.ts` | The services the workers and the sidecar call. |
| `import/importFile.ts` | The import of one file into one collection, for a single file and for each file of a folder. |
| `documentBatchWriter.ts` | The one batch write and its counts, for the import and both copies. |
| `import/documentSource.ts` | Opens a file of each format as a stream of documents. |
| `import/jsonValueStream.ts`, `import/csvRowStream.ts`, `import/jsonImportFile.ts` | The import readers. |
| `workers/` | The runners. See [workers](workers.md). |

The files are under `src/sidecar/dataTransfer/` unless the table names a folder of `src/sidecar/`.

## The routes

| Router | Procedures |
|---|---|
| `export` | `exportToCSV`, `exportToJSON`, `exportToExcel`, `exportToCollection`, `exportQueryResultToJSON`, `exportQueryResultToCSV`, `exportQueryResultToExcel`, `exportQuery` |
| `import` | `importFromJSON`, `importFromCSV`, `importFromExcel`, `scanDirectory`, `importDatabase` |
| `generate` | `generateDataV2`, `generatePreviewV2` |
| `connectionTree` | `exportDatabase`, `duplicateDatabase` (from `databaseTransfer.ts`) |
| MCP | `mongodb_collection_copy`, `mongodb_database_copy` (`mcp/tools/cloneDataTools.ts`) |

The `export` router also holds `exportSqlResult`, on
[dataTransfer-sql-export](dataTransfer-sql-export.md), and `exportRedisResult`, on
[redis-data-transfer](redis-data-transfer.md).

## A collection transfer runs in a worker

- A collection route resolves the `transfer` feature with `requireFeatureProfile`, and an MCP tool
  with `toolFeature`. It then starts one outer operation and answers at once.
- `TransferFeature` borrows the outer operation through a `FeatureContext`. It registers,
  completes and removes no operation. It reports progress and the success toast to the row.
- `runWorker` opens each connection's `WorkerTarget` with `WorkerTargets.open` under the
  operation's signal, so a Stop reaches the SSH handshake. The close of each tunnel is a
  registered cleanup, so it runs on every exit.
- The sidecar builds the driver's options with `buildMongoClientOptions` and moves the
  credentials into them, so the URI in the worker's payload holds no secret.
- A Stop terminates the worker. What it wrote stays. A generation is the exception below.
- A worker failure's details join its message. The abort listener goes when the worker ends,
  because a database export shares one signal across its collections.
- `providers/mongodb/mongodbRuntime.ts` builds the feature with the worker targets, `OperationsModel`, the worker
  bundle's path, `AdminClients`, and the one `ExportService` and `ImportService` that the routes
  share.

## What each collection transfer reports

- A tabular export takes its columns from a sample of the collection. A field that appears later
  has no column, and the success toast names the fields it did not write, at the `info` level.
- A stopped or failed export removes its part file, and a file at the chosen name stays as it was.
  `TransferFeature.exportCollection` gives the worker the part file's path. The other exports are on [dataTransfer](dataTransfer.md#what-a-stopped-or-failed-export-leaves).
- An import's toast counts the documents, the duplicates that Insert Only skipped, and the failed
  records with the first reason. It is a warning when a record failed. A new collection opens in the
  tree after the import (`navigate-to-collection`).
- An import ends with `ImportStoppedError` when the server takes no more writes, also without Stop
  on first error, because each later batch would fail too. The text says how many it imported.
- A copy's toast counts the documents the target refused. The copy reports `COLLECTION_COPIED` from
  the sidecar, because a worker thread has its own module registry and its telemetry is a stub.
- An import, a generation and a copy call `collectionWritten` on the target on each outcome,
  failed and cancelled too, because such a run may have created the collection.

## Copies and write protection

- `copiesOntoItself` refuses a copy with "Cannot copy a collection to itself" (`SELF_COPY_TEXT`).
  It compares the profile IDs or the URIs, so two profiles with one URI count as one server.
- The copy route checks write protection on the target only, because a copy reads the source.
  Duplicate Database checks the whole target database.
- An import checks write protection only for `drop-insert`, because it deletes each document
  first. Insert and upsert add or replace by `_id` and take the ordinary write path.
- A copy's operation names both connections, so a delete of either profile stops it. An
  assistant's copy says `mcp` in its toast and its log row.

## Database transfers run in the sidecar

- `exportDatabase`, `duplicateDatabase` and `importDatabase` of `TransferFeature` lease admin
  clients with `AdminClients.acquire` under the operation's signal. Each release is a cleanup,
  so a failing target leaves no open source client.
- A Stop ends the run between collections and inside the collection in flight.
- Export Database skips `system.*` and runs each collection through `exportCollection` in a
  worker, under an operation ID of its own. It writes JSON or CSV, one file a collection, named
  by `fileNameOfCollection`. The rules of the names are on the hub.
- Duplicate Database skips `system.*` and recreates a view with `createCollection`. It copies each
  other collection with `ExportService.exportToCollection`, then the indexes with
  `createIndexOptionsFrom`, so text and geo index options carry over. A failed index is logged.
- `ImportService.importDatabase` skips a file that cannot be read and names the first reason in the
  toast. It fails when no file could be read, and it ends when the server takes no more writes: the
  next file would lose its collection under drop-insert and then fail too.
- `ImportService.importDatabase` decodes each file name with `collectionOfFileName`. It refuses a
  folder where two files decode to one collection name, before it writes, because a drop-insert
  would erase the first file's documents.
- A known limit: a 1.x export of a collection whose name holds `%` and two hex digits imports under
  the decoded name.
- `startDatabaseCopy` serves Duplicate Database and the MCP tool `mongodb_database_copy`. It marks
  each target collection it started as written, on each outcome.

## The export of a query's results

- `export.exportQuery` runs the tab's saved code again in a script worker. It drops `.limit()`,
  `.skip()` and an outer `$limit` or `$skip`, and writes each document to the file. Only Stop ends
  it: see [an-export-script-has-no-time-limit](../decisions/an-export-script-has-no-time-limit.md).
- It refuses a tab whose assistant's query waits for review (`FORBIDDEN`, `UNDER_REVIEW_TEXT` from
  `query/previewProcedures.ts`), because the export would run code that the user did not approve.
- It resolves the `stream` feature (`StreamFeature`) and calls `startQueryStreamExport`. A
  registered cleanup closes the stream's handle on every exit. The close also ends each other
  cursor and change stream that the script opened.
- `ExportService.exportQueryStream` takes the handle and the operation's signal and writes the
  file. A CSV with a tab delimiter is TSV in the title and the toast.

## The export of loaded rows

- `exportQueryResultToJSON`, `exportQueryResultToCSV` and `exportQueryResultToExcel` write the rows the window holds, because the
  stored result lacks the user's inline edits. The window sends each document with its exact-type
  wrappers, so a Long keeps its digits. See [exact-result-types](../flows/exact-result-types.md).
- Each route takes a `source` (`resultExportSourceSchema`): `{kind: 'tab', tabId, operationId}`
  or `{kind: 'profiler', connectionId}`. `operationId` is `null` for a result stored with none.
- `exportLoadedRows` checks the source before it redeems the grant, so a refused export keeps the
  grant. A closed tab or a gone connection answers `NOT_FOUND`. A tab whose result names another
  operation answers `CONFLICT` with `RESULT_CHANGED_TEXT`, and nothing is written.
- The row's place is the run's own target, so a tab moved to another database after the run does
  not change it.
- Each export that runs begins and ends its own log row (`transfer`, `export`, source `tab`). A
  refused source writes no row.
- `QueryResultExportService`'s CSV writer destroys the other stream when one fails. Under Bun a
  failed row is an `error` event of the stringifier, not a throw, and the handler covers it.

## Generation

- `generateDataV2` takes a count from 1 to 100,000 and writes one `transfer` `generate` log row
  from the sidebar. A skipped duplicate count goes in `transfer.duplicates`.
- The worker sends a `written` message with the acknowledged count before and after each batch.
  A stopped or failed run keeps that count on its row, and its documents stay.
- A Stop of a generation asks the worker to stop and waits `GENERATE_STOP_GRACE_MS` (3 seconds)
  for its batch in flight. Past that the worker is terminated, and the row's write outcome is
  `unknown`.
- `dataGenerator.ts` builds documents from a `DocumentGenerationConfig` field tree. A generated
  document that the collection's validator refuses fails at the insert. See
  [generated-data-must-satisfy-the-collection](../pitfalls/generated-data-must-satisfy-the-collection.md).
- The window's Faker catalog (`fakerMappings.ts`) and saved configs name methods of an older Faker.
  `resolveFakerMethod` maps a legacy category to Faker 10's. `REMOVED_FAKER_METHODS` and
  `IMAGE_THEMES` answer the catalog methods that Faker 10 removed.
- A method that resolves to nothing falls back to the type's default with no error, an empty
  string or 0. A new catalog entry needs a test of its value.

## The import readers

`openDocumentSource` opens a file and gives its records, each with its place in the file. The place
stays right past a record that did not parse. It reads the start of the file at the open, so
`importFile` can open first and empty the collection of a drop-insert after that.

A JSON or CSV import streams its file. An Excel import reads the whole workbook, because an `.xlsx`
file is a zip archive, and so does the JSON fallback below.

- `jsonValueStream.ts` gives a JSON file as a stream of top-level values, still as text. The
  caller parses each one with EJSON, so a bad document is a skipped row and not a dead import.
- It sniffs the first bytes and reads an array or a sequence of objects. It decides before the
  first document, because a fallback after an insert would insert the documents twice.
- `csvRowStream.ts` gives a CSV file as a stream of records. Its progress is bytes read, because
  the row count is not known until the end.
- `jsonImportFile.ts` is the fallback for another shape, such as a top-level scalar. It reads the
  file whole up to 500 MB (`MAX_JSON_IMPORT_BYTES`), because V8 cannot hold a longer string. A
  `.gz` counts its inflated bytes. Do not make it the main path.
- A reader that pipes a file into a parser listens for `error` on the file too. `pipe` does not pass
  an error on, and an error that nobody hears is an uncaught exception that ends the sidecar.
- `excelCell.ts` gives the value Excel shows, for this import and the SQL import: a formula is its last
  result, a link its text and an error its code.
- `importTypeCoercion.ts` turns CSV and Excel text into a number, a boolean, a date or an ObjectId
  under `CoercionOptions`. A column typed Boolean reads true, t, yes, y, on and 1, and false, f, no,
  n, off and 0, in any case. Any other text becomes null. `csv-parse` casts nothing, so a column typed as text
  keeps `00123`. `inferredNumber` keeps a code as text, and a column typed Number gets a `Long` or a
  `Decimal128` for a number a double would round. Type inference is a choice of each import, and it changes what lands
  in the collection.

## Two pairs of functions that must not be merged

`flattenObject` exists in `exportWriters.ts` and in `queryResultExportService.ts`. The import's
coercion and the generator's `convertToType` look alike too. Each pair differs in what it does
with input that is wrong. A merge changes the column names of an export or the type of an
imported field. Read
[deliberate-duplication-in-dataTransfer](../pitfalls/deliberate-duplication-in-dataTransfer.md)
before you change either.

## How to change the common things

- **Add an export option.** For CSV text, `escapeFormula` in `src/shared/dataTransfer.ts` is the
  one rule that every writer uses. Add it to the route's input in `exports.ts`, to `ExportOptions` in
  `workers/workerProtocol.ts`, and to the writer in `exportWriters.ts`.
- **Add a collection transfer.** Add a runner under `workers/`, its payload to `workerProtocol.ts`,
  and a method of `TransferFeature` that calls `runWorker`. The route starts the outer operation.
- **Add a Faker method.** Add it to `fakerMappings.ts`. If Faker 10 has no function of that name,
  add an entry to `REMOVED_FAKER_METHODS`, and test its value in
  `src/sidecar/dataTransfer/generate/__tests__/dataGenerator.unit.test.ts`.
- **Change a database file name.** Edit `collectionFileNames.ts` and keep `collectionOfFileName`
  its inverse. `src/sidecar/dataTransfer/__tests__/collectionFileNames.unit.test.ts` checks the round trip.

## Related

- [dataTransfer](dataTransfer.md): the map and the shared rules
- [workers](workers.md): the worker dispatcher, the runners and the worker target
- [connections](connections.md): the tree routes that `databaseTransfer.ts` joins
- [write-protection](write-protection.md): `assertNotWriteProtected`
- [operation-logs](operation-logs.md): the log rows
