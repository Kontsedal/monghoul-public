---
title: Generate Data into a SQL table
type: module
covers:
  - src/shared/providers/sql/sqlGenerate.ts @269c2c52c0bf
  - src/shared/providers/sql/sqlGenerateTypes.ts @fefcc4809286
  - src/sidecar/dataTransfer/generate/sqlTableGenerate.ts @acf6ed661173
  - src/sidecar/dataTransfer/generate/sqlTableGenerateRouter.ts @d7b389de8153
  - src/sidecar/dataTransfer/generate/sqlRowGenerator.ts @d005f21ac146
  - src/sidecar/dataTransfer/sqlBatchRun.ts @337d70f79f21
  - src/sidecar/dataTransfer/generate/dataGenerator.ts @e31035bc421b
  - src/sidecar/providers/postgresql/transfer/postgresqlGenerateFacts.ts @4e3c5694ab63
  - src/sidecar/providers/clickhouse/transfer/clickhouseGenerateFacts.ts @9d82e1a26182
  - src/sidecar/providers/sqlite/transfer/sqliteGenerateFacts.ts @31813568a792
  - src/sidecar/providers/sql/transfer/sqlTableWriter.ts @61f3ad4098a6
  - src/renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.sql.ts @46dc50896d1a
  - src/renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.controller.ts @e33d6b87684a
edges:
  - {type: uses, target: dataTransfer.md}
  - {type: uses, target: dataTransfer-sql-import.md}
  - {type: uses, target: dataTransfer-mongodb.md}
  - {type: uses, target: sidebar.md}
  - {type: uses, target: sqlite.md}
  - {type: related, target: ../pitfalls/generated-data-must-satisfy-the-collection.md}
  - {type: tested-by, target: ../../src/shared/providers/sql/__tests__/sqlGenerate.client.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/generate/__tests__/sqlRowGenerator.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/generate/__tests__/sqlTableGenerate.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/generate/__tests__/sqlTableGenerateRouter.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/transfer/__tests__/postgresqlGenerateFacts.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/transfer/__tests__/clickhouseGenerateFacts.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/sqlite/transfer/__tests__/sqliteGenerateFacts.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/transfer/postgresqlGenerateRoute.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/transfer/clickhouseGenerateRoute.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/transfer/sqliteGenerate.integration.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/generateDataEndToEnd.client.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/modals/dataTransfer/generateDataModal/__tests__/generateDataModal.sql.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Generate Data into a SQL table

Generate Data fills a PostgreSQL, ClickHouse or SQLite table with generated rows. It reuses
MongoDB's field tree, MongoDB's window and the import's writer and batch loop. A table's tree row
has Generate Data, as [sidebar](sidebar.md) says.

The trap: the run does not read every rule of a table. A CHECK constraint, a trigger, a rule,
row-level security and a full partition stay with the server. A refusal of one of them stops the
run at its batch, and the rows before it stay.

## Where the code is

| File | What it holds |
|---|---|
| `shared/providers/sql/sqlGenerate.ts` | `SqlGenerateTable`, `SqlGenerateField`, `defaultGeneratorOf`, `generateProblem`, `generateNotes`, the texts. |
| `shared/providers/sql/sqlGenerateTypes.ts` | The type parser and `clampRange`. |
| `dataTransfer/generate/sqlTableGenerateRouter.ts` | The routes `sqlGenerate.describe`, `preview`, `prepare` and `start`. |
| `dataTransfer/generate/sqlTableGenerate.ts` | `startTableGenerate`: one `generate` operation. |
| `dataTransfer/generate/sqlRowGenerator.ts` | `createSqlRowGenerator`, `formatSqlCell`, the unique rules. |
| `providers/<engine>/transfer/<engine>GenerateFacts.ts` | Each engine's facts beside the import's `describe`. |
| `generateDataModal/generateDataModal.sql.ts` | The window's SQL part, beside MongoDB's controller. |

`dataTransfer/` and `providers/` are under `src/sidecar/`, `shared/` is `src/shared/`, and the
window's folder is under `src/renderer/features/modals/dataTransfer/`.

## The table and its fields

- `SqlGenerateTable` holds the import's columns and the facts: a parsed type, `unique`, the first
  foreign key, and the current maximum of a unique number, date or timestamp column. It also holds
  the foreign keys with parent samples, the CHECK count and the fingerprint.
- Each column of a compound unique key counts as unique. That rule is stricter than the
  constraint, so a row that keeps it keeps the constraint too.
- `SqlGenerateField` is one column's choice: MongoDB's field node and its source. The source is
  `value`, the field's generator. It is `sequence` for Count up and `parent` for Parent row.
- A column that is off stays out of the INSERT, so the server fills its default.
- The writer's optional `generationFacts` reads the facts, and `generateTableOf` joins them with
  the import's `describe`. A writer with no `generationFacts` refuses with
  `GENERATE_UNAVAILABLE_TEXT`.

## The defaults

- `defaultGeneratorOf` turns off a refused column, a type the generator does not write, and a
  column with a default.
- A foreign key column picks a parent row. A unique or key integer column counts up, a ClickHouse
  sorting key too.
- The window passes its Faker name map as a `FakerSuggestion`, because shared code cannot import
  the renderer. A column called `email` gets `internet.email`.

## The types

- `sqlGenerateTypes.ts` parses PostgreSQL's `format_type` text with the catalog's hints: an enum's
  labels, a domain's base type, an array element's hints.
- ClickHouse's type text is read under `Nullable`, `LowCardinality` and
  `SimpleAggregateFunction`, with the Enum labels from the text.
- `clampRange` keeps a range inside an integer's width and a decimal's digits.

## The checks

`generateProblem` is the one check that the window and the sidecar both ask.

- It refuses a count outside 1 to 100,000 (`GENERATE_MAX_ROWS`) and a run with no column on.
- It asks the import's `mappingProblem` about an unknown, refused or repeated column.
- It refuses a type it cannot write, NULL in a NOT NULL column, and Count up on a column that is
  not a number.
- It refuses a column that cannot hold the count: a boolean above 2 rows, a `varchar(n)` too short
  for the run's tag, an integer past its width. The width check runs for each Count up, unique or
  not, because a count up writes the maximum plus the row number (`sequenceRangeText`).
- It refuses a null percent above 0 on a Parent row column of a compound foreign key
  (`compoundParentNullText`), because the key takes its parent row whole.
- It refuses a required column that is off, a part of a foreign key, and an empty or unreadable
  parent of a NOT NULL key.
- It refuses parent rows for a column that two foreign keys hold, because one sampled row of one
  key may break the other.
- `generateNotes` gives the CHECK count and the NULL note of a nullable key with no parent rows.

## The row generator

- A `value` column takes MongoDB's `generateFieldNodeValue`, and `formatSqlCell` writes its text
  cell by type. The writer then checks the cell as it checks an imported value.
- Dates and timestamps are UTC. An interval is `N days`, and bytes are hex. JSON is text, and an
  array is a PostgreSQL literal. A ClickHouse array is not generated.
- A text is cut to its column's length when it is made. An import refuses a long value instead.
- A ClickHouse `DateTime` with no zone takes the session's zone. `zoneWallText` writes the zone's
  wall clock of a real instant, so no value falls in an hour that a clock change skips.
- Faker loads on demand: `createSqlRowGenerator` imports `dataGenerator.ts` on the first run.
- The run's own draws, the tag and the parent rows, take an injected `random`. The product promises
  no repeatable run.

## The unique rules

- A number counts up from `sequenceStart`, the maximum plus 1, else 1.
- A text takes `-<tag>-<n>` through `makeUnique`. Each run has its own tag of 4 characters, so a
  second run does not repeat the first. A cut keeps that tail.
- A date or a timestamp steps from one base a run, by the smallest unit the column keeps: a day, a
  second for `timestamp(0)`, a millisecond at most (`stepOf`).
- The user's Unique on a field counts as the column's unique key does.
- A foreign key takes one sampled parent row for each row, so a compound key gets a whole tuple.
  An empty sample gives NULL.
- The null percent applies to each source. A rate of 0 draws nothing.

## The engines' facts

- **PostgreSQL** (`postgresqlGenerateFacts.ts`) reads on a metadata client, in one read-only
  transaction with a pinned `search_path`. It reads the types with their hints, each unique index
  with no expression, the foreign keys with parent samples, the CHECK count, and the maxima.
- A run samples 10,000 parent rows (`GENERATE_PARENT_SAMPLE_ROWS`) and a preview 20. A parent the
  user may not read gets `parentPrivilegeText` and no sample.
- **ClickHouse** (`clickhouseGenerateFacts.ts`) reads `system.tables` and `system.columns` and no
  row. It has no unique key and no foreign key. The CHECK count comes from `create_table_query`.
- An Array, Map, Tuple, Nested, Variant, Dynamic, JSON or geo column, and an aggregate state
  column, are not generated, because the writer cannot write them exactly. They stay out of the
  INSERT, and the server fills the default.
- **SQLite** (`sqliteGenerateFacts.ts`) reads the details from the catalog, then the parent samples
  and the maxima on one host. See [sqlite](sqlite.md).

## The routes

- `describe` and `preview` write nothing, so a read-only profile may use them. `preview` makes up to
  5 rows (`GENERATE_PREVIEW_MAX_ROWS`).
- The target is a table only (`GENERATE_TABLE_ONLY_TEXT`). A table in a system schema, a system
  database or SQLite's own tables is refused.
- `prepare` and `start` refuse read-only before any catalog read (`GENERATE_READ_ONLY_TEXT`).
  `prepare` gives a token with the `generate:` subject, bound to the table and the columns that are
  on. With the window's fingerprint it refuses a changed table before the confirm.
- `start` checks in the import's order, with `GENERATE_TABLE_CHANGED_TEXT` for a changed table.

## The run

- `startTableGenerate` is one `generate` operation with Stop, determinate progress and the
  import's time limit. It writes one `transfer` `generate` log row from the sidebar, as MongoDB's
  generation does.
- `runSqlBatches` writes the rows with strategy `insert`. A unique value that exists stops the run
  as an import stops, and the rows before it stay.
- The server's text goes only to the windows' toast. The stored text keeps the place, the counts
  and the code.
- The windows hear `afterImport` once, at the end, also after a stop or an unknown outcome.
  `DATA_GENERATED` carries the count bucket and the engine.

## The window

- The window is MongoDB's `generate-data` modal with a `sql` prop. It seeds one top-level field
  per column, and the preview shows rows keyed by column. A column's name and type are fixed, and
  the pane has no Add and no Delete.
- Start asks `prepare` and shows MongoDB's confirm only for a reason or write protection.
- While `prepare` runs, `inputsLocked` disables the count, the fields and the sources. An edit that
  arrives anyway changes nothing, so Start sends the fields of the click. A close aborts the
  review, and its answer starts nothing.
- A refusal with `GENERATE_TABLE_CHANGED_TEXT` sets `tableChanged`: the preview clears and Generate
  stays off with that text. `noteRefusal` sets it in a window built again after a cover too. The
  window does not read the table again, and the text says to open Generate Data again.
- The preview's key is the debounced input: the fields with each column's source, and the table's
  fingerprint (`previewInputOf`). A source change alone asks a new preview.
- A refused column is locked with its reason. Chips under a row name a key, a unique column, a
  foreign key, a required column and a default. The well offers Generator, Count up and Parent row.
- Null % is locked for a NOT NULL column, and for a Parent row column of a compound foreign key,
  with the reason under it (`nullLockReasonOf`). A change to such a source sets the null percent
  to 0.
- A json or jsonb column opens MongoDB's object editor. A PostgreSQL `T[]` column opens the array
  editor with its element type locked.

## How to change the common things

- **Add a refusal.** Add it to `generateProblem` in `sqlGenerate.ts`, so the window and the sidecar
  refuse it, and add a case to `src/shared/providers/sql/__tests__/sqlGenerate.client.test.ts`.
- **Write a new type.** Parse it in `sqlGenerateTypes.ts`, write its cell in `formatSqlCell`, and
  make sure the engine's writer accepts the cell.
- **Change a sample size.** Edit `GENERATE_PARENT_SAMPLE_ROWS` or `GENERATE_PREVIEW_PARENT_ROWS`.
- **Check the whole flow.** `tests/clientIntegration/generateDataEndToEnd.client.integration.test.ts` fills a parent,
  a child with a NOT NULL foreign key, and a ClickHouse table, and checks the counts.

## Related

- [dataTransfer](dataTransfer.md): the map and the shared rules
- [dataTransfer-sql-import](dataTransfer-sql-import.md): the writers and the batch loop
- [dataTransfer-mongodb](dataTransfer-mongodb.md): MongoDB's generator and its Faker catalog
- [generated-data-must-satisfy-the-collection](../pitfalls/generated-data-must-satisfy-the-collection.md):
  the generator's traps on a SQL table
