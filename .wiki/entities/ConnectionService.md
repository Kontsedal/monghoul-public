---
title: ConnectionService
type: entity
covers:
  - src/sidecar/providers/mongodb/catalog/connectionService.ts @841873a6ba94
edges:
  - {type: related, target: ../flows/connection-lifecycle.md}
  - {type: related, target: ../modules/providers.md}
last_verified: 2026-12-22
confidence: high
---

# `ConnectionService`

`ConnectionService` owns the MongoDB connection reads and the connection test. A profile is a saved
connection. Read this page before you add a caller that needs a profile or tests one. The trap: this
service does not write a profile: the one profile writer is `ProviderProfilesRepository`, behind
`ProviderProfilesService`. The replica set status read is not here. It lives in
`StatsService.replicaSetStatus`.

## Constructor deps

`new ConnectionService(connectionsModel, catalogModel, clientFactory, oidcSignIns?)`

- `connectionsModel: ConnectionsModel`: the persistent connection metadata.
- `catalogModel: MongoCatalogModel`: the MongoDB catalog cache. `getDatabases`, `getCollections` and `getIndexes` read it. This service does not write it, because `MongoCatalogRepository` is the one writer.
- `clientFactory: ClientFactory`: `testConnection` uses it to open a short-lived client.
- `oidcSignIns`: optional. It has one method, `signOut`. `testConnection` calls it to forget the sign-in of a new profile after the test.

## Public surface

- `list()`: a light list (id, name, color, sortOrder) of the connections the app can open, for the renderer.
- `allIds()`: the ids of the saved connections of any provider. The sidebar sync uses it, so a hidden row keeps its folder.
- `getById(id)`: the profile config, with no database tree. `ConnectionData` has no `databases` field. The `connectionTree.connect` route and most MCP tools read the profile through it.
- `getDatabases`, `getCollections` and `getIndexes` read the catalog cache, and they answer the tree.
- `testConnection(input, signal?, steps?, identity?)`: opens a temporary client, pings `admin`, closes it. `ProviderProfilesService` is the only caller.

It does not list decoded profiles, count them or check a name. Use these for that:

- A test that needs a decoded profile calls `TestApp.profiles()` (`tests/helpers/testApp.ts`).
- The renderer reads profiles through `providerProfiles.list` and `providerProfiles.get`, and databases and collections through the `providerCatalog` routes.
- The count of saved profiles is `ProviderProfilesModel.count`.
- The name check is `ProviderProfilesModel.nameExists`. It covers every row of any provider and decodes nothing.

**This service has no profile writer.** The tRPC `providerProfiles` router and the MCP tools call `runtime.profileService`. It checks the rules inside one critical section, then writes through `ProviderProfilesModel` and `ProviderProfilesRepository`. It calls this service only for the reads and for `testConnection`. The profile service also runs the cleanup of a deletion, for both transports. See [modules/providers](../modules/providers.md).

**A row of another provider.** `list` leaves it out. `getById` throws `ProviderUnavailableError`, which tRPC answers as `PRECONDITION_FAILED` with the code `PROVIDER_UNAVAILABLE` in the message. `allIds` and the repository's `count` and `nameExists` still see the row. See [modules/providers](../modules/providers.md).

## `testConnection`

- The input gets the id `test-connection` and a default timeout of 5000 ms. `validateConnection` runs first.
- The timeout is an abort of one `AbortController`. An outside `signal` joins the same controller. The listener closes the client, which stops the driver. `withAbort` settles the awaiter.
- The deadline covers the connect and the ping. It does not cover the client build, which opens the SSH tunnel.
- When the driver saw a server error, the deadline keeps it as the cause. The log row then names the stage the driver saw, such as DNS or TLS, and not only the timeout (`lastServerError`).
- `steps` brackets the `tunnel` build (only when the profile has SSH) and the `connect` for the log row of the test.
- With `identity`, the person runs the test, and a MONGODB-OIDC profile may sign in through the browser. The deadline pauses while the person is in the browser. Without `identity`, as in an MCP test, no browser opens.
- A new profile's test signs in for itself alone. The `finally` block calls `oidcSignIns.signOut` for it.

## Relationship to `MongoClientFactory`

`ConnectionService` does not own cached or persistent clients. SSH tunnel creation and auth option building live in `MongoClientFactory`, which holds the SSH tunnel manager and the OIDC sign-ins. `ConnectionPool` caches the clients. `MonitoringClientPool` and `CatalogClients` (the clients of `ProviderCatalogService`) take `ClientFactory` directly.

## Lifecycle

The provider runtime builds `ConnectionService` and closes the SSH tunnels, the pools and the OIDC sign-ins in `dispose()` at shutdown (`src/sidecar/providers/providerRuntime.ts`). `ConnectionService` registers no cleanup callback. It opens a client only for the connection test and closes it in a `finally` block.

## Who consumes it

The runtime injects it. `src/sidecar/api.ts` passes it to the routers that need it, and the MCP tools receive it through the tool context.

- `connectionTree` calls `requireConnection(connectionService, id)` from `src/sidecar/trpc.ts`, and so do `providerProfiles`, `providerApprovals` and `tabs`. `requireConnection` resolves a `ConnectionData` and answers NOT_FOUND for a missing profile.
- `connectionTree.list` reads `list()`. `sidebarTree` reads `allIds()` for the connections section of its sync.
- Routers and services that read the profile through `getById`: `databaseMap`, `resultExportSource`, `featureEntry`, `profileSecrets`, `providerCatalog` and the MCP approval gate.
- The collection, index and validation writes resolve the profile with `adminProfile` (`src/sidecar/providers/mongodb/catalog/adminWrite.ts`). `export.exportQuery` resolves it with `featureProfile` for the `stream` feature. The `databaseMap` router uses `requireFeatureProfile`. These paths skip `requireConnection`.
- Two `atlas` procedures, `getConfigState` and `deleteCredentials`, go straight to the credential store. `ConnectionsRepository.getAtlasConfig` and `clearAtlasConfig` check the provider themselves.

`ProviderCatalogService`, `StatsService`, `SchemaService` and `MonitoringClientPool` use `ClientFactory`, the admin role (`AdminClients`) or a model directly. `StreamFeature` uses the `ConnectionPool`. `ProviderCatalogService`, `StatsService` and `SchemaService` take `MongoCatalogModel`.

## Related

- [flows/connection-lifecycle](../flows/connection-lifecycle.md): the end-to-end flow.
- [modules/providers](../modules/providers.md): the profile service, the revision rule and the one profile writer.
- `src/sidecar/providers/mongodb/client/mongoClientFactory.ts`: SSH tunnel setup, auth option building and client lifecycle.
