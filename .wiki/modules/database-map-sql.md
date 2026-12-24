---
title: Database Map, the SQL engines' maps
type: module
covers:
  - src/sidecar/databaseMap/mapProvider.ts @f55f6cde239d
  - src/sidecar/databaseMap/sql/sqlMapProvider.ts @621112585cf9
  - src/sidecar/databaseMap/sql/sqlMapEngine.ts @5aee34b42647
  - src/sidecar/databaseMap/sql/sqlMapSnapshots.ts @cf1fd0eefdd3
  - src/sidecar/databaseMap/sql/sqlMapLines.ts @da612a1d3e44
  - src/sidecar/databaseMap/sql/sqlMapAddLine.ts @4a88ecbc7f33
  - src/sidecar/databaseMap/sql/postgresqlMapProvider.ts @3fa645483714
  - src/sidecar/databaseMap/sql/postgresqlMap.ts @4f74e9952876
  - src/sidecar/databaseMap/sql/postgresqlMapRow.ts @b0c51537f543
  - src/sidecar/databaseMap/sql/postgresqlLikely.ts @5ff43d06da04
  - src/sidecar/databaseMap/sql/postgresqlScan.ts @7d1e74380437
  - src/sidecar/providers/postgresql/catalog/postgresqlMapCatalog.ts @f113e3d949de
  - src/shared/providers/postgresql/postgresqlMapKey.ts @cb8c0d8704a9
  - src/sidecar/databaseMap/sql/clickhouseMap.ts @a810acbc9531
  - src/sidecar/databaseMap/sql/clickhouseMapProvider.ts @2e8bda667b3e
  - src/sidecar/providers/clickhouse/catalog/clickhouseMapCatalog.ts @d7d7b558febe
  - src/sidecar/databaseMap/sql/sqliteMapProvider.ts @9116d36dbdfd
  - src/sidecar/databaseMap/sql/sqliteMap.ts @2ad6721662a4
  - src/sidecar/databaseMap/databaseMapRouter.ts @93e2f82a1e8c
  - src/renderer/features/databaseMap/databaseMap.sql.ts @83b2bb7b78d1
  - src/renderer/features/databaseMap/findings/findingActions.ts @f0673d12d1f1
edges:
  - {type: uses, target: database-map.md}
  - {type: uses, target: database-map-scan.md}
  - {type: uses, target: providers.md}
  - {type: related, target: clickhouse.md}
  - {type: related, target: sqlite.md}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/__tests__/mapProvider.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/sql/__tests__/postgresqlMap.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/sql/__tests__/postgresqlLikely.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/sql/__tests__/postgresqlMapScan.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/sql/__tests__/clickhouseMap.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/catalog/postgresqlMap.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/catalog/clickhouseMap.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/databaseMap/__tests__/databaseMap.sql.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Database Map: the SQL engines' maps

Read this page before you change the map of a PostgreSQL, ClickHouse or SQLite database. It covers the catalog read, the
declared and the Likely lines, the SQL Scan, Add Relationship, the findings, and what the tab
changes for a SQL map. SQLite's own engine rules are on [sqlite](sqlite.md). Links in a SQL
result are on [database-map-references](database-map-references.md).

The trap: a declared foreign key is a line with origin `catalog` that is not stored, so it takes
no verdict. The Likely lines are stored with MongoDB's relationships and keep their verdicts.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/databaseMap/mapProvider.ts` | `MapProvider` and `createMongoMapProvider`. |
| `src/sidecar/databaseMap/sql/sqlMapProvider.ts` | `createSqlMapProvider`: the part each SQL engine shares. |
| `src/sidecar/databaseMap/sql/sqlMapEngine.ts` | `SqlMapEngine`: what an engine gives the provider, and the provider's deps. |
| `src/sidecar/databaseMap/sql/sqlMapSnapshots.ts` | The saved map of a database: the catalog read kept as its row, and `syncLikely`. |
| `src/sidecar/databaseMap/sql/sqlMapLines.ts` | `linesOf`: the declared lines with the stored ones. |
| `src/sidecar/databaseMap/sql/sqlMapAddLine.ts` | `addLine`: one line checked and stored. |
| `src/sidecar/databaseMap/sql/postgresqlMapProvider.ts` | `postgresqlMapEngine`. |
| `src/sidecar/databaseMap/sql/postgresqlMap.ts` | `buildPostgresqlMap`, `MAP_CAPS` and the PostgreSQL findings. |
| `src/sidecar/databaseMap/sql/postgresqlLikely.ts` | `likelyLines`, `typeFamily` and the rivals. |
| `src/sidecar/databaseMap/sql/postgresqlScan.ts` | `createPostgresqlScans`: the SQL Scan and `checkLimits`. |
| `src/sidecar/databaseMap/sql/postgresqlMapRow.ts` | `peekValue`, `peekDocument`, `RowReadDeniedError`, `PEEK_VALUE_CAP`. |
| `src/sidecar/providers/postgresql/catalog/postgresqlMapCatalog.ts` | The catalog reads, `readMapRow`, the check statement, `readResultSources`. |
| `src/sidecar/databaseMap/sql/clickhouseMap.ts` | `clickhouseLikelyLines`, `clickhouseTypeFamily`, the ClickHouse findings. |
| `src/sidecar/providers/clickhouse/catalog/clickhouseMapCatalog.ts` | `readClickhouseMapCatalog`, `checkClickhouseMapLine`, `CH_MAP_CAPS`, `CH_CHECK_ROWS`. |
| `src/sidecar/databaseMap/sql/sqliteMapProvider.ts` | `sqliteMapEngine`. |
| `features/databaseMap/databaseMap.sql.ts` | `isCatalogMap`, `mapEngine`, `joinSql`, `openNodeDraft`. |

The renderer paths in the table are under `src/renderer/`.

## One provider for each SQL engine

- `createSqlMapProvider` holds the snapshot, the stored lines, `syncLikely`, `hints`, `follow`,
  the Scan and `addLine` for each SQL engine.
- An engine gives a `SqlMapEngine`: `readMap` (the catalog read with the map's parts, the Likely
  lines and the one-column keys), `comparesNatively`, `unknownOf` and `uniqueKeys`. It also gives the
  server work, `readRow` and `checkLine`, in `SqlMapProviderDeps`.
- `uniqueKeys` says whether the engine has unique keys, so that a checked line can be Verified.
- A row's columns carry their category (`RowColumn.category`), so `peekValue` serves each engine.
- The provider keeps the database's one map row (`summary.kind: 'catalog'`). When the server does
  not answer, it opens that row with an `error` gap.

## PostgreSQL's catalog map

- Each open reads the catalog with three bounded queries on a metadata client: relations with
  their columns, foreign keys with ordered columns, and indexes with ordered key columns.
- The caps are 2,000 relations, 5,000 foreign keys and 20,000 indexes (`MAP_CAPS`). A cut list is
  a gap.
- A node is a readable relation keyed `schema.name`. A part is quoted when it is not a plain
  lower-case name. A partitioned table is one node with `partitions`.
- A declared foreign key is a `verified` line with origin `catalog`. A key into a relation that
  the login cannot read is a gap.
- The findings are `foreign-key-no-index`, `no-primary-key` and `type-mismatch`. The first means
  that no plain index leads with the key's columns, in any order.
- Each finding has the `sql` that its action opens in a draft (`findingActions.ts`).


## PostgreSQL's Likely lines

- `likelyLines` runs MongoDB's `nameCandidates` over the columns that no foreign key holds, of tables
  and materialized views but not of views. It ends a line at a one-column key.
- An ID suffix ends at the primary key. A key word such as `_code` ends at the unique column of
  that name. The source's schema is searched first.
- With no table of the name in the source's schema, each table of that name in another schema
  gets a line. The others are its rivals (`rivalsByName`).
- A rival takes points off and keeps the line from Verified, also after a Scan. The text says
  that the rival has the same name, and not the same values.
- With no value read, `declaredTypesMatch` makes an exact or own-table name Likely when both
  columns' declared types are of one family (`typeFamily`).
- The number types are one family. A type of another schema, such as `public.citext`, is its own
  family. `comparesNatively` makes its check compare text, against itself too, because its `=` is
  not on the read's `pg_catalog` search path.
- The inferred lines live in `database_map_relationships` with MongoDB's. Each catalog read
  stores the lines that the table lacks, and it does not change a stored one. It deletes a stale
  line that has no verdict.
- The map shows a stored line while both its columns exist and no foreign key holds its source
  column. `hints` and `follow` read the same lines, so a Verified or Confirmed one links in a
  result, and a Likely one that is its column's only candidate (`sole`).

## The SQL Scan

- `createPostgresqlScans` is the Scan of each SQL engine. It is one `databaseMap` operation with
  Stop and its tab, so the footer's Cancel, a profile edit and the close of the tab stop it.
- It checks the stored lines that a scan made, that are Likely or Possible and not dismissed, with one
  `checkLine` statement each on a metadata client. The statement looks up
  at most `sampleSize` distinct values in the target, from at most ten times as many rows.
  `SCAN_ROWS` caps the rows at 100,000. Both
  sides are compared as text when `comparesNatively` says so. The time limit of the settings ends the
  Scan with a gap.
- `measuredLine` scores the check with MongoDB's scoring. A line that the values refute stays
  Possible, so the next catalog read does not bring it back as Likely.
- A check that cannot run keeps the line's tier, score and values. A check that finds no value to
  look up is no check, so an empty column stays Likely.
- A line that Add Relationship makes is new (`fresh`), so a check that cannot run scores it from
  its name.
- The SQL Scan has no Resume. A stopped or failed last Scan shows as `stopped` or `failed`. The
  last run's gaps stay on the map for the session.
- The router sends Stop to `MapProvider.stopScan`. A Scan counts as running from its line read on,
  and an Add Relationship from its start until its line is stored. So neither writes a row after a
  Delete Map.
- `addLine` checks one line and stores it. A person's line is stored confirmed, and an assistant's has
  no verdict. A line equal to a declared key answers with the declared one, and another line from a
  column that a foreign key holds is refused.
- The provider keeps the last full Scan's options in `lastOptions` and on its map row
  (`keepOptions`), so they hold after a restart. A one-line retry does not set them.

## ClickHouse's map

- `readClickhouseMapCatalog` reads `system.tables`, `system.columns` and
  `system.data_skipping_indices`. The caps are 2,000, 50,000 and 2,000 (`CH_MAP_CAPS`), and each
  cut list is a gap.
- Each read sends `readonly = 2` and the time limit when the user may set them. A `LIMIT` in each
  statement bounds a `readonly = 1` user, who may set neither.
- The time limit sends `timeout_overflow_mode = 'throw'`, so a profile's `break` cannot end a read
  with an answer that looks whole.
- Each map read has a `query_id`. A Stop closes the request, and the server then ends the query
  because of `cancel_http_readonly_queries_on_client_close`. The Stop also sends a KILL of the
  query (`killClickhouseQuery`). A `readonly = 1` user may not KILL, so the server can run on.
- A node is a table, a view or a materialized view, keyed by its name, with the database as its
  `relation.schema`. A dictionary and an `.inner` table are not nodes.
- ClickHouse has no foreign keys, so the map has no declared line.
- A Likely line (`clickhouseLikelyLines`) ends at the target's first primary-key column for an ID
  suffix, or at the key column that its key word names. Both columns must be of one key family
  (`clickhouseTypeFamily`): integers, text, UUID, dates, dates with a time, IPv4 or IPv6.
- No key is unique, so each ClickHouse line's evidence has `noUniqueKey`. The scorer then does not
  make it Verified, and it does not take a column named `_id` as an identity.
- `linesOf` gives each stored line of an engine with `uniqueKeys: false` the mark, and Likely at
  most. Only a person's Confirm or Add makes a ClickHouse link.
- A check (`checkClickhouseMapLine`) reads the first rows of the source column and the target's
  rows that hold its distinct values, as text when the families differ.
- A target column that no index leads can still read many rows. Therefore a check runs only with the
  time limit and a row limit of 10,000,000 (`CH_CHECK_ROWS`). Over them, the line keeps its tier and
  the Scan has a gap. A user who may set no setting gets no value check, and one gap says so.
- A check's `IN` converts the source's values to the target's type exactly, so an Int64 `-1` does
  not match a UInt64.
- The findings are `no-sorting-key` and `skip-index-on-key`. The first is a MergeTree table with
  `ORDER BY tuple()`, and it has no action. The second is a skip index on the column that leads
  the primary key, with a `DROP INDEX` draft.
- A login that may not read `system.data_skipping_indices` gets a gap.

## The tab on a SQL map

- The tab is MongoDB's tab. `isCatalogMap` is true for a map of another provider, and the words
  become tables, relations, foreign keys, lines and the catalog. `mapEngine` names the engine.
- The toolbar has Scan and Add relationship. The band and the inspector count lines. The scan
  settings say "Values per line" and have no check row, because a SQL Scan checks each line.
- A table's Open in a SQL query opens its Browse draft (`openNodeDraft`). A catalog line has no
  verdict, and its evidence is the declaration.
- A line's join (`joinSql`, on each column pair) opens in a draft or copies. A finding's action
  opens its `sql` in a draft. None of them runs.
- For ClickHouse, a Browse is a ClickHouse locator, and a join and a finding's draft quote with
  backticks and have no schema. A line to a key that is not unique says so (`whyNotVerified`).
- The Add Relationship dialog takes `catalog`: the map's tables and columns, with the words table
  and column. Each catalog line shows its join (`evidenceLines(..., { sql })`).
- The map opens from a SQL database's menu (`databaseMap.open`) and, for PostgreSQL, from Ctrl+K
  on a SQL draft. Ends show their columns (`endLabel`).

## How to change the common things

- **Add a SQL engine's map.** Write a `SqlMapEngine` and pass it with its `readRow` and
  `checkLine` to `createSqlMapProvider`, as
  `sqliteMapProvider.ts` does. Register `databaseMap` for the provider in `providerRegistry.ts`.
- **Add a PostgreSQL finding.** Build it in `postgresqlMap.ts` with its `sql`, add its kind to
  `src/shared/databaseMap/databaseMap.ts`, and its action to `findingActions.ts`.
- **Change a catalog cap.** Edit `MAP_CAPS` or `CH_MAP_CAPS`. The gap's sentence reads the cap.
- **Change a check's bounds.** Edit `SCAN_ROWS` in `postgresqlScan.ts` or `CH_CHECK_ROWS`.

## Related

- [database-map](database-map.md): the tiers, the verdicts, the map providers, Delete Map
- [database-map-scan](database-map-scan.md): MongoDB's scan and its candidates
- [database-map-references](database-map-references.md): links and peeks in a SQL result
- [sqlite](sqlite.md): SQLite's map engine
- [clickhouse](clickhouse.md): the ClickHouse engine
