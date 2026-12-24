---
title: pg's connect can hang under Bun, so connectClient does not wait for it
type: pitfall
covers:
  - src/sidecar/providers/postgresql/client/postgresqlConnect.ts @8ea5ac8636d2
  - src/sidecar/platform/sshTunnelService.ts @d34390004c82
edges:
  - {type: related, target: ../modules/providers.md}
  - {type: related, target: ../modules/postgresql-driver.md}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/client/profileConnection.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# pg's connect can hang under Bun, so connectClient does not wait for it

Read this page before you open a PostgreSQL client anywhere in the sidecar. The rule is to use
`connectClient` and never to await `client.connect()` alone, because that promise can stay pending
for ever.

**The fact.** Under Bun 1.4.3, `client.connect()` of `pg` 8.23.1 does not settle when the server
accepts the TCP connection and sends no reply. Destroying the socket does not settle it. The
`connectionTimeoutMillis` of `pg` does not reliably settle it either. With a 3 s timeout, no timeout
fired. With a 1 s timeout, `pg` did report its own "timeout expired". So do not rely on the timeout.

**What it breaks.** A Test Connection that the user stops during the connect does not end.
`profileConnection.integration.test.ts` has that case. A stuck connect also holds a metadata slot
and the SSH tunnel of its generation.

**The rule.** Do not await `client.connect()` alone. `connectClient` in
`src/sidecar/providers/postgresql/client/postgresqlConnect.ts` races the connect against two stops: the
caller's abort signal and its own timer, set from `connectionTimeoutMillis`. The first stop wins.
Then `connectClient` calls `destroySocket` and `client.end()`, and it throws the abort's reason or
`CONNECT_TIMEOUT_TEXT`. The stuck `pg` promise stays pending, and it has a no-op `catch`, so a late
rejection is not an unhandled rejection. No other code reads it.

- **Use `connectClient` for every PostgreSQL client.** The metadata clients and Test Connection
  (`postgresqlTest.ts`) both call it.
- **`destroySocket` reads a private field** (`connection.stream` of the client). It is the only way
  to close the socket of a connect in flight. A `pg` upgrade can move it, and then a failed connect
  keeps its socket until the process ends. The race still ends the wait.
- **`destroy()` alone does not close the TCP connection.** Under Bun 1.4.3, `destroy()` on a socket
  that wrote data leaves the connection open, and the server never sees it close (measured). So
  `destroySocket` calls `resetAndDestroy()`, which sends a reset. The SSH tunnel's abort path does
  the same through `resetSocketOf`, before `client.destroy()`. That path is shared with MongoDB.
- **Two texts can report the timeout.** The timer throws `CONNECT_TIMEOUT_TEXT`, and `pg` says
  "timeout expired". `postgresqlFailure` in `operations/connectionFailure.ts` maps both to
  `TIMED_OUT`, so keep its pattern in step with the text.
- **Do not trust the left promise.** If you await it after the race, the hang comes back.

See [providers](../modules/providers.md) for the contexts and [postgresql-driver](../modules/postgresql-driver.md)
for the adapters.
