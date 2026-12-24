---
title: The sidebar's stored tree (sections, placeholders, folders, moves and tree IDs)
type: module
covers:
  - src/sidecar/sidebar/sidebarTree.ts @cf4013b7b0ea
  - src/sidecar/sidebar/sidebarTreeModel.ts @b7f5de46248e
  - src/sidecar/sidebar/sidebarTreeRepository.ts @3115e9cd2a58
  - src/sidecar/sidebar/sidebarProjection.ts @c00a288a51b7
  - src/sidecar/sidebar/sidebarItems.ts @058c3197708d
  - src/sidecar/sidebar/treeCycles.ts @a6be9816cd08
  - src/sidecar/sidebar/pinnedCollectionsModel.ts @86ed61f1f82e
  - src/sidecar/platform/storage/stages/sidebarNodes.ts @8da2dbfc4d88
  - src/sidecar/platform/storage/stages/treeChildIds.ts @3c40efd3f782
  - src/sidecar/providers/profile/profileDeleteEffects.ts @97418339abff
  - src/sidecar/providers/profile/profileGates.ts @55ef32efe969
  - src/sidecar/workspace/uiState/expandedTreeItems.ts @50ccacfa734a
  - src/sidecar/workspace/uiState/uiStateModel.ts @4b261a633be5
  - src/sidecar/workspace/uiState/uiStateRepository.ts @92be5388dc88
  - src/shared/tree/treeIdProfile.ts @25cc18ba44c9
  - src/shared/tree/treeChildIds.ts @1e9484e01f4b
  - src/renderer/features/sidebar/sidebar.expansion.ts @bfdf870616c8
  - src/renderer/features/sidebar/utils/treeIdHelpers.ts @1b18cf22bdd1
edges:
  - {type: uses, target: sidebar.md}
  - {type: uses, target: storage.md}
  - {type: uses, target: connections.md}
  - {type: related, target: providers.md}
  - {type: related, target: ../flows/sidebar-tree-sync.md}
  - {type: tested-by, target: ../../src/sidecar/sidebar/__tests__/sidebarProjection.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/sidebar/__tests__/treeCycles.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/platform/storage/stages/__tests__/sidebarNodesStage.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/workspace/uiState/__tests__/expandedTreeItems.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/platform/storage/stages/__tests__/treeChildIdsStage.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/tree/__tests__/treeChildIds.client.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/sidebar/sidebarTree.integration.test.ts}
last_verified: 2026-12-23
confidence: high
---

# The sidebar's stored tree

This page covers what the sidecar stores for the sidebar: the nodes of each section, the
placeholders a read adds, folders and moves, and what a profile delete removes. It also covers the
IDs of the tree's rows that the saved expansion holds. The map of the sidebar pages is
[sidebar](sidebar.md).

The trap: a node row is the only place that holds an item's folder. A source of a section's items
that leaves out one row hides that row's node, and its folder is lost.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/sidebar/sidebarTree.ts` | The router. `getBySection` projects the section. |
| `src/sidecar/sidebar/sidebarTreeModel.ts` | `project`, the folder writes, `moveAndReorder` and their checks. |
| `src/sidecar/sidebar/sidebarProjection.ts` | `projectSection`, `placeholderId`, `parsePlaceholder`, `nodeTypeOf`. |
| `src/sidecar/sidebar/sidebarItems.ts` | `sectionItemIds`: the items of each section, in their own order. |
| `src/sidecar/sidebar/sidebarTreeRepository.ts` | The node rows, `resolvePlaceholdersIn`, `removeProfileNodesIn`. |
| `src/sidecar/sidebar/treeCycles.ts` | `assertMoveIsAcyclic`. |
| `src/sidecar/workspace/uiState/expandedTreeItems.ts` | `isProfileTreeId`, and a re-export of `profileOfTreeId`. |
| `src/shared/tree/treeIdProfile.ts` | `profileOfTreeId`: the profile of an expansion ID. |
| `src/shared/tree/treeChildIds.ts` | The codec of a collection's child rows. |

## The sections

- `sidebarTree` is scoped by section: `favorites`, `pinned` or `connections`. Each node carries its
  section and its `nodeType`.
- The item node type of a section is `connection`, `favorite_query` or `pinned_collection`
  (`NODE_TYPE_OF_SECTION`). A pin of `provider_pins` is a `pinned_resource`. Its ID starts with
  `pp:`, and `nodeTypeOf` reads the type from the ID.
- A folder is a node with `nodeType` `folder` and no item.

## A read writes nothing

- `getBySection` calls `SidebarTreeModel.project` with the section's item IDs from
  `sectionItemIds`. It writes no row, so two reads cannot race.
- `projectSection` returns the stored nodes less a node whose item is gone and less a second node
  of one item.
- It adds a placeholder node for each item with no node, at the end of the section's root, in the
  items' order. The placeholder's ID is `item:<section>:<itemId>`.
- A move or a reorder that names a placeholder stores its node first, in the move's transaction
  (`SidebarTreeRepository.resolvePlaceholdersIn`).
- A move of a placeholder whose item does not exist throws "Sidebar node <id> not found", so the
  move stores no node of nothing.
- A remove of a placeholder does nothing, because no stored node exists.

## The sources of a section's items

- The connections section reads `connectionService.allIds()`, which returns the saved connections
  of every provider. `list()` leaves out a row of a provider this build does not register, and that
  row's node would then be hidden.
- The favorites section reads each favorite. The pinned section reads the MongoDB pins, then the
  IDs of `provider_pins`.

## Each item writer keeps its node

- The profile create calls `ProfileDeleteEffects.addSidebarNode`, inside its transaction.
- The favorite add and remove write the node in the favorite's transaction (`FavoriteQueriesModel`).
- The pin and the unpin write the node in the pin's transaction (`ProviderPinsModel`).
- Each writer adds the node at the end of the section's root. So a placeholder shows only for a row
  that something else wrote, and the placeholders follow the connections' `sort_order`.
- The stage `m04-sidebar-nodes` brought a v1 store to that state one time. It removed the orphan and
  duplicate nodes and added the missing ones. See [store-stages](store-stages.md).

## Folders and moves

- Only a folder takes a name. `renameFolder` of an item node throws, because an item takes its label
  from what it points at, and the inputs cannot clear a name again.
- Only a folder holds children. A node under an item would be stored and counted, but the tree draws
  no children of an item.
- A move or a new folder refuses a parent folder of another section, because such a node is in no
  section's tree.
- A write to a node ID that does not exist throws "Sidebar node <id> not found". This is how an MCP
  client sees that a write hit nothing. `reorderChildren` is the exception: it skips an ID it does
  not find and answers as if it wrote it.
- `moveNode` writes the move and the order of its siblings as one write (`moveAndReorder`).

## Why the sidecar checks for a cycle

- `assertMoveIsAcyclic` refuses a move that makes a node its own ancestor. Each path that
  changes the `parentId` of a node goes through `SidebarTreeModel.moveAndReorder`, which calls it.
- A→B→A leaves both nodes in the section with neither reachable from the root. The whole branch
  goes from the tree with no way to drag it back, and the drag layer's ancestor walk loops on it.
- The drag handler checks too, but MCP and a direct tRPC call do not pass through it. So the check
  is in the sidecar.
- The walk goes up from the new parent and keeps a set of the nodes it saw. Therefore a store that
  is already cyclic does not hang it.

## What a profile delete removes

- The row delete runs in `ProviderProfilesService.delete`, and the foreign keys do the rest.
- Before the row goes, in the same transaction, `ProfileDeleteEffects.removeSidebarState` removes
  the profile's node, the nodes of its pins and its saved expansion IDs.
  `SidebarTreeModel.removeProfileNodesIn` and `UIStateModel.forgetProfileIn` do the writes.
- `forgetProfileIn` also removes the profile's tree options and its saved SQL expansion.
- A favorite stays, with no connection. See [sidebar-favorites](sidebar-favorites.md).
- `uiState.updateExpandedTreeItems` drops each ID of a profile that no longer exists. This way a
  window that still shows a deleted profile cannot write its IDs back.
- The sidebar drops a gone profile's IDs from its expansion in memory too (`pruneProfiles` in
  `sidebar.expansion.ts`). It writes nothing.

## The expansion IDs of a profile

- `profileOfTreeId` gives the profile of an expansion ID. `connection:<id>` is the profile's row.
  A `db:` or `collection:` ID holds the profile's ID as its first part.
- A child row's ID reads through its collection's ID, so it belongs to the same profile.
- `isProfileTreeId` compares that profile to the deleted one. The sidecar and the sidebar use the
  same rule, from `src/shared/tree/treeIdProfile.ts`.
- The SQL and Redis rows (`pr:` and `nav:` IDs) are not in `expandedTreeItems`. Each engine saves
  them under its own key. See [sidebar-sql-tree](sidebar-sql-tree.md).

## The IDs of a collection's child rows

- A child row's ID is a prefix before its collection's ID: `indexes:<collection ID>`,
  `schema:<collection ID>`, `validation:<collection ID>`, and `index:<name>:<collection ID>` for an
  index.
- The index name is URI-encoded, so it holds no colon. The name, and not a position, names the
  index, because a refresh can reorder the list, and a position would then move an open menu to
  another index.
- A collection's ID starts with `collection:`, and no child row's ID does. So a collection named
  `x:schema` or `logs:index:2024` is a collection.
- `src/shared/tree/treeChildIds.ts` is the one codec: `collectionChildId`, `indexRowId`,
  `parseCollectionChildId` and `isCollectionId`. `parseCollectionChildId` returns `undefined`
  unless `collection:` follows the prefix.
- The sidebar builds and reads child rows only through the codec. `isCollectionLeafId`
  (`utils/treeIdHelpers.ts`) calls `isCollectionId`, and `sidebar.treeRows.tsx` reads it to pick a
  child row's icon.
- An index row is a leaf, so a saved expansion holds none.
- The stage `m04-tree-child-ids` mapped the saved expansion IDs from v1's suffix shape
  (`<collection ID>:schema`) one time. A database ID does not map: a database named `foo:indexes`
  keeps its ID.

## How to change the common things

- **Add a section's item source.** Return every row in `sectionItemIds`, of every provider, and
  write the node in the item's own transaction with `SidebarTreeModel.addItemNodeIn`.
- **Add a child row kind.** Add the kind to `CollectionChildKind` and the `CHILD_ID` pattern in
  `src/shared/tree/treeChildIds.ts`, and a case to `src/shared/tree/__tests__/treeChildIds.client.test.ts`.
- **Add a write to the tree.** Put it in `SidebarTreeModel` with its checks, and refuse a missing
  node with an error. Test it in `tests/integration/routers/sidebar/sidebarTree.integration.test.ts`.

## Related

- [sidebar](sidebar.md): the map of the sidebar pages
- [sidebar-favorites](sidebar-favorites.md): the favorites section
- [providers](providers.md): the pins of `provider_pins`
- [store-stages](store-stages.md): the migration stages
