---
title: MongoDB client layer (src/sidecar/providers/mongodb/client/)
type: module
covers:
  - src/sidecar/providers/mongodb/client/
  - src/sidecar/providers/mongodb/client/mongoClientFactory.ts @3273be5fce11
  - src/sidecar/providers/mongodb/client/mongoClientOptions.ts @aaa1e260bbe7
  - src/sidecar/providers/mongodb/client/mongoUri.ts @9a1f345a80d9
  - src/sidecar/providers/mongodb/client/validateConnection.ts @ce33d07dc901
edges:
  - {type: uses, target: auth-strategies.md}
  - {type: related, target: ../entities/ConnectionService.md}
  - {type: related, target: ../entities/MongoClientFactory.md}
  - {type: related, target: ../flows/connection-lifecycle.md}
last_verified: 2026-12-22
confidence: high
---

# MongoDB client layer (`src/sidecar/providers/mongodb/client/`)

This folder turns a saved MongoDB connection into a live driver client. It holds the
`MongoClientFactory` class, the connection pool, and the helpers for the URI, the driver options and
the validation. Read this page before you change how a client is built.

The trap: the factory is not the only path to a client. The connection pool and the data transfer
workers build theirs from the same helpers, so a rule added only to the factory misses them.

## Files

| File | Role |
|---|---|
| `mongoClientFactory.ts` | Class that constructs a `MongoClient` from a `ConnectionData` row. Composes the `mongoUri` + `mongoClientOptions` helpers, optionally opens an SSH tunnel via the injected `SSHTunnelService`, returns the live client. Also declares the `ClientFactory` interface it implements |
| `mongoUri.ts` | Functions `parseUri(uri)` reads the host and port, and falls back to `localhost:27017`. `modifyUriForTunnel(uri, port)` rewrites the URI to a local tunnel port. `buildUri(opts)` builds a URI from fields, and only tests call it |
| `mongoClientOptions.ts` | `buildMongoClientOptions(connection)` builds the `MongoClientOptions` object (TLS settings, server-selection / socket timeout, replica set name, directConnection, auth options). Delegates auth-shape to `createAuthStrategy` |
| `validateConnection.ts` | `validateConnection(connection)` validates a connection payload for Test Connection (URI sanity, per-auth-method required fields via the strategy, SSH config completeness, replica-set name); throws on the first problem |
| `mongoSerialization.ts` | `serializeResult` turns a script's result into relaxed Extended JSON, keeps an int64 exact as `$numberLong`, and flattens a driver `Collection` or `Db`, whose references are circular. `stripQueryResponse` cuts a result for a log row |
| `clientConfig.ts` | `clientConfigKey`: the part of a profile that a client is opened with. The pools compare it, so an edit that no client reads opens no new client |
| `adminClients.ts`, `catalogClients.ts` | The clients apart from the query pool: `AdminClients` for stats, administration and transfers, `CatalogClients` for the catalog refreshes, which share one client |
| `monitoringClientPool.ts` | The Cluster Monitor's clients. See [monitoring-mongodb](monitoring-mongodb.md) |
| `failureOnlyOpen.ts` | The open of a client other than the pool's: only a failed open writes a `connection` row |
| `featureEntry.ts` | `featureProfile`: refuses a profile of another provider, or of a missing feature, before any driver work |
| `bson.ts` | The one copy of `bson`, the driver's own. Take each BSON class from here, or `instanceof` fails |
| `caCertificate.ts`, `driverResponse.ts` | The check that a CA file is readable, and the checked reads of a driver's answers |
| `bsonTagKey.ts` | A document may have a field named `_bsontype`, and the `bson` library reads that key as its type tag on any object, so it throws on such a document. `serializeEjson`, `bsonRoundTrip` and `bsonSize` call the library as it is. Only when it throws and a plain object of the value has the key do they run it on a copy where the key has another name of the same length, then name it back. `isBsonValue` knows a BSON value by the bson version symbol of its class, never by the key. Every sidecar place that serializes a result, an export or a sample goes through it (`src/sidecar/providers/mongodb/client/__tests__/bsonTagKey.unit.test.ts`) |
| `connectionPool.ts` | `ConnectionPool` (built with a tunnel manager and an operations model). The provider runtime builds the one instance. It holds pooled `MongoClient`s reused across query executions. `runtime.dispose()` closes it at shutdown |

## How the pieces compose

```
ConnectionData (DB row)
       │
       ├──► validateConnection()  ← only Test Connection calls it (`connectionService.ts`)
       │
       ▼
MongoClientFactory       ← (optionally) opens SSH tunnel via injected SSHTunnelService
       │                   (rewrites URI to 127.0.0.1:<tunnel-port> via modifyUriForTunnel)
       ├──► parseUri / modifyUriForTunnel   ← from mongoUri.ts
       ├──► buildMongoClientOptions()       ← driver options (TLS, replicaSet, auth via createAuthStrategy)
       │
       ▼
   MongoClient            ← fresh client returned to caller; no internal cache
```

`MongoClientFactory` is the main consumer of these helpers, and service code typically goes through it — calling `clientFactory.createClient(connection)` and closing via `clientFactory.closeClient(client)`. The fast-execution `ConnectionPool` (`connectionPool.ts`) is another direct consumer: it calls `parseUri` / `modifyUriForTunnel` / `buildMongoClientOptions` itself to build its pooled clients. Data transfer's `dataTransfer/workerTargets.ts` calls `buildMongoClientOptions` for its workers.

## SSH tunnels

When `connection.sshConfig.enabled`, the factory:

1. Asks the injected `SSHTunnelService` to open a tunnel (`sshTunnelManager.createTunnel`).
2. Receives the local port that the tunnel listener got from the system (port 0).
3. Rewrites the Mongo URI to point at `127.0.0.1:<local-port>` via `modifyUriForTunnel`.
4. The original cluster host appears in the SSH tunnel destination, not in the URI.

Before the login, the tunnel checks the server's host key. A key that is new or changed asks the user, or fails with "SSH host key … is not trusted yet". The check, its words and Forget are the same for each engine: see [the SSH host key check](providers-generations.md#the-ssh-host-key-check).

The tunnel ID is stored on the returned `MongoClient` instance so `closeClient` can close the tunnel alongside the client. `SSHTunnelService` tracks active tunnels in a Map keyed by `host:port-remoteHost:remotePort#<number>`, where a process-wide counter makes the number; callers are responsible for cleanup via `closeClient`.

## Auth strategy attachment

`buildMongoClientOptions` delegates auth-shape decisions to `createAuthStrategy(connection, oidc)` (see [modules/auth-strategies](auth-strategies.md)). The strategy's `buildOptions(connection)` return value is merged into the options object. A connection with a URI that asks for the OIDC browser sign-in gets the mechanism properties from `oidcMechanismProperties`, also when `authMethod` is not `oidc`. A `MONGODB-AWS` URI gets its credentials the same way (`awsOptionsForUriMode`), because `authMethod` is `none` in URI mode and no strategy sees it.

## How to navigate

- "Why isn't my connection opening?" → run `validateConnection` against the payload to surface the validation error.
- "How is the URI getting built for X auth method?" → trace into `buildMongoClientOptions` and follow `createAuthStrategy(connection, oidc).buildOptions(connection)`.
- "Why does it ask me to trust an SSH server?" → [the SSH host key check](providers-generations.md#the-ssh-host-key-check).
- "When is the tunnel opened?" → `MongoClientFactory.createClient` checks `sshConfig?.enabled` before building.

## Related

- [entities/MongoClientFactory](../entities/MongoClientFactory.md) — its own page since it's referenced cross-module.
- [modules/auth-strategies](auth-strategies.md) — what feeds the URI/options builders.
- [flows/connection-lifecycle](../flows/connection-lifecycle.md) — end-to-end add → test → open.
