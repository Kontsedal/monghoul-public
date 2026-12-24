---
title: SQLite + Drizzle without a migration framework
type: decision
covers:
  - src/sidecar/platform/storage/schema.ts @c87350cf7b32
  - src/sidecar/platform/storage/database.ts @21eddbe543ab
  - src/sidecar/platform/storage/repositories/
  - src/sidecar/platform/storage/schemaSql.ts @8f3f79060777
  - src/sidecar/platform/storage/migrationStages.ts @dd8a2209d5f2
  - src/sidecar/platform/storage/migrationLedger.ts @fb4bbe8ba0bd
  - src/sidecar/platform/storage/__tests__/freshSchema.unit.test.ts @dcba6a0b7cc4
  - tests/rules/upgradeMatrix.unit.test.ts @0cb30a532d2a
edges:
  - {type: documented-in, target: ../guides/db-guide.md}
last_verified: 2026-12-22
confidence: high
---

# SQLite + Drizzle without a migration framework

Monghoul keeps its own data in a local SQLite file, through `bun:sqlite` and Drizzle ORM. It uses no
migration framework, such as `drizzle-kit migrate`, umzug or goose. A small list of stages in the
code brings an older file up to date. Read this page before you propose a framework or change the
schema. The trap: a column added to the head schema with no stage works on a fresh install and is
missing in every store that exists.

## How a store reaches the current schema

The store is `monghoul-v2.db`. Startup calls `prepareStore` (`platform/storage/storeStartup.ts`),
which finds the store or makes one:

- With no store, or one that never served the app, it takes `monghoul.db`, the store of the 1.x
  versions. It inspects that file first and stops before any write when the upgrade cannot work
  (`storeInspection.ts`). Then it copies the file through a checked temporary file. It never writes
  `monghoul.db`.
- With neither file, it builds a fresh store: the head schema, the default workspace and every
  ledger row in one transaction.

Then `upgradeStore` (`platform/storage/storeUpgrade.ts`) backs up the store when a stage is pending,
unless `monghoul.db` is the run's backup. `runStages` (`platform/storage/migrationLedger.ts`)
applies the pending stages of `migrationStages.ts`, each in one transaction with its
`migration_ledger` row. The first two stages are `v1-baseline` and `m01-connections-identity` (see
[modules/providers](../modules/providers.md)). A schema change is the head DDL in `schemaSql.ts`
plus a new stage at the end of the list.

## What this means

- `schema.ts`: Drizzle table definitions (used for types and queries).
- `schemaSql.ts → createTables()`: the head schema, raw SQL that a fresh install creates.
- `migrationStages.ts`: the append-only list of stages, one file each under `stages/`.
- Repositories write and read the JSON columns, so a model never sees the raw text.

`CREATE TABLE IF NOT EXISTS` does not alter an existing table, so every schema change needs both a
head-schema update and a new stage. See [db-guide](../guides/db-guide.md).

The stage list and the ledger are a small migration runner of our own. The decision is about
third-party frameworks: the app takes none.

## Why no framework

- **The database is local and has one user.** There are no servers to coordinate, and nothing must stay up
  during a change. The lightest scheme that works is enough.
- **Much of the schema is JSON columns** (`tabs.data`,
  `connections.auth_config`/`filter_config`/etc., `collections.schema`). Many "schema changes" are
  changes of a JSON shape and touch no column: the repository's read and write code handles them.
- **A framework adds a second source.** The migration files that drizzle-kit generates would have to
  match the hand-written stages. One source is simpler.

## Trade-offs

- A schema change touches several files, and a missed one fails with no error (Zod strips unknown fields, a missing stage breaks the upgrade path). [how-to-sidecar](../guides/how-to-sidecar.md#a-store-column) has the steps, and [db-guide](../guides/db-guide.md) the traps.
- No declarative diff between current and target schema. `src/sidecar/platform/storage/__tests__/freshSchema.unit.test.ts` compares a fresh head store with every v1 fixture after the stages, so a missing stage fails a test. `tests/rules/upgradeMatrix.unit.test.ts` runs every v1 fixture through the whole stage list and checks that no row, relation or kept value is lost. It reads `STAGES`, so a stage that adds a column or drops data joins it with no edit.

## Related

- [db-guide](../guides/db-guide.md): the rules of the schema and its JSON columns.
