---
title: The leases of PostgreSQL user queries (src/sidecar/providers/postgresql/client/postgresqlLeases.ts)
type: module
covers:
  - src/sidecar/providers/postgresql/client/postgresqlAdmission.ts @1139bc182d58
  - src/sidecar/providers/postgresql/client/postgresqlLeases.ts @db47e2a654e6
  - src/sidecar/providers/postgresql/client/postgresqlContexts.ts @76fe296c87d0
edges:
  - {type: related, target: postgresql-driver.md}
  - {type: related, target: postgresql-result.md}
  - {type: related, target: providers.md}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/client/__tests__/postgresqlAdmission.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/client/postgresqlLeases.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The leases of PostgreSQL user queries

This page covers the clients that user SQL runs on: the permits, the leases, the control client
that Stop uses, and what happens when a generation closes. Metadata reads keep their own clients in
`PostgresqlContexts` and take no permit.

The trap: a lease must give its permit back on every path, including an abort while the client
connects. A leaked permit lowers the limit of its profile until the app restarts.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/postgresql/client/postgresqlAdmission.ts` | `PostgresqlAdmission`: the permits and the queues. |
| `src/sidecar/providers/postgresql/client/postgresqlLeases.ts` | `PostgresqlLeases`, `PostgresqlLease`, `HeldLease`, `heldLease`. |
| `src/sidecar/providers/postgresql/client/postgresqlContexts.ts` | `openDataClient`, the floor, the generation and its close listeners. |
| `src/shared/providers/postgresql/postgresqlLimits.ts` | `PG_PROFILE_QUERY_LEASES`, `PG_GLOBAL_QUERY_LEASES`, `PG_QUEUE`, `PG_POOL`. |

## Permits

`PostgresqlAdmission` holds the permits. A permit is one lease. A profile holds at most four
(`PG_PROFILE_QUERY_LEASES`) and the app at most sixteen (`PG_GLOBAL_QUERY_LEASES`).

- **A request takes a permit at once** when its profile has no queued request and the profile and
  the app have room. Otherwise it waits in its profile's FIFO queue.
- **A full queue** (32 for a profile, 128 for the app, `PG_QUEUE`) is `PROVIDER_BUSY` before the
  request queues.
- **A permit that comes free** goes to the queued profile with room that took a permit longest
  ago. One busy profile cannot hold back another.
- **A request that queues** reports its wait to the wait registered under its signal
  (`admissionWaitOf`). The run's row and tab then say "Waiting for a slot". The grant, an abort and
  a rejection end the wait.
- **An abort** removes a queued entry at once and rejects with the signal's reason. An aborted
  signal is a rejected promise, as a full queue is.
- **A disconnect, a delete and the shutdown** reject a profile's queue with `CONNECTION_CANCELLED`.
- **Metadata reads and control commands** take no permit.

## Leases and contexts

`PostgresqlLeases.acquire(target, database, signal)` takes a permit, checks the profile's floor,
and then takes an idle client of the context or opens a new one. A context is one generation of
the profile and one database. It keeps each idle client 30 s (`PG_POOL.clientIdleMs`). With a
permit in hand it always has an idle client or room for one, because a profile holds at most four
permits.

- **Every client opens through `PostgresqlContexts.openDataClient`.** It shares the generation's SSH
  tunnel, floor and root status, and it comes from `connectClient` with its `error` listener.
- **The floor and a delete's refusal** are checked before the connect and after it. A client whose
  generation closed, whose floor rose or whose profile a delete refused during the connect ends at
  once, and the lease is refused.
- **An idle client goes only to a lease of the profile's current generation.** One whose floor an
  edit raised is passed over even before its close runs.
- **A connect for a target of another client key** opens a new generation, also before the edit
  raises the floor, so the new client does not use the old tunnel.
- **`lease.release(reuse)`** gives the client back. It goes idle when `reuse` is true and its
  generation is open, else it ends. With `reuse` false its socket is destroyed too, so a query in
  flight fails at once. A second release does nothing. A released lease's `control` is refused,
  because a control client opened then would outlive its context's leases.
- **An idle client whose connection ends** with no `end()` from here leaves the idle list at its
  `error` event and ends (`watchIdle`). Examples are a server restart and a `pg_terminate_backend`.
  The next run opens a new client, and the reconnect row is that run's child. The metadata clients
  of `PostgresqlContexts` follow the same rule.

## The control client

The control client is the one Stop uses. It opens in the background with a context's first lease,
so Stop does not wait for a connect, and it takes no permit. It closes 60 s after the context's last
lease (`PG_POOL.controlClientIdleMs`), or at the last lease of a closed generation.

- **`lease.control(command)`** runs one command at a time per context.
- **The connect and the command share a 2 s deadline** (`PG_CONTROL_DEADLINE_MS`). A control client
  that failed or passed it is destroyed, so the next command opens a new one.
- **A control client whose connection ends** is closed at its `error` event, so a Stop never waits
  on a dead one.
- **The connect has its own abort.** A deadline or a close ends a connect that is still running,
  with its socket, and not at the profile's connect timeout.
- **A closed generation opens no client.** A connect then would start a new generation with the
  profile's current credentials, and a cancel must use the captured generation.

## A held lease

A caller can hold one lease across several runs, as a script does. See
[postgresql-scripts](postgresql-scripts.md). `PostgresqlReads.run` and `PostgresqlWrites.run` take a
`HeldLease`.

- **The run uses the caller's client** through `heldLease`, which has `keepsSession`. The run ends
  its own transaction and keeps the session, so it sends no DISCARD ALL.
- **Its release goes to the holder once**, with whether the client is still clean (`done`). Only the
  holder releases the real lease.
- **A script's SET** gives its command to the holder (`keep`), which replays it after each reset.

## A generation that closes

`PostgresqlContexts.onGenerationClose` tells the leases. The listener gets the connection ID, the
generation (or `null`) and `cancelled`.

- **The leases end** the generation's idle clients and, for contexts with no lease, its control
  clients at once. A client in use ends at its release.
- **A disconnect, a delete and the shutdown** also reject the profile's queue, also when the profile
  has no generation then. `close()` tells the listeners with `null` in that case.
- **An edit's queued requests stay.** A permit then meets the raised floor.
- **At shutdown** `PostgresqlLeases.closeAll` rejects the whole queue and starts no new lease. The
  runtime calls it before `PostgresqlContexts.closeAll`.

## How to change the common things

- **A new limit on permits or queues:** change `postgresqlLimits.ts`. `PostgresqlAdmission` reads the
  defaults from it.
- **A new control command:** call `lease.control(...)` and keep it short. The 2 s deadline applies.
- **A new place that opens a PostgreSQL client for user SQL:** open it through `openDataClient`, so
  it shares the tunnel and the floor.

## Related

[postgresql-reads](postgresql-reads.md), [postgresql-driver](postgresql-driver.md),
[postgresql-result](postgresql-result.md), [postgresql-scripts](postgresql-scripts.md),
[providers](providers.md).
