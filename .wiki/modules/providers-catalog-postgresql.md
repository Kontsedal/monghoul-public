---
title: The PostgreSQL catalog (listings, page tokens, descriptions, Browse and the CREATE text)
type: module
covers:
  - src/sidecar/providers/postgresql/catalog/postgresqlCatalog.ts @f177d8bfa284
  - src/sidecar/providers/postgresql/catalog/postgresqlCatalogSql.ts @71bf0505d1fb
  - src/sidecar/providers/catalog/catalogTokens.ts @d7f197d78bb0
  - src/sidecar/providers/postgresql/contract/postgresqlCatalogSchema.ts @75a61ded78cf
  - src/shared/providers/postgresql/postgresqlCatalog.ts @40e78628f60c
  - src/sidecar/providers/postgresql/catalog/postgresqlDescribe.ts @c2b367b5b3ec
  - src/shared/providers/postgresql/postgresqlDescription.ts @8b69d51b7d43
  - src/sidecar/providers/catalog/providerCatalogDdl.ts @2b4b64ba4e2c
  - src/sidecar/providers/postgresql/catalog/postgresqlDdlReads.ts @5b2077db7c75
  - src/shared/providers/postgresql/postgresqlDdl.ts @aa1ae918663a
  - src/sidecar/providers/sql/catalog/backgroundDescribe.ts @078d581b1cd1
  - src/sidecar/providers/sql/catalog/sqlDescriptionStore.ts @542707646486
  - src/sidecar/providers/sql/writes/sqlWriteEffects.ts @d93d1d9cd4a4
  - src/renderer/features/modals/catalog/catalogDetails/ddlSection.tsx @428c8f6c4859
  - src/renderer/features/modals/catalog/postgresqlDetailsModal/sections.tsx @1d480a672fb1
edges:
  - {type: uses, target: providers-catalog.md}
  - {type: uses, target: providers.md}
  - {type: related, target: postgresql-driver.md}
  - {type: related, target: postgresql-reads.md}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/catalog/catalogListings.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/catalog/catalogCache.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/catalog/catalogDescribe.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/catalog/catalogDdl.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/catalog/__tests__/catalogTokens.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/catalog/__tests__/postgresqlDescribe.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/postgresql/__tests__/postgresqlDdl.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The PostgreSQL catalog

This page covers what `PostgresqlCatalog` reads from a PostgreSQL server for the tree and the
details window. It reads the paged listings, their tokens, an object's description, the Browse text
and the CREATE text of a relation. The cache that the listings write is on
[providers-catalog](providers-catalog.md). Read it before you change a listing, a description or
the Browse text.

The trap: a description must have no side effect on the server. Each statement reads the system
catalogs or a `pg_get_*` function. It calls no routine, no `nextval` and no `REFRESH`.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/postgresql/catalog/postgresqlCatalog.ts` | `PostgresqlCatalog`: `listChildren`, `describe`, `ddl`, `stats`, `storedBrowse`. |
| `src/sidecar/providers/postgresql/catalog/postgresqlCatalogSql.ts` | The listing statements, `schemaSources`, `compareRows`, `schemaAccess`. |
| `src/sidecar/providers/catalog/catalogTokens.ts` | `CatalogTokens`: the signed page tokens. |
| `src/sidecar/providers/postgresql/contract/postgresqlCatalogSchema.ts` | `postgresqlCatalogRequestSchema` and the page schema. |
| `src/sidecar/providers/postgresql/catalog/postgresqlDescribe.ts` | `describeResource`, `definitionOf`, `capDefinition`, `capText`. |
| `src/shared/providers/postgresql/postgresqlDescription.ts` | `PostgresqlResourceDescription`, `browseQuery` and the caps. |
| `src/sidecar/providers/catalog/providerCatalogDdl.ts` | The `ddl` route and the PostgreSQL route errors. |
| `src/sidecar/providers/postgresql/catalog/postgresqlDdlReads.ts` | `readRelationDdl`: the facts of a relation's CREATE text. |
| `src/shared/providers/postgresql/postgresqlDdl.ts` | `buildPostgresqlDdl`, `DDL_HEADER`, `DDL_LEFT_OUT`. |
| `src/sidecar/providers/sql/catalog/backgroundDescribe.ts` | `createBackgroundDescribe`: Browse's describe in the background. |

## The listing request

- The PostgreSQL request of `providerCatalog.listChildren` carries `providerId: 'postgresql'`, a
  parent, `pageSize`, `refresh`, `showSystem`, an optional `nextToken`, and an optional `kinds`.
- The parent is `null` for the databases, a database locator for its schemas, or a schema locator
  for its objects.
- `pageSize` is 1 to 500 (`PG_CATALOG_PAGE.max`). Only a schema listing takes `kinds`, and they
  must be sorted with no repeat.
- The page holds the items, `nextToken`, `observedAt`, `complete`, `coverage`, `listedAt`, and
  `listingError` for a refused database listing.
- `refresh: false` reads the cache only. It reads the profile's revision with `revisionOf` and no
  secret, so a profile that saves no password shows its cache before any prompt.
- `refresh: true` reads the whole target, lists the server and writes the page into the cache.

## How a refresh page reads the server

- A page reads on a metadata client of the profile's generation: the databases on the profile's
  own database, the schemas in the parent database, or the objects of a schema. The expansion of
  one database connects to that database only.
- `postgresqlCatalogSql.ts` holds the statements, with bound parameters only.
- Each statement reads in the order of the name's UTF-8 bytes (`convert_to(name, 'UTF8')`), then
  the kind, then the OID. It starts after the page boundary and reads `pageSize + 1` rows.
- A schema page runs one statement for each catalog family that a requested kind needs:
  relations, sequences, routines and types. The statements run in turn on the one client, because
  a client runs one statement at a time.
- The page merges the rows with `compareRows` and keeps `pageSize`. A failed source fails the
  page, so no partial mixed page goes out.
- The metadata client reads each value as text (`identityTypes`). Therefore a statement casts a
  boolean or a JSON value to text, and the listing parses it.

### What a row needs to show

| Row | Privilege |
|---|---|
| A database | CONNECT |
| A schema | USAGE |
| A relation | SELECT on the table or on any column |
| A sequence | USAGE, SELECT or UPDATE |
| A routine | EXECUTE |
| A type | USAGE |

- A template database and one that allows no connection are not listed.
- `has_sequence_privilege` is inside a `CASE` on `relkind`. The planner can test it on other
  relations first, and it raises an error for those.
- A routine's input types come from `proargtypes` in order, by namespace and name. It holds no
  OUT parameter. Aggregates and window functions are not listed.
- `information_schema` and the `pg_` schemas show only with `showSystem`.

### Refusals

- A schema listing checks the schema first (`schemaAccess`). A schema with no USAGE answers
  `FORBIDDEN` with `CATALOG_ACCESS_DENIED`. A schema that does not exist answers `NOT_FOUND` with
  `CATALOG_NOT_FOUND`. So a denied list does not look like an empty one.
- `connectRefusal` maps a refused connect. The code `42501` answers `CATALOG_ACCESS_DENIED`, and
  `3D000` (no such database) answers `CATALOG_NOT_FOUND`.
- A database statement that the server refuses with `42501` on the first page answers a page with
  the profile's own database only, and a `listingError` that says why. The page writes no row and
  marks its scope stale, because the cache cannot tell that the other databases are gone.
- A profile whose revision changed during the page answers `CONFLICT`. Therefore a policy edit lets
  the page read on and refuses its write.

## How a listing writes the cache

`SqlCatalogCache` holds these rules, so they hold for the listings of each SQL engine.

- **`beginListing`**, on the first page, starts the next generation of the scope with `partial`
  coverage. Its start time is later than each start that the store holds, so a restart with an
  earlier clock keeps the order.
- **`writePage`** writes one page in one transaction, after two checks. The profile must still
  have the listing's revision, else it throws `StaleProfileRevisionError`. The listing must still
  be its scope's generation, else it throws `ListingSuperseded`.
- **The observation time decides.** A row's `observed_at` is the start of the last listing that
  observed it, seen or pruned. A listing does not change a row that a listing started after it
  observed. Therefore an older mixed listing cannot bring back a view that a newer Views listing
  dropped.
- **The last page** marks stale the rows of its kinds that it did not see and that were observed
  before it started. It stamps them with its start, removes the rows of other revisions, and marks
  the scope `complete`.
- A page that changes rows marks stale each older complete scope of the same parent that has a
  kind in common, because that scope no longer describes the rows.
- **`failListing`** writes no row and marks the scope of a failed or stopped listing `stale`. The
  cached rows stay.
- Each refresh page runs as a `sync` operation of the profile. A delete, a disconnect, an edit of
  the client and Stop cancel it with `OPERATION_CANCELLED`.
- A listing that a newer one superseded finds out before it reads the server (`isCurrent`). It
  answers `BAD_REQUEST` with `CATALOG_TOKEN_INVALID` and "A newer listing of this catalog list
  started. List it again."
- A failed or a stopped page calls `failListing` and sends `providerCatalog:coverage`.
- A page that changed the cache sends `providerCatalog:invalidate` with `{ connectionId, listing:
  'postgresql', parentKey }`. `serverPush.catalog.ts` then invalidates each
  `postgresqlListingQuery` entry.
- A last page that changed no row sends `providerCatalog:coverage`, because it set the coverage.

## Page tokens

- `CatalogTokens` signs a token with HMAC-SHA256 under a key that the sidecar makes at start.
  Therefore each older token is refused after a restart.
- The token binds the profile, its configuration revision, the parent's locator key, the kinds
  and `showSystem`. It holds the listing's ID, the boundary of the last item, and its expiry.
- A token lasts 10 minutes (`CATALOG_TOKEN_TTL_MS`).
- A refresh listing's ID is `g<generation>.<start>`. A cached read's ID is `cache`. A token
  continues only a listing of its own mode.
- A changed, foreign, older-revision or expired token answers `BAD_REQUEST` with
  `CATALOG_TOKEN_INVALID`, and the caller lists again.
- A token gives no access. The route checks the profile and its catalog feature first.

## Descriptions

`providerCatalog.describe` takes `{ connectionId, providerId: 'postgresql', locator }` for a schema
object. A database or a schema locator fails the input check. `PostgresqlCatalog.describe` reads
on a metadata client of the object's database, in a read-only transaction, with no cache and no
operation row.

`describeResource` checks the schema first. It then resolves the object by its exact schema, name
and kind, and a routine by its input types in order. The answer is a union by kind.

- **A relation** has its columns with type, nullability, default, identity, generated kind and the
  role's SELECT, INSERT and UPDATE. A dropped column is left out.
- It has the primary key, and the unique keys that can serve as row identity: valid, ready, not
  partial, with plain key columns. Each has `nullable`, `nullsNotDistinct` and `deferrable`.
- It has the indexes with their key entries (null for an expression) and INCLUDE columns, the
  constraints, and the foreign keys in key order. A NOT NULL row on PostgreSQL 18 is `not-null`.
- A foreign key to a partitioned table is one key. PostgreSQL keeps a row for each partition of
  the target, and the read leaves those out.
- It has inheritance, the partition parent, persistence, the role's DELETE, a view's definition,
  a materialized view's `populated`, and `browse`.
- A column has `enumLabels` for an enum or a domain over one, with 500 labels at most
  (`PG_ENUM_LABELS_MAX`). An enum with more has none. The relation and a column have an
  optional `comment`, for the SQL editor's hover.
- **`stats`** holds `reltuples` as `estimatedRows`, `pg_total_relation_size` as `totalBytes`, and
  `pg_indexes_size`. A partitioned table sums its leaves through `pg_partition_tree`. A view and a
  foreign table have nulls. The details header shows "about N rows" and the sizes.
- The size functions lock the relation. For this reason `sizesOf` reads them under a savepoint with
  a 500 ms lock wait and rolls it back. A table that another session holds describes with null
  sizes.
- **A sequence** has the settings from `pg_sequence` as exact decimal text. Its value is not read.
- **A routine** has the identity signature, the arguments, the result, the language, volatility,
  security definer, strictness and the definition.
- **A type** has an enum's labels in `enumsortorder`, a domain's base type, default, NOT NULL and
  constraints, or a composite's fields with no dropped attribute.
- A describe of a relation stores its Browse part in `provider_descriptions`. The store does not
  fail the describe.

### Definitions and text caps

- `definitionOf` reads a definition under a savepoint. A refusal gives an unavailable section,
  and the rest of the description stays.
- `capDefinition` caps a definition at 1 MiB of UTF-8 on a character boundary, with `truncated`.
  The server's `left` and `length` count characters, so the sidecar checks the bytes again.
- `capText` cuts each other text of the server at 8,192 characters (`PG_DESCRIPTION_TEXT_CAP`)
  with `…`: a default, a comment, an index or constraint definition, a routine's signature.
- `pg_get_viewdef` holds ACCESS SHARE on a view's relations until the transaction ends. Behind an
  ACCESS EXCLUSIVE lock the definition waits for the statement limit and is then unavailable.

### Refusals of a description

- These answer `FORBIDDEN` with `CATALOG_ACCESS_DENIED`. They are a relation the role reads no column
  of, a sequence with no USAGE, SELECT or UPDATE, a routine with no EXECUTE and a type with no USAGE.
- An object that does not exist answers `NOT_FOUND` with `CATALOG_NOT_FOUND`.
- A refused or missing database answers as a listing does, and a stale revision is `CONFLICT`.
  `postgresqlCatalogOf` and `postgresqlCatalogRouteError` serve `describe`, `ddl` and the listings.

## Browse

- `browseQuery` builds `SELECT "col", ... FROM "schema"."name"` from the readable columns. It adds
  `ORDER BY` the primary key only when each key column is readable. It adds no LIMIT.
- `quoteIdentifier` doubles an inner quote.
- A relation with no column, one with no readable column, and a materialized view with no data
  make Browse unavailable with a reason.
- A Browse opens the stored part (`storedBrowse`), which reads no secret and no server. With none
  stored, or with a stored part that says Browse is unavailable, it opens `SELECT * FROM
  "schema"."name"`, so the run gives the server's reason.
- `createBackgroundDescribe` then describes the object in the background. It runs one describe of
  an object at a time, and none while the stored part is under a minute old.
- DDL that Monghoul runs removes the profile's stored parts (`sqlWriteEffects`). A maintenance
  command such as VACUUM or ANALYZE keeps them.

## The CREATE text of a relation

- `providerCatalog.ddl` answers `{ text, truncated }` for a table, a view, a materialized view or
  a foreign table. ClickHouse's text is its description's `create_table_query`.
- `readRelationDdl` reads the header, the local columns, the local constraints, the indexes that
  no constraint owns and the comments, as `describe` reads. `buildPostgresqlDdl` writes the text.
- A NOT VALID constraint and a partition's constraints come after the CREATE as `ALTER TABLE ...
  ADD CONSTRAINT`, because CREATE TABLE takes neither.
- A foreign partition names its server. A partition keeps its persistence and options. A
  temporary table and a temporary view name no schema, and a temporary view stays TEMPORARY.
- A view whose definition the server does not give has no CREATE text. The read fails with the
  reason.
- The text starts with `DDL_HEADER`, which names what the text leaves out (`DDL_LEFT_OUT`). That is
  the owner, grants, triggers, row-level security, the sequences that defaults use, identity sequence
  options, the tablespace and the access method, and storage and statistics settings.
- The text is cut at the definition cap.
- The details window of a relation has the tabs Structure and Definition. The Definition tab
  holds a view's query and the "CREATE text" section of `ddlSection.tsx`, with Copy. The shared
  controller reads the text after the description, so a refused
  object fails one time.

## How to change the common things

- **Add a listed kind.** Add its statement and its source to `schemaSources` in
  `postgresqlCatalogSql.ts`, and its metadata to `postgresqlCatalogSchema.ts`. Add a seed object
  and a case in `tests/integration/providers/postgresql/catalog/catalogListings.integration.test.ts`.
- **Add a fact to a description.** Add the field to `postgresqlDescription.ts` and read it in
  `postgresqlDescribe.ts` from the system catalogs only. Cut a text of the server with `capText`.
- **Add a clause to the CREATE text.** Read the fact in `postgresqlDdlReads.ts`, write it in
  `buildPostgresqlDdl`, and take it out of `DDL_LEFT_OUT`. The live round trip in
  `catalogDdl.integration.test.ts` drops the relations and runs the texts. It then checks that each relation
  describes as before.
- **Prove no side effect.** `catalogDescribe.integration.test.ts` compares `pg_stat_user_functions` before and
  after each described routine. It also checks a sequence's `last_value` and that an unpopulated
  materialized view stays unpopulated.

## Related

- [providers-catalog](providers-catalog.md): the routes, the cache, pins and the palette's read
- [providers](providers.md): the map of the provider pages
- [postgresql-connections](postgresql-connections.md): the contexts and the metadata client
- [postgresql-driver](postgresql-driver.md): the driver under the metadata client
- [postgresql-reads](postgresql-reads.md): the run of the Browse text
- [clickhouse](clickhouse.md): ClickHouse's catalog and its CREATE text
