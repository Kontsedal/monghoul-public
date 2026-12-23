---
title: The connection pool has two signal tiers, and they mean opposite things
type: pitfall
covers:
  - src/sidecar/providers/mongodb/client/connectionPool.ts @1390571d4e4e
edges:
  - {type: uses, target: ../entities/OperationsModel.md}
  - {type: related, target: ../flows/operation-lifecycle.md}
  - {type: related, target: ../flows/connection-lifecycle.md}
  - {type: tested-by, target: ../../tests/integration/connectionPoolAbort.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The connection pool has two signal tiers, and they mean opposite things

`ConnectionPool` keeps the open MongoDB clients of the sidecar. Read this page before you pass an
`AbortSignal` to it, or before you change what an edit, a disconnect or a delete does to a connect.
It joins concurrent connects: one `ConnectAttempt` per connection id, shared by every caller that
asked while it was in flight (`connecting` in `connectionPool.ts`). The attempt is abortable, so the
footer can cancel a hanging connect. An `AbortSignal` can therefore enter it in two places, and
treating them as the same thing breaks one of the two features.

| Tier | Who fires it | What it does |
|---|---|---|
| **Caller signal** — `getOrCreate(connection, callerSignal)` | a query's Stop. A query run's deadline does not reach it: the run connects on `ctx.stopSignal`, so the driver's own timeout and error end a failed connect | **Detaches this caller only.** `withAbort(attempt.promise, callerSignal)` (`awaitAttempt`) races the wait; the shared attempt keeps running and still opens the client for everyone else. |
| **Attempt controller** — held in the `connecting` map | `cancelTask('connect:<connectionId>')`, `stopAll()` at shutdown, `close(connectionId)` (see the next section), or a newer caller whose configuration differs | **Kills the attempt.** ssh2 client destroyed, half-open `MongoClient` closed, entry removed, and **every de-duped waiter rejects** with `CONNECTION_CANCELLED`. `close` and a newer caller remove the entry at once (`cancelAttempt`). A cancel of the operation row removes it when the attempt settles. |

## A close aborts a connect in flight, and a newer revision beats an older one

`close(connectionId)` closes the pooled client and also calls `cancelAttempt`. Take a disconnect,
an edit or a delete that landed during a connect. Without that call it would close nothing, and the connect
would publish a client for a profile that no longer matched it. `cancelAttempt` removes the attempt from
`connecting` at once, so no caller joins it afterwards. It then settles the `connect:<connectionId>`
operation row as cancelled through `operationsModel.stop`, and that fires the attempt controller
with `CONNECTION_CANCELLED`. A pool built without an operations model aborts the controller
directly. The waiters reject and nothing is published. Only the current attempt publishes:
an attempt that is no longer in `connecting` when its connect ends closes its own client and
tunnel. `closeAll` closes every pooled client and every connect in flight.

**The key.** Each pooled client and each attempt records the `configRevision` it serves and the
`key` from `clientConfigKey` (`providers/mongodb/client/clientConfig.ts`). The key is a SHA-256 digest of the
`ConnectionData` fields a client is opened with. It leaves out the identity, display, view, run
policy and cached fields. A field that the list does not name counts, so a new field opens the
client again.

**The rule for a newer caller.** `getOrCreate` calls `replaceOlder` after the stale check (next
paragraph). It runs with no await before it acts. A client or an attempt with an older revision and
the same key is adopted: its revision rises and it serves the caller. An older client with another
key is closed. An older attempt with another key goes through `cancelAttempt`. So a run policy edit
adopts the client and a connect in flight, and a changed host or credential replaces them.

**The rule for an older caller.** A caller that read the profile before an edit of
its client gets no client. At the top of each pass `getOrCreate` calls `isStale`. It throws
`StaleProfileRevisionError` (`providers/providerUnavailable.ts`). Its text is `STALE_PROFILE_TEXT`: "The
connection settings changed while this was starting. Run it again.") in two cases. The caller's
revision is under the profile's floor. Or a pooled client, or a connect in flight, has a higher
revision and another key. A caller at an older revision with the same key is still served, because
a run policy edit does not change the client. An older caller never joins a client or a connect
with another configuration, because that would let new work run on an old configuration after an
edit. The check runs again after each await. The liveness ping
sends the pass round with `isStale` in its condition. A caller that started or joined a
connect calls `assertCurrent` when the connect settles. `assertCurrent(connection)` is public. The
code that opens a client outside the pool asks it: the admin clients, the monitoring clients and
the import and export workers. The catalog service asks it before it stores a listing.

**The floor.** `floors` holds the lowest revision each profile may still connect at.
`raiseFloor(connectionId, revision)` raises it and never lowers it. `close(connectionId, below)`
raises it to `below`, so every edit that closes the client also raises the floor. An edit that
changes the client raises it before the disposal, through `ProfileDeleteEffects.endConfiguration`,
so a caller cannot slip in between the edit's write and the close. A delete and a plain
`close(connectionId)` raise nothing.

**The loop.** `getOrCreate` runs in a loop. A pass ends in a return or in an await. An await can let another caller in, for example the
liveness ping or the close of a dead client. Then the call goes round again. After the ping, the call checks that the client is still the pooled one and still
serves the revision it wants.

**The deleted mark.** `refuse(connectionId)` adds a profile to a set of deleted profiles, and `getOrCreate` throws `ProfileNotFoundError` for it at the top of each pass. The profile delete calls it before the row goes, and `allow` undoes it if the delete fails. So a caller that read the profile before its delete opens no client for it.

**The close event.** The close handler of a client removes only its own entry from `connections`,
because a newer client may hold the id. The installed MongoDB driver emits no `close` event on a `MongoClient`, so do not rely on this
handler to see a lost server. The liveness ping finds one.

**An edit closes only what is older.** `close(connectionId, below)` takes the revision of the edit.
It closes only a client or an attempt that serves an older revision, so a connect that already
read the edit keeps its client. A run policy edit does not call `close` (see the next paragraph).
The caller signal keeps its detach meaning: a caller that gives up does not call `close`.
The cancel of an edit carries the stop reason `profile-changed`. A disconnect and a delete carry `user`.

The profile service calls `close` through `createProfileResources` after an edit that changed what
a client is opened with, after a delete and on a disconnect. An edit of the result cap, the
explain, auto-run, write protection or result storage columns raises the revision and closes
nothing, so a query that runs goes on. Such an edit raises no floor. One of them does stop work: an
edit that makes write protection stricter stops the profile's running queries (`stopQueries`).
The same edit that closes the client also cancels the profile's running operations, with the text
"Cancelled because the connection settings changed" (`OperationsModel.stopProfileWork`). It skips
the `connect:<connectionId>` row, because the pool cancels its own attempts by revision. See
[modules/providers](../modules/providers.md).

## The caller signal has to cover the liveness ping too

`getOrCreate` has a second await that is easy to forget, because it is on the *happy* path: a
connection already in the pool is pinged before it is handed back. That ping can block for the driver's whole server-selection timeout when a pooled client's server
has gone away. So it takes `callerSignal` exactly like the attempt does.

A signal passed as a parameter covers only the branches that thread it, unlike an outer
`withAbort` around the whole call. A branch that drops it leaves a query's timeout and Stop unable
to settle the awaiter.

The `catch` around the ping has its own rule: an abort is not evidence the pooled
connection is dead, so it rethrows instead of falling into the reconnect path. Closing the client
there would tear a healthy shared connection out from under every other caller because *this*
caller timed out. Pinned by `tests/integration/connectionPoolAbort.integration.test.ts`.

## Why every waiter rejects, deliberately

The alternative is to reject the canceller and let the other waiters join a fresh attempt. It is
wrong here, for a reason that shows only in the UI. There is no single canceller. The user clicked
Cancel on the row `connect:<connectionId>`, one row for the whole connection. It covers the
explicit Connect button *and* whatever implicit query-triggered connect happened to join it.
Re-attaching the others would resurrect the exact hang the user killed, with no row on screen
to kill it a second time.

So: the visible row is the unit of cancellation, and cancelling it means the connection attempt is
over for every waiter. Pinned by `tests/integration/connectionPoolAbort.integration.test.ts`.

## The deterministic id, and why the removal timer must be identity-guarded

The attempt registers itself as `connect:${connection.id}` (`startAttempt`) rather than a nanoid.
That is what lets the footer cancel it with no id plumbed back through the caller. And one row per
connection is the honest count.

It registers with `shared: true`. The attempt serves every caller that joins
it, so no MCP transport generation owns it. An MCP stop cancels the assistant's own run, which
stops waiting through its caller signal, and leaves the connect a user joined.

The cost is that ids are **reused**. Attempt N settles, lingers for its verdict window, and attempt
N+1 registers on the same id while N's removal timer is still pending. Both removal timers therefore
re-check identity before deleting (`scheduleRemoval` in `operationsModel.ts`,
`scheduleOperationRemoval` in `withOperation.ts`). Without that, N's timer deletes N+1's live row
and broadcasts `operation:removed` for an operation that is still running. Do not remove that check
as a needless guard: the deterministic id needs it.

## `withAbort` settles the awaiter; the listener does the teardown

Both are needed, and they are not redundant:

- `withAbort(client.connect(), signal)` guarantees the **awaiter** settles. `MongoClient.close()`
  during `connect()` behaves differently per topology. A replica-set discovery loop may not
  reject promptly. So nothing may await the driver's own promise for the abort to be honoured.
- The abort **listener** is what stops the work. Closing the client mid-connect is what
  makes the driver stop retrying. It is also the only thing that frees the tunnel if the cancel
  landed while the tunnel was already up. It is removed in a `finally`, so a settled attempt does
  not keep a listener on a shared signal.

`discardAttempt` never rejects: it runs in the background off that listener, where a
throw surfaces as an unhandled rejection, and the awaiter has already been told the attempt was
cancelled. Log and swallow.

## What to check when you touch this

- **Adding a new caller?** Pass the caller's signal to `getOrCreate` and expect *detach*
  semantics. If you want to kill the attempt, cancel the operation row.
- **Adding another abort point inside `createConnection`?** Re-check `signal.aborted` after every
  await that can leave something half-built (such as the checks after the tunnel and after
  `connect()`), and hand what you built to `discardAttempt`.
- **Never delete an operation by id alone.** Compare the record identity first.
- **The pool's `operationsModel` is optional.** The constructor takes it, as
  `ConnectionPool(tunnels, operationsModel, parts)`, and the provider runtime passes the real model.
  Every registration is `model?.`, so a pool that a unit test builds without a model does not
  register. Do not turn that into a hard dependency.

## Related

- [entities/OperationsModel](../entities/OperationsModel.md) — the registry the attempt registers in.
- [flows/operation-lifecycle](../flows/operation-lifecycle.md) — how the row reaches the footer and how Cancel gets back.
- [flows/connection-lifecycle](../flows/connection-lifecycle.md) — add → test → sync → open → close.
