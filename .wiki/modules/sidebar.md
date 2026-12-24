---
title: The sidebar, the map of its pages and the rules they share
type: module
covers:
  - src/sidecar/sidebar/
  - src/sidecar/sidebar/sidebarTree.ts @cf4013b7b0ea
  - src/renderer/data/queries/sidebarTree.ts @c2ebb62dfb8f
  - src/renderer/features/sidebar/sidebar.inputs.ts @9f58cf0a46c2
  - src/renderer/features/sidebar/providerTrees/sidebar.providerTrees.ts @13211e440a16
  - src/renderer/features/sidebar/providerTrees/sidebar.sqlTrees.ts @05e362fc72f6
  - src/renderer/features/sidebar/menu/sidebar.menu.ts @124a7bdb0168
  - src/renderer/features/sidebar/menu/sidebar.actions.ts @91399da3364c
  - src/renderer/features/sidebar/menu/sidebar.contextMenu.ts @2f243c5d7138
  - src/renderer/features/sidebar/rows/sidebar.rows.ts @9ea1e239a507
  - src/renderer/features/sidebar/sidebar.helpers.ts @088f2824c534
  - src/renderer/features/sidebar/providerTrees/mongodb/sidebar.mongoRows.ts @a53452c4ed4c
  - src/renderer/features/sidebar/providerTrees/mongodb/sidebar.mongoRowParts.ts @d00b5803ec52
  - src/renderer/features/sidebar/rows/sidebarTreeNodes.tsx @a10aa39fff09
  - src/renderer/features/sidebar/rows/sidebar.treeRows.tsx @1800af371504
  - src/shared/tree/treeChildFilters.ts @a03c864c102b
  - src/renderer/features/sidebar/rows/sidebar.hiddenRows.ts @5795d25e6267
  - src/renderer/features/sidebar/rows/sidebar.visibility.ts @0af7a52367b6
  - src/renderer/features/sidebar/menu/sidebar.visibilityMenu.ts @e6344c50ae15
  - src/renderer/features/sidebar/rows/hiddenRowParts.tsx @ba6c7a890349
edges:
  - {type: uses, target: storage.md}
  - {type: uses, target: connections.md}
  - {type: uses, target: api-composition.md}
  - {type: related, target: ../flows/sidebar-tree-sync.md}
  - {type: related, target: logic.md}
  - {type: related, target: mcp.md}
  - {type: uses, target: sidebar-tree-store.md}
  - {type: uses, target: sidebar-favorites.md}
  - {type: uses, target: sidebar-sql-tree.md}
  - {type: uses, target: sidebar-sql-menus.md}
  - {type: related, target: redis-connections.md}
  - {type: related, target: providers.md}
  - {type: related, target: connection-tree-select.md}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/__tests__/sidebar.controller.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/providerTrees/__tests__/sidebar.providerTrees.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/menu/__tests__/sidebar.actions.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/rows/__tests__/sidebarTreeNodes.client.test.tsx}
  - {type: tested-by, target: ../../tests/integration/routers/sidebar/sidebarTree.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The sidebar

The sidebar is the app's left rail. It has three sections: Favorites, Pinned and Connections. The
sidecar stores the folders and the order of each section, and the window draws the connection
tree of each engine. This page is the map of the sidebar pages and holds the rules that all of
them share.

The trap: the tree is a parent-pointer structure, and a node row is the only place that holds an
item's folder. A read that leaves out an item, or a move that makes a cycle, hides a whole branch.

## Which page to open

| To change or understand | Open |
|---|---|
| The stored tree: sections, placeholders, folders, moves, cycles, the profile delete, the expansion IDs, the child-row IDs | [sidebar-tree-store](sidebar-tree-store.md) |
| Saved queries: the routes, a SQL favorite, a favorite with no connection, the connection picker, the favorite menu | [sidebar-favorites](sidebar-favorites.md) |
| The PostgreSQL, ClickHouse and SQLite trees: listings, status lines, tree options, IDs, column rows, Refresh All | [sidebar-sql-tree](sidebar-sql-tree.md) |
| The SQL rows' menus, Browse, Reveal, the SQL pins, the details window, the hover cards, Copy DDL | [sidebar-sql-menus](sidebar-sql-menus.md) |
| The Redis tree, its rows, menus and pins | [redis-connections](redis-connections.md) |
| How a MongoDB connection's databases, collections and indexes reach the tree | [flows/sidebar-tree-sync](../flows/sidebar-tree-sync.md) |

From a source file, `bun run wiki:for <path>` names the page.

## Where the code is

| Directory or file | What it holds |
|---|---|
| `src/sidecar/sidebar/` | The routers `sidebarTree`, `favoriteQueries` and `snippets`, their models and repositories, and `treeCycles.ts`. |
| `src/renderer/data/queries/sidebarTree.ts` | `sidebarTreeQuery`, keyed by section, and `refreshSidebarSection`. |
| `src/renderer/features/sidebar/` | The Sidebar controller, its inputs, rows and menus, each engine's tree, and the bridge, the view and the section components. |
| `features/sidebar/sidebar.freshness.ts` | When each MongoDB list was last checked, its last failure, and the one refresh behind F5, the row's button and the menu. |
| `features/sidebar/providerTrees/mongodb/sidebar.catalog.ts` | The listings of the open MongoDB lists, which MongoDB's navigation member owns. |

The renderer paths in the table are under `src/renderer/`.

## The routers

| Router | Procedures |
|---|---|
| `sidebarTree` | `getBySection`, `createFolder`, `removeNode`, `renameFolder`, `toggleCollapsed`, `moveNode` |
| `favoriteQueries` | `getAll`, `add`, `addFromTab`, `syncFromTab`, `assignConnection`, `remove`, `update`, `updateLastUsed` |
| `snippets` | `getAll`, `add`, `update`, `remove`, `reorder`, `resetToDefaults` |

- Pinned collections have no router of their own. Their routes are `providerCatalog.pin`,
  `providerCatalog.unpin` and `providerCatalog.listPins`, in
  `src/sidecar/providers/catalog/providerCatalogPins.ts`.
- The MCP sidebar tools read and write the same models (`src/sidecar/mcp/tools/workspace/sidebarTools.ts`).

## The rules every sidebar page shares

- **One read for each section.** The Sidebar controller is the one reader of
  `sidebarTree.getBySection`. `createSidebarInputs` (`sidebar.inputs.ts`) holds its three keyed
  subscriptions, one for each section.
- **Refresh through the helper.** A writer refreshes a section with
  `refreshSidebarSection(trpc, section)`, and not with a bare `invalidate()`. The helper resolves
  after the refetch and does not reject. With no subscriber (the sidebar hidden) it marks the entry
  stale and resolves at once, and the next mount fetches. Most callers await it before a toast, a
  modal close or a state write. See
  [olas-invalidation-needs-a-subscriber](../pitfalls/olas-invalidation-needs-a-subscriber.md).
- **Rows are data.** `buildTreeNodes` in `sidebar.helpers.ts` builds each row of the connection
  tree as a `SidebarRow`: a label, an icon and an end, each a plain value with a `kind`. It takes
  a MongoDB connection's rows from `sidebar.mongoRows.ts` and another engine's from its tree. The
  bridge calls `toTreeNodes` (`features/sidebar/rows/sidebarTreeNodes.tsx`) one time for each new tree, and
  `features/sidebar/rows/sidebar.treeRows.tsx` draws the pieces.
- **No JSX in logic.** The `.ts` files of `features/sidebar/` hold no JSX, so a logic test reads a
  row's state with no render.
- **One list of engine trees.** `sidebar.providerTrees.ts` holds the engines' trees as one list.
  Each entry is an engine's tree, the provider ID its locators name, and a test for the menu
  targets it owns. Each call asks the entries in order, so a new engine joins with one entry.
- **The order of the entries.** `sidebar.sqlTrees.ts` builds the entries: PostgreSQL first, as the
  default, then ClickHouse, SQLite and Redis. A status row goes to the tree that knows its
  connection, a target to the entry that owns it, and anything else to the first entry.
- **An engine this build does not show.** Its entry has no tree. It owns nothing, is not live, and
  its reveal says why.
- **An entry row.** A row whose Enter and double-click run its tree's `openEntry`. Only Redis's
  tree has one.
- **One registry for the menus.** Each sidebar menu comes from `SIDEBAR_ACTION_REGISTRY`
  (`sidebar.actions.ts`) and one dispatch in `sidebar.menu.ts`. See [providers](providers.md).
- **A menu follows its row.** An open menu whose row left the tree closes, the Pinned section's
  menu too. A click checks the target again (`isMenuTargetLive`), and a click that runs nothing
  shows the toast "<label> unavailable".
- **One UI for every engine.** A SQL or Redis row uses MongoDB's row pieces, menus, hover cards and
  windows through an adapter. Do not build an engine copy of a shared component.

## Hide, Show Again and the hidden rows

- **The rules.** `@shared/tree/treeChildFilters` holds the tree filter of a connection: the
  connection's rule (`dbFilterMode`, `filteredDatabases`), MongoDB's every-database rule
  (`collectionFilterMode`, `filteredCollections`) and the child rules (`childFilters`), one per
  container (`path: [database]` or `[database, schema]`). A child shows only when every rule over it
  shows it (`isChildVisible`). `changeTreeVisibility` is the one change of Hide and Show Again.
- **Storage.** MongoDB keeps the rules in `filter_config` (`connections/profileFilterConfig.ts`
  writes them alone, a view column, so the revision stays). PostgreSQL and ClickHouse keep them in
  their tree options. SQLite and Redis have no tree filter. A save that carries no rules keeps the stored ones on both sides.
- **The route.** `uiState.setTreeVisibility` reads, changes and writes in one transaction and sends
  `uiState:treeVisibility`; a SQL change also sends `providerCatalog:coverage`. No client closes
  and no listing starts again. `sidebar.visibility.ts` calls it and reads the filter again.
- **The hidden row.** `sidebar.hiddenRows.ts` builds "N hidden" (`hidden:<container id>`,
  `utils/hiddenRowIds.ts`) last among a container's children, and each hidden child as the engine's
  own row, dim, with Show Again in place of its refresh button. Its open state is not saved
  (`sidebar.expansion.ts`). A click toggles it, and F5 on it refreshes its container.
- **No row for the system databases alone** (`drawsHiddenRow`): a new connection hides them, and
  a "3 hidden" at the end of every new connection would be noise. No row while the search filter
  has a term, and no row where no Show Again is wired.
- **The menus.** `catalog.hide` (feature `ctx.sidebar.hide`) and `catalog.show`, which has no feature and so
  can never be hidden, form one `visibility` section above the destructive one
  (`sidebar.visibilityMenu.ts`). A MongoDB collection that the every-database rule hides offers
  Show in Every Database. A SQL profile's own database offers Hide off. A pin's menu has neither.
- **Edit Hidden Objects** (`profile.editFilter`, a `hiddenRow` target) on an "N hidden" row opens
  the connection form at its tree select. So does the Edit link of a list the filter hides
  completely. See [connection-tree-select](connection-tree-select.md).
- **Reveal** opens the hidden rows above a hidden object (`mongoHiddenRows`, each SQL tree's
  `revealOf`), so it shows dim in place.

## The MongoDB rows' menus

- A pin whose collection the server no longer lists offers Copy Name and Unpin only. The pinned
  target reads `pinned` or `unavailable` (`sidebar.listActions.ts`).
- The pin rows say Pin and Unpin. Copy Name (`catalog.copyIdentifier`) is on a database row and a
  collection row.
- The tree's double-click and menu title a collection tab with `collectionTabTitle`, as the palette
  does.
- The palette's Enter on a database or a connection reveals it and loads a list that was not
  listed. Mod+Enter sends the reveal event with a `refresh` flag, and the sidebar then calls
  `refreshList`, as F5 and the menu do.

## How to change the common things

- **Add a section writer.** Write the item's node in the item's own transaction, then call
  `refreshSidebarSection` for that section. The rules are on
  [sidebar-tree-store](sidebar-tree-store.md).
- **Add an engine's tree.** Write its `EngineTree` and add its entry in `sidebar.sqlTrees.ts`.
  Then register its navigation controller in `SHIPPED_NAVIGATION`
  (`workspace/providers/navigation/providerNavigationRegistry.ts`).
- **Add a menu row.** Add the action to `SIDEBAR_ACTION_REGISTRY`, then add the row in the
  engine's menu file. Test it in `src/renderer/features/sidebar/menu/__tests__/sidebar.actions.client.test.ts`.
- **Check the look.** `bun run shot 'Sidebar/Postgresql'`, or `--list` for the other sidebar
  scenes.

## Related

- [flows/sidebar-tree-sync](../flows/sidebar-tree-sync.md): how a connection sync reaches the tree
- [logic](logic.md): the renderer's controllers
- [mcp](mcp.md): the sidebar tools of an AI client
- [storage](storage.md): the repositories' JSON-blob convention
- [redis-connections](redis-connections.md): the Redis tree
