---
title: Two paths open a MongoClient, and neither wraps the other
type: pitfall
covers:
  - src/sidecar/providers/mongodb/client/connectionPool.ts @1390571d4e4e
  - src/sidecar/providers/mongodb/client/mongoClientFactory.ts @3273be5fce11
  - src/sidecar/providers/profile/sessionPasswords.ts @6040c5f12d5d
edges:
  - {type: uses, target: ../modules/connections.md}
  - {type: tested-by, target: ../../tests/integration/routers/connections/connectionTree.integration.test.ts}
  - {type: related, target: auth-options-replace-the-uri-credential.md}
last_verified: 2026-12-22
confidence: high
---

# Two paths open a MongoClient, and neither wraps the other

Read this page before you change how a MongoDB connection is opened: its URI, its options, its
password. `MongoClientFactory` looks like the one place that opens a connection. It is not. The
sidecar has two independent constructions of `new MongoClient(...)` for its own connections:

| Path | Constructed at | Used by |
|---|---|---|
| **Pooled** | `ConnectionPool.createConnection` (`providers/mongodb/client/connectionPool.ts`) | `connectionTree.connect`, every query, tree expand, schema scan |
| **One-shot** | `MongoClientFactory.createClient` (`providers/mongodb/client/mongoClientFactory.ts`) | Test Connection, `CatalogClients`, `monitoringClientPool`, `AdminClients` (user management) |

The pool does **not** call the factory. It reads the URI through `applyStoredPassword`, builds its own options via
`buildMongoClientOptions`, opens its own SSH tunnel and constructs its own client. The factory does
the same things separately. They share `applyStoredPassword`, `buildMongoClientOptions` and
`modifyUriForTunnel`, and not the client construction.

## Why this bites

Anything that transforms the URI or the options **on the way to the driver** has to be applied in
both places, or the feature works on half the app.

The session password (`savePassword: false`) is such a transform. Applied in the factory only, every
unit test passes, `connect` still gives the driver a `mongodb://user@host` with no credential, and
`PASSWORD_REQUIRED` cannot fire. The sign is `ECONNREFUSED` where `PASSWORD_REQUIRED` is expected.

## What to do

Put the decision in one function and call it from both sites. `applyStoredPassword` is the model:
one exported function in `providers/profile/sessionPasswords.ts`, called by both paths, so the *rule* has one
home even though the injection point does not.

Do not "fix" this by making the pool delegate to the factory. They differ in ways that matter. The
pool registers a cancellable `connect:<id>` operation row, keeps the tunnel alongside the pooled
client for teardown, and attaches `close`/`error` listeners. The factory is a bare one-shot whose
caller owns `close()`.

## Where a URI transform must land

Both of:

- `connectionPool.ts`: the `let uri = …` at the top of `createConnection`, remembering that the
  SSH branch below reassigns from that variable (`modifyUriForTunnel(uri, …)`, not
  `modifyUriForTunnel(connection.uri, …)` — the second form silently discards the transform).
- `mongoClientFactory.ts` — the equivalent `let uri = …` in `createClient`.

A grep that finds them: `rg "new MongoClient\(" src/sidecar/`. It also finds the worker site below.

## The workers are a third site, and they get the result as data

A background worker builds its own `MongoClient` in a thread, so it cannot call either path. The sidecar builds a `WorkerTarget` for it (`dataTransfer/workerTargets.ts`). The
target holds the `buildMongoClientOptions` result, the stored or session password in `options.auth`
and a URI with no secret. A transform that lands in both paths above lands in the worker too,
because the target is built from the same options function and from `resolveUri` of the factory.
A worker given only a bare URI gets none of the option transforms.
See [modules/workers](../modules/workers.md).

## The options count too

Both paths also build driver OPTIONS, and `options.auth` does not add to the URI's credential. It
replaces it, empty password included. A transform that fixes the URI in both places can still be
undone by the options built beside it. See
[auth-options-replace-the-uri-credential](auth-options-replace-the-uri-credential.md). The options
side has one chokepoint (`buildMongoClientOptions`), which is why the session password is applied
there rather than at each caller.
