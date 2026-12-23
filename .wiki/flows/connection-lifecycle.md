---
title: Connection lifecycle (add, test, sync, open, close)
type: flow
covers:
  - src/sidecar/connections/connectionTree.ts @787e54f07388
  - src/renderer/features/modals/system/connectionModal/connectionModal.profile.ts @8680e4f50def
  - src/renderer/features/modals/system/connectionModal/mongodb/connectionModal.profileInput.ts @c3f5482ffff7
  - src/renderer/features/modals/system/connectionModal/connectionModal.writes.ts @5463697f2cf0
  - src/renderer/features/sidebar/menu/sidebar.menuActions.ts @aca5c11a6601
  - src/renderer/features/sidebar/menu/mongodb/sidebar.connectPrompts.ts @b9178af8b96f
  - src/sidecar/providers/mongodb/catalog/connectionService.ts @841873a6ba94
  - src/renderer/features/modals/system/deleteConnectionModal/deleteConnectionModal.controller.ts @e89eb7b2f4c1
  - src/sidecar/providers/catalog/providerCatalogService.ts @850ea6c9dc9e
  - src/sidecar/platform/sshTunnelService.ts @d34390004c82
  - src/sidecar/providers/mongodb/client/mongoClientFactory.ts @3273be5fce11
  - src/sidecar/providers/mongodb/client/connectionPool.ts @1390571d4e4e
edges:
  - {type: uses, target: ../modules/services.md}
  - {type: uses, target: ../modules/auth-strategies.md}
  - {type: related, target: ../modules/providers.md}
last_verified: 2026-12-22
confidence: high
---

# Connection lifecycle (add, test, sync, open, close)

This page follows one MongoDB connection from the form to the last closed socket: add, edit, test,
list, open and close, over an SSH tunnel when the profile has one. A profile is a saved connection.
Read this page before you change what happens on a save, a disconnect or a delete. The trap:
`config_revision` counts a profile's configuration changes, and a client opened for an older
revision must not serve a query after an edit.

## Add

1. User opens `ConnectionModal`, fills in URI, auth, SSL or SSH. The modal is a shell over one engine form (`connectionModalShell`), and the Database type row switches between the forms of MongoDB, PostgreSQL, ClickHouse, SQLite and Redis. This page follows the MongoDB form. The sidebar's Edit first reads `providerProfiles.get` and opens the modal with the safe profile view. A failed read, or a profile this build cannot edit, shows the toast "Could not open the connection" and opens nothing.
2. `trpc.providerProfiles.create` mutation called. The modal builds the strict input itself (`buildProfileInput` in `connectionModal.profileInput.ts`, one `SecretUpdate` per secret); the router maps it back with `fromMongoProfileInput`. Before a create or an edit that stores a typed password, the modal calls `askWherePasswordsGo` (`platform/secretsFallback/passwordStorage.ts`). On a device with no credential store that has made no choice, it asks where passwords go.
3. The router calls `runtime.profileService.create` (`ProviderProfilesService`, [modules/providers](../modules/providers.md)). The MCP tool `profile_create` calls the same method.
4. **Name check** — inside one critical section, `create` checks the name over every saved row (`nameExists`) and then writes. A name that is taken throws `ProfileNameTakenError`, which the router words as `CONFLICT`.
5. `ProviderProfilesModel.create` fills the default database filter when the input names none (it ignores `admin`, `config` and `local`). `ProviderProfilesRepository.add` then persists through `ConnectionsRepository` (JSON blobs for `auth_config`/`filter_config`/`ssh_config`/`ssl_config`/`write_protection`). The new row starts at `config_revision` 1.
6. Telemetry: `connection:created` with `auth_method`, `connection_type`, `has_ssh`, `has_ssl`, sent by the `providerProfiles` router. The route answers the new `ProfileSummary`. The service then holds a session-only password (`persist: false`) and sends `providerProfiles:invalidate` to every window. An edit does the same after its dispose. `providerProfiles.updateDisplay` saves only the name and the color: it keeps the revision, ends no generation and sends the same event. `providerProfiles.get` reads one profile with the presence of each secret.

## Edit

`trpc.providerProfiles.update` takes `connectionId`, `expectedConfigRevision` and the profile input, and calls `profileService.edit` with the revision. It runs the existence check and the name check, then writes through `ProviderProfilesModel.edit`. The write raises `config_revision` by one when a changed column is a config column, keeps it for a display or view column. It writes nothing when no column changed. When the write changed the client, the service first cancels the profile's running operations (`endConfiguration`, in the critical section, reason `'profile-changed'`). When the write raised the revision, the service then closes the old generation: the pooled client, the monitoring client and their tunnels, and a connect still in flight. An edit of only the run policy columns closes no client. These are the result cap, explain, auto-run, write protection and result storage. So a running query goes on. One exception: an edit that protects more than before (`protectsMore`) stops the profile's running queries (`stopQueries`). An edit closes only what serves an older revision. In the critical section, right after the write, the service forgets the session password on some edits. These change the URI, the host, the port, the connection mode, the SSH hop or the authentication. It then applies the save's own session-only password. A save that names a revision the profile no longer has changes nothing and answers `CONFLICT` with "The connection changed in another window. Reopen it to see the change." See [modules/providers](../modules/providers.md).

The modal side of an edit: the form seeds from the view and its secret boxes start empty. So the modal never holds a stored secret. Each box shows a saved, held-for-this-session or unreadable state. An empty box sends `keep`, a typed value sends `set`, and Clear sends `clear`. A change to the name or the color alone saves through `updateDisplay`. A save that answers `CONFLICT` (appCode `PROFILE_CONFLICT`) sets `staleSave`, and the modal shows a message with Reload. Reload reads the profile again and takes the new seed into the fields the user did not change. It names the new revision on the next save. The endpoint fields go as one group (`ENDPOINT_FIELDS`, `endpointKey`). A switch of the display mode alone is no edit, while a changed endpoint or a typed password keeps the user's whole group. A Reload that finds the profile deleted says so and turns Save off.

## Test

1. `trpc.providerProfiles.test` (pre-save or from the connection list). An edit's Test sends `saved: { connectionId }`, and the server then takes the stored proxy and TLS key passwords, and the secrets the input keeps (`fillKeptSecrets`), when the save would keep them. The password falls back to the held session password. It calls `profileService.test`, which calls `ConnectionService.testConnection`.
2. `ConnectionService.testConnection` builds a temporary `ConnectionData`, runs `validateConnection`, then calls `clientFactory.createClient` — auth options resolved internally via `createAuthStrategy` inside `buildMongoClientOptions` ([modules/auth-strategies](../modules/auth-strategies.md)).
3. If SSH enabled — `MongoClientFactory.createClient` calls `SSHTunnelService.createTunnel(config, host, port)`. Returns a `TunnelInfo` with a local port, which the tunnel listener got from the system (port 0); the Mongo URI is rewritten to point at `127.0.0.1:<localPort>`.
4. The client connects, runs `ping: 1` against `admin`, then closes immediately via `clientFactory.closeClient` (which also closes the tunnel).
5. Telemetry: `connection:tested` with `success`, `auth_method`, `has_ssh`, `has_ssl`, sent by the `providerProfiles` router.

## Sync

No sync runs when a connection opens. The first expand of the connection in the tree calls `providerCatalog.listChildren` with `refresh`, which starts `ProviderCatalogService.refreshDatabases` (`src/sidecar/providers/catalog/providerCatalogService.ts`). It:

1. Lists the databases of the live cluster through a catalog client of `CatalogClients`, and not through the pooled client.
2. Commits the sorted names and the server version through `MongoCatalogModel.syncDatabases`. The cache tables hold them, not the connection row.
3. Sends `providerCatalog:invalidate` for the databases listing.

A database then lists its collections with `refreshCollections` when the user expands it. A disconnect, a delete or an edit during a refresh stops it with `OPERATION_CANCELLED`, and the sidebar shows no error for it. An edit of the endpoint, the credentials or the transport marks the listings `unverified` and sends `connectionTree:invalidate`, so the open lists load from the new server. The sidebar runs each refresh again on demand. See [flows/sidebar-tree-sync](sidebar-tree-sync.md).

## Open (for query, schema analysis, stats, etc.)

- `ConnectionPool` (`src/sidecar/providers/mongodb/client/connectionPool.ts`) caches persistent clients per connection id — `pool.getOrCreate(connection)` returns an existing live client or creates one, with a ping health-check on reuse.
- `MongoClientFactory` itself does not cache; it creates a new `MongoClient` each call (used for one-shot ops that close immediately after).
- The stats feature opens its client through the admin role (`AdminClients`), and the schema feature does the same when no pooled client is open. The role refuses a configuration an edit ended and stops on the caller's signal.
- SSH tunnels are also pooled: `SSHTunnelService` tracks active tunnels by id; `MongoClientFactory.createClient` attaches the tunnel id to the client so `closeClient` tears it down together.
- Persistent connections are opened explicitly via `trpc.connectionTree.connect`. It reads the profile config with `ConnectionService.getById`. A typed password comes with the `configRevision` the prompt showed, and `holdSessionPasswordAt` holds it only while the profile is at that revision. Otherwise the route answers `CONFLICT` and holds nothing. Then the route calls `pool.getOrCreate` on the runtime's pool (`ConnectionTreeDeps.connectionPool`). `getConnectionStatuses` reads the pool too. A connection closes via `trpc.providerProfiles.disconnect`, which calls `profileService.disconnect`. A pooled client carries the configuration revision it was opened for, and a key of the fields it was opened with. A caller with a newer revision and the same key adopts the client or the connect in flight. A caller with a newer revision and another key closes the older client and cancels the older connect. A caller with an older revision and another key, or an older revision under the profile's floor, gets `StaleProfileRevisionError` and no client.
- `connectionTree.getConnectionStatuses` also marks a PostgreSQL, ClickHouse, SQLite or Redis profile as `online` while its contexts or connections hold an open generation (`sqlOpenIds` in `api.ts`). `connectionStatus:changed` is sent when that generation opens or closes. See [providers](../modules/providers.md).

## Close / cleanup

- On sidecar shutdown: `gracefulShutdown` in `app.ts` calls `runtime.dispose()` once. It closes each engine's clients (for MongoDB the `connectionPool`, the `monitoringClientPool`, the catalog clients and the admin clients), then every tunnel of the `sshTunnelManager`, then the OIDC sign-ins. See [modules/providers](../modules/providers.md).
- Disconnect: `profileService.disconnect` first cancels the profile's running operations (`stopWork`, reason `'user'`). It then calls `dispose(id, 'disconnect')` of the profile resources. It closes the pooled client, the monitoring client, the catalog client and their tunnels. It aborts a connect in flight, and the waiters reject with `CONNECTION_CANCELLED`. It also stops the schema service's background runs for the profile (`stopSchema`). It also forgets the session password, so a reconnect can correct a typo.
- Connection deletion: `trpc.providerProfiles.delete` (with the user's favorites choice, `'keep'` or `{ moveTo }`) and the MCP `profile_delete`, which is always `'keep'`, both call `profileService.delete`. In one critical section the service checks, marks the profile deleted with `ConnectionPool.refuse` and `OperationsModel.closeConnection`. The mark cancels every operation of the profile, and any that registers later. The service then deletes the row in one transaction and closes the profile's monitor, user-management and map tabs (`closeProfileTabs`). Its query tabs stay open and show Connection unavailable. The foreign keys delete the children. A kept favorite has no connection and a `former_connection_name`. A failed transaction undoes the mark and leaves the tabs. The sidebar's Delete first opens the `delete-connection` modal, which counts what the delete touches and asks Keep or Move for the favorites. It then sends the one delete, and the sidebar keeps no refetch of its own. The favorites choice is a required argument. After the section the service disposes the same resources, forgets the session password and sends `providerProfiles:invalidate`, the one event. Each window then reads the tree, the profile list, the favorites and the pins again. See [modules/providers](../modules/providers.md).
- `MonitoringClientPool` holds long-lived clients for ClusterMonitor tabs. It shares one open between concurrent monitors of a profile and idle-sweeps a client after 2 minutes. A disconnect, a delete or an edit that raised the revision invalidates the client. An open in flight then closes its own client and publishes nothing.

## When the SSH tunnel fails

The connection test fails, and `connection:tested` carries `success=false`. `errorCategory` picks
its `error_category` from the words of the message, such as `network`, `auth` or `timeout`.

## Related

- [modules/services](../modules/services.md), [modules/auth-strategies](../modules/auth-strategies.md).
