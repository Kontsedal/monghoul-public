---
title: The rules and traps of the store's schema
type: guide
covers:
  - src/sidecar/platform/storage/schema.ts @c87350cf7b32
  - src/sidecar/platform/storage/jsonColumn.ts @1e9bbc6fda08
  - src/sidecar/platform/storage/database.ts @21eddbe543ab
  - src/sidecar/platform/storage/schemaSql.ts @8f3f79060777
  - src/sidecar/platform/storage/tabsTable.ts @33660eae19cd
  - src/sidecar/platform/storage/migrationStages.ts @dd8a2209d5f2
  - src/sidecar/providers/mongodb/catalog/mongoCatalogRepository.ts @17599bdccd1a
  - src/sidecar/providers/mongodb/catalog/catalogDescriptionReads.ts @435bd8289fe7
  - src/sidecar/platform/storage/stages/stage.ts @26e2e0fa8f6e
  - src/sidecar/platform/storage/rebuildTable.ts @b95d99d759fa
  - src/sidecar/platform/storage/migrationLedger.ts @fb4bbe8ba0bd
  - src/sidecar/platform/storage/defaultWorkspace.ts @df93cbfbebcf
  - tests/helpers/database.ts @786767055a15
  - src/sidecar/platform/storage/__tests__/schemaParity.unit.test.ts @e85f1d4859ef
  - src/sidecar/platform/storage/__tests__/freshSchema.unit.test.ts @dcba6a0b7cc4
  - tests/rules/upgradeMatrix.unit.test.ts @0cb30a532d2a
  - src/sidecar/platform/storage/appStateTables.ts @5f91d9b7d530
edges:
  - {type: uses, target: ../modules/storage.md}
  - {type: related, target: ../pitfalls/zod-strips-unknown-fields.md}
  - {type: related, target: ../entities/AppDatabase.md}
  - {type: related, target: ../modules/providers.md}
last_verified: 2026-12-23
confidence: high
---
# Database Schema Guide

This page holds the rules and the traps of the store's schema. The steps are elsewhere:

- To add a column, follow [a store column](how-to-sidecar.md#a-store-column).
- To add a table, follow [a store table](how-to-sidecar.md#a-store-table).
- To write the migration stage of either, follow [db-stage-writing](db-stage-writing.md).
- To add a field to a tab, follow [db-tab-fields](db-tab-fields.md). The `tabs` table keeps the
  fields of each kind in a `data` JSON column, so a new field needs no stage.

The store is `bun:sqlite` with Drizzle ORM and no third-party migration framework. Its own
append-only list of stages (`migrationStages.ts`) brings an existing store to the head schema.
[storage](../modules/storage.md) describes the tables.

## Where each part of a table is

| Part | File |
|---|---|
| The Drizzle table, its relations and its exported types | `src/sidecar/platform/storage/schema.ts` |
| The Drizzle tables that reference no other table: `ui_state`, `mcp_settings`, `mcp_activity`, `snippets`, `themes`, `kv` | `src/sidecar/platform/storage/appStateTables.ts`, which `schema.ts` re-exports |
| The head schema, as raw SQL | `createTables()` in `src/sidecar/platform/storage/schemaSql.ts` |
| The columns of `tabs`, as raw SQL | `TABS_COLUMNS_SQL` in `src/sidecar/platform/storage/tabsTable.ts` |
| The stages | `src/sidecar/platform/storage/stages/` and `STAGES` in `migrationStages.ts` |
| The repository and the model | the feature's folder, such as `src/sidecar/sidebar/` |

- A fresh install creates the head schema and records every stage as done.
- `src/sidecar/platform/storage/repositories/` holds only `kvRepository.ts`. Do not put a table's
  repository there.
- The `license` table has no Drizzle definition. It is in `schemaSql.ts` only, because the paid
  versions of the app wrote it and existing stores keep it. Only the secrets sweep
  (`secretsMigration.ts`) reads it, to encrypt the two secrets that releases before 1.12.0 stored in
  plain text.

## The test databases need no edit

`createTestDatabase` in `tests/helpers/database.ts` runs `createTables()` and the ledger table, so
every test database has the head schema. The helper keeps no copy of the schema.

`src/sidecar/platform/storage/__tests__/schemaParity.unit.test.ts` compares a test database with a
fresh store of the real app: columns, foreign keys, UNIQUEs, CHECKs, indexes and the connection
pragmas. It also fails when a Drizzle table and the head table differ in a column name, an SQL type,
NOT NULL or the primary key. No difference is allowed, and `HEAD_ONLY_COLUMNS` is empty.

## Traps

- **A new column with no new stage.** A fresh install works, and an upgraded store lacks the column,
  so reads break or inserts drop the field.
  `src/sidecar/platform/storage/__tests__/freshSchema.unit.test.ts` fails when the head schema and
  the stages disagree.
- **A field missing from the route's input schema.** Zod strips it before the router reads it, so it
  is never written and the app behaves as if it was never set. Nothing fails at compile time,
  `noUncheckedIndexedAccess` included, because the strip happens at run time. See
  [zod-strips-unknown-fields](../pitfalls/zod-strips-unknown-fields.md).
- **A test on a fresh store only.** The upgrade path is the one that breaks silently. Test a fresh
  install and an upgrade of a populated store. `tests/rules/upgradeMatrix.unit.test.ts` checks that
  the stages keep every row, relation and value, and a stage still needs its own test for what it
  writes.

## Key Rules

- **Always update both `schema.ts` AND `schemaSql.ts`** — Drizzle uses `schema.ts` for types/queries, but table creation uses raw SQL in `schemaSql.ts`. A column added there and not in a new stage reaches a fresh install and never reaches an upgraded store.
- **`database.ts` holds no SQL.** `createTables()` is in `schemaSql.ts`. The `v1-baseline` stage stamps an absent MCP scope. `database.ts` opens the store, calls `upgradeStore` and hands the store out.
- **One writer for the catalog cache tables.** `databases`, `collections`, `indexes` and `mongodb_catalog_listings` have one writer, `MongoCatalogRepository` (`src/sidecar/providers/mongodb/catalog/mongoCatalogRepository.ts`), and `MongoCatalogModel` is its one caller. A listing write changes the rows and its listing row in one synchronous transaction. `markStale` only sets a `complete` listing to `stale`, and `markUnverifiedIn` only sets `unverified`. `CatalogDescriptionReads` (`catalogDescriptionReads.ts`) reads these tables in bulk for `providerCatalog.describeChildren` and writes none. Do not write these tables from `ConnectionsRepository` or from a new repository.
- **`CREATE TABLE IF NOT EXISTS` never alters existing tables.** An existing store needs a stage.
- **A stage's error message reaches the user.** It goes into the `STARTUP_FAILED` line and onto the failure screen, so it names tables, columns, stages and counts only. Never put a row value, a URI or a secret in it (`stages/stage.ts`).
- **A stage that adds a column or drops data needs no edit to the upgrade matrix or to inspection.** Both read `STAGES` and the head schema. A stage that drops data names it in `drops`. A stage that rewrites a kept value needs its step to extend the matrix. A stage that adds a table needs no edit to inspection, which reads the head schema, but it adds the table to `schema.ts` and to `schemaSql.ts` like a column.
- **A stage runs once per store, and the ledger is the guard.** Do not make a step swallow its error with try/catch. A real error must roll the stage back and stop startup.
- **SQLite limitations**: no `ALTER COLUMN` and no `ALTER CHECK`. To change a constraint, rebuild the table with `rebuildTable.ts` inside a stage. It refuses to run with foreign keys on or outside the caller's transaction. It stops when the rebuild would lose a column the stage does not name in `consumes`, and when the copy does not hold every row.
- **JSON columns — use `jsonColumn('column_name')`, NEVER `text(name, { mode: 'json' })`** (`src/sidecar/platform/storage/jsonColumn.ts`; raw SQL is still `TEXT`). Drizzle's own json mode maps the row with a bare `JSON.parse`. It runs while the driver row becomes an object, before any repository, Zod schema or normalizer sees it. So text that is not valid JSON throws out of the QUERY, and nothing downstream can catch it usefully. One of those reads is on the boot path. `MCPSettingsManager.init()` reads `mcp_settings.scope` during `initializeModels()`, so one hand-edited column fails the whole sidecar. `ensureDefaultWorkspace` in `defaultWorkspace.ts` checks for the default workspace row with raw SQL and decodes nothing. `jsonColumn` reads an unparseable value as `null` and logs the column name. Writes are byte-identical, so the two spellings are interchangeable in either direction with no migration. `src/sidecar/platform/storage/__tests__/jsonColumnCorruption.unit.test.ts` fails if a new column uses the drizzle spelling.
- **A column that grants access uses `accessJsonColumn`.** There, NULL means "never set" and grants what an old install had, so damage must not read as NULL. Text that does not parse, and the JSON text `null`, read as `DAMAGED_JSON`, and the repository reads the strictest value. `mcp_settings.blocked_categories`, `blocked_tools` and `tool_policy` use it (`src/sidecar/mcp/access/mcpSettingsSchema.ts`). The scope keeps `jsonColumn`, because a NULL scope already denies.
- **A NOT NULL json column needs a stated fallback at its point of use.** `null` is what `jsonColumn` degrades to, and a NOT NULL column's consumers cannot use it. All four state one, and the four answers differ on purpose by what the row IS. `workspace.layout` and `detached_windows.bounds` re-derive a default through the Zod objects the router validates WRITES with, `decodeLayout` and `decodeWindowBounds` in `src/sidecar/workspace/workspaceRowMapping.ts`. `themes.config` becomes `{}`, which already means "overrides nothing". So a user's custom theme keeps its name and can be saved back over the damage rather than vanishing. `indexes.keys` DROPS the row, because that table is a cache `syncIndexes` replaces whole, and an index with no fields says less than nothing. Pick the answer the same way for a new one — never a cast.
- **JSON blob packing** — repositories handle conversion between flat model types and JSON blob columns. The model/router layer never sees the JSON blobs directly.
