---
title: The migration stages of the store
type: module
covers:
  - src/sidecar/platform/storage/migrationStages.ts @dd8a2209d5f2
  - src/sidecar/platform/storage/stages/favoriteSavedBy.ts @364bf66ba662
  - src/sidecar/platform/storage/stages/favoriteViewColumns.ts @4757a24431ab
  - src/sidecar/platform/storage/stages/mongodbStageEdits.ts @e916eb233c4e
  - src/sidecar/platform/storage/stages/redisTabType.ts @6bfd7e957621
  - src/sidecar/platform/storage/stages/connectionsIdentity.ts @b8af75c9ecd5
  - src/sidecar/platform/storage/stages/favoritesSetNull.ts @003f7e5ed8e7
  - src/sidecar/platform/storage/stages/mongodbCatalogListings.ts @6b6a34883768
  - src/sidecar/platform/storage/stages/treeChildIds.ts @3c40efd3f782
  - src/sidecar/platform/storage/stages/mcpActivityIdentity.ts @fa03f914d41f
  - src/sidecar/platform/storage/stages/tabsDropPageSize.ts @2b1fb9afaf66
  - src/sidecar/platform/storage/stages/providerCatalog.ts @237a923930f5
  - src/sidecar/platform/storage/stages/savedWorkVariants.ts @c5d51e9ca87a
  - src/sidecar/platform/storage/migrationLedger.ts @fb4bbe8ba0bd
  - src/sidecar/platform/storage/storeInspection.ts @e8a9702c046e
  - src/sidecar/platform/storage/stages/operationLogsActivity.ts @4d81178426f5
edges:
  - {type: related, target: storage.md}
  - {type: related, target: ../guides/db-stage-writing.md}
  - {type: related, target: ../guides/db-guide.md}
last_verified: 2026-12-22
confidence: high
---
# The migration stages of the store

The store is the app's own SQLite file. A stage is one migration step of its schema. This page says
how startup runs the stages and what each one does. Read it when an old store does not open, or to
learn where a column came from. To add a stage, read
[db-stage-writing](../guides/db-stage-writing.md).

The trap: a landed stage is frozen, because a user's store may have run it. A fix is a new stage at
the end of the list.

## How a stage runs

[storage](storage.md#how-the-store-starts) has the start of the store: which file it takes, the copy
and the backup.

Each stage runs once per store, in one transaction with its
`migration_ledger` row. The ledger is the guard, not column existence. A store gets a backup
before its first pending stage, unless `monghoul.db` is the run's backup (`storeBackup.ts`,
`backups/monghoul-v2.<UTC>.from-<version>.db`). After the stages, the three newest backups and the
run's own stay. The store copy and the backup are written by `vacuumInto`, which must
[create its target itself](../pitfalls/sqlite-vacuum-into-refuses-an-empty-target.md). A stage that fails rolls back and stops startup with `StoreStartupError` code
`STORE_STAGE_FAILED`, which names the run's backup. The stages before it in the same run stay
committed. Before each pending stage, the runner calls `onProgress`, and the sidecar then writes a
`STORE_MIGRATING` line for the host. Before any of this, `prepareStore` inspects a
v1 store (`storeInspection.ts`), and a store the stages cannot upgrade stops there, before the copy.
No code swallows a schema error. The `v1-baseline` stage checks each of its steps.

## The stages

`STAGES` in `src/sidecar/platform/storage/migrationStages.ts` runs in this order:

| # | ID | File | What it does |
|---|---|---|---|
| 1 | `v1-baseline` | `stages/v1Baseline.ts` | Brings a v1 store to the frozen 1.14.1 shape |
| 2 | `m01-connections-identity` | `stages/connectionsIdentity.ts` | Adds `connections.provider_id` and `config_revision`, then decodes every profile row's identity. See [modules/providers](providers.md) |
| 3 | `m01-favorites-set-null` | `stages/favoritesSetNull.ts` | Rebuilds `favorite_queries` with `ON DELETE SET NULL` and a new `provider_id` column. See [the example](../guides/db-stage-writing.md#a-table-rebuild) |
| 4 | `m02-favorites-former-name` | `stages/favoritesFormerName.ts` | Adds `favorite_queries.former_connection_name` with a plain `ALTER TABLE ADD COLUMN`: no default, no rebuild, no row rewritten. A kept favorite gets the deleted connection's name there |
| 5 | `m04-mongodb-catalog-listings` | `stages/mongodbCatalogListings.ts` | Creates `mongodb_catalog_listings`. Its states are `complete`, `stale` and `unverified`, and no row means the parent was never listed. It seeds a `stale` row for each parent that has cached child rows, so a v1 cache shows at once and refreshes. It gets no listing row for a cache row whose connection is gone. An edit that changes the server identity sets `unverified`, and also inserts an `unverified` row for each cached parent that has none. It changes no cache row |
| 6 | `m04-sidebar-nodes` | `stages/sidebarNodes.ts` | Brings the stored sidebar tree to the v2 rule once: every item has one node, because each item writer keeps its node and a sidebar read writes nothing. It deletes an item node whose connection, favorite or pin is gone, and every node of an item after its first, by sort order and then by row. Then it adds a node for each item that has none, at the end of its section's root: connections by sort order and creation, favorites and pins by creation. It returns `{ orphans, duplicates, added }` and touches no folder |
| 7 | `m04-tree-child-ids` | `stages/treeChildIds.ts` | Maps the saved expansion IDs of the rows under a collection to their prefix shape once. It reads `ui_state.expanded_tree_items`. An ID that starts with `collection:` and ends in `:indexes`, `:schema` or `:validation` becomes `indexes:<collection ID>`, `schema:<collection ID>` or `validation:<collection ID>`. An ID that matches v1's `^(.+):index:(\d+)$` becomes `index:<n>:<collection ID>`. A database ID does not map. The stage writes a row only when an ID changed. A value that is not a JSON list stays as it is and is counted. It returns `{ mapped, unreadable }` and has no DDL. Its rules are a copy, not an import of `@shared/tree/treeChildIds`, so the body never changes. See [modules/sidebar](sidebar.md) |
| 8 | `m07-mcp-activity-identity` | `stages/mcpActivityIdentity.ts` | Adds four `mcp_activity` columns with plain `ALTER TABLE ADD COLUMN`: `operation_id`, `submitted_digest`, `executed_digest` and `modified_by_user`. It has no default and rewrites no row, so an older row reads NULL in all four. It returns `{ activityRows }`. See [mcp-gate](mcp-gate.md#the-audit-trail) |
| 9 | `m07-mcp-tools-to-review` | `stages/mcpToolsToReview.ts` | Adds `mcp_settings.tools_to_review` and rewrites the v1 tool names in `blocked_tools` and in the `tool_policy` overrides to v2 names. See [mcp-tools](mcp-tools.md#the-1x-names) |
| 10 | `m07-tabs-drop-page-size` | `stages/tabsDropPageSize.ts` | Drops `tabs.page_size`. No build reads or writes the column, because a query tab keeps its page size in `tabs.data`. The stage rebuilds `tabs` through `rebuildTable.ts` (`rebuilds: ['tabs']`, `consumes: ['page_size']`) with its own frozen DDL, and it names the column in `drops`. Every other column, value, rowid and index stays. It returns `{ tabs, droppedValues }`: the tab count, and the rows whose dropped value was not NULL. `TABS_COLUMNS_SQL` in `tabsTable.ts` has no `page_size`, so a fresh store has no column either |
| 11 | `p01-connections-provider-config` | `stages/connectionsProviderConfig.ts` | Rebuilds `connections` through `rebuildTable.ts`. `uri` becomes nullable. It adds `provider_config_version` (1 for every row) and `provider_config` (NULL for every row). Every other column, value, rowid, ID and index stays, and so does every child row. The target DDL is frozen in the stage. It carries an unknown column. It returns the profile count |
| 12 | `p01-provider-catalog` | `stages/providerCatalog.ts` | Creates `provider_resources` (with `idx_provider_resources_parent`), `provider_catalog_scopes`, `provider_pins` and `provider_write_receipts`. `provider_catalog_scopes` has a `filter` column, the normalized filter JSON, beside `filter_key`, its SHA-256. Times are in ms. It copies no row. A deleted profile deletes its resources, scopes and pins. It sets a receipt's `connection_id` to NULL, and `target_connection_id` stays. It is a plain `CREATE TABLE`, so a store that already holds one of the tables stops the stage. It returns `{ created }` |
| 13 | `p01-saved-work-variants` | `stages/savedWorkVariants.ts` | Adds `favorite_queries.provider_request` and `provider_view_state`, both NULL for every existing favorite. It rebuilds `tabs` so the type CHECK takes `provider-query`, and `sidebar_tree_nodes` so the node CHECK takes `pinned_resource`. Both rebuilds use `carryUnknown`. It returns `{ favorites, tabs, sidebarNodes }`, and `carried` when it carried a column. The target DDL, with its own copy of the tab kinds, is frozen in the stage |
| 14 | `p01-operation-logs-activity` | `stages/operationLogsActivity.ts` | Rebuilds `operation_logs` through `rebuildTable.ts`. `operation_type` and `duration_ms` become nullable and the `status` CHECK takes `queued`, `running`, `success`, `error`, `cancelled`, `unknown` and `interrupted`. It adds twelve activity columns, NULL on a legacy row: `provider_id`, `provider_request`, `operation_id`, `parent_operation_id`, `activity_version`, `category`, `action`, `source`, `target_snapshot`, `started_at`, `finished_at` (seconds) and `activity_metadata`. It creates a unique `operation_id` index, `operation_log_steps` (times in ms, `sequence` 1 to 64, deleted with its parent) and five list indexes, and drops `idx_operation_logs_created_at` and `idx_operation_logs_status`. It carries an unknown column. Inspection stops a v1 file that holds an index name only v2 creates. See [modules/operation-logs](operation-logs.md) |
| 15 | `p01-legacy-log-redaction` | `stages/legacyLogRedaction.ts` | Changes no table. Redacts each row written before 2.1 where it is stored: `query_code`, `error`, and the `filePath` and `dirPath` of `result_metadata`. It uses `sqlite.query`, never `prepare`: see [pitfalls/bun-sqlite-prepare-keeps-the-store-open](../pitfalls/bun-sqlite-prepare-keeps-the-store-open.md) |
| 16 | `p04-write-receipt-indexes` | `stages/writeReceiptIndexes.ts` | Changes no table. Adds three indexes to `provider_write_receipts`: a partial index on the unfinished phases, which a restart reads, the target index, and the `connection_id` index for a profile delete's `ON DELETE SET NULL` |
| 17 | `ch04-provider-descriptions` | `stages/providerDescriptions.ts` | Creates `provider_descriptions`: the stored copy of each SQL object's description, one row for each profile and `locator_key`, at the `config_revision` it was described. Every describe writes it, and Browse reads it so a tab opens with no wait on the server. A deleted profile deletes its rows. It copies no row. It returns `{ tables: 1 }` |
| 18 | `ed04-auto-saved-splits` | `stages/autoSavedSplits.ts` | Changes no table. Removes `editorSplitSize` from each tab whose `data` holds 35, 55 or 60, the splits an older mount saved, so every stored split is a drag and a tab without one fits its editor to its code. A `data` that is not JSON stays. It returns `{ tabs }`, the count changed |
| 19 | `sc09-transaction-receipts` | `stages/transactionReceipts.ts` | Adds `provider_write_receipts.in_transaction` (`INTEGER NOT NULL DEFAULT 0`, 0 or 1). 1 marks a receipt that covers a whole transaction of several statements, which a restart settles as rolled back while `executing`. Every existing receipt reads 0, and no row is rewritten. It returns `{ receipts }` |
| 20 | `sa06-catalog-page-order` | `stages/catalogPageOrder.ts` | Changes no table. Adds `idx_provider_resources_order` on `provider_resources(connection_id, parent_key, name, kind, CAST(json_extract(metadata, '$.oid') AS INTEGER))`: the order of a cached catalog page, so a page reads from its boundary in the index and sorts nothing. It returns `{ indexes: 1 }` |
| 21 | `sn05-redis-tab-type` | `stages/redisTabType.ts` | Rebuilds `tabs` so the type CHECK takes `redis`. One `redis` tab holds both Redis views, the key browser and the console. The stage maps no row. It uses `carryUnknown` and frozen DDL with its own copy of the tab kinds. `redis` is last in `TAB_TYPES`, so the head CHECK text equals the stage's. It returns `{ tabs }`, and `carried` when it carried a column |
| 22 | `bl01-favorite-view-columns` | `stages/favoriteViewColumns.ts` | Changes no table. Older builds, 1.x included, wrote `JSON.stringify(value)` into the `jsonColumn` view columns of favorites. So `pinned_columns`, `chart_config`, `table_config` and `tree_config` can hold a JSON string whose text is the JSON. The stage unwraps such a value once, when its text is a JSON array or object, and leaves every other value. The repository writes the value itself, and its reader does not parse text twice. It returns the count changed per column |
| 23 | `ms01-mongodb-stage-edits` | `stages/mongodbStageEdits.ts` | Adds `connections.stage_edits` with a plain `ALTER TABLE ADD COLUMN`: no default, no row rewritten. 1 is a MongoDB profile's Stage edits on; NULL and 0 are off, so every existing profile reads off. It returns `{ profiles }` |
| 24 | `sv01-favorite-saved-by` | `stages/favoriteSavedBy.ts` | Adds `favorite_queries.saved_by` with a plain `ALTER TABLE ADD COLUMN`: no default, no row rewritten. `assistant` marks a favorite saved over MCP, which opens without running. NULL is the user's, so every existing favorite reads as the user's. It returns `{ favorites }` |
