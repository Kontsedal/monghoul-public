---
title: MongoClientFactory
type: entity
covers:
  - src/sidecar/providers/mongodb/client/mongoClientFactory.ts @3273be5fce11
  - src/sidecar/providers/providerRuntime.ts @30e16586c78b
edges:
  - {type: uses, target: ../modules/mongo-utils.md}
  - {type: uses, target: ../modules/auth-strategies.md}
  - {type: related, target: ConnectionService.md}
  - {type: related, target: ../modules/providers.md}
last_verified: 2026-12-22
confidence: high
---

# `MongoClientFactory`

`MongoClientFactory` builds a MongoDB client from a saved connection: the URI, the driver options
and the SSH tunnel. Read this page before you open a client. The trap: close a client with
`closeClient` of the factory and not with its own `close()`, or its SSH tunnel stays open.

Two other places call `new MongoClient` themselves: the data transfer workers
(`dataTransfer/workers/workerClient.ts`) and `connectionPool.ts`, which the query executor,
`PreviewFeatures` and `StreamFeature` use. A worker still gets its tunnel from the factory.
`WorkerTargets` calls `resolveUri(connection, signal)` on the runtime's factory. A stop aborts the
handshake, and the host key is checked as for every client.

## Construction

`new MongoClientFactory(sshTunnelManager, oidcSignIns?)`

- `sshTunnelManager: SSHTunnel` — injected so tunnels are managed with the rest of the connection lifecycle.
- `oidcSignIns?: OidcSignIns` — the runtime's MONGODB-OIDC token store. A test that passes none gets the typed sign-in error for an OIDC connection.

One `MongoClientFactory` exists per process. `createMongodbRuntime` (`providers/mongodb/mongodbRuntime.ts`) builds it with the one `SSHTunnelService` that `createProviderRuntime` (`providers/providerRuntime.ts`) makes. tRPC and MCP both use it, and `runtime.dispose()` closes its tunnels at shutdown. Only the pool, this factory and the worker client build a `MongoClient`, and a source check holds that. A client closes through the factory that opened it, which holds its tunnel. See [modules/providers](../modules/providers.md).

## Public surface

- `createClient(connection, optionsOverride?, signal?, oidc?): Promise<MongoClient>` — builds a client, opening an SSH tunnel if needed and rewriting the URI to point at the tunnel port. The `signal` cancels the tunnel handshake and the build. The `oidc` argument says what a MONGODB-OIDC client may do. Without it the client never opens a browser.
- `closeClient(client: MongoClient): Promise<void>` — closes the client and tears down its associated tunnel (if any).

- `resolveUri(connection, signal?): Promise<{ uri, close }>` — the address to dial, with the stored password put back and the tunnel opened. `close` releases the tunnel. `WorkerTargets` uses it.

These methods are the whole `ClientFactory` interface the class implements (declared in the same
file). The factory is **stateless**: it has no internal connection cache. Each `createClient` call
produces a new client.

## What it composes

| Step | Helper | What it produces |
|---|---|---|
| Options | `buildMongoClientOptions(connection)` (calls `createAuthStrategy` internally) | Driver `MongoClientOptions` with auth baked in |
| SSH | `sshTunnelManager.createTunnel(...)` | Local tunnel port; URI rewritten to `127.0.0.1:<port>`. The tunnel checks the server's host key first; a failure is wrapped in "SSH tunnel creation failed" with the tunnel error as its `cause` |
| Connect | `new MongoClient(uri, options)` | Unconnected client (caller must call `connect()`) |

`validateConnection` is not called here. Validation is done by the caller (e.g. `ConnectionService.testConnection`).

## Who consumes it

`ConnectionService`, the monitoring client pool (`providers/mongodb/client/monitoringClientPool.ts`), the admin clients (`providers/mongodb/client/adminClients.ts`) and the catalog clients (`providers/mongodb/client/catalogClients.ts`) call `createClient`. `ConnectionService` holds a reference and calls `createClient` / `closeClient` directly with try/finally around each use. There is no `withClient` wrapper method. Example, in the shape `testConnection` in `connectionService.ts` uses:

```ts
const client = await this.clientFactory.createClient(connection);
try {
  await client.connect();
  // use client
} finally {
  await this.clientFactory.closeClient(client);
}
```

The query run (the MongoDB executor under the run coordinator) does not use this factory. It uses `ConnectionPool` (`src/sidecar/providers/mongodb/client/connectionPool.ts`) for persistent pooled connections.

## When to bypass

Do not bypass it for an interactive connection. For connection testing, use
`ConnectionService.testConnection(input)` which validates, creates an ephemeral client, and tears it
down.

## Related

- [modules/mongo-utils](../modules/mongo-utils.md) — the builders feeding this factory.
- [entities/ConnectionService](ConnectionService.md) — the standard consumer.
- [modules/auth-strategies](../modules/auth-strategies.md) — strategy plumbing.
