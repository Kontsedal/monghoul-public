---
title: Sidebar tree sync (DB / collection / index reconciliation)
type: flow
covers:
  - src/sidecar/providers/mongodb/catalog/catalogReads.ts @cbec7905591f
  - src/sidecar/providers/catalog/providerCatalogService.ts @850ea6c9dc9e
  - src/sidecar/providers/mongodb/client/catalogClients.ts @9e33cceea5fe
  - src/sidecar/providers/mongodb/catalog/mongoCatalogModel.ts @00b9c9180edd
  - src/sidecar/providers/mongodb/catalog/mongoCatalogRepository.ts @17599bdccd1a
  - src/sidecar/providers/mongodb/catalog/catalogDescriptionReads.ts @435bd8289fe7
  - src/sidecar/providers/catalog/providerCatalog.ts @1f7fa954af3e
  - src/sidecar/providers/mongodb/catalog/connectionService.ts @841873a6ba94
  - src/shared/events.ts @f0950d50e485
  - src/renderer/features/sidebar/sidebar.sync.ts @0f5c50bfa9ae
  - src/shared/tree/treeChildIds.ts @1e9484e01f4b
  - src/renderer/features/sidebar/providerTrees/mongodb/sidebar.catalog.ts @500ed7239671
  - src/renderer/features/sidebar/providerTrees/mongodb/sidebar.listings.ts @d074e8824272
  - src/renderer/features/sidebar/providerTrees/mongodb/sidebar.listLoading.ts @b1ebcfe9b1b3
  - src/renderer/features/sidebar/providerTrees/mongodb/sidebar.mongoNavigation.ts @f42e9e1b14f2
  - src/renderer/workspace/providers/navigation/providerNavigationHost.ts @7dfbc160ee55
  - src/renderer/features/sidebar/sidebar.expansion.ts @bfdf870616c8
  - src/renderer/data/queries/catalog/providerCatalog.ts @d6b9381a98af
  - src/renderer/features/sidebar/sidebar.freshness.ts @86449a920475
  - src/renderer/features/sidebar/sidebar.rowInteraction.ts @3217dbfa54e8
  - src/sidecar/mcp/tools/browsing/browsingTools.ts @d0b32564cbf0
  - src/renderer/data/queries/connections/providerProfiles.ts @1ef9a338a0fa
  - src/renderer/data/serverPush/serverPush.controller.ts @b4aff3f41d2e
  - src/renderer/data/serverPush/serverPush.catalog.ts @3c6bc244ca0e
edges:
  - {type: uses, target: ../modules/services.md}
  - {type: uses, target: ../entities/ConnectionService.md}
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: connection-lifecycle.md}
  - {type: related, target: ../decisions/event-bus-atomic-events.md}
  - {type: related, target: ../pitfalls/olas-refetch-rejects.md}
  - {type: related, target: ../modules/providers.md}
last_verified: 2026-12-23
confidence: high
---

# Sidebar tree sync (DB / collection / index reconciliation)

This page covers how the local SQLite mirror of the databases, collections and indexes of a MongoDB connection stays in sync with the live cluster. It also covers the events that tell the renderer to read the mirror again.

## Storage model

The sidebar tree is a **cache** in SQLite, not a live view. These tables hold the rows:

- `databases` — one row per (connection, db name).
- `collections` — one row per (connection, db, collection name) + `hasValidator`, `validationLevel`, `validationAction`.
- `indexes` — one row per (connection, db, collection, index name) + size + access stats.

Another table, `mongodb_catalog_listings`, records which listings the cache holds: the databases of
a connection, the collections of a database and the indexes of a collection. A row has the state
`complete`, `stale` or `unverified`, and no row means the parent was never listed.

Every sidebar render reads from these tables. The renderer never queries MongoDB directly to populate the tree. The `providerCatalog` routes read the same tables. `listChildren` gives the names and the listing state. `listChildren` also takes a PostgreSQL request (it names `providerId: 'postgresql'`) and answers one page. With `refresh: false` it reads the PostgreSQL cache only. With `refresh: true` it lists the server and writes each page into that cache, under a `sync` operation. `PostgresqlCatalogCache` is the one writer of the PostgreSQL tables `provider_resources` and `provider_catalog_scopes`. The route answers a refused schema or database as `FORBIDDEN` with `CATALOG_ACCESS_DENIED`, and a missing schema as `NOT_FOUND` with `CATALOG_NOT_FOUND`. `describeChildren` gives the details of one listing. `describe` gives one resource. It also takes a PostgreSQL schema object (`providerId: 'postgresql'`) and answers its description from the server. `listCachedResources` gives every cached row. No reader takes catalog data from the profile read. The renderer reads the profiles through `providerProfiles.list` and `providerProfiles.get` (`profilesQuery`). No route of `connectionTree` returns the profiles or a database tree. The MCP tool `profile_list` reads the profiles through `ConnectionService.getAll`, which has no tree. See [modules/providers](../modules/providers.md).

## Who writes the cache

`ProviderCatalogService` (`providerCatalogService.ts`) writes through `MongoCatalogModel` in `mongoCatalogModel.ts`. The model calls `MongoCatalogRepository` in `mongoCatalogRepository.ts`. That repository is the only writer of the cache tables. Each refresh method gives it one complete listing. The repository writes the rows and the listing row in one synchronous transaction, so a reader never sees rows without their listing row. The `syncDatabases` transaction of the model also stores the server version. A collection keeps the type that `listCollections` reports: `collection`, `view` or `timeseries`. The Database Map scan writes through the same model.

## A refresh

A refresh lists one parent on the server and commits the listing. `ProviderCatalogService` has three methods: `refreshDatabases`, `refreshCollections` and `refreshIndexes`. The renderer reaches them through `providerCatalog.listChildren` with `refresh` for a list of databases or collections, and through `describe` with `refresh` for a collection's indexes. The MCP sync tools call them directly. Each refresh does these steps:

1. It registers one `sync` operation with the profile ID. A profile delete, a disconnect, an edit of the client and an MCP stop cancel it.
2. It takes a generation for its listing. A newer refresh of the same listing aborts the reads of the older one, and the older caller waits for the outcome of the newer one. The stop of the older caller's own operation ends its wait. If the newer refresh was stopped, the older refresh ends `cancelled` and its operation stops. It does not end as a failure.
3. It reads through the shared catalog client of `CatalogClients`. The reads are the functions of `catalogReads.ts`.
4. With no `await`, it checks the generation, the abort signal and the pool's revision floor. Then it commits through `MongoCatalogModel`. A failed or cancelled refresh writes nothing and sends nothing.
5. It sends `providerCatalog:invalidate` for the listing. This is the only event of a committed listing or stats write.

**A stopped refresh is a cancel.** A disconnect, a delete, an edit of the client, a footer Cancel
and an MCP stop abort the operation of the refresh. The refresh then rejects with
`CatalogRefreshCancelledError`, and `data.appCode` holds `OPERATION_CANCELLED`. The message is
"Operation cancelled", which the MCP sync tools answer. The renderer reads the code with
`isRefreshCancelled` and shows nothing. See "A stopped refresh" below.

`refreshIndexes` first asks the model `hasCollection`. If the cache holds no row for the collection, it runs `refreshCollections` for the database, then lists the indexes. The check runs before the indexes operation starts, so the footer shows no failed row.

`refreshAfterWrite(connection, target)` is the refresh after a write the user asked for. The write already happened, so a refresh that does not commit never fails it. The refresh marks the listing `stale` (`MongoCatalogModel.markStale`), sends the invalidate event of the target and logs the reason. The collection admin procedures and the index procedures call it after their write.

The Database Map's tree sync refreshes a collections list only when the tree has never listed it or holds it `unverified`. It does not wait for the refresh, and a failure only goes to the log. A `complete` or `stale` list stays as it is.

**The unverified rule.** An edit that changes the server identity marks the catalog listings of the profile `unverified`. The identity columns are `uri`, `host`, `port`, `connectionMode`, `sshConfig` and `authConfig`. The mark runs in the transaction of the profile write. After the commit, `ProviderProfilesService.editAndDispose` sends `connectionTree:invalidate`. Every window then reads its listings again, and the open lists reload. See "The reload after an edit" below. An edit of a timeout, the read preference or the result cap sends nothing. The same transaction also inserts an `unverified` listing row for each cached parent that has none. Such a parent is a database that a collections listing added, or a row from a v1 store. So no read shows it. Until a refresh lists a listing again, every cache read leaves out its rows: the reads of `MongoCatalogModel` (`getDbSchemas` too). See [modules/providers](../modules/providers.md).

## What triggers a sync

Sync is **opportunistic**, not continuous. There is no polling loop.

- **Add connection** — `providerProfiles.create` persists the connection; no automatic sync fires. The renderer invalidates `sidebarTree.getBySection` and the user must expand the connection to trigger the first sync.
- **Expand a PostgreSQL or ClickHouse row** — the MongoDB loads skip it (`sqlTrees.owns` in `sidebar.rowInteraction.ts`, every SQL engine's tree). The PostgreSQL member reads its listing when the row opens. A click opens or closes a database, a schema or a group, and F5 refreshes the row through the member. A double-click on a relation opens its SELECT draft through `openProviderDraft`, and the draft runs once when it shows.
- **Expand a connection or a database** — `openListing` in `src/renderer/features/sidebar/providerTrees/mongodb/sidebar.listLoading.ts` calls `readListing` for the row. A listing in the state `never` or `unverified` loads now, behind the row's spinner. The state `never` means no refresh listed it yet. The state `unverified` means it describes another server. A failure shows on the row's status line. A `complete` or `stale` listing shows its rows at once. A background re-check runs if the listing is `stale` or older than five minutes. The limit is `STALE_AFTER_MS`. A complete empty list shows "No collections" with no load, also after a restart. See "Freshness" below.
- **Expand an `indexes` node** — `openIndexList` in the same file. It reads the collection's description with `readIndexList` (the `describe` route, no refresh), and the indexes listing in it decides by the same rules as a database list. A `complete` or `stale` listing shows its rows at once, and a background re-check runs if it is `stale` or older than five minutes. A listing that no refresh has listed, or that is `unverified`, loads now behind the row's spinner, through `describe` with `refresh`.
- **A reveal** (the palette, a deep link or an MCP tool) — `sidebar.navigation.ts` loads a list only when its listing is not listed. A complete empty list counts as known.
- **Refresh** — the row's refresh button, F5 on the tree's cursor, and the context menu's Refresh items all call `refreshList` (`sidebar.freshness.ts`). A connection's refresh also re-checks every OPEN database of that connection, because the database-list sync reconciles names only. The context menu's Remove Validation lists the database's collections again through `refreshListing`. A collection row's refresh is the Cmd/Ctrl+Shift+R work instead: `refreshIndexes` of the catalog plus `calculateCollectionStats` (`refreshCollection` in `sidebar.navigation.ts`).
- **After an explicit Connect** — the menu's Connect re-checks the connection quietly if its row is open (`recheckAfterConnect`).
- **MCP tools** (`resource_list`, `mongodb_index_list`) call the same `refreshDatabases`, `refreshCollections` and `refreshIndexes` of `catalogService`. They answer from `connectionService.getDatabases`, `getCollections` and `getIndexes`, the committed listing. They do not read the nested tree, because that read hides a database whose databases listing is `unverified`.
- **After a write from a query, an import, a copy or Generate Data** — the writer calls `MongoCatalogModel.collectionWritten`, whatever the write was. It marks a `complete` collections listing `stale` and sends `providerCatalog:invalidate`, so the next expand re-syncs. The collection and index procedures also call `catalogService.refreshAfterWrite` after they write. A refresh that fails marks the list `stale` and does not fail the write.

## Freshness and listings (`sidebar.freshness.ts`, `sidebar.catalog.ts`)

**One listing for each open list.** Each connection has one navigation member (see below). MongoDB's
member (`sidebar.mongoNavigation.ts`, `mongoNavigationController`) owns one listing member for each
OPEN connection row or database row of its connection. A listing member reads two queries with the
same key `[connectionId, database or null]` and `staleTime` five minutes. `catalogListQuery`
(`queries/catalog/providerCatalog.ts`, id `providerCatalog.listChildren`) holds the page: the rows,
the listing state and `listedAt`. `catalogDescriptionsQuery` (id `providerCatalog.describeChildren`)
holds the details of the same rows: stats, collection counts, indexes, validation, schema size and
the state of each collection's indexes listing. The member exposes `pages` and `descriptions` by the
tree id of the list. `createSidebarCatalog` (`sidebar.catalog.ts`) has no listing collection of its
own. It takes `{ navigation }` and folds the pages and descriptions of the MongoDB members
(`foldMembers`, `isMongoNavigation`). The pure listing keys (`listingKeyOf`, `indexListKeyOf`,
`isListed`) are in `sidebar.listings.ts`, and `sidebar.catalog.ts` re-exports them.

**The navigation host.** `createNavigationHost` (`workspace/providers/navigation/providerNavigationHost.ts`) keeps one member for each connection, keyed by its ID. A latch holds the connections whose row has expanded. The host builds a member for a latched profile that is in the summaries (`providerProfilesListQuery`) and whose provider has navigation. The registry (`providerNavigationRegistry.ts`, `createNavigationRegistry`) maps a provider to its mode: `tree`, `entry-points` or `none`. `SHIPPED_NAVIGATION` holds a tree for MongoDB, PostgreSQL (`sidebar.postgresqlNavigation.ts`), ClickHouse, SQLite and Redis. The host passes each member an `expandItems` collaborator, so a member restores its saved expansion. A duplicate registration throws. The types are in `providerNavigationTypes.ts`. A driver suspends the member of a collapsed connection and resumes it when the row expands. The sidebar's own suspend suspends every member. A profile that leaves the summaries disposes only its member. So a database row left open under a collapsed connection reads nothing until the connection opens again. The expansion stays as it was.

**Expansion saves (`sidebar.expansion.ts`).** The module keeps the user's own expansion (`durable`) apart from what the tree shows (`expandedItems`). `holdPersist(held)` stops the save while a search term is set: the tree shows the filter's rows, and `durable` stays as the user left it. `sidebar.treeProjection.ts` holds the saves when a filter starts and lifts the hold when it clears. Lifting the hold shows `durable` again and writes nothing. A pending save always holds `durable`, so the filter's rows never reach the store, also through a dispose flush. `pruneProfiles(ids)` drops the rows of a profile that left the summaries from both lists, and a save already scheduled saves the pruned `durable`. The unverified reload queue in `sidebar.listLoading.ts` stops when its connection row collapses; the lists left wait in a `deferred` set and reload when the row opens again. `sidebar.controller.ts` runs the prune on each change of the summaries. `schedulePersist` leaves PostgreSQL catalog rows (`pr:` and `nav:` IDs) and the rows of hidden items (`isHiddenRowId`) out of the `expandedTreeItems` save. The PostgreSQL member saves them under its connection's navigation key. `profileOfTreeId` lives in `src/shared/tree/treeIdProfile.ts`, and the sidecar's `workspace/uiState/expandedTreeItems.ts` re-exports it.

**The tree is built from the catalog reads.** `treeConnectionsOf` in `sidebar.catalog.ts` gives each profile its databases. An open list shows the rows of its page, and each row takes its details from the descriptions by name. A row whose details have not landed yet shows with none. The sidebar also reads `cachedResourcesQuery` (`listCachedResources`) all the time, so a closed list shows its cached rows: names and collection types, with no details. An expand then shows rows at once, and the search finds rows in lists that are not open. The reload of an `unverified` list and the freshness read only the pages of the open lists.

**Freshness comes from the listing.** `listedAt` is stored, so "No databases" or "No collections" for a complete empty list shows after a restart with no load. A listing is fresh when its state is `complete` and it is under five minutes old. A `stale` listing is not fresh. `isPageFresh` and `isFresh` in `sidebar.freshness.ts` apply this rule. An `indexes` list takes its listing from its collection's description (`indexListings` in `sidebar.freshness.ts`), by the same rule. A collection row owns no list, so its refresh keeps a session time.

**The request generation.** `refreshListing` calls `listChildren` with `refresh`, and `refreshIndexes` calls `describe` with `refresh`. Each list has a generation, and a refresh takes the next one (`behindGeneration`). An older answer or an older failure answers `replaced` and changes nothing. The caller of the newer refresh reports. An answer older than the page that a push already read (the `listedAt` compare) is dropped. So a slow refresh cannot put back a list that a newer one replaced. A refresh also re-reads the details of its list (`rereadDetails`) before its spinner stops, so the rows show their new details when the spinner ends.

The renderer keeps two maps, keyed by the tree id of the row that owns the list. `checkedAt` holds
when the list was last listed. For a connection, a database or an `indexes` list it comes from
the listing, and for a collection row it is a session time. `problems` holds the last failed
fetch. An `indexes` row's key is `indexes:<collection ID>` (`collectionChildId`,
`@shared/tree/treeChildIds`). A key that ends in `:indexes` is a database or a collection with
that name, and is not an `indexes` row.

- **A quiet check** is the background re-check. It waits `QUIET_SPINNER_DELAY_MS` (500ms) before
  it shows a spinner, never toasts, never asks for a password and never connects.
- **A refresh the user asked for** shows its spinner at once. It toasts a failure only when the row
  is closed or is an `indexes` row, because an open connection or database shows the failure as its
  status line. It toasts no success. A stopped refresh marks nothing and shows nothing.
- **A second request joins the first.** A click during a quiet check makes that check report, and
  shows its spinner at once.
- **Nothing here changes which rows are open.** `syncWithLoading` must not call `expandItem` when
  the sync resolves, because a slow sync would re-open a row that the user closed while it ran. The
  tree's own expand passes `reveal: false`. The bus listeners reveal, because revealing is their
  job.

### A stopped refresh

A disconnect, a delete or an edit during a load ends the refresh with `OPERATION_CANCELLED`. `isRefreshCancelled(error)` reads the code. `sidebar.sync.ts` and `refreshList` then set no problem and show no toast, so the user sees no "Operation cancelled" error and the list keeps its rows.

### The reload after an edit

An edit of the endpoint, the credentials or the transport turns the listings of the connection `unverified`, and the server sends `connectionTree:invalidate`. An open list whose listing turns `unverified` while the app runs reloads from the new server (`sidebar.listLoading.ts`). One edit turns every open list of the connection, so they reload as one queue for each connection. The connection's own list goes first, then its open databases, one at a time. The queue stops at the first list that does not end listed, so a missing password or an untrusted SSH key asks once and not once for each list. Each list loads once for each turn, and a failure stays on the row's status line. A list that is already `unverified` when the app starts waits for the user, so a start opens no connection.

### A sync does not connect

A refresh reads through the catalog client role
(`src/sidecar/providers/mongodb/client/catalogClients.ts`): overlapping refreshes share one client,
the last one closes it, and none touches the connection pool. The tree's connected state is pool
membership: `getConnectionStatuses` answers `pool.has(id)`. So a sync proves the server answered and
says nothing about the connection's state. A refresh of a connection with no pooled client would
list the databases and leave the row and its hover card saying "not connected". So a refresh the
user asks for on such a connection runs `connect` first (`ensureConnected`), and the sidecar's
`connectionStatus:changed` push updates the icon. A database, collection or quiet refresh does not
connect.

## What each sync method does

### `refreshDatabases(connection)`

1. Acquire the shared catalog client.
2. `readDatabases`: `db().admin().listDatabases()` + `command({ buildInfo: 1 })` in parallel.
3. Sort names case-insensitively.
4. `catalogModel.syncDatabases({ connectionId, databases, serverVersion })` calls `reconcileDatabases`. It inserts new names, deletes vanished ones, updates `serverVersion` and marks the databases listing `complete`, all in one transaction.
5. Release the client. The last holder closes it.

### `refreshCollections(connection, dbName)`

1. `readCollections` runs `db.listCollections({}, { nameOnly: false })` — pulls full metadata including `options.validator`.
2. `collectionInfosFrom` extracts, for each collection, `hasValidator`, `validationLevel`, `validationAction` (defaults `strict` / `error`).
3. Sort by name.
4. `catalogModel.syncCollections({ connectionId, dbName, collections })` calls `reconcileCollections`, in one transaction with the collections listing row.

### `refreshIndexes(connection, dbName, collectionName)`

`readIndexes` runs three parallel queries:

- `collection.listIndexes().toArray()` — definitions.
- `aggregate([{ $indexStats: {} }])` — operation counts (fails-soft on permission denial → empty array, logged as warning).
- `db.command({ collStats })` → `indexSizes` map (fails-soft → no sizes).

Then it merges stats + sizes into the index objects and persists them with `catalogModel.replaceIndexes`, in one transaction with the indexes listing row. A cancel stops these reads and does not fall back to nothing. The uncached collection check of "A refresh" runs before these reads.

The fails-soft behavior matters: on shared/managed clusters, `$indexStats` and `collStats` may be denied even when `listIndexes` succeeds. The user still gets the index list with size/ops fields blank.

## How the renderer hears about the change

A SQL engine's DDL push carries `ddl: true`: the sidebar then lists that connection's
open levels again (`events.sqlCatalogDdl`, see [modules/sidebar](../modules/sidebar.md) "Refresh
All"). A listing page's push has no flag and only makes the open lists read the cache again.

Sync writes to SQLite, then the renderer must read again. Every committed listing or stats write sends `providerCatalog:invalidate` (payload `connectionId`, `listing` as `databases`, `collections` or `indexes`, and `database` and `collection` when they apply). A PostgreSQL page write sends a second payload variant: `connectionId`, `listing: 'postgresql'` and `parentKey`. The renderer invalidates every `postgresqlListingQuery` entry on that variant. A ClickHouse page write sends `listing: 'clickhouse'`, and the renderer invalidates every `clickhouseListingQuery` entry and the pins. A SQLite or Redis page write uses the same variant with `listing: 'sqlite'` or `'redis'`. A failed or cancelled PostgreSQL or ClickHouse listing, and every SQLite listing, send `providerCatalog:coverage` (payload `connectionId`). It changed the coverage with no listing event, and the renderer invalidates only the palette's `cachedSqlObjectsQuery` and `paletteDatabasesQuery`. A PostgreSQL pin or unpin sends `providerPins:changed` (payload `connectionId`). The renderer re-reads `sqlPinsQuery` and the pinned section. The renderer handles `providerCatalog:invalidate` in `src/renderer/data/serverPush/serverPush.catalog.ts`:

- For a `databases` listing it invalidates the `catalogListQuery` and `catalogDescriptionsQuery` entries of the connection, `cachedResourcesQuery`, and `profilesQuery`, because the listing writes `serverVersion` into the profile.
- For a `collections` listing it invalidates the same two entries of the database, `cachedResourcesQuery`, and the descriptions entry of the connection, because a database's description carries its collection count.
- For an `indexes` listing it invalidates the descriptions entry of the database and the `indexesQuery` entry of the collection.
- No other catalog event invalidates `profilesQuery`, because that read holds no other catalog data.

`connectionTree:invalidate` and `providerProfiles:invalidate` invalidate every listing, every descriptions entry and the cached rows (`invalidateCatalog`). `connectionTree:invalidate` reads no profile. `connectionTree:invalidate` also invalidates every `getDbSchemas` entry, because a schema write sends it. `providerProfiles:invalidate` also invalidates `profilesQuery`, whose fetcher writes the profile list too, and refreshes the `connections` sidebar section. It re-reads the favorites and the MongoDB pins only when the push carries `payload.deleted`.

- **The sidebar's own refresh** calls `refreshListing` or `refreshIndexes`, which puts the answer
  into the listing's page. It then awaits `rereadDetails` for the details of the list:
  `syncWithLoading` in `src/renderer/features/sidebar/sidebar.sync.ts` for a first load, and
  `refreshList` in `sidebar.freshness.ts` for a refresh or a re-check. `rereadDetails` invalidates
  the descriptions entry and resolves once it has landed. It does not reject, so a refresh that
  succeeded reports no failure. The sidebar has no sync mutation. A menu write (delete or clear a
  collection, drop a database, drop or rebuild an index, remove validation, calculate a size) awaits
  `rereadList` before its success toast. `rereadList` re-reads a connection's or a database's page
  and details, or an `indexes` row's details, and does not reject. A profile write awaits
  `refetchConnections`. See [pitfalls/olas-refetch-rejects](../pitfalls/olas-refetch-rejects.md),
  sections 1 and 2, for how a re-read can reject.
- **MCP tools** (`resource_list`, `mongodb_index_list`, in `src/sidecar/mcp/tools/browsing/browsingTools.ts`) send no event of their own. The refresh sends the event. The renderer hears about an MCP sync as it hears about a sidebar sync.

## Why no polling

- **Schemas don't change that fast** — DB or collection lists are typically stable across user sessions.
- **Polling loads shared clusters.** A repeated `listDatabases` on a busy production cluster shows
  up in profiling.
- **Opportunistic sync covers the cases users care about** — expand to look at something → sync first → render. The latency cost is amortized over the user's "I want to look at this" intent.
- **Destructive ops in the same app** propagate via the invalidation events, so the user doesn't have to manually refresh.

## What it does **not** sync

- **Document counts** — separate `StatsService.calculateCollectionStats` / `calculateDbSize` (these are user-triggered "calculate size" actions).
- **Document schemas** — `SchemaService.analyzeSchema` is its own thing ([flows/schema-analysis](schema-analysis.md)).
- **Server status or replica set health** — `MonitoringClientPool` + ClusterMonitor tabs handle live monitoring.

## Common failure modes

- **"Sidebar says X exists but the cluster doesn't have it"** — local cache is stale because a sync hasn't run since the deletion. Opening the parent re-checks it if its listing is `stale` or older than five minutes, and its refresh button or F5 re-checks it now.
- **"After I edited the connection, the list still shows the old server"** — an edit of the endpoint, the credentials or the transport reloads the open lists from the new server. A reload that failed leaves its error on the row's status line, and the row's refresh button tries again.
- **"Index access stats are blank"** — `$indexStats` was denied. The sidecar logs `Failed to get $indexStats`. Cluster permissions issue, not a bug.
- **"Collection list missing the one I just created from a query"** — the write marks the list `stale` and lists nothing by itself. Close and open the database row, or refresh it.

## Related

- [flows/connection-lifecycle](connection-lifecycle.md) — the first databases refresh happens when the user first expands the new connection in the tree.
- [entities/ConnectionService](../entities/ConnectionService.md) — provides the MongoDB client (via `withClient` or directly via `MongoClientFactory`).
- [decisions/event-bus-atomic-events](../decisions/event-bus-atomic-events.md) — the invalidation events, with `providerCatalog:invalidate` as the one of a listing.
- [flows/schema-analysis](schema-analysis.md) — separate from tree sync.
- [modules/logic](../modules/logic.md) — the renderer-side trigger (`onExpandedItemsChange` and
  `syncWithLoading`) lives in `sidebar.controller.ts`. It loads a connection's or a database's list
  through `refreshListing` of `sidebar.catalog.ts`, and an `indexes` list through `refreshIndexes`
  of the same file.
