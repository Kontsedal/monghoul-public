---
title: MongoClientOptions.auth REPLACES the URI's credential, empty password included
type: pitfall
covers:
  - src/sidecar/providers/mongodb/client/mongoClientOptions.ts @aaa1e260bbe7
  - src/sidecar/providers/mongodb/auth/strategies/usernamePasswordAuthStrategy.ts @87f1846bffde
  - src/sidecar/providers/mongodb/auth/strategies/scramAuthStrategy.ts @16f4ea002704
  - src/sidecar/providers/profile/sessionPasswords.ts @6040c5f12d5d
edges:
  - {type: related, target: two-paths-open-a-mongo-client.md}
  - {type: uses, target: ../modules/connections.md}
  - {type: tested-by, target: ../../tests/integration/routers/connections/connectionTree.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/client/__tests__/mongoClientOptions.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# `MongoClientOptions.auth` REPLACES the URI's credential, empty password included

Read this page before you change an auth strategy or `buildMongoClientOptions`. A credential can
reach the driver inside the URI (`mongodb://user:pw@host`) or as `options.auth`, and the two do not
combine. The driver's `MongoCredentials.merge` takes
`options.password ?? uriPassword`, and `''` is not nullish, so an **empty** `auth.password`
silently wins over a perfectly good password in the URI.

The driver's own parser shows it, with no server:

```js
new MongoClient('mongodb://alice:s3cret@host/?authSource=admin',
  { auth: { username: 'alice', password: '' } }).options.credentials
// → { username: 'alice', password: '', ... }   ← the URI's s3cret is gone
```

Against `mongodb-scram` that is `MongoServerError code 18 "Authentication failed."`

## Where it bites: "Save password" off

This is what a filler password does to a connection that does not save its password. A
`savePassword: false` connection stores `authMethod: 'username-password'` and `username` and no
password, with the URI shaped `mongodb://user@host`. The password the user types at the prompt is in
the URI, so an `auth` built from the row with `password: ''` overrides it. The server rejects the
login, `connect` reads `AuthenticationFailed` as a wrong password, and the prompt says "That
password was not accepted." until it gives up after three attempts. No such connection can open.

## Seed a test row as the modal writes it

A row with a URI and no `authMethod` or `username` resolves to `NoAuthStrategy`, which sets no
`auth`, so a test on it never takes the path the app takes. A connection fixture that omits the
auth fields tests a different code path. When the subject is a credential, seed the row with
`buildProfileInput`.

## The rule

`auth` is for a credential you HAVE. Never emit it with a filler value:

```ts
// wrong — an empty password is an override, not an absence
if (connection.username) options.auth = { username, password: connection.password || '' };

// right — no password, no override; whatever the URI carries stands
if (connection.username && connection.password) options.auth = { username, password };
```

Two things are needed, and neither is enough alone. The strategies do not override with nothing, and
`buildMongoClientOptions` fills the session password in through `withSessionPassword` so `auth` is
COMPLETE rather than absent. The second lives at the options builder, because several call sites
reach it (`ConnectionPool.createConnection`, `MongoClientFactory.createClient` and `nativeConfig` in
`workerTargets.ts`). The sibling lesson in
[two-paths-open-a-mongo-client](two-paths-open-a-mongo-client.md) is that one of them always gets
missed.

`KerberosAuthStrategy` keeps its empty password deliberately: GSSAPI authenticates from the
system ticket cache, and there is no URI credential to clobber.
