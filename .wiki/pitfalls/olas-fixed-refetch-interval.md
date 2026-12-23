---
title: "olas refetchInterval: one timer per cache entry, and what the interval function must keep"
type: pitfall
covers:
  - src/renderer/data/queries/operations.ts @63c861a121c6
  - src/renderer/workspace/longTaskRuns.ts @f85fe45c2bfe
  - src/renderer/workspace/longTask.ts @87a723433bdf
  - src/renderer/features/footer/components/currentOperations/currentOperations.controller.ts @ac190c080374
  - src/renderer/features/footer/components/currentOperations/__tests__/currentOperations.controller.client.test.ts @0f42bb57d6d0
  - src/renderer/workspace/__tests__/longTask.client.test.ts @bd3ef5ffaac4
edges:
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: ../flows/operation-lifecycle.md}
  - {type: related, target: olas-invalidation-needs-a-subscriber.md}
last_verified: 2026-12-22
confidence: high
---

# olas `refetchInterval`: one timer per cache entry, and what the interval function must keep

Olas is the renderer's state library. A query can poll, and `refetchInterval` sets the gap between
two fetches, as a number or as a function (the "thunk"). Read this page before you write or change
such a function. The trap: one bad answer from it stops the polling with no error in the UI. The
timer belongs to the shared cache entry, so every reader of the query shares one interval.

`RefetchInterval<T>` is `number | ((data: T | undefined) => number)`. There is no per-subscriber
override and no interval primitive to hand-roll one (`src/timing/` in olas-core holds
`debounced` and `throttled`). A value of `0`, a negative or `NaN` stops the entry's timer with a
warning in development.

## The rules, as olas-core 1.1.0 has them

The package ships its `src/`, so these are readable under `node_modules/@kontsedal/olas-core/`.
Paths below carry an `olas-core/` prefix and are **relative to that package**, not to this repo;
check them again after an olas bump, because no page stamp covers `node_modules/`.

1. **The type and its rules are documented at the source.** `RefetchInterval<T>` in
   `olas-core/src/query/types.ts`, which `QuerySpec.refetchInterval` uses. Read that doc before you
   write a thunk.
2. **A thunk must be total.** Anything that is not a positive finite number, a throw included, resolves to `null` and **stops the chain** (`resolveRefetchInterval` in `olas-core/src/query/client.ts`, which warns in dev naming which failure it was). Once stopped, the only thing that restarts it is the entry's next **0→1 subscriber transition**. `ClientEntry.acquire` arms it, and `release` stops it when the last subscriber leaves. For a poll that is also a discovery mechanism, "stopped" means the feature quietly stops noticing things.
3. **It is resolved per tick, for the *next* gap, before that tick's fetch settles.** `armIntervalTick` is a self-rescheduling `setTimeout` rather than `setInterval` precisely so the gap can be recomputed. It re-arms *first*, so a slow fetch cannot stretch the schedule. Two consequences: a cadence change lands one tick late, and a data-driven thunk sees the *previous* fetch's data, so a data-only rule is in effect two ticks behind.
4. **The first resolution is synchronous, at acquire, with `undefined` data** unless the entry still
   has cached data. Handle that argument; do not assume a loaded entry.
5. **Reads inside the thunk are not reactive.** The data argument is a `peek()` and the resolver runs outside any tracking scope. So reading a signal in there gives its current value for that tick and subscribes to nothing. That is a legitimate way to feed the decision something the entry's data does not contain (see below). It is *not* a way to make the cadence change immediately; point 3 still applies.
6. **Per entry, not per subscriber.** `QuerySubscriptionOptions`, the options `createQuery(ctx, query, …)` accepts, is `{ key?, enabled?, keepDataWhileDisabled? }` (`olas-core/src/query/types.ts`). The `select` overload adds only `select` (`QuerySelectOptions`). Neither has an interval. Ten controllers on one key share one timer and one in-flight request per tick, which is by design: "whose interval wins?" has no good answer. Same reason it stays out of the root defaults.

## The worked example: the Footer's operations poll

`operations.listOperations` has three `createQuery` sites on one entry: `longTask()` gated on
`isRunning`, which the modals of long tasks use. The others are `deleteConnectionModal` and the
Footer's `currentOperations()` with no gate, because discovering that something started is half of what the
panel is for. The cadence (`queries/operations.ts`):

```ts
refetchInterval: (operations) =>
  (operations !== undefined && operations.length > 0) || activeLongTaskRuns.value > 0
    ? ACTIVE_RECONCILE_MS   // 5000
    : IDLE_RECONCILE_MS     // 30000
```

The poll is reconciliation. `OperationsModel` broadcasts `operation:started`, `:updated`,
`:settled` and `:removed`, and the renderer merges them in `data/operationsFeed.ts`. The poll
repairs a feed that missed pushes, and it is the whole channel while the stream is down.

The second operand matters. Between `longTask.start()` and the enqueued operation appearing in the
list, the server reports nothing, which is the window that `longTask()`'s `seen` flag exists for. A
list-only rule would idle at 30 seconds while a progress modal waits for its operation, and with
the stream down that poll is the modal's only completion signal. So the decision also reads
`activeLongTaskRuns` (`longTaskRuns.ts`), a count of runs this client waits for. `longTask.ts`
increments it in `start()` and `follow()`. It releases it on every path a run can end (the `finish`, `reset` and
`onDispose` callers), each guarded by a per-handle flag so the count cannot drift.

The counter is declared in its own module, `workspace/longTaskRuns.ts`, which imports neither side.
In `longTask.ts` it would close a runtime import cycle (`longTask.ts` imports `operationsQuery`,
which would import the counter back), and nobody can keep an "inert" cycle inert through later
edits.

Do not change these details:

- `retain()` runs before the writes to `isRunning` and `operationId`. The subscription binds
  synchronously once both are set, and if this handle is the entry's first subscriber, that acquire
  resolves the thunk on the spot. Retaining afterwards gives the run's first gap the idle cadence.
- A non-zero count does not mean an operation exists. That is why the counter is not derived from
  the query.

A run that starts mid-gap gets the active cadence only from the following tick (point 3), so the
first gap can be up to 30 seconds. It is bounded: the modal's own subscription fetches as soon as
it binds (or joins the request in flight, `olas-core/src/query/use.ts`), and the
`operation:started` push normally beats both.

## Rules for a change

- **Do not compute an interval during render from a value written after the read.**
- **Ask what the cadence should react to, then check the data can express it.** If the trigger is something the entry's data does not contain, such as "a local run is pending" or "the drawer is open", there is a sanctioned way. A signal read inside the thunk is the way to feed it in (point 5). Drive it off `data` when `data` can answer.
- **Keep the thunk to arithmetic over its inputs.** Anything that can throw or return `0` stops the
  entry's polling until its next 0→1 acquire (point 2), which is worse than a wrong gap.
- **Pin the cadence by fetch count, including the state that has no data.** `currentOperations.controller.client.test.ts` pins idle, server-operation, locally-awaited-run and the way back. The third fails on a list-only thunk and nothing else in the file does. `longTask.client.test.ts` pins the counter's lifecycle, and its `afterEach` asserts the count is back to zero after *every* case. A leak would pin the app-wide poll fast, a double-release would hide a real run.
- **A per-consumer cadence still means a second `defineQuery`** with `enabled` gates that cannot
  both be true. Two entries for one procedure is a real cost (two in-flight requests, two
  invalidation targets), so do it only when one shared cadence cannot work.
- **Don't reach for `debounced`/`throttled`** — they shape *writes*, not fetches. Wrapping a manual refetch loop around them puts the poll back in controller code, which is what `longTask()` exists to avoid.
- **Don't add a background flag.** The timer already skips a tick while `document.visibilityState === 'hidden'` and while a fetch is in flight (`armIntervalTick` in `olas-core/src/query/client.ts`). A tick also starts no new fetch while one is parked offline, and resumes the parked fetch instead.

## Related

- [flows/operation-lifecycle](../flows/operation-lifecycle.md) — the poll, end to end.
- [modules/logic](../modules/logic.md) — where queries are declared and why they are declared with
  their consumers.
- [pitfalls/olas-invalidation-needs-a-subscriber](olas-invalidation-needs-a-subscriber.md) — an awaited olas invalidation waits only while the entry has a subscriber.
