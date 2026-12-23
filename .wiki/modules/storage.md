---
title: Storage (src/sidecar/platform/storage/)
type: module
covers:
  - src/sidecar/platform/storage/
  - src/sidecar/platform/storage/database.ts @21eddbe543ab
  - src/sidecar/platform/storage/schema.ts @c87350cf7b32
  - src/sidecar/platform/storage/repositories/
  - src/sidecar/platform/storage/schemaSql.ts @8f3f79060777
  - src/sidecar/platform/storage/migrationStages.ts @dd8a2209d5f2
  - src/sidecar/platform/storage/storeUpgrade.ts @c3c4b0dd202e
  - src/sidecar/platform/storage/rebuildTable.ts @b95d99d759fa
  - src/sidecar/platform/storage/storeInspection.ts @e8a9702c046e
  - tests/rules/upgradeMatrix.unit.test.ts @0cb30a532d2a
  - src/sidecar/platform/storage/appStateTables.ts @5f91d9b7d530
  - src/sidecar/platform/storage/stages/operationLogsActivity.ts @4d81178426f5
edges:
  - {type: documented-in, target: ../guides/db-guide.md}
  - {type: related, target: ../decisions/sqlite-no-migration-framework.md}
  - {type: related, target: providers.md}
last_verified: 2026-12-23
confidence: high
---

# Storage (`src/sidecar/platform/storage/`)

The store is one SQLite file, `monghoul-v2.db`, in the app data directory. It keeps the connections,
the tabs, the preferences, the catalog caches and the operation log. The code uses `bun:sqlite` and
Drizzle ORM, with no third-party migration framework. Read this page before you change the schema or
the way the store opens. A **stage** is one migration step, and the **ledger** is the table that
records which stages ran.

The trap: a schema change is two edits that must agree. The head DDL in `schemaSql.ts` builds a
fresh install, and a new stage at the end of the list brings an existing store there. A landed
stage never changes, so a fix is a new stage.

## Where the code is

All paths are under `src/sidecar/platform/storage/` unless a full path is given.

| Piece | File | Role |
|---|---|---|
| Drizzle schema | `schema.ts`, `appStateTables.ts` | Table definitions and the row and insert types the repositories use. The tables that reference no other table (`ui_state`, `mcp_settings`, `mcp_activity`, `snippets`, `themes`, `kv`) live in `appStateTables.ts`, and `schema.ts` re-exports them. |
| Head schema | `schemaSql.ts`, `tabsTable.ts` | `createTables()`: the raw DDL a fresh install creates. |
| Store choice | `storeStartup.ts` | `prepareStore`: opens the v2 store, copies a v1 `monghoul.db` into `monghoul-v2.db`, or builds a fresh store. |
| Stages | `migrationStages.ts`, `stages/`, `migrationLedger.ts` | `STAGES`, the append-only list, and `runStages`, which applies each pending stage in one transaction with its `migration_ledger` row. |
| Inspection | `storeInspection.ts`, `v1Formats.ts` | `inspectV1Store`: reads a v1 file read-only, before the copy. |
| Upgrade run | `storeUpgrade.ts`, `storeBackup.ts` | `upgradeStore`: the backup, the pending stages, then backup retention. |
| Table rebuild | `rebuildTable.ts` | The rebuild a stage uses for a change SQLite cannot make in place. |
| Bootstrap | `database.ts` | `AppDatabase`: opens the store, sets the PRAGMAs, calls `upgradeStore` and `ensureDefaultWorkspace`. |
| Repositories | `src/sidecar/<feature>/<name>Repository.ts` | Row reads and writes and the packing of JSON columns, each in its feature folder. `repositories/` here holds only `kvRepository.ts` and its index. |

## How the store starts

1. `prepareStore` (`storeStartup.ts`) chooses the store. It deletes a temporary file that an
   interrupted start left, then looks for `monghoul-v2.db`:

   | What it finds | What it does |
   |---|---|
   | A v2 file that served the app | Checks its ledger against `STAGES` and opens it. A stage that this build does not know stops the start with `STORE_UNKNOWN_STAGE`. |
   | A v2 file with a ledger that never served the app, and `monghoul.db` beside it | Copies `monghoul.db` again. The old v2 file moves into `backups/` as `.unserved.db`. |
   | A v2 file with tables and no ledger | Copies `monghoul.db` over it. With no `monghoul.db`, it treats the file as the v1 copy it is. |
   | Only `monghoul.db` | Inspects it, then copies it into `monghoul-v2.db` through a checked temporary file. It does not write `monghoul.db`. |
   | Neither | Builds a fresh store: the head schema, the default workspace and every ledger row in one transaction. |

   A start counts as served when `markStoreServed` wrote its mark, after the stages and the secrets
   sweep.
2. `upgradeStore` (`storeUpgrade.ts`) backs up the store when a stage is pending, unless
   `monghoul.db` is the run's backup. A backup that cannot be written stops the run before any
   stage.
3. `runStages` applies the pending stages of `migrationStages.ts`. Each runs in one transaction with
   its ledger row. A stage does not swallow its errors. A failure rolls the stage back and stops
   startup with `STORE_STAGE_FAILED`.

`AppDatabase` sets `journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000` and a WAL size
limit.

## Inspection of a v1 store

`inspectV1Store` compares the v1 file with the union of the v1 formats. It keeps what no stage
breaks and records it in the first ledger row. These cases stop the start, before the copy:

- a trigger or a view, because no release creates one (`STORE_UNKNOWN_OBJECT`). Each case below
  stops with `STORE_SHAPE_CONFLICT`;
- a v1 table or column that is missing, or a `migration_ledger` table in a v1 file;
- a table, a column or an index name that only v2 creates;
- a column with another type or another place in the primary key;
- another NOT NULL or default in a table that a pending stage rebuilds;
- an unknown column in a table that a pending stage rebuilds and does not carry, such as `tabs`;
- an index on a column that a stage drops.

A stage names the tables it carries in `carries`. Inspection then keeps an unknown column in a table
that only carrying stages rebuild.

## The stage list

`STAGES` in `migrationStages.ts` is the list. [store-stages](store-stages.md) says what each stage did,
and the numbers on this page are its numbers.

Every stage body is frozen. A stage copies the DDL it needs. It must not read `tabsTable.ts` or
another file that changes later.

## Provider tables

These tables serve the providers other than MongoDB. Stage 12 creates all of them except
`provider_descriptions`, which stage 17 creates. MongoDB keeps its own catalog cache and pins, so
the stages copy nothing into them. Every time column holds milliseconds.

| Table | Holds |
|---|---|
| `provider_resources` | Cached catalog objects, one row for each profile and `locator_key`, seen at one `config_revision`. The index `idx_provider_resources_parent` is on `(connection_id, parent_key, kind, name)`. Stage 20 adds `idx_provider_resources_order` in the listing's order, so a cached page reads its rows from the index. |
| `provider_catalog_scopes` | Which listings the cache holds, with their coverage (`partial`, `complete` or `stale`). It has the normalized filter JSON in `filter` and its SHA-256 in `filter_key`, so the writer finds the scopes that a new listing overlaps after a restart. |
| `provider_pins` | A pinned object by its durable locator. It has no foreign key to a cache row, so a refresh never deletes a pin. |
| `provider_descriptions` | The stored Browse part of each SQL object's description (`{"browse": ...}`, no definition) at its `config_revision`. `SqlDescriptionStore` is its one writer. A read takes the current revision's row only and checks its shape. An older describe never replaces a newer one. A newer one removes the profile's older rows, and a DDL that Monghoul runs removes them too. A store failure is logged and never fails a describe. |
| `provider_write_receipts` | A write's identity and outcome. It holds the command tag and a decimal row count, and no statement text. `in_transaction` is 1 for a receipt that covers a whole transaction. Its one writer is `ProviderWriteReceiptsModel` over `ProviderWriteReceiptsRepository`. It makes compare-and-set phase moves, and a terminal outcome never changes. The requester is `user` or `mcp`. |

A deleted profile deletes its resources, scopes, pins and descriptions. It sets a receipt's `connection_id` to
NULL, and `target_connection_id` keeps the original target.

Stage 13 adds `favorite_queries.provider_request` and `provider_view_state`, both NULL for an
existing favorite. It rebuilds `tabs` so the type CHECK takes `provider-query`, and
`sidebar_tree_nodes` so the node CHECK takes `pinned_resource`. Both rebuilds carry an unknown
column, and the ledger row names it in `carried`. `STORAGE_ONLY_TAB_TYPES` in `tabsTable.ts` is
empty, because `TAB_TYPES` in `src/shared/tabTypes.ts` takes `provider-query` and `redis`.

## Operation logs

Stage 14 rebuilds `operation_logs`. `operation_type` and `duration_ms` can be NULL. The `status`
CHECK takes `queued`, `running`, `success`, `error`, `cancelled`, `unknown` and `interrupted`.
Twelve activity columns are NULL on a legacy row: `provider_id`, `provider_request`, `operation_id`,
`parent_operation_id`, `activity_version`, `category`, `action`, `source`, `target_snapshot`,
`started_at`, `finished_at` (seconds, like `created_at`) and `activity_metadata`. The rebuild
carries an unknown column. The stage creates a unique index on `operation_id`, the table
`operation_log_steps` (times in ms, `sequence` from 1 to 64, deleted with its parent) and five list
indexes. It drops `idx_operation_logs_created_at` and `idx_operation_logs_status`. The model that
uses these columns is on [operation-logs](operation-logs.md).

Stage 15 changes no table. It redacts each row written before 2.1 where it is stored: `query_code`
through `redactQueryText`, `error` through `redactQueryText` and `withoutFolders`, and the
`filePath` and `dirPath` of `result_metadata` to base names. It writes only the rows it changes, and
a second run changes none.

Stage 16 changes no table. It adds three indexes to `provider_write_receipts`. A restart reads the
partial index on the unfinished phases (`registered`, `executing`, `commit-pending`). The others are
on the target and on `connection_id`, which the `ON DELETE SET NULL` of a profile delete uses.

## Table rebuild

`rebuildTable.ts` serves a change SQLite cannot make in place, such as a CHECK.

- A `consumes` list names the old columns that a stage drops on purpose. An old column that the new
  table lacks and the stage does not name stops the rebuild, unless the stage sets `carryUnknown`.
- A generated column, or a column named `rowid`, `oid` or `_rowid_`, stops the rebuild.
- With `carryUnknown`, the rebuild carries a column that no release creates, with its type, NOT NULL
  and default. It returns the column in `carried`.
- A UNIQUE, CHECK, REFERENCES or COLLATE on such a column is not carried, because `PRAGMA
  table_info` does not report them.
- Stages 11, 13, 14 and 21 carry (`connections`, `tabs`, `sidebar_tree_nodes`, `operation_logs`).
  Stage 10 rebuilds `tabs` and does not.
- Foreign keys must be off during a rebuild, or `DROP TABLE` deletes the cascade children. The
  runner turns them off around a stage and checks the keys before commit.

## Table design

JSON columns hold related fields, so the table count stays low. The main ones:

| Table | JSON columns | Holds |
|---|---|---|
| `tabs` | `data` | Type-specific fields per tab (`connectionId`, `dbName`, `code`, `content`, `viewType`, and others). |
| `connections` | `auth_config`, `filter_config`, `ssh_config`, `ssl_config`, `write_protection`, `atlas_config`, `provider_config` | The credentials and the settings of a profile. `provider_config` is the one of the engines other than MongoDB. |
| `databases` | `stats` | Size stats (`dataSize`, `storageSize`, `indexSize`, `calculatedAt`). |
| `collections` | `stats`, `schema`, `validation` | Analyzed schema, validation rules, size stats. |
| `schema_curation` | `curation` | What the user decided about a collection's schema: rules, "always" and "never" fields, value edits. It has its own table because a sync of the tree deletes `collections` rows. |
| `indexes` | `properties`, `stats` | Index properties and access stats. |

- `databases`, `collections`, `indexes` and `mongodb_catalog_listings` are the MongoDB catalog
  cache. `MongoCatalogRepository` is their only writer. The listings table says which listings the
  cache holds.
- `connections` has the plain columns `provider_id` and `config_revision`. A profile edit can raise
  `config_revision`, and it does not write `provider_id`. See [providers](providers.md).
- `favorite_queries` has `provider_id`, and its `connection_id` is `ON DELETE SET NULL`, so a deleted
  connection keeps its favorites. Its `saved_by` is `assistant` for a favorite saved over MCP and
  NULL for the user's (stage 24). `operation_logs` and `provider_write_receipts` keep their rows in
  the same way. The other foreign keys to `connections` cascade. `mcp_activity` has no foreign key.
- To clear a column, pass `null`. Drizzle leaves an `undefined` value out of the `UPDATE`, so
  [the column keeps its old value](../pitfalls/drizzle-set-omits-undefined.md).
- `connections.uri` is NULL for a profile of every engine except MongoDB, and `provider_config` is NULL
  for a MongoDB one. A MongoDB row with a NULL `uri` cannot be decoded.
- IDs are `crypto.randomUUID()`. The routes that open a tab accept an `id` that the renderer made.
- `createTables()` still creates a `license` table, which has no Drizzle definition. The paid
  versions of Monghoul stored their licence in it, and existing stores keep it. Only the secrets
  sweep (`secretsMigration.ts`) reads it: it encrypts the two licence secrets that releases before
  1.12.0 stored in plain text.

## Conventions

- Repositories own the packing and the reading of JSON columns. A model works with typed values.
- A stage runs once per store, and the `migration_ledger` row is the guard.
- SQLite has no `ALTER COLUMN` and no `ALTER CHECK`. A constraint change is a rebuild with
  `rebuildTable.ts` inside a stage.
- `schema.ts`, `schemaSql.ts` and a new stage change together. Drizzle uses `schema.ts` for types
  and queries. A fresh install gets its DDL from `schemaSql.ts`, and an existing store gets the
  change from the stage. `src/sidecar/platform/storage/__tests__/freshSchema.unit.test.ts` fails when the head
  schema and the stages disagree.
- `schemaParity.unit.test.ts` beside it compares the head schema with the Drizzle tables. Only
  `migration_ledger` and `license` have no Drizzle table.
- `tests/rules/upgradeMatrix.unit.test.ts` takes every v1 fixture through `STAGES` as the
  app starts. It reads the list, so a stage that adds a column or drops data joins it with no edit.
  A stage that rewrites a kept value needs the byte-for-byte check extended.

## How to change the common things

- **Add a column or a table.** Follow [how-to-sidecar](../guides/how-to-sidecar.md#a-store-column).
  [db-guide](../guides/db-guide.md) has the rules and the traps, and [db-tab-fields](../guides/db-tab-fields.md) has the steps for a field of a tab.
- **Find where a table is created.** Read `createTables()` in `schemaSql.ts` for a fresh install,
  and the stage that added it for an existing store.
- **Find the current shape of a table.** Read `schema.ts`. Drizzle is the source for queries, and
  the raw SQL must match.
- **Add a tab type.** Follow [how-to-renderer](../guides/how-to-renderer.md#a-tab-type). It needs a
  stage that rebuilds `tabs` with `rebuildTable.ts`.

## Related

- [sqlite-no-migration-framework](../decisions/sqlite-no-migration-framework.md): why there is no framework.
- [db-guide](../guides/db-guide.md): the rules of the schema, and its traps.
- [zod-strips-unknown-fields](../pitfalls/zod-strips-unknown-fields.md): the silent failure when a Zod schema is forgotten.
- [providers](providers.md): the provider columns of `connections`.
