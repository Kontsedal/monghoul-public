---
title: Provider profiles (the profile service, revisions, the delete, the routes)
type: module
covers:
  - src/sidecar/providers/profile/providerProfilesService.ts @7368f4c90217
  - src/sidecar/providers/profile/providerProfiles.ts @5f893572e3c8
  - src/sidecar/providers/profile/providerProfilesTest.ts @b46a402bb0e3
  - src/sidecar/providers/profile/providerProfilesShared.ts @c07b85eb7685
  - src/sidecar/providers/profile/providerProfilesModel.ts @d614793b57bf
  - src/sidecar/providers/profile/providerProfilesRepository.ts @04b0cb899a7e
  - src/sidecar/providers/profile/profileRevision.ts @86093014dfa1
  - src/sidecar/providers/profile/profileDeleteEffects.ts @97418339abff
  - src/sidecar/providers/profile/profileGates.ts @55ef32efe969
  - src/sidecar/providers/profile/profileInputSchema.ts @f46689f25a8e
  - src/sidecar/providers/sql/profile/sqlConnect.ts @1789368f9c48
  - src/sidecar/providers/sql/profile/sqlTypedPassword.ts @73e9073efbd4
  - src/sidecar/providers/postgresql/contract/postgresqlSessionSecrets.ts @8c28d077c9cb
  - src/sidecar/connections/connectionsRepository.ts @dbeb829175e9
  - src/sidecar/connections/profileWrite.ts @14d705e65f2d
  - src/sidecar/connections/profileDelete.ts @2db41537d6e5
  - src/sidecar/providers/profile/sessionPasswords.ts @6040c5f12d5d
  - src/sidecar/platform/secrets/secrets.ts @b19fe72b6dcc
  - src/sidecar/platform/storage/secretsMigration.ts @20511d7c07b0
  - src/sidecar/operations/activity/activityRepository.ts @1f77a9699c70
  - src/sidecar/mcp/tools/connectionTools.ts @1a0e5852db79
  - src/shared/providers/mongodb/mongoProfileInput.ts @9cad9b3f5fbb
  - src/renderer/data/queries/connections/providerProfiles.ts @1ef9a338a0fa
  - src/renderer/data/queries/connections/profileRecords.ts @37f31218f0d7
  - src/renderer/features/modals/system/connectionModal/connectionModal.writes.ts @5463697f2cf0
  - src/renderer/features/modals/system/connectionModal/mongodb/connectionModal.profileInput.ts @c3f5482ffff7
  - src/renderer/features/modals/system/connectionModal/connectionModal.profile.ts @8680e4f50def
  - src/renderer/features/modals/system/deleteConnectionModal/deleteConnectionModal.controller.ts @e89eb7b2f4c1
edges:
  - {type: uses, target: storage.md}
  - {type: uses, target: providers-generations.md}
  - {type: related, target: providers.md}
  - {type: related, target: connections.md}
  - {type: related, target: sidebar.md}
  - {type: related, target: mcp.md}
  - {type: related, target: ../pitfalls/trpc-and-mcp-share-one-runtime.md}
  - {type: documented-in, target: ../guides/db-guide.md}
  - {type: tested-by, target: ../../tests/integration/providers/profile/providerProfilesService.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/profile/providerProfilesRoutes.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/profile/profileRevisions.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/profile/profileDelete.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/profile/profileIntents.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/profile/__tests__/profileRevision.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/__tests__/profileOwnership.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/mongodb/__tests__/mongoProfileInput.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/secretsMigration.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Provider profiles

This page covers who writes a connection profile and how: the profile service, the configuration
revision, the one delete, the `providerProfiles` routes and the startup secrets sweep. What an
edit, a delete or a disconnect closes is on [providers-generations](providers-generations.md).
The PostgreSQL profile rules are on [postgresql-connections](postgresql-connections.md).
Read it before you change a profile field, a save or the delete.

The trap: a check and its write must run inside the service's critical section, and a network
wait must not. A close of a client inside the section blocks each later profile write.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/profile/providerProfilesService.ts` | `ProviderProfilesService`: each profile write, the critical section, the session passwords. |
| `src/sidecar/providers/profile/providerProfiles.ts` | The `providerProfiles` tRPC router. |
| `src/sidecar/providers/profile/providerProfilesTest.ts` | The routes `test` and `testSqlite`. |
| `src/sidecar/providers/profile/providerProfilesShared.ts` | `wordProfileError`, and the lookup of the saved profile a route names. |
| `src/sidecar/providers/profile/providerProfilesModel.ts` | The revision rule and the default filter of a new profile. |
| `src/sidecar/providers/profile/providerProfilesRepository.ts` | The only production caller of the row codec's writes. |
| `src/sidecar/providers/profile/profileRevision.ts` | `MONGODB_PROFILE_COLUMNS`, `bumpsMongoRevision`, `changesMongoClient`. |
| `src/sidecar/providers/profile/profileGates.ts` | `createProfileDeleteEffects`: the `ProfileDeleteEffects` the service calls. |
| `src/sidecar/providers/profile/profileInputSchema.ts` | The strict Zod schemas of the route inputs. |
| `src/sidecar/connections/connectionsRepository.ts` | The MongoDB row codec: `add`, `update`, `updateDisplay`, `delete`. |
| `src/sidecar/connections/profileWrite.ts` | `ProfileWrite`, `keepUnchangedEnvelopes`, `sameStoredValue`. |
| `src/sidecar/connections/profileDelete.ts` | `checkProfileDelete`, `deleteProfileRows`, `FavoritesTargetError`. |
| `src/shared/providers/mongodb/mongoProfileInput.ts` | `MongoProfileInput`, `SecretUpdate`, `ProfileSummary`, the two mappings. |
| `src/sidecar/platform/storage/secretsMigration.ts` | `planSecretsMigration` and `migrateSecrets`. |

## The profile service

- The runtime builds one `ProviderProfilesService` and exposes it as `runtime.profileService`.
  The tRPC router and the MCP tools (`MCPDependencies.profileService`) get the same instance.
- The service owns create, edit, delete, disconnect, test, `updateDisplay` and the host key
  writes. No route and no tool writes a profile itself.
- `create` counts each saved row with `count()`, checks the name, and then writes. It returns
  the profile and the count before the write, which the route sends as the telemetry event's
  `is_first_ever`.
- `edit` reads the row, and checks the name only when the name changes.
  It returns `{ previous, write }`. The repository update does not write the database tree.
- `createSql` and `editSql` do the same for a SQL or Redis profile. A SQLite save passes a
  `prepare` step, and the service runs it only after the name and the revision pass.
- `test` writes nothing and runs outside the section. The MCP `profile_create` calls `create`.

## The critical section

- `serialize` runs each write after the write before it settles. A failed write does not stop
  the chain.
- A check and its write cannot interleave with another profile write. Without the section, two
  concurrent creates both pass the name check, because awaits sit between the steps.
- `create`, `createSql`, `edit`, `editSql`, `updateDisplay`, `delete`, `trustHostKey`,
  `forgetHostKey` and `holdSessionPasswordAt` run in the section.
- `resources.dispose` runs after the section, because a close of a client waits on the network.
- `disconnect` writes nothing and does not run in the section.
- A save changes the session password store in the section, right after its write. The
  rules are on [providers-generations](providers-generations.md).
- A create, an edit and a display save send `providerProfiles:invalidate` after the section.
  `editSql` sends it only when a column changed.

## The typed errors

- The service throws `ProfileNameTakenError` and `ProfileNotFoundError`. Each transport words them.
- tRPC (`wordProfileError`) answers `CONFLICT` with "Connection with name X already exists" and
  `NOT_FOUND` with "Connection <id> not found".
- The MCP `profile_create` answers an `isError` reply with `Connection "X" already exists`.
- A stale `expectedConfigRevision` throws `ProfileConflictError`. tRPC answers `CONFLICT`: "The
  connection changed in another window. Reopen it to see the change."
- A stale save and a taken name are both `CONFLICT`. The error formatter in `src/sidecar/trpc.ts`
  adds `data.appCode: 'PROFILE_CONFLICT'` to the stale save only, so a caller matches on the code.
- `FavoritesTargetError` is `BAD_REQUEST`, and `HostKeyServerChangedError` is `CONFLICT`.
- An edit of a row that another provider wrote throws `ProviderUnavailableError` from the read.

## Configuration revisions

A profile's configuration revision is the number in `connections.config_revision`. An edit raises
it when it changes something that a client reads at connect time or a run reads at start time.

| Class | Columns | Revision |
|---|---|---|
| display | `name`, `color` | kept |
| view | `filterConfig`, `autoSchemaAnalysis`, `schemaSampleSize`, `stageEdits` | kept |
| config | `uri`, `connectionMode`, `host`, `port`, `defaultDatabase`, `connectionType`, `replicaSetName`, `readPreference`, `sshConfig`, `sslConfig`, `authConfig`, `timeout`, `resultCap`, `autoExplain`, `autoRunOnOpen`, `writeProtection`, `storeResultDocs` | raised by one |

- `MONGODB_PROFILE_COLUMNS` gives each column its class. `bumpsMongoRevision(columns)` is true
  when a changed column is not `display` or `view`.
- A column that the table does not list raises the revision, because that is the safe side.
- `timeout` raises the revision because it sets `serverSelectionTimeoutMS` and `socketTimeoutMS`,
  so the client must be built again.
- `stageEdits` is MongoDB's Stage edits setting, off by default. It changes only what the window
  does with an inline edit. So a change of it keeps the revision, and an open result stays editable.
  It is in `NOT_CLIENT_FIELDS`, so no client closes.
- An input may leave out `native.stageEdits` (Zod's `default(null)`), so an assistant's
  `profile_create` that does not name it passes as off. Only `true` turns it on.
- `filterConfig` holds the tree's child rules too (`childFilters`). The strict input's
  `native.filter.childFilters` may be left out or `null`, and the save then keeps the stored rules
  (`packFilterConfig` with the row's blob).
- The connection form sends its own child rules (`connectionModal.profileInput.ts`), so a save from
  the form replaces the stored rules. An empty list removes them.
- The tree's Hide and Show Again write the column alone (`connections/profileFilterConfig.ts`).
- The run policy columns are `resultCap`, `autoExplain`, `autoRunOnOpen`, `writeProtection` and
  `storeResultDocs`. They raise the revision, but no client reads them, so `changesMongoClient` is
  false for an edit of only those.
- An edit that changes nothing writes nothing, and `updated_at` stays.
- `updateDisplay` writes the name, the color and `updated_at` only. The revision stays, so
  running work goes on.

## The write path of an edit

`ProviderProfilesService.edit` calls `ProviderProfilesModel.edit`, then
`ProviderProfilesRepository.update`, then `ConnectionsRepository.update`. The model passes
`bumpsRevision: bumpsMongoRevision`. The update runs these steps in one synchronous transaction:

1. It reads the stored row one time. A row of another provider throws `ProviderUnavailableError`.
   A missing row throws `ProfileNotFoundError`. A stale `expectedRevision` throws
   `ProfileConflictError` and writes nothing.
2. It seals the secrets and applies the preserve rules. See
   [password-storage](password-storage.md#a-save-the-order-of-the-rules).
3. It puts the stored envelope back for each secret that the save carries unchanged
   (`keepUnchangedEnvelopes`, `keepUnchangedSshEnvelope`). Without this step a new IV makes each
   secret look changed on each save.
4. It compares each column with the stored column (`sameStoredValue`). JSON compares by content.
5. It writes the changed values, and raises `config_revision` by one in the same `UPDATE` when
   `bumpsRevision` says so. Then `afterWrite` runs in the transaction. It returns a
   `ProfileWrite`: `{ changedColumns, revision, bumped }`.

- `SecretsContext.keepsEnvelope` keeps only an envelope in the format this launch writes. In
  `keychain` and in `mismatch` a save moves a readable legacy envelope onto the key, and that one
  save raises the revision.
- The same transaction forgets the stored OIDC sign-in when `storedSignInMayStay` is false.
- When the edit changed the server identity, `afterWrite` marks the profile's catalog listings
  `unverified`, and the service sends `connectionTree:invalidate` after the commit.

## Who may write the connections table

- `ProviderProfilesRepository` is the only production caller of `ConnectionsRepository` `add`,
  `update` and `delete`. `src/sidecar/providers/__tests__/profileOwnership.unit.test.ts` holds this by a source
  check. The same test names each writer of the `connections` table.
- `ProviderProfilesModel.create` gives a new profile that names no database filter the list
  `SYSTEM_DATABASES`. An empty filter list is a choice and gets no default.
- No code writes `connections.sort_order` after the insert. The summaries and `getAll` order by
  it, then by the creation time.
- Narrow writers stay outside the service. The Atlas routes write `atlas_config`, and the catalog
  writes `server_version`. The tree's Hide writes `filter_config`, and the startup sweep writes the
  secret columns and the URI. None of them changes a revision.
- The choice to go on with no credential store deletes the stored passwords
  (`connections/storedPasswords.ts`). It raises the revision of each row that it changes.

## The delete

`ProviderProfilesService.delete(id, favorites)` serves `providerProfiles.delete` and the MCP
`profile_delete`. The `favorites` argument is required. The MCP tool defaults it to `'keep'`.
In the section, the service runs these steps in order:

1. `profiles.checkDelete`: the row exists, its provider is registered, and a move target is
   another profile of the same provider. A refused delete changes nothing.
2. `deleteEffects.closeProfile`: each gate refuses the profile, and
   `operationsModel.closeConnection` cancels its running operations. An operation that names the
   profile later is cancelled when it registers.
3. `profiles.delete`: one synchronous transaction (`deleteProfileRows`). It applies the
   favorites choice, runs `removeSidebarState`, forgets the stored OIDC sign-in and deletes the
   row. No `await` sits between step 2 and the transaction.
4. `deleteEffects.closeTabs`, then `rejectApprovals`, then `forgetResults`.

- If the transaction fails, the service calls `reopenProfile` and throws the error again. The
  row and the tabs stay, and the cancelled operations stay cancelled.
- `closeTabs` is `WorkspaceModel.closeProfileTabs`. It closes the profile's `cluster-monitor`,
  `user-management` and `database-map` tabs. A query tab stays open and shows the unavailable bar.
- The delete logs a failed tab close (an `AggregateError`) and goes on, because the row is gone.
- `rejectApprovals` rejects each pending assistant request that targets the profile.
- After the section, the service forgets the session secrets, calls `resources.dispose`, and
  sends `providerProfiles:invalidate` with `payload.deleted`. It is the only event of a delete.
- `FavoritesChoice` is `'keep'` or `{ moveTo }`. A kept favorite loses its connection and gets
  the deleted name in `former_connection_name`. A moved favorite gets the target's ID and no
  former name. The result is `ProfileDeleteResult { favoritesKept, favoritesMoved }`.
- `OperationsModel.stopByConnectionId` also stops a copy that writes into the profile.
  `RegisterOptions.targetConnectionId` names that second connection.
- `ActivityRepository.insertOrGet` writes `connection_id = NULL` when the connection row is gone.
  So the log of cancelled work stays, and a late query does not fail on the foreign key.

## The providerProfiles routes

| Route | What it does |
|---|---|
| `list` | A `ProfileSummary` for each row of any provider. No configuration and no secret. |
| `providers` | `registry.choices()`: the engines this build registers, in registration order. |
| `get` | A `ProfileView`: the input without secrets, the presence of each secret, the SSH host key. |
| `updateDisplay` | Saves `name` and `color` only. The revision stays. |
| `create` | Takes `{ profile, trustedHostKey? }`. Answers the new summary. |
| `update` | Takes `connectionId`, `expectedConfigRevision`, `profile`. A changed provider answers `KEEPS_ITS_TYPE`. |
| `test` | Takes `operationId`, `profile` and `saved`. It runs in a `testConnection` operation. |
| `testSqlite` | Tests a SQLite file. `test` refuses a SQLite profile with `SQLITE_TEST_ROUTE`. |
| `trustHostKey`, `forgetHostKey` | Write the SSH host key alone. See [providers-generations](providers-generations.md). |
| `disconnect` | Calls `profileService.disconnect`, then sends `connectionStatus:changed` `offline`. |
| `connect` | A SQL or Redis profile only, else `BAD_REQUEST` with `SQL_CONNECT_ONLY`. |
| `setSessionPassword` | Holds a SQL or Redis password for one revision. Another revision is `CONFLICT`. |
| `delete` | Takes `connectionId` and `favorites`, with no default. Answers the delete result. |

- Each input object is strict. A MongoDB non-secret field is required, and `null` is "not set".
  Only `stageEdits` and `childFilters` may be left out.
- Each typed secret (`MONGO_SECRET_FIELDS`) is a `SecretUpdate`: `keep`, `set` with a value and
  `persist`, or `clear`. The proxy password, the TLS key password and the URI's AWS session token
  are not in the input.
- The router maps a MongoDB input back with `fromMongoProfileInput`. It passes `keptSecrets`,
  `clearedSecrets` and `sessionPasswordOf` beside the payload.
- A `set` with `persist: false` stores nothing, and the service holds the password for the
  session. A `clear` forgets a held password.
- The reverse mapping names each payload key, so a new `ConnectionData` field fails the typecheck.
- With `saved`, `test` fills the stored proxy and TLS key passwords on the server. It fills a
  kept secret only when the save would keep it (`fillKeptSecrets`).
- `summaries()` decodes no secret. A profile that needs a typed database password to connect has
  the availability `credentials-required`.
- A secret's presence in `get` is `stored`, `session`, `unreadable` or `none`. A row of an
  unregistered provider answers its identity with `availability: 'unsupported'`.
- `connect` forgets the session password after a refused password, and then sends
  `providerProfiles:invalidate`. `disconnect` and `setSessionPassword` send it each time.

## The renderer

- The modal's writes are in `connectionModal.writes.ts`. `connectionModal.profileInput.ts` builds
  the strict input: an empty box is `keep`, a typed value is `set`, a press of Clear is `clear`.
- A save that answers `PROFILE_CONFLICT` offers Reload. `reseed` in `connectionModal.form.ts`
  reads the profile again and keeps the fields the user changed.
- `profilesQuery` calls `providerProfiles.list`, then `get` for each available row.
  `profileRecordOf` maps a `MongoProfileView` to a record with no secret field.
- `profilesQuery` holds MongoDB records only. A check that asks "is there a connection" reads the
  summaries with `hasListedProfile`, so a profile of each engine counts. The sidebar's choice between
  the list and the get-started panel is such a check.
- A query tab reads `profileMissing(list, id)` to show Connection unavailable.
- `serverPush.catalog.ts` handles `providerProfiles:invalidate`: the profiles, the catalog,
  the connections section, the SQL pins and the SQL profile views. It reads the favorites and the
  pins again only when the push carries `payload.deleted`.
- The `delete-connection` modal reads the open tabs through `tab.search`. Keep is its default.

## The secrets sweep

- `migrateSecrets` runs at startup before a route. In `connections` it writes only secret columns
  and the URI, and it changes no configuration revision. It also rotates the MCP token.
- `planSecretsMigration` reads MongoDB rows that have a URI, and PostgreSQL, ClickHouse, SQLite
  and Redis rows of a config version this build knows. It skips each other row, which belongs to the
  build that wrote it.
- An old store has no config version column, so the read checks for the column first.
- For a row of an engine other than MongoDB, the sweep rotates its envelopes, such as
  `auth_config.password` and `ssh_config.password`, under the same AAD labels. It counts an
  unreadable one and does no URI work.
- The sweep also encrypts the two secrets of the `license` table, which releases before 1.12.0
  stored in plain text. No code reads that table now, but an old store can still hold the rows.

## How to change the common things

- **Add a profile column.** Add it to `MONGODB_PROFILE_COLUMNS` with its class, and to
  `RUN_POLICY_COLUMNS` when no client reads it. Then follow [a store column](../guides/how-to-sidecar.md#a-store-column).
- **Add a profile write.** Add the method to the service and wrap its check and its write in
  `serialize`. Call `resources.dispose` after the section, not inside it.
- **Add an effect of a delete.** Add the call to `ProfileDeleteEffects`, wire it in
  `createProfileDeleteEffects`, and call it in `delete` after the transaction.
- **Add a typed error.** Throw it in the service, word it in `wordProfileError`, and word it in
  the MCP tool in `src/sidecar/mcp/tools/connectionTools.ts`.
- **Add a route input field.** Edit the schema in `profileInputSchema.ts` and both mappings in
  `mongoProfileInput.ts`. `src/shared/providers/mongodb/__tests__/mongoProfileInput.unit.test.ts` checks the round trip.

## Related

- [providers](providers.md): the map of the provider pages
- [providers-generations](providers-generations.md): what a profile generation owns, SSH host keys
- [providers-runtime](providers-runtime.md): the runtime, the registry and `PROVIDER_UNAVAILABLE`
- [providers-catalog](providers-catalog.md): the catalog listings an identity edit marks
- [postgresql-connections](postgresql-connections.md): PostgreSQL profiles and credentials
- [sidebar](sidebar.md) and [workspace](workspace.md): the node and the tabs a delete removes
