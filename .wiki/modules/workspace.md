---
title: Workspace domain (src/sidecar/workspace/)
type: module
covers:
  - src/sidecar/workspace/
  - src/sidecar/workspace/workspace.ts @5c891b0b3497
  - src/sidecar/workspace/workspaceWrites.ts @e655682b00c0
  - src/sidecar/workspace/structureWrites.ts @d6f4a7d398f5
  - src/sidecar/workspace/workspaceModel.ts @b1019e7a9ea0
  - src/sidecar/workspace/workspaceRepository.ts @73aace176f90
  - src/sidecar/workspace/uiState/uiStateModel.ts @4b261a633be5
  - src/sidecar/workspace/uiState/uiStateRepository.ts @92be5388dc88
  - src/sidecar/workspace/tabs/tabRowDecoder.ts @b085269af036
  - src/sidecar/workspace/tabs/tabRowEncoder.ts @0aa6e6e47291
  - src/sidecar/workspace/workspaceRowMapping.ts @d3a7051e737b
  - src/shared/providers/mongodb/mongoTabPayload.ts @ccf2ffbdfb65
  - src/sidecar/workspace/tabs/providerTabData.ts @274529361dee
  - src/sidecar/workspace/tabs/providerTabWrites.ts @b45a33f4cd73
  - src/sidecar/query/providerTabs/providerTabs.ts @4bbf81165bdf
  - src/shared/providers/providerTab.ts @daa7dc24257f
  - src/sidecar/workspace/tabs/redisTabData.ts @8e27c798e663
  - src/shared/providers/redis/redisTab.ts @4a749c623ebb
  - src/shared/tabTypes.ts @35526dfe2245
edges:
  - {type: uses, target: storage.md}
  - {type: uses, target: api-composition.md}
  - {type: related, target: ../entities/WorkspaceRepository.md}
  - {type: related, target: query.md}
  - {type: related, target: logic.md}
  - {type: related, target: ../guides/db-tab-fields.md}
  - {type: related, target: ../pitfalls/tab-check-constraint-rebuild.md}
  - {type: related, target: ../pitfalls/zod-strips-unknown-fields.md}
  - {type: related, target: ../pitfalls/two-workspace-writers-interleave-at-an-await.md}
last_verified: 2026-12-23
confidence: high
---
# Workspace domain (`src/sidecar/workspace/`)

This domain holds the persisted shape of the app. That is which windows exist, how their panels are
split, which tabs are in them, and every user preference that is not a connection. Read this page
before you change a tab, a panel, a window or a preference. One file, `workspace.ts`, exports four
routers: `workspace`, `panel`, `window` and `uiState`.

The trap: a structural write (panel, layout, window, tab placement) reads and writes several rows
with an `await` between the steps. Two writers mix their steps unless the write runs
under the `WorkspaceModel` write lock and in one SQLite transaction.

## Where the code is

The paths are under `src/sidecar/workspace/`.

| File | What it holds |
|---|---|
| `workspace.ts` | The four routers. |
| `workspaceModel.ts` | `WorkspaceModel`: the business surface. It owns one `WorkspaceWrites` and takes the lock at each structural entry point. |
| `workspaceWrites.ts` | `WorkspaceWrites.run(fn)`: the FIFO write lock. |
| `structureWrites.ts` | The multi-statement writes, each one SQLite transaction. |
| `workspaceRepository.ts` | `WorkspaceRepository`: Drizzle reads and writes, and the per-tab chain `chainTabWork`, which runs the writes of one tab one after the other. |
| `tabs/tabLifecycle.ts`, `layout/panelOperations.ts`, `layout/windowOperations.ts`, `workspaceAssembly.ts`, `workspaceState.ts` | The helpers that the model calls under its lock, and the shell for the renderer. |
| `tabs/tabRowDecoder.ts`, `tabs/tabRowEncoder.ts`, `workspaceRowMapping.ts` | Row to tab (`rowToTab`) and tab to row. |
| `tabs/providerTabData.ts`, `tabs/providerTabWrites.ts` | The row of a SQL draft tab (`provider-query`) and its writes. |
| `tabs/redisTabData.ts`, `tabs/redisTabWrites.ts` | The row of a `redis` tab and its writes. |
| `uiState/uiStateModel.ts`, `uiState/uiStateRepository.ts`, `uiState/providerUiState.ts` | The preference store and a profile's own UI state. |

## The routers

| Router | Owns | Procedures |
|---|---|---|
| `workspace` | the shell: layout tree and layout sizes | `get`, `getShell`, `updateLayoutSizes` |
| `panel` | panels within a window | `splitAndMoveTab`, `rename` |
| `window` | detached windows | `detachTab`, `reattachTab`, `close`, `updateBounds` |
| `uiState` | every non-connection preference | mostly `get` and `set` pairs |

`getShell` is the one the renderer subscribes to. It returns the structure (panels, tab ids,
layout and `tabMeta`) without tab bodies. The renderer fetches the body of one tab through `tab.get`,
so the app opens with fifty tabs without a read of fifty query bodies.

The AI panel tools call `WorkspaceModel.splitPanel` and `removePanel`, and no route does.
`tests/integration/routers/routeCallers.integration.test.ts` fails when a route has no renderer caller. A test
that needs such a panel call makes it through `tests/helpers/app/panelOps.ts`.

## `uiState` is a wide, flat preference store

- Only `uiStateRepository.ts` writes the `ui_state` table, apart from the migration stages.
  `ThemesModel` and `OperationLogsModel` write their settings through `UIStateModel`. The secrets
  migration stamps the key through `stampSecretKeyIn`, which `uiStateRepository.ts` exports.
  `src/sidecar/workspace/uiState/__tests__/uiStateWriters.unit.test.ts` fails when another file under `src/sidecar`, outside
  `platform/storage/stages/`, writes the table by Drizzle or by raw SQL.
- Each preference is a pair on the router and a column or JSON blob in `uiStateRepository.ts`. The
  recipe is "A preference" in [how-to-renderer](../guides/how-to-renderer.md#a-preference). The two
  steps that people forget are the new migration stage and the Zod schema, which
  [silently strips unknown fields](../pitfalls/zod-strips-unknown-fields.md).

A SQL or Redis profile keeps its own UI state in the `kv` table, not in `ui_state`
(`ProviderUiStateRepository`, `uiState/providerUiState.ts`). It holds the tree options (`PostgresqlTreeOptions`)
and the saved catalog expansion. `Show system schemas` has its own key. The Explain menu's choice
has one too, `providerExplain:<engine>:<connection>`, a JSON of `{version: 1, mode, options}`
(`setExplain`). A read of another version or shape gives null, and the engine's default applies. A
save pushes `uiState:providerState`, so every window reads the state again.

- The `uiState` router has `getProviderState`, `setProviderTree`, `setProviderNavigation` and
  `setProviderExplain`. The three writes answer `NOT_FOUND` when no SQL or Redis profile has the ID.
- `setProviderTree` takes at most `FILTERED_DATABASES_MAX` names of at most `FILTERED_DATABASE_NAME_MAX`
  characters. The read drops a stored name outside those bounds, so a hand-edited value cannot make
  the next save fail.
- `setTreeVisibility` is the tree's Hide and Show Again of one row, on a MongoDB, PostgreSQL or
  ClickHouse profile (`uiState/treeVisibility.ts`, `src/shared/tree/treeChildFilters.ts`). It answers `NOT_FOUND` for
  any other profile and `BAD_REQUEST` for a change over the bounds, and pushes
  `uiState:treeVisibility` (a SQL change also `providerCatalog:coverage`). `setProviderTree` takes
  optional `childFilters`; with none it keeps the stored rules.
- `UIStateModel.forgetProfileIn` removes every key of the profile, and its expanded tree items,
  inside the profile delete's transaction. `keysOf` must list each engine that stores a key.

## The structural writes are serialized

`WorkspaceModel` owns one `WorkspaceWrites`. Its `run(fn)` is a FIFO lock. A failed `fn` does not
stop the queue, and the caller gets the error. An `AsyncLocalStorage` marks the work that holds the
lock, so a `run` inside that work calls `fn` at once and does not wait for itself. The mark closes
when the work settles. A listener that writes the workspace must not start in the context of a
holder, because it would skip the queue.

These `WorkspaceModel` methods take the lock at their entry point: the tab adds, `cloneTab`,
`removeTab`, `restoreTab`, `activateTab`, `reorderTabs`, `openDatabaseMapTab`, `closeProfileTabs`,
`getDefaultPanelId`, `removePanel`, `moveTabToPanel`, `splitPanel`, `splitAndMoveTab`,
`updateLayoutSizes`, `detachTab`, `reattachTab` and `closeDetachedWindow`. The `openKeys` and
`openConsole` of its `redisTabs` take the same lock. The helpers in `tabs/tabLifecycle.ts`,
`layout/panelOperations.ts` and `layout/windowOperations.ts` do not take it.

Content writes (code, result, chart, title) stay in the per-tab chain,
`WorkspaceRepository.chainTabWork`. Work under the lock can take the tab chain. Work in the tab chain
must never take the lock. See
[pitfalls/two-workspace-writers-interleave-at-an-await](../pitfalls/two-workspace-writers-interleave-at-an-await.md).

`structureWrites.ts` holds the multi-statement writes. Each one is one SQLite transaction with a
synchronous callback, so nothing inside it yields:

| Write | What the transaction changes |
|---|---|
| `reattachTabRows` | The window row goes. The tab joins the panel at the highest `order` plus one. The panel and the workspace make it the active one. `reattachTab` first checks that the tab and the panel exist and throws when one does not. |
| `detachTabRows` | The source panel's active tab, the tab's `panelId`, and the new window row. |
| `deletePanelRow` | The layout without the panel, `activePanelId` reset to the fallback when it named the panel, and the panel row. |
| `insertPanelInLayout` | The panel row, the layout that names it, and `activePanelId` with `activate`. |
| `renumberTabs` | `order` 0 to n-1 for the named tabs. |
| `softDeleteTabRows` | The close of a tab and the delete of its result row. `closeDetachedTabRows` adds the delete of the window row. |
| `restoreTabRow` | The reopen of a tab in a panel. A `provider-query` tab comes back with no `execution` mark, because the run of a closed tab has nobody to report to. |

`createTab` writes the tab row and its result row in one transaction. `ensureDefaultWorkspace`
writes the workspace row and its first panel in one transaction. `deleteTabsOfProfile` also clears
the `activeTabId` of a panel that named a deleted row.

Rules:

- `deletePanel` refuses a panel with an open tab and throws `PanelNotEmptyError`. The
  `tabs.panel_id` key is `ON DELETE SET NULL`, so such a delete would put the tab in no panel and no
  window. `removePanel` moves the tabs out first. It closes a panel when another panel is in the main
  layout (the rule of `cleanupEmptyPanel`), and that includes the default panel. The tabs go to the
  default panel, or to another panel in the layout when the default is the one closing. The last
  panel of the layout stays.
- `closeDetachedWindow` rejects the pending approval first. When that throws, the window and its tab stay.
- A tab that moves to another panel is mounted again, so
  [its React state is lost](../pitfalls/react-state-dies-on-a-panel-move.md). An inactive tab stays
  mounted and hidden, and a child can
  [show through it](../pitfalls/visibility-visible-shows-through-a-hidden-tab.md).
- An appended tab takes the highest `order` of the panel plus one (`nextOrder` in
  `tabs/tabLifecycle.ts`). Do not use the count of open tabs: after a close in the middle, two tabs
  would get one `order`.
- A tab add that names a panel that no longer exists lands in the focused panel, and the answer names
  that panel (`landingPanelId`). Without this rule the add fails on the foreign key.
- `getDefaultPanelId` counts the layout's single panel only when its row exists. The repair that
  creates a panel writes the row, the layout and `activePanelId` in one transaction
  (`createPanelInLayout`).

## A profile delete and the tabs

`WorkspaceModel.closeProfileTabs(connectionId)` reads `getOpenTabsByConnectionId` and closes only the
open `cluster-monitor`, `user-management` and `database-map` tabs of the profile (`PROFILE_BOUND_TABS`).

- A panel tab goes through `removeTab(..., { purge: false })`. A detached tab goes through
  `closeDetachedTab` in `layout/windowOperations.ts`: the window row goes, the tab closes soft (its
  row stays), and `workspace:invalidate` carries `closedTabId`.
- Then `deleteTabsByConnectionId` (`tabs/profileTabs.ts`) removes every row of those three types for
  the profile, the closed ones too. Reopen closed tab then cannot bring back a tab that needs the
  deleted profile. The method sends `workspace:invalidate` when it removed a closed row or when a
  close failed.
- Query tabs, SQL drafts (`provider-query`) and `redis` tabs stay open. No other closed tab is purged.
- `closeProfileTabs` runs under the lock. A close that fails does not stop the others. After the last
  close, an `AggregateError` names each tab whose close failed, and the profile delete logs it. See
  [modules/providers](providers.md).

## The tab row

A tab is one row. `tabs/tabRowDecoder.ts` and `workspaceRowMapping.ts` read it back as a discriminated
union. `TAB_TYPES` (`src/shared/tabTypes.ts`) lists the stored kinds: `query`, `markdown`,
`json-viewer`, `cluster-monitor`, `user-management`, `database-map`, `provider-query` and `redis`.

- `decodeTabData` decodes the first six kinds. Every field has a `.catch()`, so a bad value falls
  back to its default and the tab opens. It logs once for a row that lost a field. `provider-query`
  and `redis` have their own decoders (`providerTabData.ts`, `redisTabData.ts`).
- The decoder is the third of the three mapping points that a new per-tab field must be added to:
  save, update and load. A missing one loses the field silently on a reload. `TabDataParity` in
  `tabRowDecoder.ts` fails `bun run typecheck` when a stored field of a `Tab` kind is not declared in
  its decoder. See
  [guides/db-tab-fields](../guides/db-tab-fields.md) and
  [entities/WorkspaceRepository](../entities/WorkspaceRepository.md).
- A new tab kind is not a new field. SQLite cannot alter a `CHECK` constraint, so the `tabs` table
  needs a new migration stage that rebuilds it. See
  [pitfalls/tab-check-constraint-rebuild](../pitfalls/tab-check-constraint-rebuild.md).
- `JSONViewerTab` stays a stored kind so that an old row still decodes. No route creates one. A row
  of a kind that is not in `TAB_TYPES` reads as a JSON viewer of its payload (`unknownKindData`) and
  keeps its kind.
- `tabRowEncoder.ts` holds `encodeTabData` for a new tab, `TAB_DATA_FIELDS` for an update, and
  `TabPayloadUnavailableError`. A field that is in `encodeTabData` and not in `TAB_DATA_FIELDS` is
  write-once (`origin`, `mcpResultLimit`). Keep it out, so an update cannot change who opened the tab.

## A query tab's payload has a version

A query tab's `tabs.data` carries `version: 1` (`MONGO_TAB_VERSION`,
`src/shared/providers/mongodb/mongoTabPayload.ts`). A row with no `version` is the 1.x form and reads as
version 1. `rowToTab` asks `isKnownTabPayload`. For any other value it returns `unavailableQueryData`
from `tabRowDecoder.ts`. That is the stored code when it is a string (else the payload as JSON), no
connection, no result and `payloadUnavailable: true`. The renderer then shows `UnavailablePayload` and
no query toolbar.

- `updateTab` throws `TabPayloadUnavailableError` before a data or result write to such a row
  (`assertPayloadWritable`). `setCode` answers `missing` and `updateTabResult` answers `false`.
  Nothing rewrites the row, and unknown fields stay in it, because every write merges into the stored
  JSON.
- A clone of such a tab drops the flag (`cloneTab`) and is a normal tab with the kept code.
- `assembleWorkspaceShell` builds `tabMeta` from the raw `data` blob, not through the decoder, so it
  follows the same rules. A query row that `isKnownTabPayload` rejects names no connection in
  `tabMeta`. A row whose kind is not in `TAB_TYPES` has the type `json-viewer`. So the shell offers no
  connection and no kind that the body would not show.

## A query tab's code has a revision

The `data` payload of a query tab holds `codeRevision`, and a missing one reads as 0. `tab.setCode`
takes an optional `expectedRevision` and answers `saved`, `conflict` or `missing`. The check and the
write run as one link of the per-tab chain. See [flows/tab-save-lanes](../flows/tab-save-lanes.md).

## The provider-query tab

A SQL draft is a `provider-query` tab (`ProviderQueryTab`, `src/shared/providers/providerTab.ts`).
PostgreSQL, ClickHouse and SQLite use it. The kind is stored in the `tabs` CHECK list.

- The row. `data` holds `version: 1`, `connectionId`, `providerId`, the SQL `request`,
  `requestRevision`, and `resultLimit`. It also holds `view` (`table`, `raw` or `chart`), the table
  state and the editor state. Optional keys are `originResource` (the relation a Browse came from),
  `origin`, `chart`, `resultFullscreen`, `editorSplitSize`, `previewDrawer` and `execution`.
  `providerTabData.ts` decodes it. A wrong version, provider, connection, request or revision makes the
  tab `unavailable` (`version`, `provider` or `request`). `request.text` then holds the stored SQL
  text, or the stored payload as JSON. The view fields fall back one by one.
- Writes keep the row. `WorkspaceRepository.updateProviderTabData` reads the stored object inside the
  tab's chain, and a write changes only its own keys. `assertPayloadWritable` throws for a MongoDB
  data merge on a provider row. An unavailable tab takes no data write, but it can still be renamed,
  moved and closed.
- The routes are in `src/sidecar/query/providerTabs/`. `providerTabs.ts` holds `create`,
  `updateRequest`, `updateView` and `analyzeSql`, and none of these runs the draft's SQL. The run
  routes are in `providerTabsRun.ts`, `providerTabsScript.ts` and the other `providerTabs*.ts` files beside it.
- `create` takes a request, or a relation locator to browse. The adapter's `browse` builds the request.
  For PostgreSQL it takes the stored description's `browse.sql`, or `SELECT * FROM schema.name` when
  none is stored. It does not wait on the server, and a describe in the background stores the
  description again. With `format: true` the text is formatted first (`formatOnOpen`). A title has at
  most 500 characters.
- `updateRequest` answers `saved`, a no-op `saved` for the same request, or `conflict` with
  `REQUEST_CONFLICT` and the stored request. A change of the connection, the database or the schema
  clears the stored result and stops the tab's read in the same save. Such a move answers `CONFLICT`
  while a write runs on the tab. While the tab's transaction is open, a change of the connection or
  the database answers `CONFLICT` too, and a change of the schema alone is saved. A draft keeps its
  engine.
- `updateView` writes the table, editor, chart and other view state, strict and bounded:
  `TABLE_STATE_COLUMNS` (1600) columns and a page of at most 10000 rows. The table merges into the
  stored one, so a key that a newer build wrote stays.
- A clone starts at revision 1, with no result and no `execution`. An unavailable tab is not cloned
  (`TabUnavailableError`).
- `rowToTab` decodes a provider tab's stored result with `decodeSqlResult`. See
  [postgresql-result](postgresql-result.md).
- The renderer controller is `features/sqlQuery/providerQuery.controller.ts`. See
  [flows/tab-save-lanes](../flows/tab-save-lanes.md) for the request lane.

## The redis tab

One `redis` tab holds the key browser or the console (`RedisTab`,
`src/shared/providers/redis/redisTab.ts`).

- The row. `data` holds `version: 1`, `connectionId`, `providerId: 'redis'`, `database`, `view`
  (`keys` or `console`), `origin`, `keys` and `console`. `database` is the index as text. `keys` holds
  the pattern, the type filter, the list mode and the separator, with no keys and no cursor. `console`
  holds the text, its `requestRevision` and the editor and result view state.
- `redisTabData.ts` decodes the row as `providerTabData.ts` does a SQL draft. A wrong version,
  provider, connection, index or view makes the tab `unavailable`. `console.text` then holds the stored
  text, or the payload as JSON. Each view field falls back alone.
- A row nested past `STORED_TAB_DEPTH` (64 levels, `platform/jsonValues.ts`) reads as unavailable,
  before any reader recurses into it. A SQL draft row has the same bound.
- `rowToTab` decodes `tab_results.result` with `decodeRedisResult`. See [redis](redis.md).
  `encodeTabData` writes a new tab with `encodeRedisTabData`, and writes no run in flight.
- The writes are in `redisTabWrites.ts`. Opening the key browser opens one keys tab for each
  database, and a second open focuses the open one. Each console open adds a console. The filter bar
  save writes only the four `keys` fields. The console text save is checked by its revision. A change
  of the database clears the stored result in the same write and answers the run in flight, for the
  caller to stop. The view save is last write wins.
- `assertPayloadWritable` throws for a MongoDB data or result write into a Redis row. A clone of a
  Redis tab starts `console.requestRevision` at 1 and has no result and no run of the source. A Redis
  tab that this build cannot read is not cloned (`TabUnavailableError`).
- A profile delete removes the `redis` keys of `providerUiState.ts` with the SQL engines' keys.

## How to change the common things

- Add a user preference: follow "A preference" in
  [how-to-renderer](../guides/how-to-renderer.md#a-preference).
- Add a per-tab field of a MongoDB kind: edit the schema in `tabRowDecoder.ts`, `encodeTabData` and
  `TAB_DATA_FIELDS` in `tabRowEncoder.ts`, and the shared `Tab` type.
- Add a structural write: put its statements in `structureWrites.ts` as one transaction, and take the
  lock in the `WorkspaceModel` method.
- Add a tab kind: follow "A tab type" in [how-to-renderer](../guides/how-to-renderer.md#a-tab-type).
  It needs a migration stage that rebuilds `tabs`, a case in `rowToTab`, `encodeTabData` and
  `assertPayloadWritable`, and a surface in `src/renderer/workspace/surfaces/providerRegistry.ts`.

## Related

- [entities/WorkspaceRepository](../entities/WorkspaceRepository.md): the three mapping points, in detail.
- [modules/query](query.md): the `tab` router and what a query tab's body is.
