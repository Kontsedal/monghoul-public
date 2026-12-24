---
title: Writing a migration stage
type: guide
covers:
  - src/sidecar/platform/storage/migrationStages.ts @dd8a2209d5f2
  - src/sidecar/platform/storage/stages/favoriteViewColumns.ts @4757a24431ab
  - src/sidecar/platform/storage/stages/mongodbStageEdits.ts @e916eb233c4e
  - src/sidecar/platform/storage/stages/connectionsIdentity.ts @b8af75c9ecd5
  - src/sidecar/platform/storage/stages/favoritesSetNull.ts @003f7e5ed8e7
  - tests/integration/storage/v1Exercise.integration.test.ts @a718b1cf234f
  - src/sidecar/platform/storage/stages/stage.ts @26e2e0fa8f6e
  - src/sidecar/platform/storage/rebuildTable.ts @b95d99d759fa
  - src/sidecar/platform/storage/migrationLedger.ts @fb4bbe8ba0bd
  - src/sidecar/platform/storage/__tests__/freshSchema.unit.test.ts @dcba6a0b7cc4
  - tests/rules/upgradeMatrix.unit.test.ts @0cb30a532d2a
  - src/sidecar/platform/storage/__tests__/upgradeRoutes.unit.test.ts @697d0c4adf52
  - scripts/v2-store-fixture.ts @d4e0dceefc8c
  - src/sidecar/platform/storage/storeInspection.ts @e8a9702c046e
edges:
  - {type: related, target: db-guide.md}
  - {type: related, target: ../modules/store-stages.md}
  - {type: related, target: ../modules/storage.md}
last_verified: 2026-12-22
confidence: high
---
# Writing a migration stage

Use this page to write a migration stage, the step that brings an existing SQLite store to the new
head schema. Each change of the schema needs one, and [db-guide](db-guide.md) lists the other files of the change. [store-stages](../modules/store-stages.md)
lists the stages that have landed.

The trap: a landed stage never changes, moves or goes away. A fix is a new stage at the end of the
list.

## Add the stage

**Files:** a new camelCase file under `src/sidecar/platform/storage/stages/`, appended to `STAGES` in
`src/sidecar/platform/storage/migrationStages.ts`

Name the file and its `<name>Stage` const by what the stage does.
The ID is the stored name and never changes. A new ID is a lower-case hyphenated slug, as in
`redis-tab-type`. The IDs that have landed keep their older form, such as `sn05-redis-tab-type`.
`src/sidecar/platform/storage/__tests__/migrationLedger.unit.test.ts` checks the form and
holds a frozen copy of the IDs, so add the new ID there.

The stage's `apply` runs inside the runner's transaction, opens no transaction of its own and is
synchronous. A stage that ends the transaction itself stops startup with `STORE_STAGE_FAILED`. Do
not wrap a step in try/catch: a real error must roll the stage back and stop startup.

## A column change

`stages/connectionsIdentity.ts` is the example of a column change. Its `apply` runs two
`ALTER TABLE connections ADD COLUMN` statements, each `NOT NULL` with a default, so no row is
rewritten. Then it reads the new columns back and throws when a row does not hold the expected
values, which rolls the stage back. It returns `{ profiles: <count> }`, and the runner records that
in the ledger row. Its `rebuilds` is empty and its `drops` names nothing. The head DDL in
`schemaSql.ts` and the Drizzle table in `schema.ts` hold the same two columns.

## A table rebuild

`stages/favoritesSetNull.ts` is the example of a rebuild. In a v1 store, `favorite_queries.connection_id`
is `REFERENCES connections(id) ON DELETE CASCADE`, so deleting a connection would delete its favorites.
The stage rebuilds the table through `rebuildTable.ts` with `ON DELETE SET NULL` and adds
`provider_id`: `mongodb` for a query favorite, NULL for a markdown one. Its `rebuilds` names
`favorite_queries`. Its target DDL is frozen in the stage file, not read from `schemaSql.ts`. A
`connection_id` that names no connection becomes NULL, and a query favorite that already had none
stays as it was. Before commit, `assertFavoriteIdentities` checks every row, and its message names
counts only. The ledger row records `{ favorites, markdown, danglingConnectionIds }`. The head DDL
and the Drizzle table hold the same change.
Deleting a
connection still deletes its databases, collections, indexes and pinned collections, which keep
`ON DELETE CASCADE`.

A change SQLite cannot make in place (a `CHECK`, a foreign key, a column's constraints) is a
rebuild through `rebuildTable.ts`. Name the table in the stage's `rebuilds`, so the runner turns
foreign keys off around the stage. Before commit, the runner compares the rows that violate a
foreign key before and after the stage, and a new violating row rolls the stage back. A violation the store already had stays, and the
ledger row records it as `keptForeignKeyViolations`. That count holds only the violations still
present after the stage, so a violation the stage repaired is not in it (`favoritesSetNull.ts` repairs a
dangling `connection_id`). The rebuild
keeps every rowid, so the same row has the same key after it.

A new tab type needs such a stage, because the `tabs` type CHECK lists the types. The CHECK reads
`TAB_TYPES` (`src/shared/tabTypes.ts`) and `STORAGE_ONLY_TAB_TYPES`
(`src/sidecar/platform/storage/tabsTable.ts`). Add the type last in `TAB_TYPES`, so the head CHECK text
stays equal to the text the stage writes. A stage can prepare a kind before the app has it: the kind
goes in `STORAGE_ONLY_TAB_TYPES` first, and moving it to `TAB_TYPES` later needs no stage. The
`sidebar_tree_nodes` table has a CHECK of its node types, which works the same way.

A rebuild stops when the old table has a column the new DDL does not name and the stage does not
list in `consumes`. With `carryUnknown: true` the rebuild carries that column instead. It adds
the column to the new table with its type, NOT NULL and default. A UNIQUE, CHECK, REFERENCES or COLLATE
on it is not carried. A generated column, or one named as the rowid, stops the rebuild. `rebuildTable` returns `carried`,
the names it carried, and the stage puts them in its ledger row. The stage names the table in
`carries` (`stage.ts`). Then `inspectV1Store` keeps an unknown column in a table that only carrying
stages rebuild. It stops for a table that any other pending stage rebuilds. `redisTabType.ts` is an example of
a stage that carries.

The rebuild creates the old table's other indexes again after the swap, from their own SQL. A
stage that removes an index drops it before the rebuild. An old index on a column the new table
does not have fails the stage.

`src/sidecar/platform/storage/__tests__/freshSchema.unit.test.ts` fails when the head schema and the stages
disagree.

## What the tests check by themselves

**A stage that adds or drops joins the upgrade matrix with no edit.** `tests/rules/upgradeMatrix.unit.test.ts`
reads `STAGES`. It takes every fixture of
`tests/fixtures/v1Stores/manifest.json` (each v1 format and each seeded store) through the whole
list the way the app starts: `prepareStore`, `upgradeStore`, then the served marker. For each
fixture it checks:

- The upgraded store equals a fresh head store, and the ledger holds one row per stage.
- Every rowid, every relation (the foreign key check, `tabs.favorite_id` and
  `sidebar_tree_nodes.item_id`) survives, and so does every kept value of a seeded store, byte for
  byte. What a stage names in its `drops` is left out. So a stage that drops a table or a column must say so in
  `drops`, or the matrix reports the loss.
- A repeat start applies nothing and writes nothing (`total_changes()` is 0).
- A failure injected at the end of each stage rolls back only that stage, on a first v2 launch and
  on a served v2 store. `monghoul.db` or the backup stays as it was, and the next start
  completes.

The matrix also keeps the secret envelopes through each stage in the four secret states, and
reads the backup the same way. A stage still needs its own test for what it writes. The matrix
proves only that the stages together keep the user's data.

**The routes through 2.0 and from 2.0 join the same way.** The
matrix also takes each v1 fixture through the 2.0 stages (served), then the head, and checks that
the store equals the direct route. `src/sidecar/platform/storage/__tests__/upgradeRoutes.unit.test.ts` starts
from `tests/fixtures/v2Stores/v2.0-mg01.sql`, a store that the 2.0 code made and filled
(`scripts/v2-store-fixture.ts` runs the storage code of the 2.0 release). It checks the stages
after 2.0 once, the backup, a fresh install's structure, every 2.0 row, a repeat start and a
failure in each later stage. It also checks the records this build does not read: an unknown
provider, an unknown config version, a newer tab payload, a `provider-query` tab and a future
stage. A new stage joins
both with one exception. A stage that adds a column to a table the 2.0 fixture fills names the
column and its value on a 2.0 row, in `NEW_COLUMN_VALUES` of `upgradeRoutes.unit.test.ts`. For
`mongodbStageEdits.ts` the entry is `stage_edits: null`. A new kind of data that only the newest
released version writes needs a new fixture of that version.

A stage that rewrites a kept v1 value is the other exception. A stage cannot declare a column it
rewrites, so it fails the matrix until its author adds the column to `REWRITTEN_COLUMNS` in
`upgradeMatrix.unit.test.ts`. `favoriteViewColumns.ts` is an example. The stage's own test then checks
the values it writes.

**Inspection covers a new stage's column with no edit.** `inspectV1Store` builds the head
schema in memory and takes every column of a v1 table that no v1 format has (`v1Formats.ts`). A
v1 file that already holds one of them stops with `STORE_SHAPE_CONFLICT` before any change.
Without this stop, the stage that adds it would fail after the earlier stages. A new stage's
column joins that list when its head DDL lands in `schemaSql.ts`. Do not add it to
`v1Formats.ts`, which describes v1 only.

Inspection covers tables and index names too. `inspectV1Store` also takes every head table and every
head index that no v1 format has. A v1 file that holds one stops with `STORE_SHAPE_CONFLICT`. Without this stop, the
file would pass as an unknown table, and the stage's `CREATE TABLE` would fail after the copy.
`storeInspection.unit.test.ts` lists the
tables only v2 creates, so a stage that adds a table also adds its name to that list.
