---
title: The SQL rows' actions (menus, Browse, Reveal, pins, the details window, hover cards)
type: module
covers:
  - src/renderer/features/sidebar/menu/sidebar.postgresqlMenu.ts @654b8800a9d8
  - src/renderer/features/sidebar/menu/sidebar.postgresqlMenuActions.ts @662f96a61b8f
  - src/renderer/features/sidebar/menu/sidebar.clickhouseMenu.ts @98de8d4d5c4f
  - src/renderer/features/sidebar/menu/sidebar.clickhouseMenuActions.ts @d6863115be65
  - src/renderer/features/sidebar/menu/sidebar.catalogHandlers.ts @54e6e342f955
  - src/renderer/features/sidebar/sidebar.resourcePins.ts @ddd789820a1f
  - src/renderer/features/sidebar/sidebar.resourcePinActions.ts @98f8d2f11d0a
  - src/renderer/features/sidebar/sidebar.navigation.ts @0e24fe0d7bd5
  - src/renderer/features/sidebar/rows/sidebar.treeProjection.ts @2df03d2daf3b
  - src/renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlPreview.ts @34260dfc0159
  - src/renderer/features/sidebar/providerTrees/clickhouse/sidebar.clickhousePreview.ts @0f51889040e4
  - src/renderer/features/sidebar/providerTrees/sqlite/sidebar.sqlitePreview.ts @c03676642193
  - src/renderer/features/sidebar/preview/sidebar.previewData.ts @162acc92bbfb
  - src/renderer/workspace/providers/openProviderDraft.ts @0950b0ebcffc
  - src/renderer/workspace/providers/sql/sqlConnect.ts @112add72077d
  - src/renderer/workspace/providers/sql/copySqlDdl.ts @778742f7afa7
  - src/renderer/workspace/tabStrip/sqlRevealTarget.ts @098ff07e9527
  - src/renderer/features/modals/catalog/catalogDetails.controller.ts @0bcc84496d3e
  - src/renderer/features/modals/catalog/clickhouseDetailsModal/clickhouseDetailsModal.controller.ts @2a69ce5bc444
  - src/renderer/features/modals/catalog/catalogDetails/catalogDetailsFrame.tsx @3a3b78d2941a
  - src/renderer/features/modals/catalog/catalogDetails/detailsParts.tsx @55b80328bd4c
  - src/renderer/features/modals/catalog/clickhouseDetailsModal/sections.tsx @7213390ba8cc
  - src/renderer/features/sidebar/components/collectionPreviewCard.tsx @d5196cd0232f
  - src/shared/providers/postgresql/postgresqlDescription.ts @8b69d51b7d43
edges:
  - {type: uses, target: sidebar.md}
  - {type: uses, target: sidebar-sql-tree.md}
  - {type: related, target: postgresql-writes.md}
  - {type: related, target: sql-table-dialogs.md}
  - {type: related, target: ../flows/schema-analysis.md}
  - {type: related, target: clickhouse.md}
  - {type: related, target: sqlite.md}
  - {type: related, target: monitoring.md}
  - {type: related, target: database-map.md}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/menu/__tests__/sidebar.postgresqlMenu.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/menu/__tests__/sidebar.clickhouseMenu.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/providerTrees/postgresql/__tests__/sidebar.postgresqlPreview.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/providerTrees/sqlite/__tests__/sidebar.sqlitePreview.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/__tests__/sidebar.postgresqlDoubleClick.client.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/sidebarPostgresqlMenus.client.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The SQL rows' actions

This page covers what a user does with a PostgreSQL or ClickHouse row. Its parts are the menus and
their handlers, Connect, Browse, Reveal, the SQL pins, the details window, the hover cards and Copy
DDL.
The rows and listings are on [sidebar-sql-tree](sidebar-sql-tree.md). SQLite's menus are on
[sqlite](sqlite.md), and the table dialogs' rows on [sql-table-dialogs](sql-table-dialogs.md).

The trap: a menu target captures the profile's revision when the menu opens. A handler that reads
the profile again, or that trusts an ID alone, acts on an object of an edited profile.

## Where the code is

| File | What it holds |
|---|---|
| `sidebar.postgresqlMenu.ts` | The PostgreSQL rows' menus, `connectionRow`, `isRelation`, `exportDatabaseRow`. |
| `sidebar.clickhouseMenu.ts` | The ClickHouse rows' menus. |
| `sidebar.postgresqlMenuActions.ts` | The PostgreSQL handlers, `pinnedResourceTarget`. |
| `sidebar.clickhouseMenuActions.ts` | The ClickHouse handlers. |
| `sidebar.catalogHandlers.ts` | The catalog and SQL handlers that each engine shares. |
| `sidebar.resourcePinActions.ts` | A SQL pin's menu and its click (`onOpenPinnedResource`). |
| `workspace/providers/openProviderDraft.ts` | Browse: a relation's SELECT draft. |
| `features/modals/catalog/catalogDetails.controller.ts` | `createCatalogDetailsController`: the SQL details window. |

The `sidebar.*` files are under `src/renderer/features/sidebar/`: the menus in `menu/`, the rows in
`rows/` and the trees in `providerTrees/`. The other renderer paths are under `src/renderer/`.

## Menu targets

- The rows have target kinds of their own in `ContextMenuTarget`: `postgresqlRoot`,
  `postgresqlDatabase`, `postgresqlSchema`, `postgresqlGroup`, `postgresqlObject`, `postgresqlPin`,
  the four `clickhouse*` kinds, and `catalogStatus` for a status row of any engine.
- `PostgresqlTree.targetOf` captures the profile, the revision seen at open, the row and its
  locator. A routine's locator holds its display signature.
- `isLive` checks the revision and that the tree draws the row. A member keeps each row it learned,
  so a known ID is not enough. A pin checks the revision and the pin list.
- The context menu tracks the SQL rows, so a menu whose row leaves closes. `inputsOf` reads the pins
  and whether the profile is in the tree, so an open menu follows a pin from another window.

## The PostgreSQL menus

- **Root:** Connect or Disconnect, Refresh Databases, Refresh All (Shift+F5), Cluster Monitor, then
  Edit, then Delete.
- **Database:** Refresh Schemas and Create Table, Export Database, Database Map, Copy Name.
- **Schema:** Copy Qualified Name, Refresh Metadata, Create Table and Rename, then Drop Schema.
- **Group** (Other objects): Refresh and Collapse.
- **Object:** Browse on a relation, Open Details. Then Import into Table and Generate Data on a
  table, Export Table and Schema on a relation. Then Copy Qualified Name or Copy Signature, Copy DDL
  and Copy as on a relation, and Pin or Unpin. Then Refresh Metadata with the Maintenance submenu on
  a table or materialized view. Then Rename and the table dialogs' rows, then the destructive rows.
- **Pin:** Browse on a relation, Open Details, Export Table and Schema on a relation. Then Copy
  Identifier, Copy DDL on a relation, and Unpin. Reveal in Connection Tree shows when the pin's
  profile is in the tree.
- **Status row:** Retry or Load more.
- A system schema's objects have no Import, Generate Data, Maintenance, structure or destructive
  rows. The sidecar refuses them, so the menu does not offer them.
- The destructive section is last: a table has Clear All Rows (`catalog.truncate`) and Drop Table.
  A view, a materialized view and a schema have their Drop (`catalog.drop`, labelled by
  `dropLabel`). A foreign table, a sequence, a type, a routine and a pin have none.

## The ClickHouse menus

- **Root:** the same rows as PostgreSQL's root.
- **Database:** Refresh Tables and Views, Export Database, Database Map, Copy Name, Create Table
  and Rename, then Drop Database. The sidecar refuses a Drop of a database that is not empty.
- **Object:** Browse and Open Details, which lead the menu because each object can be browsed. Then
  Import into Table and Generate Data on a table, and Export Table and Schema on each kind but a
  dictionary. Then Copy Qualified Name with backticks, Copy DDL, Copy as (not on a dictionary), Pin
  or Unpin. Then Refresh Metadata and, on a MergeTree table, the Maintenance submenu. Then Rename
  and the table dialogs' rows, then Clear All Rows on a table and Drop.
- **Pin:** Browse and Open Details (not on a database pin), Export Table and Schema, Copy
  Identifier, Copy DDL, Unpin and Reveal.
- A system database has no Import, Generate Data, Maintenance, structure or destructive rows.

## Rows that each SQL engine shares

- Each Refresh names its scope and carries F5, which calls the same `refresh`.
- A PostgreSQL database, schema and relation, and a ClickHouse database and object, have Hide or
  Show Again in a section directly above the destructive one (`sidebar.visibilityMenu.ts`). See
  [sidebar](sidebar.md).
- On a closed root, database or group, Refresh opens the row, and its first listing goes to the
  server (`takeRefresh`). A schema with no open kind opens and lists its four relation kinds.
- A Refresh of a collapsed database whose one schema folds lists that schema's kinds from the
  server too (`refreshFolded`). A failed refresh keeps a fold.
- Export Table and Export Database (`sql.table.export`, `sql.database.export`) open MongoDB's
  export windows with a `sql` prop.
- Import into Table and Generate Data (`sql.table.import`, `sql.table.generate`) are on a table's
  tree row only: not on a view, a pin, or a system schema or database. They open MongoDB's
  `import-into-collection` and `generate-data` windows with a `sql` prop. The command palette has
  no row for them.
- Schema (`sql.table.schema`) opens MongoDB's `analyze-schema` window with a `sql` prop. See
  [schema-analysis](../flows/schema-analysis.md).
- Rename (`catalog.rename`) opens MongoDB's rename window with a `sql` prop. Drop and Clear All Rows
  call `runSqlTreeAction`. See [postgresql-writes](postgresql-writes.md).

## Connect and Disconnect

- The root of PostgreSQL, ClickHouse and SQLite has Connect, or Disconnect when its status is
  `online`, first in its menu (`connectionRow`). `isMenuTargetOnline` reads the status for a
  connection and a SQL root.
- Disconnect calls MongoDB's `disconnect` with the root's connection.
- Connect calls `connectSqlRoot` (`workspace/providers/sql/sqlConnect.ts`), which calls
  `providerProfiles.connect`. It asks for a password on `PASSWORD_REQUIRED` and asks to trust an
  SSH host key it does not know.
- It tries at most three times (`MAX_TRIES`), with no prompt on the last try.

## The handlers

- Copy writes `qualifiedName`, from `src/shared/providers/postgresql/postgresqlDescription.ts`. Each
  part is quoted, and a routine has its input types by schema and name, `pg_catalog` too. Therefore
  an object row and its pin copy one text. A database copies its bare name.
- Reveal opens `postgresqlRevealPath` and focuses the row. A row that the tree options or the
  filter hide shows the toast "<label> is hidden in the tree", which names the option.
- Edit and Delete reuse the MongoDB handlers by the profile's ID, and the editor takes a SQL view.
  The delete confirmation counts both pin tables.
- The catalog and SQL handlers are in `sidebar.catalogHandlers.ts`.

## Browse

- `catalog.browse` is first on a relation and its pin. A double-click on a relation row does the
  same (`sidebar.rowInteraction.ts`).
- `openProviderDraft` makes a new draft each time, as a MongoDB collection opens a new query tab
  each time. An open draft of the same relation is not used again.
- `providerTabs.create` describes the relation and formats the SELECT (`format: true`). The new
  draft runs one time when it shows. Then `editorBuffer.requestFocus` focuses the editor, now or
  when it mounts.
- A click on a SQL pin (`onOpenPinnedResource`) opens the draft of a relation that the cache still
  sees. Another pin opens its details. A database pin or a PostgreSQL schema pin reveals its row.

## Reveal of a SQL tab

- Reveal in Sidebar takes a `provider-query` tab. `sqlRevealTarget` gives a Browse draft's table
  (`originResource`), else the draft's database.
- `events.revealSqlObject` reaches `sidebar.navigation.ts`. It opens the rows that
  `sqlTrees.revealOf` names and selects the row, or says in a toast why a filter hides it.
- `activeSqlTreeId` (`sidebar.treeProjection.ts`) is the active Browse draft's table row, or a Redis
  tab's database row. The bridge highlights it when no MongoDB collection is active.

## The SQL pins

- The Pinned section draws a `pinned_resource` node from `sqlPinsQuery`, which reads the pins of
  each engine. It shows the profile's name, and "Resource unavailable" for an `unavailable` pin.
- `providerPins:changed` reads the pins again. A `providerCatalog:invalidate` reads the engine's
  open listing entries and the pins again.

## The details window

- `postgresql-resource-details` and `clickhouse-resource-details` bind one controller,
  `createCatalogDetailsController`, with the engine's details query, its quoted name and its Browse.
- The query reads `providerCatalog.describe` with `log`, so the server writes one catalog row. It
  is keyed by the profile's revision, so an answer from before an edit does not show.
- Refresh and Retry ask again. A profile that saves no password asks one time through
  `askSessionPassword`, and Retry asks again.
- PostgreSQL's Browse button is off, with the description's reason as text, when Browse is
  unavailable. The button names the text with `aria-describedby`. ClickHouse's Browse is on for
  each object (`browseOf` in `clickhouseDetailsModal.controller.ts`).
- Both windows draw the SQL frame of `catalogDetailsFrame.tsx` and the parts of `detailsParts.tsx`.
  ClickHouse's sections are the engine with its keys and comment, the columns, the skip indexes,
  the projections, a dictionary's state and the data flow between tables and materialized views. A
  section the login may not read shows its reason.
- Every engine's columns are one `ColumnsTable`: Name, Type, Null, Default, Attributes. A column
  that is empty in each row is left out.
- Attributes holds plain words: keys, a foreign key's target, storage, codec, comment, and a column
  the login may not read.
- An object with columns and a definition has two tabs, Structure and Definition. Structure has a
  column search from eight columns (`SEARCH_FROM`). Definition has the whole CREATE text or a
  view's query, with Copy in its head.
- The header shows the name with plain lower-case parts unquoted (`displayName`). Copy qualified
  name copies the quoted text. The header keeps the facts no section says, such as rows and sizes.

## Copy DDL

- `catalog.copyDdl` is on a ClickHouse object or pin, and on a PostgreSQL relation or its pin.
- `copySqlDdl` reads `providerCatalog.ddl` and asks the session password one time when the profile
  saves none. It shows "Copied DDL", "Copied DDL, cut at 1 MiB", or why not.

## Hover cards

- The SQL rows have MongoDB's hover cards through an adapter. The cards in
  `collectionPreviewCard.tsx` take optional engine words: `countNoun`, `countEstimate`, `kindLabel`,
  `childNoun`, `suggestions` and `extraRows`.
- A root draws the connection card. Each non-MongoDB connection card takes its profile rows from
  `profileCardRows`: Access, then User where the engine has users, then Write protection when it is
  on. Redis's empty user is `default`.
- PostgreSQL's database and schema draw the database card. An object draws the collection card with
  the kind, about N rows, the size and the indexes from `providerCatalog.postgresqlStats`, kept a
  minute. A count shows only when its listing is whole.
- ClickHouse's database card has its table count. Its collection card has the engine (`MergeTree
  table`), the rows and the bytes that `system.tables` keeps. ClickHouse's count is exact.
- SQLite's root card shows the file as the host and one database, `main`. A table or a view shows
  its kind (`table · WITHOUT ROWID · STRICT`), its columns, and a table's indexes and triggers from
  `sqliteTreeDescriptionQuery`. It has no row count and no size, because SQLite has no cheap read
  of them.
- An index, a trigger, a column and a pin have no card.
- `InfoRow` keeps its label whole and cuts a long value, with the value as its title. `CardShell`
  moves a card up by its measured height, so a tall card stays inside a short window.

## How to change the common things

- **Add a row to a SQL menu.** Add the action to `SIDEBAR_ACTION_REGISTRY`, the row to the engine's
  menu file, and its handler to the engine's actions file or `sidebar.catalogHandlers.ts`.
- **Add a details section.** Add it to the engine's `sections.tsx` with the frame's `Section`, and
  check it with `bun run shot 'Modals/Postgresql Details'`.
- **Add a hover card row.** Return it in the engine's preview data as an `extraRows` entry. Compare
  the engines with `bun run shot 'Sidebar/Postgresql Hover Table'`.

## Related

- [sidebar](sidebar.md): the map of the sidebar pages
- [sidebar-sql-tree](sidebar-sql-tree.md): the rows and listings
- [sql-table-dialogs](sql-table-dialogs.md): Create Table, Add Column, Copy as, Maintenance
- [postgresql-writes](postgresql-writes.md): Drop, Clear All Rows and Rename
- [monitoring](monitoring.md): the Cluster Monitor
- [database-map](database-map.md): the Database Map
