---
title: The provider catalog (the catalog service, the providerCatalog routes, pins, the cache)
type: module
covers:
  - src/sidecar/providers/catalog/providerCatalogService.ts @850ea6c9dc9e
  - src/sidecar/providers/mongodb/client/catalogClients.ts @9e33cceea5fe
  - src/sidecar/providers/mongodb/catalog/catalogReads.ts @cbec7905591f
  - src/sidecar/providers/mongodb/catalog/mongoCatalogModel.ts @00b9c9180edd
  - src/sidecar/providers/mongodb/catalog/catalogDescriptionReads.ts @435bd8289fe7
  - src/sidecar/providers/catalog/providerCatalog.ts @1f7fa954af3e
  - src/sidecar/providers/catalog/providerCatalogMongodb.ts @6211b9462dc1
  - src/sidecar/providers/catalog/providerCatalogCached.ts @039a546415c0
  - src/sidecar/providers/catalog/providerCatalogPins.ts @b2e42c884b5c
  - src/sidecar/providers/catalog/providerCatalogLog.ts @115d36601cdc
  - src/sidecar/providers/catalog/providerPinsModel.ts @e8efde36b75d
  - src/sidecar/providers/sql/catalog/sqlPinsRepository.ts @2da82ec2160c
  - src/sidecar/providers/postgresql/contract/postgresqlPinsRepository.ts @ced1e2ef6401
  - src/sidecar/providers/sql/catalog/sqlCatalogCache.ts @586c0ec3e2b4
  - src/sidecar/providers/sql/catalog/sqlCatalogCoverage.ts @b267a4acd4ca
  - src/sidecar/providers/postgresql/contract/postgresqlCatalogCache.ts @a6665fd3f227
  - src/shared/providers/catalogCoverage.ts @09cf03107b33
  - src/sidecar/sidebar/sidebarProjection.ts @c00a288a51b7
  - src/sidecar/mcp/tools/browsing/pinnedTools.ts @fb21dc6b4cc6
  - src/renderer/data/queries/catalog/sqlCachedObjects.ts @4d7b68c37d6f
edges:
  - {type: uses, target: providers.md}
  - {type: uses, target: storage.md}
  - {type: related, target: providers-catalog-postgresql.md}
  - {type: related, target: sidebar.md}
  - {type: related, target: ../flows/sidebar-tree-sync.md}
  - {type: tested-by, target: ../../src/sidecar/providers/catalog/__tests__/providerCatalogService.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/providerCatalog.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/catalog/__tests__/providerPinsModel.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/catalog/catalogPins.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/contract/__tests__/postgresqlCatalogCache.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/catalog/__tests__/providerCatalogCached.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/__tests__/sqlCachedCoverage.unit.test.ts}
last_verified: 2026-12-23
confidence: high
---

# The provider catalog

This page covers the catalog that the sidebar, the palette and MCP read. It covers the MongoDB catalog
service, the `providerCatalog` routes, pins, the SQL catalog cache and the palette's read of it.
The PostgreSQL catalog reads are on [providers-catalog-postgresql](providers-catalog-postgresql.md).
Read it before you change a refresh, a pin or what Ctrl+K lists.

The trap: the cache has one writer for each engine, and a write commits only after it checks that
it is still the newest listing of the current revision. A new write path that skips the check can
bring back rows of another server, or rows that a newer listing dropped.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/catalog/providerCatalogService.ts` | `ProviderCatalogService`: each refresh of the MongoDB cache. |
| `src/sidecar/providers/mongodb/client/catalogClients.ts` | `CatalogClients`: the shared MongoDB client of the refreshes. |
| `src/sidecar/providers/mongodb/catalog/catalogReads.ts` | `readDatabases`, `readCollections`, `readIndexes`, `collectionInfosFrom`. |
| `src/sidecar/providers/mongodb/catalog/mongoCatalogModel.ts` | `MongoCatalogModel`: the MongoDB cache's reads and commits. |
| `src/sidecar/providers/catalog/providerCatalog.ts` | `createProviderCatalogRouter`: the routes. |
| `src/sidecar/providers/catalog/providerCatalogMongodb.ts` | `mongodbCatalogRoutes`: the MongoDB listing and descriptions. |
| `src/sidecar/providers/catalog/providerCatalogPins.ts` | `pin`, `unpin` and `listPins`. |
| `src/sidecar/providers/catalog/providerPinsModel.ts` | `ProviderPinsModel`: the one pin writer. |
| `src/sidecar/providers/sql/catalog/sqlPinsRepository.ts` | `SqlPinsRepository`: the rows of `provider_pins` and a pin's state. |
| `src/sidecar/providers/sql/catalog/sqlCatalogCache.ts` | `SqlCatalogCache`: the one writer of a SQL engine's cache. |
| `src/sidecar/providers/sql/catalog/sqlCatalogCoverage.ts` | `coverageOf`: the palette's coverage of one parent. |
| `src/sidecar/providers/catalog/providerCatalogCached.ts` | `listCachedResources`, its cursor and `paletteHideOptions`. |

## The MongoDB catalog service

`ProviderCatalogService` owns each refresh of the MongoDB catalog cache, as
`runtime.catalogService`. Its callers are the `providerCatalog` routes, the MCP browsing tools, the
collection and index procedures, and the Database Map's sync in `src/sidecar/app.ts`. A refresh of
the databases, the collections or the indexes does these steps:

1. It registers one `sync` operation with the profile ID, through `withOperation`. A profile
   delete, a disconnect, an edit of the client and an MCP stop cancel it.
2. It takes the next generation of its listing. A newer refresh of the same listing aborts the
   reads of the older one, and the older caller then waits for the outcome of the newer one.
3. It reads through a lease of `CatalogClients`.
4. With no `await` between, it checks the generation, the abort signal and the pool's revision
   floor (`assertCurrent`). Then it commits through `MongoCatalogModel`.
5. It sends `providerCatalog:invalidate` for the listing, the one event of a committed listing.

- A failed or cancelled refresh writes nothing and sends nothing. The cache keeps what it had.
- The stop of an older caller's own operation ends its wait. If the newer refresh was stopped, the
  older one ends cancelled too.
- `refreshIndexes` of a collection that the cache does not hold lists the collections of its
  database first. The check comes before its own operation, so the footer shows no failed row.
- A stopped refresh is a cancel and not a failure. It throws `CatalogRefreshCancelledError` with
  the code `OPERATION_CANCELLED`. `trpc.ts` puts the code in `data.appCode`, and the sidebar reads
  it with `isRefreshCancelled` to show nothing.
- `refreshAfterWrite(connection, target)` is the refresh after a create, a drop, a rename or an
  index change. A refresh that does not commit marks the list `stale`, sends the event and logs
  the reason. It does not fail the write, because the write already ran.
- A refresh reads through a client of its own, and not through the pooled query client.
  `CatalogClients` keeps one client for each profile ID and client configuration key.
- Refreshes that overlap share the client, and the release of the last holder closes it. A failed
  open leaves no entry, so the next refresh opens a new client.
- `ProfileResources.dispose` calls `closeProfile` when the profile's generation ends, and the
  runtime calls `closeAll` at shutdown.
- An edit passes its revision as `below`. Only the clients of older revisions then close, so a
  refresh that opened a client at the new revision keeps it.

## What marks a MongoDB listing

- **`unverified`.** An edit that changes the server identity marks each catalog listing of the
  profile `unverified`, inside the transaction of the profile write. `changesServerIdentity` in
  `profileResources.ts` reads the columns from `IDENTITY_COLUMNS`.
- After the commit, `ProviderProfilesService` sends `connectionTree:invalidate`, so each window
  reads its listings again. An edit of a timeout or the result cap marks nothing.
- The mark also inserts an `unverified` row for each cached parent that has none. The cached rows
  stay, and the `MongoCatalogModel` reads leave them out until a refresh lists the parent again.
  The rows describe another server, so no read may show them.
- **`stale`.** `MongoCatalogModel.collectionWritten` is the call of the query executor, the
  imports, the copy and generate after a write. It marks the collections listing of the database
  `stale`, sends `providerCatalog:invalidate`, and marks the stored schema as changed.

## The providerCatalog routes

Each route reads the profile's provider first, through `providerOf`, which decodes nothing. It
then calls `requireProviderFeature` before any other work.

| Case | Answer |
|---|---|
| An unknown profile ID | `NOT_FOUND` |
| A provider that the build does not register | `PROVIDER_UNAVAILABLE` |
| A provider with no catalog feature | `CAPABILITY_UNAVAILABLE` |
| A PostgreSQL request for a profile of another engine | `BAD_REQUEST` |

`trpc.ts` answers the second and the third as `PRECONDITION_FAILED` with the code in `appCode`. A
MongoDB request for a profile of another engine gets the refusal of `mongodbOnlyRefusal`.

- **`listChildren`** takes the strict union of the MongoDB, PostgreSQL and ClickHouse requests. A
  SQL request names its `providerId`.
- A MongoDB `listChildren` returns one listing from the cache with its state and `listedAt`. With
  `refresh`, the catalog service lists the server first. The page is the whole listing, so read
  `listing.state` to tell a list that was not listed yet from an empty one.
- **`describe`** of a MongoDB database answers its stats and `collectionCount`. A collection has
  its type, each index, validation, stats, and the stored schema's field count, sample and age.
- A MongoDB `describe` reads the server only with `refresh` on a collection, which lists its
  indexes through `refreshIndexes`. A database with `refresh` answers `BAD_REQUEST`, because its
  lists refresh through `listChildren`.
- **`describeChildren`** answers the descriptions of one MongoDB listing from the cache only: the
  databases when `parent` is null, or the collections of one database. It makes one bulk read for
  each fact (`catalogDescriptionReads.ts`), so a list makes no read for each row.
- **`listCachedDatabases`** answers the cached databases of the PostgreSQL, ClickHouse or Redis
  profiles. The AI Access scope picker reads each database. With `filtered: true` the read leaves
  out what each profile's tree hides, for the palette.
- **`postgresqlStats`**, **`ddl`** and the SQL forms of `describe` are on
  [providers-catalog-postgresql](providers-catalog-postgresql.md).
- A read that reaches a server through a route writes one catalog row of the connection log
  (`loggedCatalog`). Such reads are a MongoDB refresh, the first page of a SQL refresh, and a
  `describe` with `log`. See [connection-log](connection-log.md).

## Pins

`ProviderPinsModel` is the one writer of pins. MongoDB pins are rows of `pinned_collections`. The
pins of PostgreSQL, ClickHouse, SQLite and Redis are rows of `provider_pins`, through one
`SqlPinsRepository` for each engine.

- A pin and its sidebar node commit in one transaction. The check for an existing pin is inside
  the same transaction.
- A pin that exists is returned with `created: false`, so a second pin of one object is not an
  error.
- The PostgreSQL pin rows are a required argument of `ProviderPinsModel`.
- `unpin(pinId)` removes the pin and its node in one transaction, offline too.
- **The ID.** A MongoDB pin's ID is a UUID. `postgresqlPinId` gives each other pin `pp:` and the
  SHA-256 of the profile ID and the locator key. Therefore a second pin of one object finds the
  first, and the same object in two profiles gives two pins.
- The prefix names the table for `unpin`, and the node type: `nodeTypeOf` in
  `sidebarProjection.ts` gives `pinned_resource` for a `pp:` item.
- The order of the pinned section is its node order. The `sort_order` of a pin row orders
  `listPins` and `pin_list`, and no drag in the sidebar changes it.
- A pin keeps its names or its locator, and no pin follows a rename. A profile delete removes the
  profile's pins by the foreign key, and their nodes with them.

### The pin routes

- `pin` takes `{ connectionId, locator }` with a MongoDB, PostgreSQL or ClickHouse locator. A
  PostgreSQL group or status row has no locator, so the strict input refuses it.
- A MongoDB database locator answers `BAD_REQUEST`: only a collection can be pinned. A PostgreSQL
  locator on a profile of another engine answers `BAD_REQUEST` too.
- The SQLite pin and the Redis key pin have their own procedures in `providerCatalogSqlite.ts`
  and `providerCatalogRedis.ts`. They call `pinSqlite` and `pinRedis` of the same model.
- `unpin` takes `{ pinId }` of either table, and answers `NOT_FOUND` for a pin that is gone.
  `listPins` answers each pin of each engine, MongoDB's first, and reads no server.
- A new MongoDB pin sends `pinnedCollections:added`, and its unpin sends
  `pinnedCollections:removed`. Each other engine's pin and unpin send `providerPins:changed` with
  the profile ID. A pin that existed sends nothing.
- The renderer unpins a collection by its names: the mutation reads `listPins` and sends the
  pin's ID. A pin that is already gone sends nothing, and the route's `NOT_FOUND` counts as done.
- `pinnedCollectionsQuery` keeps the MongoDB pins of `listPins`. `sqlPinsQuery` reads the others.

### The state of a pin

- `SqlPinsRepository.list` reads the engine's own rows and the cache of the profile's current
  revision. It reads no server.
- A pin is `available` when a live row holds the object. It is `unavailable` when a listing marked
  the row stale, or when a complete listing of its parent at that revision covers its kind and
  has no row of it. It is `unknown` in each other case.
- The second rule is needed after a profile edit, because a complete listing removes the rows of
  older revisions and no stale row is left.
- A listing with no `showSystem` covers no system schema or database (`isSystem`).
- A Redis key pin has no cached row. `markRedisKey` keeps its state in memory, from the
  inspector's read of the key, so a restart lists each Redis pin `unknown` again. It returns true
  only when the state changed, so the caller broadcasts one time.
- **MCP.** `pin_set` and `pin_list` in `pinnedTools.ts` use the same model, so MCP pins by the
  same rules. `pin_set` pins a PostgreSQL object by its locator, and refuses a database or a schema
  locator. `pin_list` answers the MongoDB pins and then the PostgreSQL pins with their state.

## The SQL catalog cache

`SqlCatalogCache` is the one writer of `provider_resources` and `provider_catalog_scopes`. It is
generic over its engine (`SqlCatalogEngine`): the provider ID, the parent kinds, the system place,
and how a stored row reads back as its item. `PostgresqlCatalogCache` and the caches of
ClickHouse, SQLite and Redis are that class with their engine, so the rules below hold for each.

- **A scope** is one listing of one parent with one filter: the parent's locator key, the kinds
  and `showSystem` (`filterOf`). Its row holds the listing generation, the coverage and the time
  the generation started. The coverage is `partial`, `complete` or `stale`.
- **A listing** writes through `beginListing`, `writePage` and `failListing`. Their rules are on
  [providers-catalog-postgresql](providers-catalog-postgresql.md), section "How a listing writes
  the cache", and they hold for each engine.
- **`markProfileStale`** marks each scope of the profile stale after DDL that Monghoul ran. A
  query can reach objects outside its parsed target, so no narrower set holds.
- **`readPage`** answers the rows of the scope at the current revision, with no stale row and,
  with `showSystem` off, no system schema. It also finds the rows that another listing of the
  parent wrote. `stateOf` answers `never` when no listing of the revision wrote the scope.
- The order is the name in SQLite's BINARY collation, the kind, then the OID that the row's metadata
  JSON keeps. `idx_provider_resources_order` holds that order, and the boundary is one row value, so
  a page starts in the index and sorts nothing. Without the index a large schema sorts at
  each page.

## The palette's read

`listCachedResources` takes `{ connectionId?, providerId?, kinds?, unfiltered?, cursor?,
pageSize }`. It is local only: it reads the cache, the profile list and each profile's tree
options, and it opens no client.

- With no `providerId`, or with `mongodb`, it is one read of the cached databases and collections
  of the MongoDB profiles (`MongoCatalogModel.cachedResources`). The rows are in the sidebar's
  order, with no unverified row. The cursor is a row offset, and `kinds` answers `BAD_REQUEST`.
- With `postgresql`, `clickhouse`, `sqlite` or `redis` it reads that engine's `SqlCatalogCache`.
  A `connectionId` of another engine answers `BAD_REQUEST`.
- **Rows.** `cachedResources` answers the rows of each profile's current revision, with no stale
  row, of the kinds asked for, in the order profile, name, kind, ID.
- **What it hides.** `paletteHideOptions` leaves out the system places of a profile whose tree
  hides them: PostgreSQL's `information_schema` and `pg_` schemas, and ClickHouse's system
  databases. The engine names the place (`systemPlace`) as SQL over the stored locator JSON.
- A PostgreSQL or ClickHouse profile's database filter leaves out the rows and the parents of
  the databases it hides. It does not hide the profile's own database, which `databaseOf` reads
  with no secret read. Without that rule the default tree's `postgres` has no listed parent.
- A profile's child rules leave out the children they hide, with every row under them
  (`sql/catalog/sqlCatalogHide.ts`). The engine names the locator field of each depth (`childPlaces`).
  PostgreSQL's database names its schemas and a schema its relations, never its routines or types,
  whose names a table's can share. ClickHouse's database names its objects.
- `unfiltered: true` reads each place, for the connection form's database suggestions.
- **Coverage.** The first page carries one entry for each known parent, 2,000 at most
  (`COVERAGE_LIMIT`), then `coverageTruncated`. A parent is a profile's `root`, a scope's parent,
  or a cached row of the engine's `parentKinds`.
- A parent's state is the coverage of each kind that the profile's own tree lists there
  (`listedKindsOf`). A kind with no scope is `never`. The parent is the worst of its kinds, in the
  order `partial`, `stale`, `never`, `complete`. `missing` names the kinds no listing covered.
  The state is `empty` when each kind is complete and none holds a live row.
- A PostgreSQL schema lists its relation kinds, and its other kinds only when the tree shows all
  object types. ClickHouse lists each group of a database, and SQLite each kind of its file.
- A scope of a kind that the tree does not list counts for nothing. A listing without the system
  places does not count for a `root` or `database` parent while the tree shows them.
- **The cursor** is base64url JSON `{ v, o, s, f }`: the offset, the engine's snapshot, and a hash
  of the request, the profiles' revisions and what they hide. It is not signed, because a forged
  cursor reads only local rows that the caller can read.
- The snapshot is `<process mark>:<count>`, a module-level count of the engine's cache writes:
  `beginListing`, a changing or last `writePage`, `failListing` and `markProfileStale`.
- A cursor of another snapshot or hash answers `BAD_REQUEST` with `CATALOG_TOKEN_INVALID` and "The
  cached catalog changed. Read it again." The palette then reads from the first page.
- **Events.** A page that changed the cache sends `providerCatalog:invalidate`.
- `providerCatalog:coverage` with `{ connectionId }` tells of a change with no changed row. Such a
  change is a failed or cancelled PostgreSQL or ClickHouse listing, a last page of theirs that changed
  no row, and each SQLite listing. A write of a connection's tree options sends it too, because the
  read leaves out what the options hide.
- On `providerCatalog:coverage` the renderer invalidates `cachedSqlObjectsQuery`, which pages the
  rows of the SQL engines for Ctrl+K, and `paletteDatabasesQuery`. The second reads
  `listCachedDatabases` with `filtered: true`, for the palette's Redis rows and connection preview.

## How to change the common things

- **Add a caller of a MongoDB refresh.** Call `runtime.catalogService`. Use `refreshAfterWrite`
  after a write, so that a failed refresh marks the list stale and does not fail the write.
- **Add a SQL engine to the cache.** Write its `SqlCatalogEngine` as `postgresqlCatalogCache.ts`
  does. Add it to `SQL_ENGINES` in `providerCatalogCached.ts`, and give `listedKindsOf` its kinds.
- **Add a pin for an engine.** Write its `SqlPinEngine`. Add a pin method to `ProviderPinsModel`
  that writes the pin and its node in one transaction, as `pinClickhouse` does, and list its pins
  in `listPins`.
- **Add a cache write.** Call `#wrote()` in `SqlCatalogCache`, so that the palette's cursor sees
  the change. Send `providerCatalog:coverage` when no row changed.

## Related

- [providers](providers.md): the map of the provider pages
- [providers-catalog-postgresql](providers-catalog-postgresql.md): the PostgreSQL catalog reads
- [providers-runtime](providers-runtime.md) and [providers-profiles](providers-profiles.md)
- [sidebar](sidebar.md) and [sidebar-tree-sync](../flows/sidebar-tree-sync.md): the tree
- [mcp](mcp.md) and [redis-key-browser](redis-key-browser.md): other callers of the pin model
