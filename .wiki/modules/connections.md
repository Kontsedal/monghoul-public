---
title: Connections domain (src/sidecar/connections/)
type: module
covers:
  - src/sidecar/connections/
  - src/sidecar/connections/connectionTree.ts @787e54f07388
  - src/sidecar/providers/mongodb/catalog/connectionService.ts @841873a6ba94
  - src/sidecar/providers/mongodb/catalog/catalogReads.ts @cbec7905591f
  - src/sidecar/providers/catalog/providerCatalogService.ts @850ea6c9dc9e
  - src/sidecar/providers/mongodb/schema/schemaService.ts @d1680925702c
  - src/sidecar/providers/mongodb/schema/schemaStore.ts @2116924ae3b0
  - src/sidecar/providers/mongodb/schema/schemaCurationRepository.ts @3a7ee20a07ce
  - src/sidecar/providers/mongodb/schema/statsService.ts @0b6517b33c7e
  - src/sidecar/connections/connectionsModel.ts @5c561c8e1083
  - src/sidecar/providers/mongodb/catalog/mongoCatalogModel.ts @00b9c9180edd
  - src/sidecar/providers/mongodb/catalog/mongoCatalogRepository.ts @17599bdccd1a
  - src/sidecar/connections/connectionsRepository.ts @dbeb829175e9
  - src/sidecar/connections/writeProtectionGuard.ts @8a0e8b3d3ca0
  - src/sidecar/providers/mongodb/catalog/collectionCopy.ts @a56a63994785
  - src/sidecar/connections/databaseTransfer.ts @ee66b643831f
  - src/sidecar/providers/profile/sessionPasswords.ts @6040c5f12d5d
  - src/sidecar/providers/profile/secretRules.ts @0804ddf8ab1e
  - src/sidecar/connections/schemaStatsProcedures.ts @6b82c7d9a0dd
  - src/sidecar/connections/profileDelete.ts @2db41537d6e5
  - src/sidecar/connections/profileWrite.ts @14d705e65f2d
  - src/sidecar/connections/profileHostKey.ts @194176213ecf
edges:
  - {type: uses, target: mongo-utils.md}
  - {type: uses, target: auth-strategies.md}
  - {type: uses, target: storage.md}
  - {type: uses, target: write-protection.md}
  - {type: uses, target: api-composition.md}
  - {type: related, target: dataTransfer.md}
  - {type: related, target: ../flows/dialog-grant.md}
  - {type: related, target: ../entities/ConnectionService.md}
  - {type: related, target: ../flows/connection-lifecycle.md}
  - {type: related, target: ../flows/schema-analysis.md}
  - {type: related, target: ../flows/sidebar-tree-sync.md}
  - {type: related, target: ../pitfalls/two-paths-open-a-mongo-client.md}
  - {type: related, target: ../pitfalls/auth-options-replace-the-uri-credential.md}
  - {type: related, target: ../pitfalls/connection-pool-two-signal-tiers.md}
  - {type: related, target: ../decisions/secrets-key-in-os-keychain.md}
  - {type: related, target: providers.md}
last_verified: 2026-12-22
confidence: high
---
# Connections domain (`src/sidecar/connections/`)

This domain covers a MongoDB server that the user saved. It stores the profile, which is the saved
connection, and opens a client to it. It lists the databases and collections, and runs the
administrative operations on them, such as a drop. Read this page before you change any of these for
MongoDB. The folder holds the router, its procedures and the profile store. The MongoDB adapter
parts it uses are in `src/sidecar/providers/mongodb/`: the catalog, the schema and the auth methods.
The other providers keep their own code under `src/sidecar/providers/`. For a PostgreSQL profile,
start at [postgresql-connections](postgresql-connections.md).

The trap: the profile rows of every provider share the `connections` table, but `ConnectionsRepository`
decodes only MongoDB rows. A reader that needs every row must use `count`, `nameExists` or `allIds`,
or it skips the rows of the other providers. A profile count, a name check and a sync that deletes
what it does not get are such readers.

## Where the code is

A path that starts with `providers/` is under `src/sidecar/`. A bare file name is in
`src/sidecar/connections/`, or in the folder of the path before it.

| File | What it holds |
|---|---|
| `connectionTree.ts`, `connectionRouters.ts` | `createConnectionTreeRouter`, and the group that mounts it. |
| `indexProcedures.ts`, `validationProcedures.ts`, `databaseTransfer.ts`, `schemaStatsProcedures.ts` | Procedures that the router spreads in. |
| `providers/mongodb/catalog/collectionAdmin.ts` | The collection and database procedures that the router spreads in. |
| `providers/mongodb/catalog/databaseRename.ts` | `renameDatabase`, which `collectionAdmin.ts` adds to its procedures. |
| `providers/mongodb/catalog/adminWrite.ts` | `adminProfile` and `runAdminWrite`: the collection, index and validation writes go through them. |
| `providers/mongodb/catalog/connectionService.ts` | `ConnectionService`: reads and `testConnection` over an injected `ClientFactory`. |
| `connectionsModel.ts`, `connectionsRepository.ts`, `connectionSerialization.ts`, `storedPasswords.ts` | The row codec for MongoDB profiles, with field encryption. |
| `providers/mongodb/catalog/mongoCatalogModel.ts`, `providers/mongodb/catalog/mongoCatalogRepository.ts`, `providers/mongodb/schema/schemaStore.ts` | The catalog cache and the schema store. |
| `providers/mongodb/schema/schemaService.ts`, `schemaSampling.ts`, `statsService.ts` | Schema analysis, sampling and size stats. |
| `profileWrite.ts`, `profileHostKey.ts`, `profileDelete.ts`, `profileSecretAAD.ts` | Helpers of the profile writes, the SSH host key and the delete. |
| `profileFilterConfig.ts` | `changeMongoTreeFilter`: the tree's Hide and Show Again write of the `filter_config` column. It keeps the configuration revision. |
| `writeProtectionGuard.ts` | The write-protection check. |
| `providers/mongodb/catalog/collectionCopy.ts` | The collection copy. |
| `providers/mongodb/auth/` | URI credentials, the strategies and the OIDC sign-in. |
| `providers/profile/` | Session passwords, secret rules and the no-keychain choice: `sessionPasswords.ts`, `secretRules.ts`, `secretsFallback.ts`. |
| `src/sidecar/providers/catalog/providerCatalogService.ts` | `ProviderCatalogService`: the databases, collections and indexes refreshes. |

## The router: `connectionTree`

`createConnectionTreeRouter` holds a few procedures of its own and spreads in those of
`collectionAdmin.ts`, `databaseTransfer.ts`, `indexProcedures.ts`, `validationProcedures.ts` and
`schemaStatsProcedures.ts`.

| Band | Procedures |
|---|---|
| Profile reads and writes | None. They belong to the `providerProfiles` router: `list`, `get`, `create`, `update`, `updateDisplay`, `test`, `disconnect`, `delete`. See [modules/providers](providers.md). |
| Discovery | `getIndexes`, `getReplicaSetStatus`, `getConnectionStatuses`, `connect`. The cached lists and their details are `providerCatalog.listChildren`, `describe` and `describeChildren`. A refresh is `listChildren` with `refresh`, or `describe` with `refresh` for a collection's indexes. |
| Schema and stats | `analyzeSchema`, `getDbSchemas`, `getSchemaCuration`, `editSchemaCuration`, `calculateDbSize`, `calculateCollectionStats` |
| Administration | `createDatabase`, `dropDatabase`, `renameDatabase`, `createCollection`, `deleteCollection`, `clearCollection`, `renameCollection`, `createIndex`, `dropIndex`, `rebuildIndex`, `exportDatabase`, `duplicateDatabase`, `getCollectionValidation`, `updateCollectionValidation`, `removeCollectionValidation` |
| MONGODB-OIDC | `cancelOidcSignIn`, `oidcSignOut` |
| Pinned collections | None. They belong to `providerCatalog`: `pin`, `unpin` and `listPins`. |

- `collectionAdmin.ts`, `indexProcedures.ts` and `validationProcedures.ts` take the `collectionAdmin`
  feature, the provider lookup and the operations model. Each write runs through `adminProfile` and
  `runAdminWrite`, except `renameDatabase` in `databaseRename.ts`. That one copies the data, so it runs on
  `runOuterOperation` as a `copy` operation that the user can cancel.
- An **operation** is the row that shows server work in the window. The stats procedures register
  theirs in the procedure, with `runOuterOperation`. `getReplicaSetStatus` and a background
  `analyzeSchema`, which sends no `operationId`, register none. The catalog service registers each
  catalog refresh. See [entities/OperationsModel](../entities/OperationsModel.md).
- `getConnectionStatuses` lists a profile as online when the pool has it, or when it is in
  `sqlOpenIds`. That list holds the open SQL and Redis profiles.

## The layers

```
connectionTree.ts        router: operation registration
  ├─ profileService      the one profile writer: name check, write (providers/)
  │    ├─ providerProfilesModel   the revision rule and the new-profile default
  │    │    └─ providerProfilesRepository   the one caller of the codec's profile writes
  │    └─ connectionService   reads + testConnection over an injected ClientFactory
  ├─ catalogService      ProviderCatalogService: databases, collections, indexes refreshes
  ├─ schemaService       sample documents, infer field types, commit through the schema store
  ├─ statsService        db size and per-collection size stats
  ├─ catalogModel        MongoCatalogModel: the catalog cache and the schema store, the one
  │    │                 writer of `collections.schema` (flows/schema-analysis)
  │    └─ MongoCatalogRepository   the only writer of the cache tables
  └─ connectionsModel    typed business surface over the connection rows
       └─ connectionsRepository   Drizzle + raw SQL, field encryption on the way in and out
```

## The catalog cache has one writer

`MongoCatalogRepository` (`mongoCatalogRepository.ts`) is the only writer of `databases`,
`collections`, `indexes` and `mongodb_catalog_listings`. `MongoCatalogModel` holds it and the
`SchemaStore`. `ProviderCatalogService`, `StatsService`, `SchemaService` and `DatabaseMapModel` take
the catalog model. `ConnectionService` takes both models and reads the cache through the catalog
model. `ConnectionsModel` and `ConnectionsRepository` have no cache method and no `schemaStore`.

- A listing write runs in one synchronous transaction with its listing row. The `databases` listing
  also stores the server version.
- The listing row says `complete`, `stale` or `unverified`. No row means that no one listed the
  parent. A profile edit that changes the server sets its listings to `unverified`.
- A collection keeps its `listCollections` type: `collection`, `view` or `timeseries`.

## The repository reads only MongoDB rows

`ConnectionsRepository` decodes a row only when its `provider_id` is `mongodb` and the registry
registers MongoDB, and when the row has a URI.

- `getAll` and `list` leave out a row of another provider. `getConfigById` and `update` throw
  `ProviderUnavailableError` for it.
- `count`, `allIds` and `nameExists` read every row. Therefore a row of another provider is in the
  profile count, keeps its sidebar folder and blocks its name.
- `getAll` decodes each row with no database tree. `ConnectionData` has no `databases` field.
- The repository is the MongoDB provider's row codec. `ProviderProfilesRepository` is the named gate
  to its profile writes. `ConnectionsModel` takes `ConnectionRows`, a `Pick` of the codec with the
  reads and the Atlas credential writes, and no profile write. See [modules/providers](providers.md).

## One profile writer

The `providerProfiles` procedures `create`, `update`, `updateDisplay`, `get`, `test`, `disconnect` and
`delete` call `ProviderProfilesService` and not `connectionService`. `ConnectionService` and
`ConnectionsModel` have no profile writer.

- The service checks the name and writes inside one mutation critical section. The MCP tools
  `profile_create`, `profile_test` and `profile_delete` call the same instance.
- The router words the typed errors of the service as `CONFLICT` and `NOT_FOUND`.
- The service runs the whole deletion: the tab close, the operation stop and the events. It also
  closes the clients and tunnels and forgets the session password. `providerProfiles.disconnect`
  calls it too.
- An edit raises `config_revision` when it changes what a client or a run reads. An identical save
  writes nothing.

`connectionService` takes a `ClientFactory` by injection and has no `withClient` wrapper. See
[entities/ConnectionService](../entities/ConnectionService.md). `statsService` and the collection,
index and validation writes open their clients through the admin role (`AdminClients`). The admin
role builds its client with the factory, so it is the one-shot path of the two client paths below.
`schemaService` uses the pooled client when the connection is open, and an admin role client when it
is not. It takes the runtime's pool in `options.pool`. A service built with no pool uses the
admin role.

> [pitfalls/two-paths-open-a-mongo-client](../pitfalls/two-paths-open-a-mongo-client.md):
> `MongoClientFactory` looks like the one place that opens a connection. It is not.
> `connectionPool.ts`, `mongoClientFactory.ts` and `dataTransfer/workers/workerClient.ts` each call
> `new MongoClient(...)`, and none wraps another.

## Secrets

`connectionsRepository` encrypts credential fields on write and decrypts on read, through
`platform/secrets`, which decides which key and whether writing one is safe at all. Stored values
carry an `$ENC$` envelope. A legacy plaintext row still reads, and a row that cannot be decrypted
degrades and does not throw. `tests/integration/routers/connections/connectionSecrets.integration.test.ts` pins all three.

The key comes from the OS keychain, and the stored URI carries no password. Both halves belong
together. `add` and `update` strip the password into the encrypted `authConfig.password`.
`applyStoredPassword` puts it back at every path that opens a client, the dataTransfer workers
included.

`preserveUnchangedSecrets` (`providers/profile/secretRules.ts`) is a list of ordered rules, and the order is the
design. The comment above the function lists the order. Each rule exists for a case that the rule
before it gets wrong.

- The `clear` intent removes a secret in every key state. The `keep` intent keeps a stored secret.
- Rules 1, 1b and 1c are `storedSecretMayStay`, which a saved Test also calls. Rule 1c compares the SSH
  route (`sameSshRoute`) and the URI.
- A URI-mode save sends no password, because URI mode sends the method `'none'`. So `password` is
  exempt from the "field the method no longer uses" rule in URI mode, and an absent password means
  unchanged there.
- The check of the endpoint comes before the carry-forward of an unreadable secret.

The table, and why each rule sits where it does:
[password-storage](password-storage.md#a-save-the-order-of-the-rules).

A save that carries a secret unchanged keeps its stored envelope. The save sends the secret in plain
text, and a new seal would use a new IV, so every save would look like a change.
`SecretsContext.keepsEnvelope` says when the stored envelope can stay: it decrypts to the same value
and it is already in this launch's format. `profileWrite.ts` applies it. The AAD helpers `authAAD` and
`sshPasswordAAD` live in `profileSecretAAD.ts`, a leaf module, so the serializers and the profile write
helpers share them without an import ring.

`savePassword: false` means that the app writes the password nowhere. It goes into neither
`authConfig` nor the stored URI.

- `providers/profile/sessionPasswords.ts` holds what the user typed for as long as the process lives. A client
  opened without one raises `PasswordRequiredError`.
- `ProviderProfilesService` writes the store: `holdSessionPasswordAt` and `forgetSessionPassword` for
  `connectionTree.connect`, and a save's session-only password. Only the service and
  `providers/profile/profileResources.ts` write it. `getSessionPassword` is the read.
- `connectionTree.connect` reads the profile config through `ConnectionService.getById`. An input with
  `password` and no `configRevision` fails at the input check. The sidebar's `promptAndRetry`
  (`features/sidebar/menu/mongodb/sidebar.connectPrompts.ts`) sends the revision that it read before it asked. The route
  calls `holdSessionPasswordAt(id, password, expectedConfigRevision)`. The service holds the
  password only while the profile is at that revision. An edit in between can repoint the profile, so
  the route then answers `CONFLICT` with `PROFILE_CHANGED_TEXT` and holds nothing. The password
  typed for the old server therefore cannot reach the new one.
- A rejected typed password is forgotten, and `connect` answers `PASSWORD_REQUIRED` so the prompt
  returns.

The renderer gets one actionable signal for a missing password because of a middleware in `trpc.ts`,
not a mapping in each procedure. See [modules/api-composition](api-composition.md).

## Authentication

Each connection auth method has a strategy in `providers/mongodb/auth/strategies/`, and the two SCRAM
methods share one. `createAuthStrategy` picks it. The full map is in
[modules/auth-strategies](auth-strategies.md).

MONGODB-OIDC adds two routes to `connectionTree`. `cancelOidcSignIn({ signInId })` stops a sign-in
that waits for the person. `oidcSignOut({ connectionId })` forgets the profile's tokens, stops a
running sign-in and disconnects the profile. The sidecar sends `oidcSignIn:started` and
`oidcSignIn:ended`, and the main window opens the page (`src/renderer/features/oidcSignIn/`). See
[decisions/one-oidc-sign-in-per-profile](../decisions/one-oidc-sign-in-per-profile.md).

> [pitfalls/auth-options-replace-the-uri-credential](../pitfalls/auth-options-replace-the-uri-credential.md):
> driver options and URI credentials do not merge the way they look like they do.

## Write protection

`writeProtectionGuard.ts` is shared by the destructive collection, index and database procedures, the
drop-then-insert imports and the kill of a server operation. The user and role writes do not call
it. It checks the connection's allowlists with `isProtectedTarget` from
`src/shared/writeProtection.ts`, so the renderer's preview and the server's check run the same
function. See [modules/write-protection](write-protection.md).

## Bulk shape operations

- `collectionCopy.ts` copies a collection: its indexes, its `createCollection` options and its
  documents at `COPY_BATCH_SIZE` (1000, as `ExportService`).
- `databaseTransfer.ts` holds the whole-database variants. Each runs on `runOuterOperation` and
  writes one operation log row for each outcome.
- `exportDatabase` takes `grant` in place of `dirPath`. It redeems the grant with the purpose
  `directory` after it resolves the connection, and before it starts the operation. `connectionTree`
  passes `dialogGrants` to these procedures. See [flows/dialog-grant](../flows/dialog-grant.md).
- `exportDatabase` and `duplicateDatabase` call the `transfer` feature, so a Stop ends the collection
  in flight. `startDatabaseCopy` is shared with the MCP `mongodb_database_copy` tool.
- `copiesOntoItself` refuses a duplication onto itself (the same profile ID or URI, and the same
  database). Every target collection that a duplication started is marked written.

Both variants run through the export and import machinery in [modules/dataTransfer](dataTransfer.md)
and do not duplicate the streaming.

## How to change the common things

- Add an admin procedure: add it to `collectionAdmin.ts`, `indexProcedures.ts` or
  `validationProcedures.ts`. Take the `collectionAdmin` feature, run the write through
  `runAdminWrite`, and call the write-protection guard before it.
- Add a field that a profile edit changes: update the codec in `connectionsRepository.ts`, the secret
  rules if the field is a secret, and the revision rule in `providerProfilesModel`. A new column follows
  [how-to-sidecar](../guides/how-to-sidecar.md#a-store-column).
- Add a catalog fact: write it only through `MongoCatalogRepository`, inside the transaction of the
  listing write.
- Open a client for a new operation: use the pool when the connection is open, or the admin role for a
  one-shot client. Do not call `new MongoClient`.

## Related

- [flows/connection-lifecycle](../flows/connection-lifecycle.md): add, test, sync, open, close.
- [flows/sidebar-tree-sync](../flows/sidebar-tree-sync.md): how a sync reaches the tree the user sees.
- [flows/schema-analysis](../flows/schema-analysis.md): sampling and type inference.
- [modules/mongo-utils](mongo-utils.md): URI building, client options, validation, SSH tunnels.
- [pitfalls/connection-pool-two-signal-tiers](../pitfalls/connection-pool-two-signal-tiers.md): cancellation across the pool.
- [pitfalls/mongo-principals-outlive-dropdatabase](../pitfalls/mongo-principals-outlive-dropdatabase.md).
