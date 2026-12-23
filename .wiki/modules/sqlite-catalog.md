---
title: SQLite catalog (the file's objects, the catalog routes, the pins and the tree in the sidebar)
type: module
covers:
  - src/shared/providers/sqlite/sqliteLocator.ts @a4d17f0362c0
  - src/shared/providers/sqlite/sqliteCatalog.ts @0db247d48a16
  - src/shared/providers/sqlite/sqliteNavigation.ts @88b17833292f
  - src/shared/providers/sqlite/sqliteQuote.ts @73b63d586dd1
  - src/sidecar/providers/sqlite/catalog/sqliteLocator.ts @b68e762b95ad
  - src/sidecar/providers/sqlite/catalog/sqliteCatalog.ts @0faca5ad7192
  - src/sidecar/providers/sqlite/catalog/sqliteCatalogService.ts @decb8ce4109e
  - src/sidecar/providers/catalog/providerCatalogSqlite.ts @af0cfff2b115
  - src/sidecar/providers/sqlite/catalog/sqliteCatalogCache.ts @628ffeb574d7
  - src/sidecar/providers/sqlite/catalog/sqlitePinsRepository.ts @1ceb070bdb8c
  - src/renderer/data/queries/catalog/sqliteCatalog.ts @6b189b8e1dfb
  - src/renderer/features/sidebar/providerTrees/sqlite/sidebar.sqliteNavigation.ts @201b07325739
  - src/renderer/features/sidebar/providerTrees/sqlite/sidebar.sqliteRows.ts @aadbc9617ec9
  - src/renderer/features/sidebar/providerTrees/sqlite/sidebar.sqliteTree.ts @9b377f9f8da8
  - src/renderer/features/sidebar/menu/sidebar.sqliteMenu.ts @58aa20ff57cc
  - src/renderer/features/sidebar/menu/sidebar.sqliteMenuActions.ts @5dc5a46379ed
  - src/renderer/features/modals/catalog/sqliteDetailsModal/sqliteDetailsModal.controller.ts @43504f5ab549
  - src/renderer/features/modals/catalog/sqliteDetailsModal/sections.tsx @ae7b7e62cb24
edges:
  - {type: uses, target: sqlite.md}
  - {type: uses, target: sqlite-host.md}
  - {type: related, target: sqlite-queries.md}
  - {type: related, target: sidebar.md}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/catalog/sqliteCatalog.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/catalog/sqliteCatalogRoutes.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/providerTrees/sqlite/__tests__/sidebar.sqliteNavigation.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/menu/__tests__/sidebar.sqliteMenu.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/providerTrees/sqlite/__tests__/sidebar.sqlitePreview.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# SQLite catalog

This page covers what Monghoul reads about the objects of a SQLite file. That is the locator, the
two catalog reads, the routes with their cache and the pins. It is also the tree in the sidebar with
its menus and its details window. A statement's run is on [sqlite-queries](sqlite-queries.md).

The trap: one listing holds the whole file, with no pages and no parent. The shared
providerCatalog procedures take paged inputs, so SQLite has its own procedures and its own query
definitions. Do not route a SQLite listing through the shared ones.

## Where the code is

| File | What it holds |
|---|---|
| `src/shared/providers/sqlite/sqliteLocator.ts` | `SqliteLocator`, its kinds and `sqliteLocatorKeyText`. |
| `src/sidecar/providers/sqlite/catalog/sqliteLocator.ts` | `sqliteLocatorSchema` and `sqliteLocatorKey`. |
| `src/sidecar/providers/sqlite/catalog/sqliteCatalog.ts` | `readSqliteObjects`, `describeSqliteObject` and `SqliteObjectMissingError`. |
| `src/sidecar/providers/sqlite/catalog/sqliteCatalogService.ts` | `SqliteCatalog`: the listing with the cache, and a describe. |
| `src/sidecar/providers/catalog/providerCatalogSqlite.ts` | The four SQLite procedures of the providerCatalog router. |
| `src/sidecar/providers/sqlite/catalog/sqliteCatalogCache.ts` | The SQL catalog cache with SQLite's items. |
| `src/sidecar/providers/sqlite/catalog/sqlitePinsRepository.ts` | The SQL pin rows with SQLite's locator. |
| `src/shared/providers/sqlite/sqliteNavigation.ts` | The row IDs, the pin ID, `SQLITE_KIND_ORDER` and the Reveal path. |
| `src/shared/providers/sqlite/sqliteQuote.ts` | `quoteSqliteName` and `sqliteBrowseSql`. |
| `data/queries/catalog/sqliteCatalog.ts` | The listing query and the three describe queries. |
| `features/sidebar/providerTrees/sqlite/sidebar.sqliteNavigation.ts` | The navigation member of one SQLite connection. |
| `features/sidebar/menu/sidebar.sqliteMenu.ts` | `sqliteMenuSections`: the menus of the root, an object and a pin. |

The renderer paths in the table are under `src/renderer/`.

## The locator

- `SqliteLocator` is `{ version: 1, providerId: 'sqlite', kind, name }`. The kinds are `table`,
  `view`, `index` and `trigger`.
- It has no database or schema level, because Monghoul shows the main file only. An attached file
  would need a new version of the locator.
- `sqliteLocatorSchema` refuses only a name with a NUL character. SQLite allows an empty name.
- The locator key is the SHA-256 of `sqliteLocatorKeyText`. The parent key of each object is
  `root`.

## The two catalog reads

Both reads run on a host through `query`, so a slow or locked file does not hold the sidecar's
thread.

- `readSqliteObjects` lists tables and views from `pragma_table_list`. A virtual table's type is
  `virtual`. The columns `wr` and `strict` give `WITHOUT ROWID` and `STRICT`.
- It leaves out shadow tables and `sqlite_%` objects.
- It lists indexes and triggers from `sqlite_schema`, with their table. It leaves out an index or
  a trigger of a table that the listing does not show.
- An automatic index (`sqlite_autoindex_`) shows only in its table's details.
- `describeSqliteObject` reads the table-valued pragma functions with the name as a bound value.
  No name goes into SQL text, so a name with quotes is safe.
- A name that is not in the file throws `SqliteObjectMissingError`, which the routes answer as
  `NOT_FOUND`.

| Read | What a description gets from it |
|---|---|
| `pragma_table_xinfo` | The columns, with hidden and generated ones (`hidden` 1 to 3). |
| `pragma_index_list` | A table's indexes: unique, partial, and the origin `c`, `u` or `pk`. |
| `pragma_index_xinfo` | An index's key columns with order and collation. An expression column has no name. |
| `pragma_foreign_key_list` | The foreign keys, grouped by `id`, so a composite key is one. |
| `sqlite_schema` | The triggers of the table, and the CREATE text in `sql`. |

- `SqliteCatalog` leases a host of the profile's generation, reads, and gives the host back. An
  abort of the caller's signal kills the host, so a read stuck on a locked file ends at once.
- A host that answered, also with SQLite's refusal, goes back to the pool.

## The routes and the cache

- The procedures are `sqliteListChildren`, `sqliteDescribe`, `sqliteDdl` and `sqlitePin`. Each
  first checks that the profile is SQLite and that the build ships its catalog.
- The listing writes the SQL catalog cache with one scope a profile: the parent `root` and each
  kind. A row has no OID, so each row keeps `0`.
- With no `refresh`, a complete scope of the profile's revision answers from the cache.
- A file that cannot be read fails the listing. The page then holds what the cache kept, with the
  reason in `listingError`.
- A listing shows 20,000 objects at most (`SQLITE_CATALOG_OBJECTS_MAX`). A file with more answers
  a page that is not complete. The cache does not keep that fact: a later answer from the cache says
  that the listing is complete.
- Each listing that ends sends `providerCatalog:coverage`, so the palette reads the rows again.
  The palette reads them through `listCachedResources` with `providerId: 'sqlite'`.
- A listing with `refresh` writes one catalog log row. A describe writes one only with `log`,
  which the Details window sets. A hover card and completion do not set it.
- `sqliteDdl` answers the `sqlite_schema.sql` text, cut at 1 MiB on a character boundary. An
  index that SQLite made for a constraint has no text and answers `NOT_FOUND`.

## The pins

- The pins use the shared `provider_pins` rows (`SqlitePinsRepository`). Therefore the shared
  `unpin` serves them with no change, and their state comes from the cache.
- `sqlitePin` writes the pin and its sidebar node in one transaction (`pinSqlite`), and sends
  `providerPins:changed` for a new pin.
- A pin keeps its locator. A dropped or renamed object leaves the pin, and the pin's state says
  whether the cache still holds the object.
- The Pinned section draws a SQLite pin with its connection's name. `pinnedResourceTarget` gives
  it a `sqlitePin` target.
- A click on a pin browses a table or a view that the cache still sees. Else it opens the
  details.

## The tree

- A SQLite root opens to the file's tables, then its views, in one flat list with a kind icon.
  ClickHouse's database and PostgreSQL's schema draw their objects the same way.
- The root does not list indexes and triggers. They are under their table.
- The navigation member holds one listing, the root's, while the root is open. It is the shared
  listing member of `src/renderer/features/sidebar/providerTrees/sidebar.sqlListing.ts`.
- The listing's key holds the profile's revision, so an edit starts it again.
- Refresh on a row lists the file again. A root that never opened has no member yet: its Refresh
  opens it, and `markSqliteRefreshOnOpen` makes the new member list the file after its cached
  read.
- `buildSqlTrees` in `src/renderer/features/sidebar/providerTrees/sidebar.sqlTrees.ts` builds each SQL
  engine's tree behind one API.
- A table row opens from its chevron to its columns, its indexes and its triggers, and a view row to
  its columns. The rows come from the shared relation member and `sqliteTreeDescriptionQuery`, kept
  60 seconds.
- A column row shows PK, FK, not null, hidden or generated. An index and a trigger row do not
  open. An object's Refresh reads its columns again.
- A table, a view and the root show a hover card. SQLite keeps no row count and no size that it
  can read at low cost, so the card shows neither. The rule is on [sidebar](sidebar.md).

## The menus

- The root's first section has Connect or Disconnect, Create Table, Refresh Objects and Refresh
  All. Its last sections have Edit Connection and Delete Connection.
- Create Table opens the table dialog of [sql-table-dialogs](sql-table-dialogs.md).
- A table and a view have Browse first, then Open Details. An index and a trigger have no Browse,
  because they have no rows.
- The copy section has Copy Name, Copy DDL and Pin or Unpin. Copy Name writes the bare name. Copy
  DDL reads `providerCatalog.sqliteDdl` through `copySqlDdl`.
- A pin's menu has Browse for a table or a view, Open Details, the copies, Unpin and Reveal.
  Reveal opens the root and gives the object's row the focus. For an index or a trigger it opens the
  table and its group too.
- Each handler closes the menu first and uses only its captured target.
- Browse opens a draft through the adapter's `browse`: `SELECT * FROM "name" LIMIT 100` on
  `main`, with the name quoted by `quoteSqliteName`. The tree passes `format: true`, so the draft
  opens with that text formatted.
- Browse of a rowid table with no primary key, and no column named like the rowid, reads
  `rowid, *`. The grid then has a key to find each row by.
- Rename, Drop, Clear All Rows and the table structure rows are on
  [sqlite-writes](sqlite-writes.md). Export, Import into Table, Generate Data, Schema and the
  Database Map are on [sqlite-data-tools](sqlite-data-tools.md).

## The details window

- Open Details opens `sqlite-resource-details`, the shared SQL details window with SQLite's
  sections.
- The header shows a table's facts as badges: virtual, WITHOUT ROWID and STRICT.
- A table or a view has the Structure and Definition tabs. The columns are in the one column
  table that each engine draws. A primary key and the storage are in its Attributes column.
- A table also has the sections Indexes, Foreign keys and Triggers.
- An index shows its table and key, and a trigger its table. Both show the CREATE text in a
  Definition section, because they have no tabs.
- A table and a view offer Browse in the window too.

## How to change the common things

- **Add a fact to a description.** Read it in `describeSqliteObject` with the name as a bound
  value. Add the field to `SqliteObjectDescription`, and draw it in `sections.tsx`.
- **Add an object kind.** Add it to `SqliteObjectKind`, `SQLITE_OBJECT_KINDS`, `SQLITE_KIND_ORDER`
  and `sqliteLocatorSchema`. Then list it in `readSqliteObjects` and give `CatalogRowKind` its
  icon.
- **Add a menu row.** Add the handler to `SqliteMenuActions`, implement it in
  `sidebar.sqliteMenuActions.ts`, and place the row in `sqliteMenuSections`. Add a case to
  `src/renderer/features/sidebar/menu/__tests__/sidebar.sqliteMenu.client.test.ts`.
- **Change the listing's bound.** Edit `SQLITE_CATALOG_OBJECTS_MAX` in
  `src/shared/providers/sqlite/sqliteLimits.ts`.

## Not built

- The catalog shows the main file only. It has no attached file and no `temp` schema.

## Related

- [sqlite](sqlite.md): the map of the SQLite pages
- [sqlite-host](sqlite-host.md): the host pool that each catalog read leases from
- [sqlite-queries](sqlite-queries.md): the draft that Browse opens, and its run
- [sqlite-writes](sqlite-writes.md): the tree's write actions
- [sidebar](sidebar.md): the connection tree, the Pinned section and the hover cards
- [sql-table-dialogs](sql-table-dialogs.md): Create Table and the table structure dialogs
