---
title: ClickHouse catalog (the tree's listings, the details, pins and the Database Map)
type: module
covers:
  - src/sidecar/providers/clickhouse/catalog/clickhouseCatalog.ts @a9469021a0b9
  - src/sidecar/providers/clickhouse/catalog/clickhouseCatalogSql.ts @02f160fa09e3
  - src/sidecar/providers/clickhouse/catalog/clickhouseDescribe.ts @4ae8deb3483d
  - src/sidecar/providers/clickhouse/catalog/clickhouseMapCatalog.ts @d7d7b558febe
  - src/sidecar/providers/clickhouse/transfer/clickhouseTableExport.ts @aae1a280b72b
  - src/sidecar/providers/clickhouse/catalog/clickhousePinsRepository.ts @ba72b7930944
  - src/sidecar/providers/clickhouse/catalog/clickhouseCatalogCache.ts @cb31a07008ea
  - src/sidecar/providers/clickhouse/catalog/clickhouseLocator.ts @3ed70a3a49be
  - src/sidecar/providers/clickhouse/run/clickhouseSqlAdapter.ts @d5eb6c6a3667
  - src/sidecar/providers/sql/catalog/backgroundDescribe.ts @078d581b1cd1
  - src/sidecar/providers/sql/catalog/sqlDescriptionStore.ts @542707646486
  - src/sidecar/databaseMap/sql/clickhouseMap.ts @a810acbc9531
  - src/shared/providers/clickhouse/clickhouseCatalog.ts @2c9e6e0964c0
  - src/shared/providers/clickhouse/clickhouseLocator.ts @37f5874b5ed8
  - src/shared/providers/clickhouse/clickhouseQuote.ts @bf33cf8e2b6c
  - src/renderer/features/sqlQuery/providerQuery.target.ts @d277b22ded67
edges:
  - {type: uses, target: clickhouse.md}
  - {type: uses, target: clickhouse-transport.md}
  - {type: related, target: providers-catalog.md}
  - {type: related, target: database-map.md}
  - {type: related, target: ../flows/mcp-v2-catalog.md}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/catalog/__tests__/clickhouseCatalog.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/catalog/__tests__/clickhouseCatalogPaging.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/catalog/__tests__/clickhouseCatalogReads.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/catalog/__tests__/clickhouseFlow.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/catalog/__tests__/clickhouseMapReads.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/catalog/clickhouseCatalog.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/catalog/clickhouseBrowse.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/catalog/clickhouseMap.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# ClickHouse catalog

This page covers what the sidecar lists and describes for a ClickHouse profile. It holds the
databases and their objects in the tree, an object's details, Browse and pins. It also holds the
Database Map's reads and the draft's list of databases.

The trap: a name that is not UTF-8 or holds a NUL has no row, but the reader still answers it with
its bytes. A change that drops the row before the boundary moves makes such a name end a listing
early.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/clickhouse/catalog/clickhouseCatalog.ts` | `ClickhouseCatalog`: the listings, `describe`, `storedBrowse`, `databaseFacts`, the map's reads. |
| `src/sidecar/providers/clickhouse/catalog/clickhouseCatalogSql.ts` | `readCatalog`, `readCatalogTable`, the SQL of `system.databases` and `system.tables`. |
| `src/sidecar/providers/clickhouse/catalog/clickhouseDescribe.ts` | The details, `materializedViewTarget`, `flowNames`. |
| `src/sidecar/providers/clickhouse/catalog/clickhouseMapCatalog.ts` | The reads of the shared SQL map provider. |
| `src/sidecar/providers/clickhouse/catalog/clickhousePinsRepository.ts` | The SQL pin rows with ClickHouse's locator. |
| `src/shared/providers/clickhouse/clickhouseQuote.ts` | `quoteClickhouseIdentifier` and `clickhouseBrowseSql`. |

## The listings

- `ClickhouseCatalog` lists on the cache, tokens and operations of PostgreSQL's catalog. The root
  lists the databases. A database lists the kinds the request names: tables, views, materialized
  views and dictionaries. The tree asks for each kind in its own listing.
- There is no schema level, so the tree draws a database's objects in one flat list, as it draws
  PostgreSQL's schema.
- A cached read reads no secret and sends no request. A refresh page reads the server under a `sync`
  operation, so a delete, a disconnect, a client-key edit and Stop end it. It writes the page into
  the cache in one transaction.
- The kind comes from the engine (`kindOfEngine`), and a temporary table is left out.
- A database the user may not see lists nothing on the server, so the catalog answers that it is
  missing.

## The SQL of a catalog read

- `clickhouseCatalogSql.ts` reads `system.databases` and `system.tables`. Each value is a query
  parameter (`{name:String}`), so no name reaches the statement text. A `readonly = 1` user may
  send parameters too.
- `catalogSettings` sends `readonly = 2`, a time limit, `timeout_overflow_mode = throw` and
  `format_display_secrets_in_show_and_select = 0` when the user may set them. `throw` keeps a
  profile's `break` from ending a read with an answer that looks whole.
- The time limit is the profile's query limit, at most 30 s (`CATALOG_READ_LIMIT_MS`).
- A settings constraint (452) reads again with no setting, and the server's own limits hold.

## Pages

- The paging is by keyset in byte order. ClickHouse orders a String by its bytes, as SQLite's
  BINARY collation does, so the server's pages and the cache's pages agree.
- A token's boundary is the name and the kind, with OID `0`, because ClickHouse has no OID. The
  SQL compares the name's bytes (`unhex()`).
- A name that is not UTF-8 or holds a NUL is left out, because no locator or quoted name could
  stand for it. The reader still answers its row with the name's bytes as hex.
- The catalog reads on after such a row until the page is full, so such a name does not end
  a listing.

## System databases

- `CH_SYSTEM_DATABASES` are hidden unless `showSystem`. The profile's own database is not
  hidden: its row says that it is no system database, so a cached read keeps it too.

## The details

- `clickhouseDescribe.ts` reads the object and its columns from `system.tables` and
  `system.columns`, which each user reads for the objects it may see.
- The skip indexes, the projections and a dictionary's state need a grant that many users lack. A
  refused one is a section with its reason, and the rest still shows.
- The definition is cut at 1 MiB (`CH_DEFINITION_CAP_BYTES`). The server writes a dictionary
  source's password as `[HIDDEN]`.
- `describe` stores the object's Browse part only (`provider_descriptions`) and not the
  CREATE text. A failed store does not fail the describe.

## The data flow

- A materialized view's sources come from the server's `dependencies_*`, and its target from its
  `TO` (`materializedViewTarget`). The reader takes a quoted name's escapes.
- `TO INNER UUID` and no `TO` mean that the view keeps its rows in its own inner table. A text that
  does not read names no target.
- A table lists the views that read it.
- Each list reads name pairs as values, leaves out a name that is not UTF-8 or holds a NUL, and
  says "and more" past its first 100 (`flowNames`).

## Browse

- Browse's statement is ``SELECT * FROM `db`.`name` LIMIT 100`` (`clickhouseBrowseSql`), quoted with
  `quoteClickhouseIdentifier`.
- Browse waits for no describe. It opens the stored statement, or the one from the locator, at once.
  A describe in the background stores the Browse part again for the next Browse. It does not run
  while one runs for the object, or when the stored part is younger than 60 seconds
  (`RECENT_DESCRIBE_MS`).

## Pins and MCP

- `ClickhousePinsRepository` is the SQL pin rows with ClickHouse's locator. A pin's ID has the
  `pp:` prefix of each SQL engine's pin.
- MCP serves the catalog through `resource_list`, `resource_describe`, `workspace_open` and
  `workspace_update`. See [mcp-v2-catalog](../flows/mcp-v2-catalog.md).

## The Database Map

- `ClickhouseCatalog.readMap`, `readRow` and `checkLine` give the shared SQL map provider its
  reads (`clickhouseMapCatalog.ts`). `readCatalogTable` is `readCatalog` with the answer's names
  and types.
- A row with a value that is not UTF-8 also holds its `bytes`, so the map's row read gives the
  grid's bytes cell.
- A map read that must keep a row limit (`max_rows_to_read`) and a time limit does not run without
  them. For a `readonly = 1` user, or when a constraint refuses one, it throws
  `UnboundedReadError`.
- Each map read has its own `query_id`, and a Stop sends its KILL and closes the request at once.
- The map has Likely lines only, because ClickHouse has no foreign keys. The rules are on
  [database-map](database-map.md).

## The draft's databases

- `createDraftTarget` lists the profile's databases from the engine's cached catalog listing,
  which the sidebar fills. Nothing reaches the server.
- A move of a draft to another profile keeps the database unless a complete listing of that
  profile lacks it (`databaseNamesOf`). The hidden system databases count as listed.
- Completion offers the tables, views, materialized views and dictionaries of the draft's
  database from the same cache, the database names, and the Browse table's columns from its
  description.

## The export's table list

`listTables` in `clickhouseTableExport.ts` reads `system.tables` for Export Database: no
dictionary, no temporary table and no `.inner` table. A name that is not UTF-8 has no row.

## How to change the common things

- **List a new object kind.** Add it to `CLICKHOUSE_OBJECT_KINDS` and `kindOfEngine` in
  `src/shared/providers/clickhouse/clickhouseLocator.ts`, and to the sidecar's strict
  `clickhouseLocatorSchema`. Two copies of the engine rule follow: `KIND_OF_ENGINE` in the catalog
  SQL and `kindOf` in the map's reads. Give the tree its group in `CLICKHOUSE_OBJECT_GROUPS`.
- **Add a details section.** Read it in `describeObject`. Show a refused grant as a section with its
  reason, and do not fail the describe.
- **Read a new catalog column.** Keep each value a query parameter, and send the read through
  `readCatalog` so it gets `catalogSettings`.

## Related

- [clickhouse](clickhouse.md): the map of the ClickHouse pages
- [providers-catalog](providers-catalog.md): the shared catalog cache and tokens
- [database-map](database-map.md): the map's rules
- [sidebar](sidebar.md): the tree that draws the listings
