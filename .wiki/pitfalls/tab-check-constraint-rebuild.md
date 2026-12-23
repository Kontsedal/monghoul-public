---
title: Adding a tab type needs a tabs-table CHECK rebuild
type: pitfall
covers:
  - src/shared/tabTypes.ts @35526dfe2245
  - src/sidecar/platform/storage/tabsTable.ts @33660eae19cd
  - src/sidecar/platform/storage/rebuildTable.ts @b95d99d759fa
  - src/sidecar/platform/storage/migrationLedger.ts @fb4bbe8ba0bd
  - src/sidecar/platform/storage/stages/v1Baseline.ts @3877a81e9b89
  - tests/rules/upgradeMatrix.unit.test.ts @0cb30a532d2a
  - src/sidecar/platform/storage/__tests__/tabsTableRebuild.unit.test.ts @88e0316f83f3
  - src/sidecar/platform/storage/schema.ts @c87350cf7b32
  - src/sidecar/workspace/workspaceRowMapping.ts @d3a7051e737b
  - src/sidecar/workspace/tabs/tabRowDecoder.ts @b085269af036
edges:
  - {type: related, target: ../guides/db-guide.md}
  - {type: related, target: ../guides/db-tab-fields.md}
  - {type: uses, target: ../modules/storage.md}
  - {type: tested-by, target: ../guides/testing.md}
last_verified: 2026-12-22
confidence: high
---

# Adding a tab type needs a tabs-table CHECK rebuild

A tab type is a kind of tab, such as a query tab or the user management tab. Read this page before
you add one. A tab's `type` is stored behind `CHECK(type IN (...))` on the `tabs` table. SQLite
cannot `ALTER` a `CHECK`, so a new type needs the table rebuilt on every existing install. Without
the rebuild, the new tab fails to save on an upgraded install and works on a fresh one.

## One list

`TAB_TYPES` in `src/shared/tabTypes.ts` is the only list of tab types the app has. These read it:

- `TabType`, the TypeScript union.
- The Drizzle `enum` on `tabs.type` in `schema.ts`. Without the value there, `createTab`'s
  `.values({ type })` fails overload resolution with a misleading "`'id'` does not exist" error.
- `TAB_TYPE_CHECK` in `tabsTable.ts`, which `createTables()` puts in its DDL. The test
  databases run `createTables()` (`tests/helpers/database.ts`).

## Storage-only kinds

`STORAGE_ONLY_TAB_TYPES` in `tabsTable.ts` lists a kind the store takes before the app has it.
`TAB_TYPE_CHECK` reads `TAB_TYPES` and this list, so the CHECK takes the kind, and `TabType` and the
Drizzle enum do not. A stage can then prepare a kind in advance, as stage `p01-saved-work-variants`
does for `provider-query`. A move of the kind from the list to the end of `TAB_TYPES` needs no new
stage, because the CHECK text does not change. It must go last, because the CHECK lists the kinds
in order. A kind in both lists fails `savedWorkVariantsStage.unit.test.ts`. The list is empty.

## A new type is a new stage

Nothing rebuilds the table on its own. A new type needs a new stage at the end of
`migrationStages.ts`. The stage rebuilds `tabs` with `rebuildTable` (`rebuildTable.ts`) and names
`tabs` in its `rebuilds`. The runner (`runStages`) then turns foreign keys off around the stage,
because `DROP TABLE` with them on deletes the `tab_results` and `detached_windows` rows through
`ON DELETE CASCADE`. Before commit, the foreign key check must show no violating row that was not
there before the stage. The rebuild keeps every rowid and creates the old table's other indexes
again, so `tabs` keeps an index the stage does not name. `freshSchema.unit.test.ts` fails until the stage exists, because a fresh
install gets the new `CHECK` from the head schema and an upgraded store does not. The new stage
also runs on every v1 fixture in `tests/rules/upgradeMatrix.unit.test.ts`, which fails when
a `tabs` row or a row that refers to it is lost.

Stage `sn05-redis-tab-type` adds the `redis` type this way. A stage test that runs
the stages only through its own stage sees the CHECK of that stage, not the head's. So
`savedWorkVariantsStage.unit.test.ts` names the later kinds in `LATER_TAB_TYPES` and expects the CHECK to
refuse them, and it compares `tabs` with the head schema after all the stages. A new kind appends to
that list.

A landed stage keeps its body. So `v1-baseline` rebuilds a v1 tabs table from its own frozen copy
of the 1.14.1 DDL (`stages/v1BaselineShape.ts`), and not from `TABS_COLUMNS_SQL`.

A rebuild with its own hand-kept column list loses the columns it does not name. `rebuildTable`
therefore carries every column, also one that no release creates (`carryUnknown`).
`src/sidecar/platform/storage/__tests__/tabsTableRebuild.unit.test.ts` runs the real `v1-baseline`
stage through the runner on a database from before 1.7.0 and on a database one type behind. It
checks that `last_active_at`, every row and every `tab_results` and `detached_windows` row survive,
and that foreign keys are on again after the stage.
`src/sidecar/platform/storage/__tests__/rebuildTable.unit.test.ts` tests the primitive.

## The rest of a new tab type

The list above covers storage. A new type still needs its own code:

1. `tabRowDecoder.ts`: a data schema, an entry in `SCHEMAS`, and a `TabDataParity` row. The
   `provider-query` kind has its own decoder, `decodeProviderTabData` in `providerTabData.ts`, and
   the `redis` kind has `decodeRedisTabData` in `redisTabData.ts`. Only their parity rows are here. A field
   added after release reads a default through `.catch`, so it needs no stage. `codeRevision` reads
   0 this way.
2. `workspaceRowMapping.ts`: a `case` before the `default`, which reads an unknown type as
   `json-viewer` of its payload (`unknownKindData`).
3. `tabRowEncoder.ts`: a branch in `encodeTabData` for the data blob, and `TAB_DATA_FIELDS` for any
   setter. A new kind carries no version unless it sends a provider request. A kind with its own row
   shape calls its own encoder, as `provider-query` calls `encodeProviderTabData` and `redis` calls
   `encodeRedisTabData`.
4. `workspaceModel.ts` and `query/mongodbTabs.ts`: an `add<Type>Tab` method and a `tab.add<Type>`
   mutation.
5. The renderer: a row in `SHIPPED_SURFACES` (`workspace/surfaces/providerRegistry.ts`) and one in
   `SURFACE_VIEWS` (`workspace/surfaces/surfacePresentation.tsx`), `TAB_ICON` in `components/tabs/tabIcons.ts`, the
   command palette's `TAB_BADGE`, and the view's name in `src/renderer/components/tabToolbar/__tests__/tabToolbar.client.test.tsx`.
   A missing row in either registry fails the parity test, and a missing icon fails to compile.

Worked examples are the `'user-management'` tab and the `'database-map'` tab. See
[user-management](../modules/user-management.md) and [database-map](../modules/database-map.md). A
new type needs both the entry in `TAB_TYPES` and the stage above.
