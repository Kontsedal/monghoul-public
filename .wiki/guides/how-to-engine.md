---
title: "How to: MongoDB script helpers, Redis value types and a new engine"
type: guide
covers:
  - src/sidecar/providers/mongodb/script/worker/scriptSurface.ts @305be30159b6
  - src/sidecar/providers/mongodb/script/worker/scriptStubs.ts @5943a3add2ca
  - src/sidecar/providers/mongodb/script/worker/__tests__/scriptSurface.unit.test.ts @8b0d29c48951
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxy.ts @2410bf474fb9
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyShell.ts @ee8863ffbce1
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyCollection.ts @ff99dc42d285
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyCalls.ts @30c8eee5f200
  - src/sidecar/providers/mongodb/script/dbProxy/writeGuard.ts @e5c3ea716986
  - src/shared/writeProtection.ts @bc45e07a0488
  - src/shared/providers/mongodb/mongoDriverOptions.ts @13e512eb1cb0
  - src/renderer/editor/mongodb/schemaTypes.ts @52c60cc10b6c
  - src/renderer/editor/mongodb/mongodbTypesTemplate.ts @eb8a4a4c3f8e
  - src/sidecar/providers/redis/redisReaders/
  - src/sidecar/providers/redis/inspector/redisInspectorReads.ts @93646ccc685d
  - src/sidecar/providers/redis/catalog/redisKeyFacts.ts @76adb6b51723
  - src/shared/providers/redis/redisInspector.ts @8f7c0e200d9e
  - src/shared/providers/redis/redisChangePlans.ts @71684e74bffe
  - src/shared/providers/redis/redisKeysExport.ts @08289850b71b
  - src/sidecar/providers/redis/transfer/redisKeysExportRead.ts @9ff9636618e1
  - src/renderer/features/redis/redisKeyLook.ts @bcb7e42c4418
  - src/shared/providers/providerTypes.ts @5285f40a337c
  - src/sidecar/providers/providerRegistry.ts @1cb24240ea43
  - src/sidecar/providers/providerRuntime.ts @30e16586c78b
  - src/sidecar/providers/sql/run/sqlProviderTable.ts @5a2cf706efeb
  - src/sidecar/providers/command/commandProviderTable.ts @902c89221f54
  - src/sidecar/providers/profile/profileInputSchema.ts @f46689f25a8e
  - src/renderer/workspace/providers/navigation/providerNavigationRegistry.ts @ca901011ee14
  - src/renderer/workspace/providers/sql/sqlClientAdapters.ts @0ba9d82e8611
  - src/sidecar/mcp/access/mcpProviders.ts @a2801df780af
  - src/sidecar/providers/__tests__/engineLists.unit.test.ts @3b8aec20eb68
  - src/sidecar/providers/__tests__/providerRegistry.unit.test.ts @4be73ab074ec
  - tests/integration/providers/testSqlProvider.integration.test.ts @004e627e2fa2
edges:
  - {type: part-of, target: how-to.md}
  - {type: uses, target: ../modules/script-worker.md}
  - {type: uses, target: ../modules/editor-types.md}
  - {type: uses, target: ../modules/redis.md}
  - {type: uses, target: ../modules/providers.md}
last_verified: 2026-12-22
confidence: high
---
# How to: MongoDB script helpers, Redis value types and a new engine

Recipes for the engine layer. The other recipes are on [how-to](how-to.md).

The trap: an engine's surface is written out in more than one list, because a worker, an editor and
the sidecar cannot share one object. A name in some of the lists works in a unit test and fails in the app.

## A shell helper on `db`

This is a helper such as `db.getCollectionInfos()` in the MongoDB query editor. The script runs in a
worker, and its `db` is a stand-in that knows only the names in `scriptSurface.ts`. The first two files are under
`src/sidecar/providers/mongodb/script/`.

1. In `dbProxy/dbProxyShell.ts`, add the name to `SHELL_DB_HELPERS` and its case to the switch. A helper
   that can write goes through the `writeGuard`, as `runCommand` does.
2. In `worker/scriptSurface.ts`, add the name to `DB_SHELL_HELPERS`. The worker and the sidecar's
   allow-list both read it.
3. If the helper answers at once, with no `await`, add a case to `dbStub` in `worker/scriptStubs.ts`. If
   it answers a cursor, add it to `DB_CURSOR_FACTORIES` in `scriptSurface.ts`.
4. In `src/renderer/editor/mongodb/schemaTypes.ts`, declare it in the `declare const db` block and add
   the name to `NOT_A_SHORTHAND_COLLECTION`. A helper that waits on the server returns a `Promise`.
5. Restart `bun run dev`: the sidecar does not reload.

**The trap.** Without step 2, `db.<name>` is a collection with that name, so the call fails as "not a
function". The unit tests of `dbProxy` still pass, because they do not go through the worker.

**What fails.** Nothing compares the lists, so test the helper through the worker.

**Tests to copy.** `src/sidecar/providers/mongodb/script/dbProxy/__tests__/dbShellHelpers.unit.test.ts` for
the helper, and `tests/integration/query/adminHelpers.integration.test.ts` for a real run.

**Detail.** [script-worker](../modules/script-worker.md), [editor-types](../modules/editor-types.md) and
[write-protection](../modules/write-protection.md).

## A driver method in scripts

1. Add the name to its list in `src/sidecar/providers/mongodb/script/worker/scriptSurface.ts`:
   `COLLECTION_METHODS`, `DB_DRIVER_METHODS`, `ADMIN_METHODS` or `CURSOR_CHAIN_METHODS`. A method that
   answers a cursor also goes in `COLLECTION_CURSOR_FACTORIES` or `DB_CURSOR_FACTORIES`.
2. In `src/sidecar/providers/mongodb/script/dbProxy/dbProxyCalls.ts`, add the position of its options
   argument to `COLLECTION_OPTIONS_INDEX` or `DB_OPTIONS_INDEX`. Stop reaches the driver through those
   options. A method that only reads also goes in `COLLECTION_READ_METHODS` or `DB_READ_METHODS`. A
   method of `db.admin()` also needs its command in `adminHelperCommand`, in the same file. Without it,
   write protection refuses the method.
3. A method that writes or drops goes in `DESTRUCTIVE_COLLECTION_METHODS` or `DESTRUCTIVE_DB_METHODS` in
   `dbProxy/writeGuard.ts`, and in the patterns of `src/shared/writeProtection.ts`, which ask the user first.
4. Declare it in `Collection<T>` in `src/renderer/editor/mongodb/mongodbTypesTemplate.ts` and in the
   generated collection in `schemaTypes.ts` beside it.
5. Add its option names to `src/shared/providers/mongodb/mongoDriverOptions.ts`.

**The trap.** Step 3 is a safety rule. A writing method that is in no destructive list runs on a
write-protected connection with no refusal.

**What fails.** `src/sidecar/providers/mongodb/script/worker/__tests__/scriptSurface.unit.test.ts` fails for a name the
driver does not have. `mongoDriverOptions.client.test.ts` fails when the options and the declarations differ.

**Tests to copy.** `src/sidecar/providers/mongodb/script/dbProxy/__tests__/writeGuard.unit.test.ts` and
`tests/integration/query/scriptWorkerParity.integration.test.ts`.

**Detail.** [script-worker](../modules/script-worker.md).

## A collection helper in scripts

This is a helper on a collection that the driver does not have. There is none in the code today, so
there is no example to copy. It needs these parts:

1. A branch for the name in `wrapCollection` in `dbProxy/dbProxyCollection.ts`, which now answers only what the
   driver has.
2. A set of its own in `scriptSurface.ts`, as `DB_SHELL_HELPERS` is, joined into what the worker and the
   sidecar read. Do not add the name to `COLLECTION_METHODS`: the test above holds that each name there is
   a driver method.
3. Both declarations: `Collection<T>` in `mongodbTypesTemplate.ts` and the generated collection in
   `schemaTypes.ts`. A user's typed collection is the generated one.

## A Redis value type

To read it:

1. Write a reader in `src/sidecar/providers/redis/redisReaders/`. Copy `set.ts`. Give it a `table` shape
   from `RedisInspectorValue` (`src/shared/providers/redis/redisInspector.ts`), and the window needs no new view.
2. Add it to `READERS` in `src/sidecar/providers/redis/inspector/redisInspectorReads.ts`. If the type is in
   `INFO_COMMANDS` in `redisReaders/other.ts`, remove it there.
3. Add its size command to `SIZE_COMMAND` in `src/sidecar/providers/redis/catalog/redisKeyFacts.ts`.
4. Add its colour and word to `src/renderer/features/redis/redisKeyLook.ts`, and its filter to
   `src/renderer/features/redis/browser/redisFilterBar.tsx`.

To edit it:

5. Add the change plan in `src/shared/providers/redis/redisChangePlans.ts`, then its schema and its check
   before the write: `redisChangePlanSchema.ts` and `redisApplyCheck.ts` in
   `src/sidecar/providers/redis/inspector/`.
6. Add the type to `editTypeOf` and `editActionsOf` in the `redisInspector.edit*.ts` files of
   `src/renderer/features/redis/inspector/`. For New Key, add it to
   `src/shared/providers/redis/redisKeyPlans.ts`.

To export it:

7. Add it to `REDIS_EXPORT_TYPES` and `RedisExportValue` in `src/shared/providers/redis/redisKeysExport.ts`,
   and to `exportTypeOf` and the walk in `src/sidecar/providers/redis/transfer/redisKeysExportRead.ts`. Import
   reads the same lines back in `redisKeysImportLines.ts` beside it.

For MCP: nothing. `redis_read_key` calls the same readers, with smaller limits.

**The trap.** The parts are separate. A type with a reader and no plan shows its value and the text
"This type has no edits. Use the console." A type with no `exportTypeOf` case is left out of an export.

**What fails.** `src/sidecar/providers/redis/inspector/__tests__/redisReadCommands.unit.test.ts` fails when a reader
sends a command that is not a read. It sees only the types in its `KEYS`, so add yours there.

**Tests to copy.** `src/sidecar/providers/redis/redisReaders/__tests__/set.unit.test.ts`,
`redisApplyCheck.unit.test.ts` in `src/sidecar/providers/redis/inspector/__tests__/`, and
`tests/integration/providers/redis/redisKeysExport.integration.test.ts`.

**Detail.** [redis-key-inspector](../modules/redis-key-inspector.md),
[redis-inspector-edits](../modules/redis-inspector-edits.md) and
[redis-data-transfer](../modules/redis-data-transfer.md).

## A new engine

This is weeks of work, so build it in this order. Each step leaves an app that runs. SQLite is the
SQL engine to copy and Redis the command engine. `src/sidecar/providers/README.md` names the folders.

| Step | What to add | Where |
|---|---|---|
| 1. Identity | the ID and the name; `SqlProviderId` or `CommandProviderId`; the descriptor with its features | `src/shared/providers/providerTypes.ts`, `src/shared/providers/sql/sqlRequest.ts` or `src/shared/providers/command/commandRequest.ts`, `src/sidecar/providers/providerRegistry.ts` |
| 2. Profile | the config schema, the request schema, the row codec | `profileInputSchema.ts`, `profileCodecs.ts` and `providerProfilesService.ts` in `src/sidecar/providers/profile/`; the engine's own folder |
| 3. Connections | the client, Test Connection, the close steps | `create<Engine>Connections` in the engine's runtime file; `src/sidecar/providers/providerRuntime.ts`; `src/sidecar/providers/profile/profileResources.ts` |
| 4. Connection form | the fields and the icon | `src/renderer/features/modals/system/connectionModal/`, `src/renderer/components/engineIcons.ts` |
| 5. Catalog | the listing, the cache, the pins | the engine's `catalog/` folder, `src/sidecar/providers/catalog/`, and `SQL_ENGINES` in `providerCatalogCached.ts` there |
| 6. Runs | statements, run plan, executor, result | `createSqlProviderTable` in `src/sidecar/providers/sql/run/sqlProviderTable.ts`, or `createCommandProviderTable` in `src/sidecar/providers/command/commandProviderTable.ts` with a row in `REDACTIONS` |
| 7. Window | the tree, the menus, the draft, completion | `SHIPPED_NAVIGATION` in `src/renderer/workspace/providers/navigation/providerNavigationRegistry.ts`, `src/renderer/workspace/providers/sql/sqlClientAdapters.ts` |
| 8. Writes | the write executor, the grid edits, the review | the engine's `writes/` folder, `src/sidecar/query/queryRouters.ts` |
| 9. Features | export and import, Schema, the Database Map, the monitor | the feature pages; `src/renderer/featureVisibility/featureRegistry.ts` |
| 10. MCP | the engine's features for an assistant | `MCP_FEATURES` in `src/sidecar/mcp/access/mcpProviders.ts` |
| 11. Around it | stories, test servers, documents | `.storybook/fixtures/`, `docker/`, `scripts/fixtures/`, a page in `docs/features/` |

**The trap.** No test finds each place that a new engine must join. `engineLists.unit.test.ts` finds a file that
names two of PostgreSQL, ClickHouse and SQLite and leaves out Redis. It does not look for a new ID. Search
the code for `SQLITE_PROVIDER_ID` and `'sqlite'`, or for the Redis names, and decide on each place.

**What fails.** The typecheck fails at few places, because most tables are lists and not maps keyed by the
ID. A command engine must have its `REDACTIONS` row. These audit tests are in
`src/sidecar/providers/__tests__/` unless a path is given:

- `providerRegistry.unit.test.ts`: the list of IDs, and the features of each engine.
- `profileOwnership.unit.test.ts`: only the named files write profile rows.
- `providerRuntimeDisposal.unit.test.ts`: each owner is closed once, in order.
- `sqlExecutorContract.unit.test.ts`: a SQL executor answers each verdict in its own shape. Add yours to `ENGINES`.
- `commandDispatchAudit.unit.test.ts`: the command run path tests no engine ID.
- `engineLists.unit.test.ts`: a new file with a list of engines needs a verdict.
- `tests/rules/acquisitionAudit.unit.test.ts`: who may build clients, executors and workers.

**Tests to copy.** `tests/integration/providers/testSqlProvider.integration.test.ts` runs a small second SQL engine
through each shared route. `testKeyValueProvider.integration.test.ts` beside it does so for a command engine.

**Detail.** [providers](../modules/providers.md), [providers-runtime](../modules/providers-runtime.md),
[providers-profiles](../modules/providers-profiles.md), [providers-catalog](../modules/providers-catalog.md)
and [redis-transport](../modules/redis-transport.md).
