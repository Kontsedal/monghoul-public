---
title: "How to: procedures, file formats and the store"
type: guide
covers:
  - src/sidecar/api.ts @597ad878d75c
  - src/sidecar/app.ts @ba9512107000
  - src/sidecar/routerDependencies.ts @d4c71eeb75dd
  - src/sidecar/trpc.ts @6753b7f70132
  - src/sidecar/sidebar/snippets.ts @357448e0d104
  - src/sidecar/sidebar/sidebarRouters.ts @cbb1de66292f
  - src/sidecar/platform/eventBus.ts @8390f660b0b7
  - src/shared/events.ts @f0950d50e485
  - src/renderer/data/mutations.ts @f852c82790b7
  - src/renderer/data/queries/rootQueries.ts @0f01f214b8e3
  - src/renderer/data/queries/snippets.ts @488087edd6f6
  - src/renderer/data/serverPush/serverPush.controller.ts @b4aff3f41d2e
  - src/renderer/data/serverPush/serverPush.catalog.ts @3c6bc244ca0e
  - src/renderer/data/serverPush/serverPush.mcp.ts @f85e96957fb5
  - tests/helpers/testApp.ts @afe7bde690c1
  - tests/integration/routers/routeCallers.integration.test.ts @cba1f45d76ce
  - src/shared/dataTransfer.ts @0a52994184d9
  - src/sidecar/dataTransfer/export/exportWriters.ts @17cb25c9fc4a
  - src/sidecar/dataTransfer/export/exports.ts @f451fbeee3eb
  - src/sidecar/dataTransfer/export/sqlRowWriters.ts @010f61615e3a
  - src/sidecar/dataTransfer/import/imports.ts @3119a2fbe864
  - src/sidecar/dataTransfer/import/importService.ts @216e80bee50e
  - src/sidecar/dataTransfer/import/sqlImportFile.ts @653d6f953d21
  - src/sidecar/dataTransfer/workers/workerProtocol.ts @97dfbc416f90
  - src/renderer/features/modals/dataTransfer/fileFormats.ts @cc13b4ff523c
  - src/renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.controller.ts @7e90d830cff1
  - src/renderer/platform/services/dialogService.ts @c78ff26ab78f
  - src/sidecar/platform/storage/migrationStages.ts @dd8a2209d5f2
  - src/sidecar/platform/storage/schemaSql.ts @8f3f79060777
  - src/sidecar/platform/storage/schema.ts @c87350cf7b32
  - src/sidecar/platform/storage/__tests__/storeInspection.unit.test.ts @0f3844aaa545
  - src/sidecar/platform/storage/__tests__/upgradeRoutes.unit.test.ts @697d0c4adf52
edges:
  - {type: part-of, target: how-to.md}
  - {type: uses, target: ../modules/api-composition.md}
  - {type: uses, target: ../modules/logic.md}
  - {type: uses, target: ../modules/dataTransfer.md}
  - {type: uses, target: db-guide.md}
last_verified: 2026-12-23
confidence: high
---
# How to: procedures, file formats and the store

Recipes that start in the sidecar: a tRPC procedure with its renderer half, an export format, an
import format, a store column and a store table. The other recipes are on [how-to](how-to.md).

The trap: the sidecar and the renderer meet in three places that no type joins. They are the push
event switch, the format names `excel` and `xlsx`, and the wiring that the tests keep of their own
in `tests/helpers/testApp.ts`.

## A tRPC procedure, end to end

The sidecar half:

1. Add the procedure to the router of its feature. `createSnippetsRouter` in
   `src/sidecar/sidebar/snippets.ts` is a small one to copy. Give it a zod `input`.
2. For a new router, mount it in the feature's group file, such as
   `src/sidecar/sidebar/sidebarRouters.ts`. `getRouter` in `src/sidecar/api.ts` composes the groups.
3. For a new dependency, add it to `RouterDependencies` in `src/sidecar/routerDependencies.ts`, to
   the `Pick` of the group, to the `getRouter` call in `src/sidecar/app.ts` and to `tests/helpers/testApp.ts`.

The renderer half:

4. For a read, add a `defineQuery` in `src/renderer/data/queries/`, as `snippets.ts` there does. A
   controller reads it with `createQuery`.
5. For a write, call `trpcMutation` from `src/renderer/data/mutations.ts` in the controller. Give it
   an `errorFallback`: it shows the failure toast itself. A write that two features make goes in
   `src/renderer/data/writes/`.
6. In `onSuccess`, refresh what changed with `bindFor(ctx.deps.trpc, query).invalidate()`, from
   `src/renderer/data/queries/rootQueries.ts`. Two live roots can share one query, and then olas
   refuses the query's own `invalidate`.
7. If the write must finish after its window closes, pass `detached: true`.
8. If a story calls the route, answer it in `.storybook/fixtures/index.ts`.

Tell the other windows:

9. Each window has its own query cache, so an invalidate reaches one window only. Add an event to
   `AtomicEvent` in `src/shared/events.ts` and send it with `broadcastEvent`
   (`src/sidecar/platform/eventBus.ts`) after the write.
10. Handle the event in the switch of `src/renderer/data/serverPush/serverPush.controller.ts`. A
    `uiState:*` event goes in `serverPush.uiState.ts` beside it, a `workspace:*` event in
    `serverPush.workspace.ts`, an `mcp:*` event in `serverPush.mcp.ts`, and an event of the
    profiles, the catalog or the pins in `serverPush.catalog.ts`.

**The trap.** The event switch does not check that it is complete. An event with no case is dropped
with no error, and the second window keeps the old value.

**What fails.** `tests/integration/routers/routeCallers.integration.test.ts` fails for a route that
the renderer never calls. No check finds a missing invalidate or a missing event.

**Tests to copy.** The route: `tests/integration/routers/sidebar/snippets.integration.test.ts`. The
push event: `src/renderer/data/serverPush/__tests__/serverPush.controller.client.test.ts`. A
controller that writes: `src/renderer/features/modals/collection/createCollectionModal/__tests__/createCollectionModal.controller.client.test.ts`.

**Detail.** [api-composition](../modules/api-composition.md), [logic](../modules/logic.md) and
[client-architecture](client-architecture.md). An error code that the renderer must read goes
through `providerErrorCode` in `src/sidecar/trpc.ts`.

## An export format

1. Add the name to `ExportFormat` in `src/shared/dataTransfer.ts` and to `ExportDestination` in
   `src/shared/types.ts`.
2. Write the writer in `src/sidecar/dataTransfer/export/exportWriters.ts`, beside the
   `write<Format>FromIterable` functions.
3. MongoDB collection: add the format to the enum in `src/sidecar/dataTransfer/workers/workerProtocol.ts`,
   the switch in `workers/exportCollection.ts` and a route in `src/sidecar/dataTransfer/export/exports.ts`.
4. Query result: add it to `exportQueryStream` in `src/sidecar/dataTransfer/export/exportService.ts`
   and to the format enum of the query export route in `exports.ts`.
5. MongoDB loaded rows: add an `exportQueryResultTo<Format>` route in `exports.ts`, its writer in
   `queryResultExportService.ts` beside it, and a case to the switch of `onExportLoaded` in
   `src/renderer/results/components/exportResultDropdown/exportResultDropdown.controller.ts`.
6. SQL: add it to `SqlFileFormat` and `createSqlRowSink` in
   `src/sidecar/dataTransfer/export/sqlRowWriters.ts`, and to the enum in `sqlTableExportRouter.ts`.
   For loaded rows, two files have the name `sqlResultExport.ts`. Add it to `SqlExportFormat` in
   `src/shared/providers/sql/`, and to the enum of `sqlResultExportInput` in
   `src/sidecar/dataTransfer/export/`.
7. Redis console: add it to `MENU_FORMATS` in
   `src/renderer/features/redis/console/redisConsole.export.ts`, and to `redisExportFormats` in
   `src/shared/providers/redis/redisResultExport.ts`.
8. Whole database: add it to the enum in `src/sidecar/connections/databaseTransfer.ts`.
9. Save dialog: add it to `SaveFileType` and `SAVE_FILTERS` in
   `src/renderer/platform/services/dialogService.ts`, and to `FORMAT_ICONS` in
   `src/renderer/features/modals/dataTransfer/formatIcons.tsx`.
10. Windows and menus: `exportCollectionModal`, `exportDatabaseModal`, and the result menu in
   `src/renderer/results/components/exportResultDropdown/`.

**The trap.** An unhandled format fails quietly. In `exportCollectionModal.controller.ts`, the SQL
branch falls through to `'json'`, so the user gets a JSON file. The MongoDB switch there has no
default, so nothing happens. The switch of `onExportLoaded` has no default either, so the window says
"Exported" and writes no file. Also, the renderer says `excel` where the worker, the routes and the SQL files
say `xlsx`. `toServerFormat` in `exportResultDropdown.helpers.ts` turns one into the other.

**What fails.** Nothing finds a missing case in the export windows, so add a case to
`exportCollectionModal.controller.client.test.ts`. The worker refuses a format that its enum does not name.

**Tests to copy.** `src/sidecar/dataTransfer/export/__tests__/exportWriters.unit.test.ts`,
`sqlRowWriters.unit.test.ts` beside it, and
`tests/integration/routers/dataTransfer/dataTransfer.integration.test.ts`.

**Detail.** [dataTransfer](../modules/dataTransfer.md). Redis exports keys in a format of its own:
[redis-data-transfer](../modules/redis-data-transfer.md).

## An import format

1. Add the name to `ImportFormat` in `src/shared/dataTransfer.ts`. The typecheck then fails at
   `FORMATS` in `src/sidecar/dataTransfer/import/importService.ts` until you add its extensions.
2. In `src/sidecar/dataTransfer/import/imports.ts`, add the format to the enums of `scanDirectory`
   and `importDatabase`, and add a route beside `importFromCSV`.
3. Write the reader in `src/sidecar/dataTransfer/import/documentSource.ts` and add it to
   `openDocumentSource`.
4. Add the format to the import enum in `src/sidecar/dataTransfer/workers/workerProtocol.ts`.
5. SQL: add it to `SqlImportFormat` and `openSqlImportFile` in
   `src/sidecar/dataTransfer/import/sqlImportFile.ts`, and to the enum in `sqlTableImportRouter.ts`.
6. Renderer: add it to `FileFormat` and `detectFileFormat` in
   `src/renderer/features/modals/dataTransfer/fileFormats.ts`, to `FORMAT_ICONS`, and to
   `FileDialogType` and `FILE_FILTERS` in `dialogService.ts`.
7. Windows: `importCollectionModal`, `importIntoCollectionModal` (its `FORMAT_TO_FILE_TYPE` and its
   switch) and `importDatabaseModal`.

**The trap.** `openSqlImportFile` ends with `openExcel`. A format with no case there is read as an
Excel file, and the user sees an Excel error for a file that is not Excel.

**What fails.** The typecheck fails at `FORMATS`, and at `FORMAT_TO_FILE_TYPE` in the two
collection windows. The enums and switches of the SQL path have no such check.

**Tests to copy.** `src/sidecar/dataTransfer/import/__tests__/importService.unit.test.ts`,
`sqlImportFile.unit.test.ts` beside it, and
`tests/clientIntegration/dataTransferRoundTrips.client.integration.test.ts`, which exports a
file and imports it again.

**Detail.** [dataTransfer-mongodb](../modules/dataTransfer-mongodb.md) and
[dataTransfer-sql-import](../modules/dataTransfer-sql-import.md).

## A store column

1. Add the column to the Drizzle table in `src/sidecar/platform/storage/schema.ts`. The tables of the
   app's own state, such as `ui_state`, are in `appStateTables.ts` beside it.
2. Add the same column to the `CREATE TABLE` in `src/sidecar/platform/storage/schemaSql.ts`. A new
   install and each test database get their tables from there. A `tabs` column goes in
   `TABS_COLUMNS_SQL` in `tabsTable.ts` beside it.
3. Write a stage, as [db-stage-writing](db-stage-writing.md) says, in `src/sidecar/platform/storage/stages/` and append it to `STAGES` in
   `migrationStages.ts`. Copy `mongodbStageEdits.ts`, which adds one column.
4. Append the stage's ID to `FROZEN_STAGE_IDS` in
   `src/sidecar/platform/storage/__tests__/migrationLedger.unit.test.ts`. No check asks for it.
5. Read and write the column in the feature's repository, `<name>Repository.ts`: `add`, `update` and
   the code that maps a row. The repository packs and reads a JSON column, and no other layer sees the
   JSON text.
6. Add the field to the type in the feature's `<name>Model.ts`. If the renderer needs a new type,
   export it from `src/shared/types.ts` too.
7. Add the field to the zod `input` of its route. Most routers write it inline, and
   `src/sidecar/schema/schemas.ts` holds the shared shapes.

**On the user's machine.** A store with a stage to run gets a backup first, in the `backups` folder,
and the app keeps the three newest. After the stage ran, an older build refuses the store with
`STORE_UNKNOWN_STAGE`. So a user can go back to the older build only with the backup. See
[how the store starts](../modules/storage.md#how-the-store-starts).

**The trap.** Without the stage, the column works on a new install and in most tests, and it is
missing for each user who upgrades. For a JSON column use `jsonColumn`, not Drizzle's own JSON mode.

**What fails.** `schemaParity.unit.test.ts` fails when steps 1 and 2 differ.
`freshSchema.unit.test.ts` fails without the stage. `upgradeRoutes.unit.test.ts` fails until
`NEW_COLUMN_VALUES` names a column added to a table that its 2.0 fixture fills. All three are in
`src/sidecar/platform/storage/__tests__/`. A field that the zod `input` does not name is stripped with no error.

**Test to copy.** `src/sidecar/platform/storage/stages/__tests__/mongodbStageEditsStage.unit.test.ts`.

**Detail.** [db-guide](db-guide.md) has the schema's rules and traps. A field of a tab needs no column: see
[db-tab-fields](db-tab-fields.md).

## A store table

1. Do steps 1 to 4 of [a store column](#a-store-column), with a stage that creates the table. In
   `schema.ts`, add the table's relations and its exported types too.
2. Add the table's name to the list of tables only v2 creates, in
   `src/sidecar/platform/storage/__tests__/storeInspection.unit.test.ts`.
3. Write the repository and the model in the feature's folder, as `src/sidecar/sidebar/` does for snippets.
4. Build both in `buildModels` in `src/sidecar/app.ts`, and add the model to the `AppModels` type.
5. Pass the model to the routers as a new dependency: step 3 of
   [a tRPC procedure](#a-trpc-procedure-end-to-end).

**The trap.** `tests/helpers/testApp.ts` builds its models by hand and does not call `buildModels`.
A model that is only in `app.ts` works in the app and is missing in the integration tests.

**What fails.** The checks of a store column, and `storeInspection.unit.test.ts` for the table's name.

**Tests to copy.** The route: `tests/integration/routers/sidebar/snippets.integration.test.ts`. A stage
that creates a table: `src/sidecar/platform/storage/__tests__/catalogListingsStage.unit.test.ts`.

**Detail.** [db-guide](db-guide.md#where-each-part-of-a-table-is) says which file holds what.
