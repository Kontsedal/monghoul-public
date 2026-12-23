---
title: The PostgreSQL result (src/sidecar/providers/postgresql/contract/postgresqlResult.ts)
type: module
covers:
  - src/sidecar/providers/postgresql/contract/postgresqlResult.ts @49feb9a18ab3
  - src/shared/providers/sql/sqlResult.ts @c4cce68211ec
  - src/sidecar/workspace/tabs/tabLifecycle.ts @17172c74dbc7
  - src/sidecar/workspace/workspaceRowMapping.ts @d3a7051e737b
  - src/sidecar/providers/sql/run/sqlResultSchema.ts @e0b1d2cbb350
  - src/sidecar/providers/sql/run/sqlResultCodecs.ts @a4a56d448ea3
  - src/shared/providers/tabular.ts @bd1b1878f842
  - src/sidecar/workspace/tabs/providerTabRuns.ts @dfa07aa8fbb7
  - src/sidecar/workspace/structureWrites.ts @d6f4a7d398f5
edges:
  - {type: related, target: postgresql-driver.md}
  - {type: related, target: postgresql-parser.md}
  - {type: related, target: workspace.md}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/contract/__tests__/postgresqlResult.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/query/providerTabs.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The PostgreSQL result

This page covers the envelope that a PostgreSQL run answers, the value and column rules, the
builders that keep it inside its limits, and the stored copy. The envelope type is shared with
ClickHouse and SQLite. PostgreSQL adds its own column schema and type categories.

The trap: a value is the server text and nothing else. No code may parse a number, a date or JSON
from a cell, and no change may let a payload pass the budget, or the stored copy stops validating.

## Where the code is

| File | What it holds |
|---|---|
| `src/shared/providers/sql/sqlResult.ts` | `SqlResult`, `ProviderError`, `SqlCommandPayload`, `tabularOf`, `WRITE_OUTCOME_UNKNOWN_TEXT`. |
| `src/shared/providers/tabular.ts` | `isCutCell`, `columnSignature`, `columnSignatureKey`, `sqlValueBytes`. |
| `src/shared/providers/sql/sqlLimits.ts` | `SQL_RESULT_CAP`, `SQL_RESULT_PAYLOAD_BYTES`, `SQL_VALUE_BYTES`, `SQL_MAX_COLUMNS`. |
| `src/sidecar/providers/sql/run/sqlResultSchema.ts` | The strict schema, `TabularCollector`, `fitResultBudget`, `storedSqlResult`, `cellOf`, `utf8Prefix`. |
| `src/sidecar/providers/postgresql/contract/postgresqlResult.ts` | `postgresqlResultSchema`, `columnsOf`, `categoryOf`. |
| `src/sidecar/providers/sql/run/sqlResultCodecs.ts` | `decodeSqlResult`: the engine's schema for a stored result. |
| `src/sidecar/workspace/workspaceRowMapping.ts` | `rowToTab` decodes a provider tab's stored result. |
| `src/sidecar/workspace/tabs/providerTabRuns.ts` | `ProviderTabRuns.setResult` stores the copy and the session copy. |
| `src/sidecar/workspace/tabs/tabLifecycle.ts` | `cloneTab` drops the result and the mark of a clone. |
| `src/sidecar/workspace/structureWrites.ts` | `restoreTabRow` drops the mark of a reopened provider tab. |

## The envelope

`SqlResult` is version 1 (`SQL_RESULT_VERSION`) with the provider `postgresql`, the operation ID,
the request digest, the status, the times, the row cap, the class and a payload. A success has a
payload and no error. An error has its `ProviderError` and no rows. A cancelled result has its
cancellation and no rows.

- **The class** is `read`, `dml` or `ddl`.
- **A payload** is a table or a command summary. A table is a `TabularPayload`: a read, or the
  RETURNING rows of a write. A command summary is a `SqlCommandPayload`: the command tag and the
  count, with no columns or rows.
- **A write has `writeOutcome`.** A success is `committed`, or `pending` when the write ran in a
  tab's open transaction. An error or a cancelled write is `not-dispatched` or `rolled-back`. The
  status `unknown` has the outcome `unknown`, the error `WRITE_OUTCOME_UNKNOWN`, `retryable: false`
  and no payload.
- **The counts follow the outcome.** A committed or pending write has its `command` and
  `affectedRows`. A write that did not commit has no count and no `countUnavailable`. `affectedRows`
  is decimal text or `null`. `countUnavailable` marks a SELECT with a data-modifying CTE and needs
  `affectedRows: null`. A command payload repeats the top-level command and count. Only a committed
  write has `commitAcknowledgedAt`.
- **A read has none of the write fields** and no command payload. Only `unknown` has
  `WRITE_OUTCOME_UNKNOWN`, and only a write has `unknown`.
- **A write's returned rows never ask for a rerun**, because a repeat is another write. A read that
  is not complete does, and `rerunRequired` must say so.
- **`tabularOf(result)`** gives the table or nothing. Every reader of rows uses it.
- **`ProviderError`** holds a code, a safe message, `retryable`, and optional `sqlState` and
  `position`, a UTF-16 offset into the executed text. `detail`, `hint` and `constraint` are for the
  session only. ClickHouse adds `serverCode` and `serverCodeName`, a read's `serverStats`, an
  Explain's `estimate` and a column's `timeZone`. SQLite adds `serverCodeName` and an Explain's
  `tableStats`. See [clickhouse](clickhouse.md).
- **Notices** keep at most 100, each at most 4 KiB of UTF-8. `noticesTruncated` says when one was
  cut.
- **The flags** `boundValues`, `inTransaction` and `noTransaction` mark three cases. The run bound a
  value. The statement belongs to an open Manual-commit transaction. The command ran outside a
  transaction block, such as VACUUM. An assistant reads no row of an `inTransaction` result.

## Values

A cell is the server text or `null`. Nothing parses a number, a date or JSON, so an int8 or a
numeric keeps every digit. A value over 1 MiB (`SQL_VALUE_BYTES`) of UTF-8 keeps its prefix in a
typed marker `{ kind: 'truncated', prefix, originalBytes }`.

- **`utf8Prefix`** cuts at a character boundary. It steps back over continuation bytes, so a
  multibyte character is never split.
- **A JSON cell is raw text**, so a database object cannot pose as the marker.
- **A `bytes` cell** is `{ kind: 'bytes', hex, originalBytes }` for a value that is not UTF-8. Only
  ClickHouse and SQLite take it. The PostgreSQL schema refuses it, because `bytea` is a column type
  there.
- **`isCutCell`** is true for a cut marker and for bytes whose hex is shorter than the value.
  A check for a cut cell asks it, never "not a string".
- **A `bytea` is text:** `\x` and two hex digits a byte, because the run sets `bytea_output` to
  hex. `sqlValueBytes` gives the bytes that text stands for. It halves the cut marker's
  `originalBytes` too, because that counts the hex text.

## Columns

`columnsOf` gives each field the ID `c<ordinal>`, so two columns named `id` stay two columns. A
column has a source only when the server names both a table and a column. A computed value has
none.

- **An unknown type** keeps its value and shows its OID as its name.
- **More than 4 096 columns** is `RESULT_METADATA_LIMIT`, as is metadata alone over the budget.
- **`categoryOf`** reads the OID of a built-in type, else `pg_type.typcategory` (`A` array, `S`
  text), else `other`. The vector types `int2vector` and `oidvector` are in category `A` but their
  text is `1 2 3`, so they are `other`.
- **The type names** arrive as a map. The read executor reads them after the cursor closes. See
  [postgresql-reads](postgresql-reads.md).
- **`columnSignature`** is the JSON of each column's name, type (the OID, else the type name) and
  source, in order. A saved order, width, pin or sort binds to it and resets when a rerun changes
  it. `columnSignatureKey` is its FNV-1a 64 as 16 hex digits. The grid's saved table state keeps the
  key.

## The collector and the budget

`TabularCollector` keeps up to the row cap. One more row is the look-ahead that proves the cap, and
it is never kept. So 1 000 rows of a cap of 1 000 are complete, and 1 001 are `row-limit`. `wanted`
is the rest of the cap plus that row, which is what the cursor asks for. The cap is within 1 to
10 000 (`SQL_RESULT_CAP`).

- **A row** whose JSON and comma would pass the payload budget less the envelope's size is left
  out, and the read stops there (`byte-limit`). The collector stops at its first limit, so it never
  has both a byte and a row limit.
- **`fitResultBudget`** checks the whole envelope as UTF-8 JSON at the end, against 8 MiB
  (`SQL_RESULT_PAYLOAD_BYTES`). A result within the budget comes back as it is.
- **Over the budget**, the base is the empty result with the byte-limit flags, which are up to 2
  bytes longer than a complete result's, plus one byte for `valuesComplete: false`. The fit then
  keeps the first rows that fit and never a later, smaller row.
- **Metadata alone over the budget** is `ResultMetadataLimitError`. An incomplete read sets
  `rerunRequired`.

## The schema

`sqlResultSchemaOf` builds the strict schema. The refinements that no producer may break:

- The row cap is within 1 to 10 000, and the rows do not pass it.
- A cut prefix is within 1 MiB and shorter than its value.
- A notice is within 4 KiB. A time is ISO text. A command is not empty. An attribute number is
  positive.
- An error has no cancellation, and a cancellation has no error.
- A cut cell needs `valuesComplete: false`. With its rows kept, a result with
  `valuesComplete: false` needs a cut cell. A withheld copy keeps the flag and has no row.

## The stored result

- **`rowToTab`** decodes a provider tab's `tab_results.result` with `decodeSqlResult`. No row is no
  result. Another version reads as `{ unavailable: 'version' }`. A value that is not an object with
  a version, or does not validate, reads as `{ unavailable: 'invalid' }`. The row stays as it is.
  `tab.get` carries the result. The workspace shell does not.
- **`ProviderTabRuns.setResult`** stores the copy that `storedSqlResult` makes. The copy never keeps
  an error's `detail`, `hint` or `constraint`. When the profile keeps result data off disk, it keeps
  no rows, no notices, a generic error message and `rowsWithheld: true`. See
  [postgresql-runs](postgresql-runs.md).
- **An unknown outcome** keeps `WRITE_OUTCOME_UNKNOWN_TEXT` with result data off disk, because "The
  query failed" would be a false claim. A command summary stays in every mode, because it holds no
  value.
- **The session copy** holds the rows of a withheld copy and an error's session-only fields. The
  event `tab:execute-complete` carries the whole result.
- **A result** records `requestRevision`, the request revision its run read. A read also records
  `statement`, the UTF-16 offsets of the part of that revision's text that the run sent.
- **A clone of a provider tab** holds no result and no executing mark, in its row and in its
  `workspace:tab-added` event (`cloneTab`). A reopened provider tab has no mark (`restoreTabRow`).
- **A script's summary** carries `script`: its steps and at most 20 kept results. A kept result is a
  result of the same engine with no `script` of its own. A step names a kept result at most once,
  and the steps are in order. The stored copy applies the profile's rule to each kept result and to
  each step's error message. A kept result's session-only fields count as the summary's
  (`hasSessionOnlyFields`). See [postgresql-scripts](postgresql-scripts.md).

## How to change the common things

- **A new field on every result:** add it to `SqlResult`, to `resultSchemaOf`, and to
  `storedSqlResult` when the disk copy must drop it.
- **A new PostgreSQL type category:** add its OID to `CATEGORY_OF_OID` in `postgresqlResult.ts`, and
  the grid's renderer for the category.
- **A new limit:** change `sqlLimits.ts`, and check the schema bound that uses it.

## Related

[postgresql-reads](postgresql-reads.md), [postgresql-runs](postgresql-runs.md),
[postgresql-driver](postgresql-driver.md), [clickhouse](clickhouse.md), [workspace](workspace.md).
