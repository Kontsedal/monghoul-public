---
title: Saved queries in the sidebar (favorites, SQL favorites, the connection picker)
type: module
covers:
  - src/sidecar/sidebar/favoriteQueries.ts @09dad0bb859a
  - src/sidecar/sidebar/favoriteQueriesModel.ts @b48e4742c95d
  - src/sidecar/sidebar/favoriteQueriesRepository.ts @46ab6d63379c
  - src/sidecar/sidebar/favoriteProviderFields.ts @35f858b1aea8
  - src/sidecar/providers/sql/run/sqlRequestSchema.ts @d53dc6f496c5
  - src/sidecar/query/mongodbTabs.ts @0a839453a49c
  - src/sidecar/connections/profileDelete.ts @2db41537d6e5
  - src/shared/providers/postgresql/postgresqlFavorite.ts @9136fce676d6
  - src/renderer/data/writes/favorites.ts @96c474829879
  - src/renderer/features/modals/query/pickConnectionModal/pickConnectionModal.controller.ts @82565d9a3055
  - src/renderer/features/modals/query/pickConnectionModal/index.tsx @8d95f46c0834
  - src/renderer/features/sidebar/menu/sidebar.menuActions.favorite.ts @e39fb9668982
  - src/renderer/features/sidebar/menu/sidebar.menu.ts @124a7bdb0168
  - src/renderer/features/sidebar/sidebar.targets.ts @f9cb7c5f2634
  - src/renderer/features/sidebar/components/favoriteQueriesSection/index.tsx @d72d874d429e
  - src/renderer/features/commandPalette/items/commandPalette.items.ts @b4c51c0c507b
  - src/renderer/features/commandPalette/commandPalette.actions.ts @0e31d5bff3b9
  - src/renderer/features/mongodbQuery/queryTab.controller.ts @b0e6067a4f69
  - src/sidecar/mcp/tools/workspace/favoriteTools.ts @b1486faa7926
edges:
  - {type: uses, target: sidebar.md}
  - {type: uses, target: sidebar-tree-store.md}
  - {type: uses, target: storage.md}
  - {type: related, target: redis-console.md}
  - {type: related, target: mcp.md}
  - {type: tested-by, target: ../../tests/integration/routers/sidebar/favoriteQueries.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/sidebar/postgresqlFavorites.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/sidebar/__tests__/favoriteProviderFields.unit.test.ts}
  - {type: tested-by, target: ../../src/renderer/data/writes/__tests__/favorites.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/modals/query/pickConnectionModal/__tests__/pickConnectionModal.controller.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/menu/__tests__/sidebar.menuActions.favorite.client.test.ts}
last_verified: 2026-12-23
confidence: high
---

# Saved queries in the sidebar

This page covers the Favorites section: the `favoriteQueries` routes, a MongoDB, SQL or markdown
favorite, a favorite whose connection is gone, the connection picker and the favorite's menu. A
Redis favorite holds a console's text, and its rules are on [redis-console](redis-console.md).
The node of each favorite is on [sidebar-tree-store](sidebar-tree-store.md).

The trap: a favorite this build cannot read is `unavailable`, and no route writes it again. A
write that skips the check overwrites bytes that a newer version saved.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/sidebar/favoriteQueries.ts` | The router, `refuseUnavailablePayload`, `validRequest`. |
| `src/sidecar/sidebar/favoriteQueriesRepository.ts` | `toFavorite`, `viewColumnsOf`, `assignConnection`. |
| `src/sidecar/sidebar/favoriteProviderFields.ts` | `providerFieldsOf` and `providerColumns`: a row's request and view. |
| `src/sidecar/providers/sql/run/sqlRequestSchema.ts` | `sqlRequestSchemaFor`: the request schema of each SQL engine. |
| `data/writes/favorites.ts` | `openFavorite`, `openFavoriteOn`, `noConnectionLabel`, `UNAVAILABLE_FAVORITE_TEXT`. |
| `features/modals/query/pickConnectionModal/` | The connection picker. |
| `features/sidebar/menu/sidebar.menuActions.favorite.ts` | The favorite menu's handlers. |

The renderer paths in the table are under `src/renderer/`.

## The routes

- Each write but `updateLastUsed` broadcasts, so another window sees the change. `add` and `addFromTab` send
  `favoriteQueries:added` with the new favorite's fields.
- `remove` clears the favorite's link from each open tab and sends `favoriteQueries:removed` with
  those tab IDs. The other writes send `favoriteQueries:invalidate`.
- `favoriteQueries.add` has no renderer caller. It stays because the tests seed favorites with it,
  and `tests/integration/routers/routeCallers.integration.test.ts` names it.
- A favorite keeps its `sortOrder`. The router has no reorder route.
- A rename of a tab linked to a favorite renames the favorite too (`tab.updateTitle` in
  `src/sidecar/query/mongodbTabs.ts`), whatever the engine.

## How a row reads

- `toFavorite` is the one row mapper, so `getAll` and `getById` cannot differ. It returns
  `providerId` and `formerConnectionName` when the row has them.
- `viewColumnsOf` decodes each view column on its own: `viewType`, `pinnedColumns`,
  `readPreference`, `chartConfig`, `tableConfig`, `treeConfig` and `pageSize`. A value of the wrong
  shape reads as unset, and the repository logs the favorite's ID and the field names. This way one
  bad row does not break the whole list.
- The view shapes are the ones the tab decoder and the router use. `RESULT_VIEW_TYPES` comes from
  `src/sidecar/workspace/tabs/tabRowDecoder.ts`.

## A SQL favorite

- A SQL favorite is a `query` row whose `provider_id` names its request's engine: `postgresql`,
  `clickhouse` or `sqlite`. Its `provider_request` is the authority.
- `providerColumns` writes `code` and `db_name` as mirrors of the request's text and database.
  Therefore the lists and the search read each engine the same way.
- `providerFieldsOf` decodes the request whole with the row's engine's schema
  (`sqlRequestSchemaFor`). A request that does not validate, or that names another engine, makes
  the favorite `unavailable`: `version` when its version is newer, `request` otherwise.
- A row of a provider with no request schema here is `unavailable: 'provider'`.
- The view state decodes on its own. A bad view reads as unset, and the request still opens.
- `addFromTab` of a SQL draft saves its request and its view (`view`, `table` and the chart).

## What no route writes

- `syncFromTab`, `assignConnection` and an edit of the text of an unavailable favorite throw
  `PRECONDITION_FAILED`, and its bytes stay. A rename still works.
- `addFromTab` and `syncFromTab` call `refuseUnavailablePayload` after they read the tab.
- A tab that a newer version saved holds only what this build could read of it. Its save would
  write that guess.
- The refusal is `PRECONDITION_FAILED`: "This tab was saved by a newer version of Monghoul, so it
  is not saved to a favorite."
- The query toolbar's save-favorite action returns at once for such a tab.
- A move or an edit validates the new request first (`validRequest`, `BAD_REQUEST`). This way an
  empty database or a text over the limit cannot make a favorite unavailable.
- `syncFromTab` of a SQL draft writes only onto a favorite of the draft's engine. A query tab
  writes only onto a MongoDB favorite. A markdown tab does not write onto a favorite with a
  request, such as a SQL one. Each such case is `BAD_REQUEST`.

## A favorite with no connection

- `favorite_queries.connection_id` is `ON DELETE SET NULL`. A profile delete keeps the favorite and
  its tree node, with no connection.
- The delete writes the connection's name in `favorite_queries.former_connection_name`.
- The Favorites section and Ctrl+K list such a favorite with `noConnectionLabel`: "No connection
  (was Prod)", or "No connection" when no name was kept.
- A tab with `connectionId === ''` reads as having no connection. History's Open in tab makes one
  for a query whose connection was deleted. The query tab controller exposes `noConnection`, and
  the bar asks for a connection.

## Give a saved query a connection

- `favoriteQueries.assignConnection` takes `{id, connectionId, dbName}` and is the one write. It
  clears `former_connection_name`.
- It refuses a favorite that is not a query and a connection that does not exist (`NOT_FOUND`). It
  refuses a connection of another provider than the favorite's (`BAD_REQUEST`). The router gets
  `providerOf` from `src/sidecar/api.ts`.
- A SQL favorite's request moves to the new database too, through `validRequest`.
- When another window deletes the favorite after the route's read, the model answers `false`. The
  route then throws "Saved query not found" and broadcasts nothing.

## Open a favorite

- `openFavorite` activates the favorite's open tab when one exists. It answers `'tab'` or
  `'picker'`.
- An unavailable favorite shows the toast `UNAVAILABLE_FAVORITE_TEXT` and opens nothing.
- A query favorite with no connection opens the connection picker.
- A SQL favorite opens as a draft of its engine through `providerTabs.create`, with its request,
  its view, its `favoriteId` and its text formatted. It runs one time on open, and the sidecar
  runs only a read. A MongoDB favorite runs on open only with its connection's auto-run setting on.
- A favorite that an assistant saved (`savedBy: 'assistant'`, the `saved_by` column) opens and does
  not run, because the user has not read its query. `favorite_save` sets the mark. A write of new
  text by the user clears it (`update` in `favoriteQueriesRepository.ts`), and a rename keeps it.
- Ctrl+K brings the main window forward only for `'tab'`.

## The connection picker

- The `pick-connection` modal has two purposes. `open` opens a tab on the picked connection through
  `openFavoriteOn`. That tab does not run, with auto-run on or off, because the user has not seen
  the query on that connection.
- With `open`, "Keep this connection" is on by default and also assigns the pick. `assign` assigns
  and opens nothing. Cancel writes nothing.
- The picker lists only connections of the favorite's own database type, from the summaries of
  each engine (`providerProfilesListQuery`). It lists none for an unavailable favorite.
- `intro` says where the saved query runs now, or that it has no connection. With no connection to
  choose, the picker shows `emptyText`.
- An Assign starts on the connection the query runs on now. A SQL favorite needs a database.
- From a detached window, a picked open focuses the main window (`MAIN_WINDOW_LABEL`).
- Three places open the picker: a click on the row, the row's menu and Ctrl+K. In Ctrl+K,
  Mod+Enter on a saved query is Assign connection (`rowActions` in `commandPalette.actions.ts`).

## The favorite's menu

- The target kind is `favorite` (`FavoriteMenuTarget` in `sidebar.targets.ts`).
  `favoriteSections` in `sidebar.menu.ts` builds the menu.
- A query gets Open, Assign Connection and Copy Query, then Edit, then Delete. A note gets Open,
  Edit and Delete.
- The handlers read the favorite from the list at the click. `isMenuTargetLive` closes the menu
  when the favorite is gone.

## Saved from a SQL draft and over MCP

- The draft's toolbar has MongoDB's favorite controls and the `favorite.save` key. Each save waits
  for the save lane to write the draft, and a failed write saves nothing.
- `favorite_save` over MCP takes a MongoDB or a PostgreSQL connection. For PostgreSQL, `code` is the
  SQL and the optional `schema` is the search path.

## How to change the common things

- **Add a view column.** Add it to `VIEW_COLUMNS` in `favoriteQueriesRepository.ts`, to the `add`
  and `update` inputs and to `addFromTab` and `syncFromTab`. Follow [a store column](../guides/how-to-sidecar.md#a-store-column) for the
  column.
- **Add a SQL engine's favorites.** Return its schema from `sqlRequestSchemaFor`. The engine's
  draft then saves, syncs and reads through the same code.
- **Change what the picker lists.** Edit the filter in `pickConnectionModal.controller.ts` and its
  test in `src/renderer/features/modals/query/pickConnectionModal/__tests__/`.

## Related

- [sidebar](sidebar.md): the map of the sidebar pages
- [redis-console](redis-console.md): a Redis favorite
- [mcp](mcp.md): the favorite tools
