---
title: WorkspaceRepository
type: entity
covers:
  - src/sidecar/workspace/workspaceRepository.ts @73aace176f90
  - src/sidecar/workspace/workspaceModel.ts @b1019e7a9ea0
edges:
  - {type: documented-in, target: ../guides/db-guide.md}
  - {type: related, target: ../guides/db-tab-fields.md}
  - {type: uses, target: ../modules/storage.md}
  - {type: related, target: ../flows/tab-save-lanes.md}
  - {type: related, target: ../pitfalls/two-workspace-writers-interleave-at-an-await.md}
last_verified: 2026-12-22
confidence: high
---

# `WorkspaceRepository`

`WorkspaceRepository` saves and loads the workspace: its panels, its tabs and its detached windows.
The fields of one tab type live in the `data` JSON column of the `tabs` table. Read this page before
you add a field to a tab or a write to a tab's row. The trap: a new field needs the save mapping and
the field list in `tabRowEncoder.ts`, and the load mapping in `tabRowDecoder.ts`. A missed one loses
the value with no error. [db-tab-fields](../guides/db-tab-fields.md) lists every place.

## What it owns

- `workspaces` table (the top-level container; an install has one workspace).
- `panels` table (children of a workspace).
- `tabs` table — query, markdown, json-viewer, cluster-monitor, user-management, database-map, provider-query and redis tabs (`TAB_TYPES` in `src/shared/tabTypes.ts`). The `data` JSON column holds per-type fields.

`getOpenTabsByConnectionId(connectionId, types)` answers the open tabs of the given types whose `data.connectionId` is the profile, each with its `panelId` (`null` for a detached tab). `WorkspaceModel.closeProfileTabs` uses it, then `deleteTabsByConnectionId(connectionId, types)`,
which removes the profile's rows of those types, open or closed, and answers how many went. Both delegate to `profileTabs.ts`, so the repository stays under the line cap.

## The three mapping points of a tab field

[db-tab-fields](../guides/db-tab-fields.md) has the steps to add a field.

| Step | Method | Where | Why |
|---|---|---|---|
| Save | `encodeTabData()` in `tabRowEncoder.ts`, called by `createTab()` | Serializes `QueryTab` → `data` JSON, with `version: 1` for a query tab | Without this, the field never reaches the DB |
| Update | `updateTab()` | `TAB_DATA_FIELDS` (`tabRowEncoder.ts`) filters partial updates | Without this, partial updates silently skip the field |
| Load | `rowToTab()` (`workspaceRowMapping.ts`), with the schema in `tabRowDecoder.ts` | Deserializes `data` JSON → `QueryTab` | Without this, the field never returns on read |

A `provider-query` tab has its own mapping in `providerTabData.ts` (decode, encode, request and view
writes). A `redis` tab has `redisTabData.ts`. Their run writes go through
`updateProviderTabRun(tabId, work, rowType)`. It is one link of the chain that writes `data` and
`tab_results.result` in one transaction. A closed tab takes a `data` write, so a run that ends
after the close clears its mark. A closed tab never takes a result, because the close deleted it.
Their other writes go through `updateProviderTabData(tabId, work, rowType)`. That method is one
link of the tab's chain. It reads the stored `data` object, or `null` for a tab that is gone,
closed or of another kind, and writes the object that `work` answers. `rowType` is
`'provider-query'` or `'redis'`. `assertPayloadWritable` throws for a provider row and for a Redis
row, so `updateTab` does not merge MongoDB fields into them.

Missing any one of these causes a silent data round-trip failure. See [guides/db-tab-fields](../guides/db-tab-fields.md).

## A query row of a newer version is read only

`updateTab` calls `assertPayloadWritable` before a data or result write. For a query row whose `version` is not 1 (`isKnownTabPayload`, `src/shared/providers/mongodb/mongoTabPayload.ts`), it throws `TabPayloadUnavailableError` (`tabRowEncoder.ts`). `updateTabCode` answers `missing` and `updateTabResult` answers `false` for such a tab. A write to an ordinary query row adds `version: 1` to the merged JSON. See [modules/workspace](../modules/workspace.md).

## The per-tab update chain and the result write

`updateTab` runs each write after the earlier writes of the same tab (`chainTabWork`, a promise chain
per tab). `updateTabResult(tabId, next)` runs in the same chain. It reads the stored
result, calls `next` with it, and writes the answer. It returns `false` for a tab that is gone,
closed or not a query tab, and for a `next` that answers `null`. The read is inside the chain, so
a run's result and a chart save cannot overwrite each other. A closed tab takes no late result,
because `softDeleteTab` removes the result row and a restore would bring a stale one back.
`softDeleteTab` and `restoreTab` run in the same chain, so a result write cannot land between the
close and the delete of the result row.
`WorkspaceModel.setTabExecuting`, `setTabResult`, `setTabUnsaved` and `saveChartConfig` all use it.

Every result written through the repository carries `version: 1` (`withResultVersion`, including
`createTab` for a cloned result). `rowToTab` reads the stored result with `decodeStoredResult`: an
absent or `1` version reads as it is, and any other value reads as an unavailable result.

## The structural writes

The repository calls the transactions in `structureWrites.ts`: `deletePanel(panelId, changes)`, `createPanelInLayout`, `detachTab`, `reattachTab`, `closeDetachedTab` and `reorderTabs`. `createTab` and `softDeleteTab` also write their rows in one transaction. `deletePanel` throws `PanelNotEmptyError` for a panel with an open tab. `closeDetachedTab` runs in the tab's chain like `softDeleteTab`. The per-tab chain orders only the writes of one tab. The workspace write lock that `WorkspaceModel` owns orders the structural writes against each other. Work in the chain must not take the lock. See [modules/workspace](../modules/workspace.md).

## The code write and its revision

`updateTabCode(tabId, code, expectedRevision?)` runs in the same per-tab chain. It reads the stored
query tab and its `codeRevision`, which reads 0 when the row never had one. With an
`expectedRevision` that differs from the stored one, it writes nothing and answers
`{status: 'conflict', revision, code}`. Otherwise it writes the code, raises the revision by one and
answers `{status: 'saved', revision}`. A tab that is gone or is not a query tab answers
`{status: 'missing'}`. A write with no `expectedRevision`, such as the MCP `workspace_update` tool,
always writes and raises the revision. The read is inside the link, so two writes cannot both pass
the check. `WorkspaceModel.updateTabCode` only forwards the call. The window side is in
[flows/tab-save-lanes](../flows/tab-save-lanes.md).

## What "tab type-specific" means

The `tabs` table has shared columns (id, panel_id, type, order, etc.) and one `data` JSON column. Each tab type packs its own fields inside `data`. Repository methods write and read the packed JSON; models never see raw JSON.

A field that is **shared** across tab types (e.g. title, order) is a regular column. A field specific to one type (e.g. `viewType` for query tabs, `content` for markdown tabs) lives in `data`.

## When to add a dedicated column instead

Only if you need:

- SQL-level filtering or sorting on the field, or
- An index on the field.

Otherwise: stay inside `data`. A new column needs the steps of [a store column](../guides/how-to-sidecar.md#a-store-column) instead.

## Who consumes it

- `WorkspaceModel` — the only model that talks to this repository.
- Indirectly: `workspace`, `panel`, `tab`, `window` sub-routers.
- Many renderer features end up here (tab CRUD, panel split, etc.; see [modules/logic-writes](../modules/logic-writes.md)).

## Related

- [guides/db-tab-fields](../guides/db-tab-fields.md) — the failure mode in detail.
- [pitfalls/zod-strips-unknown-fields](../pitfalls/zod-strips-unknown-fields.md) — the *other* place fields silently disappear.
- [db-guide](../guides/db-guide.md): the rules of the store's schema.
