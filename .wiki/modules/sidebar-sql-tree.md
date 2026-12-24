---
title: The SQL trees in the sidebar (listings, status lines, tree options, IDs, Refresh All)
type: module
covers:
  - src/renderer/features/sidebar/providerTrees/sidebar.sqlListing.ts @aca9fe28571c
  - src/renderer/features/sidebar/providerTrees/sidebar.sqlRows.ts @26c08ab27e96
  - src/renderer/features/sidebar/providerTrees/sidebar.sqlExpansion.ts @83633057f560
  - src/renderer/features/sidebar/providerTrees/sidebar.sqlTrees.ts @05e362fc72f6
  - src/renderer/features/sidebar/providerTrees/sidebar.sqlRelation.ts @9be4f80740e9
  - src/renderer/features/sidebar/providerTrees/sidebar.sqlRelationRows.ts @a3f583565d58
  - src/renderer/features/sidebar/providerTrees/sidebar.refreshAll.ts @c011c4eac4ae
  - src/renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlListing.ts @56f87e36f5c6
  - src/renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlNavigation.ts @be4231695e4c
  - src/renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlGroups.ts @92458a18f879
  - src/renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlRelations.ts @4856db5b8602
  - src/renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlRows.ts @74ac295089f3
  - src/renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlTree.ts @6a66a6055fb4
  - src/renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlReveal.ts @7a452c5b2eb2
  - src/renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlVisibility.ts @3f3810ee19b9
  - src/renderer/features/sidebar/providerTrees/clickhouse/sidebar.clickhouseNavigation.ts @2224b904d7af
  - src/renderer/features/sidebar/providerTrees/clickhouse/sidebar.clickhouseRows.ts @3721d91f90f9
  - src/renderer/features/sidebar/providerTrees/clickhouse/sidebar.clickhouseTree.ts @207f2838f109
  - src/renderer/features/sidebar/sidebar.rowInteraction.ts @3217dbfa54e8
  - src/renderer/data/queries/catalog/sqlCatalog.ts @e73d2595f9af
  - src/renderer/data/queries/catalog/postgresqlCatalog.ts @fd5f1d59e09c
  - src/renderer/data/queries/catalog/clickhouseCatalog.ts @50df9a4a4b13
  - src/renderer/features/modals/system/connectionModal/sql/sqlForm.tree.ts @b10cd976c868
  - src/shared/providers/postgresql/postgresqlNavigation.ts @95505f8f10cd
  - src/shared/providers/clickhouse/clickhouseNavigation.ts @fe348127553a
  - src/shared/providers/providerUiState.ts @8b58d3fbe42f
  - src/shared/sha256.ts @eb084cd5c729
  - src/sidecar/workspace/uiState/providerUiState.ts @5b3c2d7f69ed
  - src/sidecar/providers/sql/writes/sqlWriteEffects.ts @d93d1d9cd4a4
edges:
  - {type: uses, target: sidebar.md}
  - {type: uses, target: providers-catalog.md}
  - {type: related, target: sidebar-sql-menus.md}
  - {type: related, target: providers-catalog-postgresql.md}
  - {type: related, target: clickhouse.md}
  - {type: related, target: sqlite.md}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/providerTrees/postgresql/__tests__/sidebar.postgresqlNavigation.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/providerTrees/postgresql/__tests__/sidebar.postgresqlTree.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/providerTrees/clickhouse/__tests__/sidebar.clickhouseNavigation.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/providerTrees/__tests__/sidebar.sqlListing.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/providerTrees/__tests__/sidebar.sqlRelationRows.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/__tests__/sidebar.refreshAll.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/providerTrees/__tests__/sidebar.refreshWaves.client.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/sidebarPostgresql.client.integration.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/sidebarClickhouse.client.integration.test.ts}
last_verified: 2026-12-23
confidence: high
---

# The SQL trees in the sidebar

This page covers how the sidebar lists a PostgreSQL or ClickHouse connection. Its parts are the
navigation member, a listing, its status line, the tree options, the row IDs, the saved expansion,
the column rows and Refresh All. SQLite's tree uses the same parts, and its own rules are on
[sqlite](sqlite.md). The menus and the hover cards are on [sidebar-sql-menus](sidebar-sql-menus.md).

The trap: a listing reads the cache first and lists the server only when the coverage is `never`
or `stale`. A change that bypasses the cache, or that marks it stale for no change, shows the
wrong rows or "Cached list" on each open level.

## Where the code is

| File | What it holds |
|---|---|
| `sidebar.sqlListing.ts` | `createSqlListingMember`: one listing of any engine, and `refreshInWaves`. |
| `sidebar.sqlRows.ts` | `listingStatus`, `sqlRootRow`, `createSqlRowKit`, `isShownDatabase`. |
| `sidebar.sqlExpansion.ts` | `keepSavedExpansion`: restores and saves a member's expanded rows. |
| `sidebar.sqlTrees.ts` | `createSqlTrees`: each engine's tree behind one object (`sqlTrees`). |
| `sidebar.postgresqlNavigation.ts` | PostgreSQL's navigation member: its listings, folds and refreshes. |
| `sidebar.postgresqlGroups.ts` | `createGroupRows`: a schema's kind groups and its Other objects row. |
| `sidebar.postgresqlRelations.ts` | `createOpenRelations`: the open relation rows, and `listedRelations`. |
| `sidebar.clickhouseNavigation.ts` | ClickHouse's navigation member and `clickhouseListingMember`. |
| `sidebar.sqlRelation.ts` | `sqlRelationMember`: the columns and indexes of an open relation. |
| `data/queries/catalog/sqlCatalog.ts` | The request, the cached read and the server page that each engine shares. |

The `sidebar.*` files are under `src/renderer/features/sidebar/`. The trees are in `providerTrees/`,
with each engine's files in `providerTrees/<engine>/`.

## The shared SQL parts

- `createSqlListingMember` is the listing member of each engine, bound to the engine's query:
  `postgresqlListingMember` and `clickhouseListingMember`. Each engine keeps its own query ID.
- `createSqlRowKit` gives the status line, the refresh button, the kind rows and the status target.
- `createSqlTrees` puts each engine's tree behind the one object that the row gestures, the drag,
  the menus and the projection read. Each call asks PostgreSQL's tree first.
- A SQL connection has a `connections` node, as a MongoDB one has. `buildTreeNodes` draws its root
  from the engine's tree when the node has no MongoDB record: in the flat order, in a folder and in
  the safety net. The section header counts these profiles too.
- `SHIPPED_NAVIGATION` registers each engine's navigation controller as a `tree`.

## A listing

- A listing reads the cache first (`postgresqlListingQuery` for PostgreSQL). Its key holds the
  profile, its revision, the parent, the kinds, `showSystem` and the page count.
- When the coverage is `never` or `stale`, it lists the server one time, 200 rows a page
  (`REFRESH_PAGE_SIZE`). The sidecar writes each page into the cache, and the cached read shows it.
- Load more takes the cache's next page first (500 rows, `CACHED_PAGE_SIZE`), then the next server
  page while the server gave a token.
- `CATALOG_TOKEN_INVALID` means that a newer listing started. The listing stops, and the newer
  pages arrive through the cache.
- Closing a row aborts its own request only.
- A profile that saves no password reads its cache with no secret. A server listing that answers
  `PASSWORD_REQUIRED` asks one time for each member, keeps the answer with
  `providerProfiles.setSessionPassword` for the revision the prompt showed, and lists again.
- The root's status follows the statuses route: `online` while the profile's context is open.

## The status line

- `listingStatus` gives one status line for a listing of any SQL engine.
- The lines are Loading…, No access, No longer exists, Could not list, Password needed,
  `No <kind>`, Cached list, Only the connection's database, Not listed yet, None shown, and
  `N loaded` with More.
- Only the connection's database is a refused database listing, with its reason.
- An empty kind draws no line. Each other line but Loading… names its kind, for example "Tables: No
  access".
- The root's line counts the databases the filter shows. When it hides them all and no hidden row
  draws, the line is MongoDB's "All N databases are hidden by the filter" (`hiddenByFilter`).
- A Load more or a refresh over rows keeps a line while it runs ("N loaded, loading more…",
  "Refreshing…"), so the keyboard focus stays on it. Enter runs the line's first action.

## The PostgreSQL rows

- The root lists the databases, and a database lists its schemas. A schema row lists nothing
  itself. It has eight kind groups (`POSTGRESQL_NAVIGATION_GROUPS`), one listing each, so the tree
  does not mix kinds.
- The relation kinds are tables, views, materialized views and foreign tables, in that order. They
  list when the schema opens and draw as the schema's own children, kind after kind, with no group
  row.
- The other kinds are sequences, functions, procedures and types. They list only when the option
  Show all object types is on, and draw under one Other objects row (`otherRowOf`). The row is not
  drawn when each of their listings is empty.
- A schema is open when its row is expanded, or when its database's whole listing holds that one
  schema (`foldedSchemaOf`). The database row then shows the schema's children with no schema row.
  The option Always show schemas turns the fold off.
- Only a whole listing folds: its coverage is `complete`. A stale listing did not finish.
- A group lists only while its schema and its database are open.

## The tree options

- `PostgresqlTreeOptions` in `src/shared/providers/providerUiState.ts` holds MongoDB's database
  filter (`dbFilterMode`, `filteredDatabases`), `showAllKinds`, `alwaysShowSchemas` and
  `showSystemSchemas`. Each SQL engine uses the database filter.
- The connection form edits them (`postgresqlForm.treeOptions.tsx`, with the tree select every
  engine shares, [connection-tree-select](connection-tree-select.md)) and saves them with
  `uiState.setProviderTree` after the profile. The form's rules replace the stored ones.
- They are UI state and not the profile, so they change no revision. A listing restarts only
  through `showSystem`.
- A new PostgreSQL connection's filter hides `postgres`, also when it is the connection's own
  database. `isShownDatabase` still draws the profile's own database, for each SQL engine.
- They hold the tree's child rules too (`childFilters`, `@shared/tree/treeChildFilters`): a
  database's rule filters its schemas (ClickHouse: its objects), and a schema's rule its
  relations. A write with no `childFilters` keeps the stored rules. The form always sends its own.
  `ProviderUiStateRepository.changeTreeFilter` changes the filter and the rules in one
  transaction for the tree's Hide and Show Again (`uiState.setTreeVisibility`).
- A database the filter hides draws no row while the root's hidden row is closed, so nothing
  lists under it. Open, the hidden row draws it dim, and it lists as a shown one. A schema a rule
  hides lists only while its database's hidden row is open, and a database whose one schema is
  hidden does not fold.
- The stored value drops a database name that the route refuses: empty, or longer than
  `FILTERED_DATABASE_NAME_MAX` (200). This way a hand-edited value does not fail the form's next
  save.

## The ClickHouse rows

- The root lists the databases with `showSystem: true`. The connection's database filter hides the
  system databases (`DEFAULT_CLICKHOUSE_TREE`). The form's "Show system databases" edits that
  filter (`withClickhouseSystemDatabases`).
- An open database lists each of its four kinds (`CLICKHOUSE_OBJECT_GROUPS`: tables, views,
  materialized views, dictionaries) in its own listing.
- `sidebar.clickhouseRows.ts` draws the root, the databases, then a database's objects in one flat
  list with a kind icon, one kind after another, as PostgreSQL's schema does (`kindRows`).
- Each kind has its own status line and Load more. A database with no object shows "No tables or
  views".
- A row's tooltip names its engine and, when the engine keeps them, its rows and size. The
  `dictionary` kind has its own icon (`CatalogRowKind`, `sidebar.catalogIcons.tsx`).

## The row IDs and the saved state

- A root's ID is `connection:<id>`. A database, schema or object row is its item's `pr:` ID.
- A group's ID is `nav:` and the SHA-256 of `[providerId, connectionId, parentLocatorKey,
  groupId]`. `src/shared/sha256.ts` computes it synchronously, and `locatorKeyText` gives the key.
- `shared/providers/clickhouse/clickhouseNavigation.ts` gives ClickHouse's `pr:`, `nav:` and `pp:`
  IDs, which equal the sidecar's. `src/shared/providers/clickhouse/__tests__/clickhouseNavigation.unit.test.ts`
  checks them.
- The tree options and the expanded `pr:` and `nav:` rows live in `kv`, one key for each engine and
  connection (`src/sidecar/workspace/uiState/providerUiState.ts`): `providerTree:<providerId>:<id>`,
  `providerNavigation:<providerId>:<id>` and `providerCatalog.showSystemSchemas:<id>`.
- They are not in `expandedTreeItems`. The member restores its rows when it is first built, and the
  profile delete removes each key.

## Columns and indexes

- A relation row has a chevron: a PostgreSQL table, view, materialized view or foreign table, each
  ClickHouse object, and a SQLite table or view.
- Opening it builds a `sqlRelationMember` in the navigation member, with the engine's tree query.
  PostgreSQL's is `postgresqlTreeDescriptionQuery`, kept 60 seconds. A closed row reads nothing.
- `relationChildRows` draws one `column` row for each column, with its type and marks dim after the
  name. It draws at most 200 columns (`RELATION_COLUMN_CAP`) and a line for the rest.
- PostgreSQL's marks are PK, FK, not null, identity, generated and no read. ClickHouse's name the
  keys a column is in and how a value comes: materialized, alias or ephemeral.
- After the columns comes an `indexes` row with its count and one row for each index, when there are
  any. ClickHouse's row is `skip indexes`, and holds the reason when the user may not read them. A
  SQLite table has a `triggers` row too.
- A click on the relation row still selects it, and a double-click browses it: `opensFromChevron`
  keeps it out of the rows a click opens. Enter opens and closes it, as on a MongoDB collection.
- The tree's Refresh of an open relation reads its columns again (`refreshRelation`).
- An open relation row is in the saved expansion (`listedRelations`). The member keeps each
  relation it listed until the member ends, so a closed database keeps its open tables.
- A column cannot be dragged into the editor.

## Refresh All

- A connection's menu has Refresh All, and Shift+F5 on a row of a connection runs it
  (`onRefreshAll` on the shared `Tree`). It lists each open level of the connection on the server
  again, top level first (`refreshConnectionAll` in `sidebar.refreshAll.ts`).
- A SQL or Redis connection asks its tree's `refreshAll`. A Redis entry row has no menu target, so
  Shift+F5 finds its connection with `connectionOf`.
- PostgreSQL and ClickHouse list their open listings in waves (`refreshInWaves`): the connection,
  then the databases, then the groups. The next wave starts when the one before it ends, from the
  rows open then, so a row the user opens during the run is listed too.
- The run stops after 32 waves (`MAX_REFRESH_WAVES`). Then the open relation rows read their
  columns again. SQLite and Redis list their one listing.
- A collapsed root lists the levels left open under it. A tree that was not opened takes its F5,
  which opens it and lists the root.
- A MongoDB connection runs `refreshList` of the connection, which lists its open databases again
  (`recheckOpenDatabases`). Then each index list whose collection and database rows are open lists
  again, because a collapse leaves the children's IDs in `expandedItems`.
- The palette command `sidebar.refreshAll` ("Refresh all open connections", no chord) runs it for
  each connection whose row is in `expandedItems`. A MongoDB connection counts only while it is
  `online`, because its refresh connects first.
- A SQL connection counts while it is `online`, or while the user did not disconnect it, because
  its client goes offline after a minute idle and lists again by itself.
- The palette's runs are `quiet`: a missing password shows the tree's "Password needed" line and
  not a prompt. No success toast shows, as F5 has none. With nothing to refresh, the toast says "No
  open connection to refresh".
- Refresh All has no Stop. Each level shows its own `Refreshing…` line, and closing a row aborts its
  listing.

## After DDL

- `sqlWriteEffects` marks the profile's catalog stale after a DDL statement. Its
  `providerCatalog:invalidate` push carries `ddl: true`.
- `serverPush.catalog.ts` turns that push into `events.sqlCatalogDdl`, and `sidebar.refreshAll.ts`
  runs the connection's tree Refresh All, quiet. A connection with no built member does nothing.
- A script sends one push for each statement, so the runs of a connection coalesce: one at a time,
  and one more after it when pushes came meanwhile.
- `isMaintenanceCommand` keeps ANALYZE, VACUUM, REINDEX, CLUSTER, REFRESH MATERIALIZED VIEW and
  OPTIMIZE from marking anything stale. They are DDL to the classifiers but change no object.
- It reads the result's command. On PostgreSQL that is the driver's tag, so REFRESH MATERIALIZED
  VIEW arrives as `REFRESH`.

## How to change the common things

- **Add a status of a listing.** Add it to `listingStatus` in `sidebar.sqlRows.ts`, and a case to
  `src/renderer/features/sidebar/providerTrees/__tests__/sidebar.sqlListing.client.test.ts`.
- **Add a tree option.** Add it to `PostgresqlTreeOptions`, to the stored decode in
  `src/sidecar/workspace/uiState/providerUiState.ts`, and to the form in `sqlForm.tree.ts`.
- **Add a column mark.** Edit `relationChildRows` in `sidebar.sqlRelationRows.ts` and its test.
- **Check the look.** `bun run shot 'Sidebar/Postgresql States'` and
  `'Sidebar/Postgresql Columns Expanded'`.

## Related

- [sidebar](sidebar.md): the map of the sidebar pages
- [sidebar-sql-menus](sidebar-sql-menus.md): the menus, Browse and the hover cards
- [providers-catalog](providers-catalog.md): the catalog routes and the cache
- [providers-catalog-postgresql](providers-catalog-postgresql.md): what the catalog reads
- [sqlite](sqlite.md): SQLite's tree
- [redis-connections](redis-connections.md): Redis's tree
