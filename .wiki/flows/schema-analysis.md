---
title: Schema analysis (sampling, the schema store, value rules)
type: flow
covers:
  - src/sidecar/schema/sqlSchemaRouter.ts @6e786e639b9d
  - src/shared/providers/sql/sqlSchemaStats.ts @b44a95054247
  - src/shared/providers/sql/sqlTableStatements.ts @7aca44a13526
  - src/renderer/data/queries/sqlSchemaMemory.ts @68d4d73e9340
  - src/sidecar/providers/mongodb/schema/schemaSampling.ts @3eea464f2f42
  - src/sidecar/providers/mongodb/schema/schemaService.ts @d1680925702c
  - src/sidecar/connections/schemaStatsProcedures.ts @6b82c7d9a0dd
  - src/sidecar/providers/mongodb/schema/schemaStore.ts @2116924ae3b0
  - src/sidecar/providers/mongodb/schema/schemaCurationRepository.ts @3a7ee20a07ce
  - src/sidecar/connections/connectionTree.ts @787e54f07388
  - src/sidecar/providers/mongodb/catalog/mongoCatalogModel.ts @00b9c9180edd
  - src/sidecar/mcp/tools/schemaTools.ts @bd75e0be8bd1
  - src/sidecar/databaseMap/scan/scanRunner.ts @3b210db220b4
  - src/sidecar/providers/mongodb/script/mongoQueryExecutor.ts @082bb2309f84
  - src/shared/schemaCuration.ts @edbcc268d155
  - src/shared/schemaSummary.ts @f6bfd065462b
  - src/renderer/features/mongodbQuery/queryTab.schema.ts @bdca0a8e2ff8
  - src/renderer/features/modals/collection/schemaModal/schemaModal.controller.ts @3880a6618fa0
edges:
  - {type: uses, target: ../modules/services.md}
  - {type: uses, target: ../modules/database-map.md}
  - {type: documented-in, target: ../guides/telemetry-tracking.md}
  - {type: documented-in, target: ../guides/modal-conventions-tasks.md}
last_verified: 2026-12-22
confidence: high
---

# Schema analysis (sampling, the schema store, value rules)

MongoDB stores no schema, so Monghoul reads a sample of a collection's documents and derives the
fields, their types and their common values. This page says how that analysis runs and how the
user's own choices about it survive the next one. Read it before you change the sample, the value
rules or a reader of the stored schema. The last section covers the analysis of a SQL table. The
trap: a reader takes a field's `enumValues`, never `values`, because `values` also holds what the
rules or the user left out.

## Two things are stored, apart

- **Observations** live in `collections.schema`: types, counts and values with their counts.
  Every analysis replaces them.
- **Curation** lives in the `schema_curation` table: the value rules, the fields set to "always"
  or "never", and the values the user added or removed. Only the user changes it. It is its own
  table for the reason the Database Map tables give: the tree's diff-sync deletes `collections`
  rows.
- **`enumValues` is a projection of both.** `projectSchema` (`src/shared/schemaCuration.ts`)
  computes it at every write, so the readers of `enumValues` need no knowledge of the rules. A reader
  must use `enumValues`, never `values`, which holds every tracked value including the ones the
  rules or the user left out.

## One writer

`SchemaStore` (`schemaStore.ts`) is the only writer of `collections.schema`. It lives on
`MongoCatalogModel`, which tRPC, MCP and the Database Map share, so its lock is process-wide. Both
transports share one `SchemaService`, which they reach through the `schema` feature. See
[trpc-and-mcp-share-one-runtime](../pitfalls/trpc-and-mcp-share-one-runtime.md).

- **One write at a time per collection.** A promise chain per collection orders commits,
  curation edits and change marks. The curation is read inside the lock, at commit time, so an
  edit made while an analysis ran is kept.
- **An older sample never replaces a newer one.** `sampledAt` is when a sample started; a commit
  whose `sampledAt` is before the stored one's is refused (`reason: 'older'`).
- **The Map writes only a larger sample** (`onlyIfLarger`).
- **`markChanged`** sets `changedAt` on the first write from Monghoul after an analysis and
  broadcasts one tree invalidate. The next analysis clears it, unless Monghoul wrote to the
  collection after that sample started. The sample can miss such a write, so the mark stays. The
  store keeps the last write time per collection in memory (`lastWrite`), because `markChanged`
  writes the row only on the first write. A profile delete makes the store forget these times (`forgetProfile`).
- **A schema that a 1.x version stored changes form at its next analysis.** Such a v1 schema cannot
  tell detected values from user edits. So `legacyEdits` keeps each old value the new rules do not
  offer as an "added" edit marked `legacy`, also on a field that no longer gets values. It skips a
  field the sample no longer has. A curation edit on a v1 row first turns its `enumValues` into
  `values` with no counts (`asLegacySchema`). The row then carries `legacyValues: true`, and an edit
  can be undone.

`MongoCatalogRepository.updateCollectionSchema` (`mongoCatalogRepository.ts`) stores the object as
given. It must not rebuild the object from `fields` and `sampleSize`, because that drops every
other key and makes an enum edit look like a fresh analysis. `connectionSerialization.ts` keeps
every key of the schema on read.

## Steps of an analysis

1. **Trigger.** These callers analyze a collection, and all but the Database Map scan use
   `SchemaService`.
   - The Schema modal and the query tab call `trpc.connectionTree.analyzeSchema` with an
     `origin`, `modal` or `editor`. The editor's automatic runs also set `background`. The
     procedure is in `schemaStatsProcedures.ts` and the router merges it into the same path.
   - The `mongodb_schema_analyze` MCP tool resolves the `schema` feature and calls its `analyzeSchema`
     with `origin: 'mcp'`.
   - The Database Map scan samples on its own and commits through the store. See
     [database-map](../modules/database-map.md).
2. **Visibility is the caller's choice, and the `operationId` makes it.** Each entry resolves its
   feature first (`featureProfile`), then runs through `runOuterOperation`. That registers an
   operation (a footer row with progress and a Cancel) with the connection, its configuration
   revision and an owner. The procedure does it only when the input carries an `operationId`, and
   the owner is the user. The modal mints one through `longTask()`, and the query tab's strip one
   per collection it analyzes. The MCP tool always registers one, titled the same. Its owner is the
   transport generation and the session, so a Cancel, stopping MCP, a disconnect, a delete or an
   edit of the client ends it. The service borrows the entry's operation (`FeatureContext`): its
   signal closes the sampling cursor and it reports progress on it. A background run registers none.
   It stops on the profile's generation end (`SchemaService.stopProfile`), which a delete also uses
   to forget the profile's runs, queue and backoff entries. A cancel arrives as a rejection whose
   message contains "cancelled", and both callers keep it silent.
3. **Sample size.** The procedure and the MCP tool pass the caller's `sampleSize` to the service
   as given: an integer from 1 to `MONGO_SCHEMA_MAX_DOCUMENTS` (10,000), and 100 by default. The Schema modal starts at the Settings value, the
   connection's override first, and at no less than `MANUAL_MIN_SAMPLE`.
4. **Background rules.** A background request joins a run already going for the collection, and
   waits behind other background runs on the connection. It samples within 16 MB and 30 seconds.
   After the collection fails, background requests are skipped for five minutes, doubling to an
   hour (`SchemaSkippedError`, sent as tRPC `TOO_MANY_REQUESTS`). The editor treats a skip as
   silent.
5. **Client.** An open pooled connection is reused (`pool.getOrCreate`). The pool is the
   runtime's, which `SchemaService` takes in `options.pool`. Otherwise, and always when the service
   has no pool, the admin role opens a client for the run and closes it after
   (`AdminClients.acquire`). An analysis queued before an edit of the client, or a delete, opens
   nothing. The pool's `StaleProfileRevisionError` or `ProfileNotFoundError` is rethrown, not
   answered with another client, and the admin role checks the configuration revision first.
6. **Sample.** `sampleCollection` runs `$sample` with `promoteValues: false`, so Int32, Double and
   Long arrive as their BSON classes. With the driver's default they become one JS number.
7. **Walk.** `analyzeDocumentsWithLimit` walks the documents. See "What a field records".
8. **Count.** `estimatedDocumentCount` with a 5-second limit gives `documentCount`. A view cannot
   count, so a failure leaves it out.
9. **Commit.** `schemaStore.commitAnalysis` projects the values and stores the result.
10. **Telemetry.** `SchemaService` sends `schema:analyzed` with `sample_size_bucket` once per
    run, so a background request that joins a run adds no second event. The Map scan does not use
    the service, so it sends none.

## What a field records

`getTypeName` reads `_bsontype` on a class instance only. A plain object is never a BSON value,
whatever keys it holds, so a `constructor.name` check is wrong: a document can have a
`constructor` key. A Binary of subtype 4 is `UUID`, a DBRef is `DBRef` and is not walked as a
sub-document, and a BSON RegExp is `RegExp`.

| Member | Meaning |
|---|---|
| `count` | Root documents that reach the key |
| `present`, `eligible` | Parent instances holding the key, out of those that could: documents, sub-documents, or array items. `presenceOf` (`schemaSummary.ts`) reads them, and falls back to `count` against the parent's `count` on a v1 field |
| `typeCounts` | How many of the values have each type in `types`, nulls included |
| `emptyArrays`, `items` | Empty arrays are counted here. An empty array adds the `array` type only when the field has no array with items, so the types do not depend on document order. `items` is the number of direct array items |
| `values`, `valuesOverflow` | Up to 50 distinct strings and numbers with counts, typed (`1` and `"1"` differ), from scalars and from direct array items. More than 50 keeps the first 50 and sets `valuesOverflow`, and the projection drops them unless the field is "always". A string over 200 characters gives the field no values, and `_id` tracks none |

New paths stop at `SCHEMA_PATH_LIMIT` (2,048), the limit of `collectValueSample`, and the schema
then carries `pathLimit`.

## The value rules

`detectedValues` (`src/shared/schemaCuration.ts`) decides which observed values a field offers:

- `DEFAULT_SCHEMA_RULES`: at most 20 distinct values, and `maxRatio` 0.2, which the Detection
  rules tab says as "each seen 5 times or more on average".
- The ratio divides by the values seen, never by the documents holding the key. Otherwise a field
  with 95 nulls and 5 unique strings would pass.
- `includeNumbers` and `includeArrayItems` can leave numbers and array items out.
- "always" takes every tracked value whatever the rules, up to the analyzer's 50; "never" takes
  none, and beats the user's additions.
- Values are ranked by count. The user's additions follow, and removals are taken out.

Because the counts are stored, a rule change re-projects the stored sample at once, and the modal
previews it (`fieldsWithValues`) before it is saved.

## Freshness

`schemaFreshness` (`schemaSummary.ts`) reads only what is stored:

- `reason` drives the "May have changed" flag. `written` means `changedAt` is set. `grown` means
  the collection's document count in the database's descriptions (`providerCatalog.describeChildren`), read after the analysis, moved by a fifth and by at least 10. `old`
  means a week has passed.
- `refreshDue` is true for any reason, or after a day. With auto analysis on, the query tab
  re-analyzes a referenced collection in the background once per stored version when it is due
  (`queryTab.schema.ts`). With it off, the strip offers Re-analyze for a schema with a reason.

The Schema modal and the stale-schema strip read the document count from the database's descriptions. The modal reads the stored schema from `getDbSchemas`, and the description says whether one is stored. After an analysis both invalidate the database's descriptions and its `getDbSchemas` entry. The code is in `schemaModal.controller.ts` and `queryTab.schema.ts`.

`MongoCatalogModel.collectionWritten` calls `markChanged` after a query or a result edit writes to
the collection. It also calls it after an import into the collection, after a collection copy or a
database duplication into it, and after Generate Data fills it. It also marks the complete collections listing of the database `stale` and sends `providerCatalog:invalidate`. The query path reads the proxy's `written` list
(`dbProxyObservations.ts`) in `mongoQueryExecutor.ts`, which reports it after the run, also for a run that threw after a write. A whole-database import and an aggregation's `$out` target do not mark.

## Consumed by

- **Editor types** (`schemaTypes.ts`): optionality is `presenceOf`, a field that is also something
  besides an object is typed `{ … } | null`, and every level is typed.
- **Completions, the aggregation builder, the result viewer's edit inputs and Generate Data**
  read `enumValues`.
- **`MongoCatalogModel.getDbSchemas`** gives each collection's schema and indexes to its callers. It reads through the filtered reads, so a collection of an `unverified` listing does not appear.
- **The sidebar's schema card** and the Schema modal's filter chips both use `summarizeSchema`.
- **The Database Map** folds numeric types into `number` in `fieldTypes`.
- **MCP** returns a compact form (`forAssistant` in `schemaTools.ts`) without `values`, which are
  sampled data the assistant did not ask for.

## A SQL table's analysis

A PostgreSQL or ClickHouse table, view or materialized view has the same window, from Schema on
its row or pin in the tree. The window takes a `sql` prop and then reads no MongoDB
description, curation, index or stored schema. It sends `sqlSchema.analyze`
(`sidecar/schema/sqlSchemaRouter.ts`), and keeps the answer in `sqlSchemaMemory` for the session.
Nothing is stored on disk, because the sample's values are the user's data and a SQL profile
can keep rows off disk.

- **The sample.** The engine's reader plans it from one catalog read (`samplePlan`).
  PostgreSQL reads `relkind` and `reltuples`: a table, a partitioned table or a materialized view
  takes `TABLESAMPLE SYSTEM (p)` when its estimate is more than four times the sample. `p` is twice
  the share because SYSTEM reads whole pages. Anything else takes its first rows. SYSTEM picks pages
  at random and can pick none. An empty sample reads again with ten times the percent, up to 100,
  and `sampling.percent` names the read that gave the rows. ClickHouse reads `system.tables`: a
  table with a sampling key takes `SAMPLE n`, any other its first rows. Every sample has `LIMIT n`.
  The answer's `sampling` says which, and the window says that first rows can be biased.
- **The bounds.** The requested sample size, up to `SQL_SCHEMA_MAX_ROWS`
  (100,000). The reader keeps 16 MiB of values (`maxBytes`). It stops before the row that
  passes them and says so (`stoppedAtBytes`). PostgreSQL sizes each FETCH by the largest row so
  far and at most twice the rows read so far, starting at 5 (`budgetBatchRows`). The cursor drops each row past the budget as it arrives, so one
  FETCH holds no more than the budget (`readBatch(count, budget)`). The limit is 60 s over the
  plan, the read and the type names. The analysis reads the first 512 columns and 50 values a
  column. A ClickHouse `readonly = 1` user gets NaN and infinity as
  NULL, so a float column shows no statistics (`statsUnknown`). It has no NULL count, distinct
  count, range, values or presence. It counts as no NULLs in the Has NULLs chip and filter
  (`isKnownSparse`). The answer carries the read's notices. The session keeps an answer for the
  profile's revision the analysis started at, so an edited profile shows none, also an edit while
  the analysis ran. A modal that stayed open shows its answer only at that revision (`analyzedAt`).
  A ClickHouse user with `readonly = 1` may set no time limit, so
  the analysis refuses an engine whose read `LIMIT` does not bound, such as a plain view
  (`UnboundedSampleError`). A dictionary is refused.
- **The counts.** `analyzeSample` counts from the rows of the one sample read, in JavaScript. It
  counts the non-null values (`count`, `present`), the rows read (`eligible`), `nulls` and
  `distinct`. It also takes an exact `min` and `max` for integers, as BigInt, decimals (text
  compare), floats, dates, times and timestamps. A value over 200 characters stops the column's
  value tracking, as MongoDB's does.
- **The window.** MongoDB's default rules give a categorical column its values (`projectSchema`
  with `defaultCuration`). Each column shows its NULLs, distinct values and range. The chips are
  All, Has NULLs and With values. There is no Detection rules tab, no curation, no index and no
  Insert into query. The scene is `Modals/Analyze Schema Sql`.

## Related

- [modules/services](../modules/services.md)
- [telemetry-tracking](../guides/telemetry-tracking.md) for `schema:analyzed`
