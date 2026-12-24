---
title: An olas subscription drops its data on enabled: false, and react-query keeps it
type: pitfall
covers:
  - src/renderer/features/clusterMonitor/clusterMonitor.controller.ts @fa42d383706e
  - src/renderer/features/clusterMonitor/slowQueries/slowQueries.controller.ts @ba77f69f9b26
  - src/renderer/features/clusterMonitor/__tests__/clusterMonitor.controller.client.test.ts @43bdecada161
  - src/renderer/features/clusterMonitor/slowQueries/__tests__/slowQueries.controller.client.test.ts @bb6ee3f48e3f
  - src/renderer/workspace/pollLoop.ts @90c98dc8613c
edges:
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: olas-reset-aborts.md}
  - {type: related, target: olas-invalidation-needs-a-subscriber.md}
  - {type: related, target: olas-fixed-refetch-interval.md}
last_verified: 2026-12-23
confidence: high
---

# An olas subscription drops its data on `enabled: false`

Olas is the renderer's state library, and its queries look like react-query's. This page is about
one difference: what stays on screen when a query's `enabled` flag turns false. The trap: a pause
button that sets `enabled: false` blanks the view. `typecheck` does not see it, and neither does a
test that never toggles the flag.

| after the query has data | react-query, `enabled: false` | olas, `enabled: false` |
|---|---|---|
| `data` | retained (`status: 'success'`) | **`undefined`** |
| `error` | retained (`status: 'error'`) | **`undefined`** |
| `refetch()` | resolves | **rejects** with `QueryDisabledError` |

A react-query disabled observer stays mounted and goes on reporting what the cache entry holds. An
olas subscription detaches: `SubscriptionImpl.disable()` nulls `current$`, and every field on the
subscription is a `computed` over it (`SubscriptionImpl` in `olas-core/src/query/use.ts`).

The table shows the default. `keepDataWhileDisabled: true` keeps the last `data` while disabled,
but not `error` (`QuerySubscriptionOptions` in `olas-core/src/query/types.ts`). The app passes it in
one place, `logsModal.paging.ts`.

## Split an `enabled` expression by what it must do

One boolean can carry three jobs: stop network traffic, keep the last data on screen, and refetch
when the flag turns true again. By default olas `enabled` does the first only. It drops the data,
and you write the refetch yourself.

A pause button shows it. With `enabled: !!connectionId && !isPaused`, Pause blanks the metrics
panel and hides the error panel with its Retry button. The describe block "pause freezes rather
than clears" in `clusterMonitor.controller.client.test.ts` guards this.

| what you want | the olas expression |
|---|---|
| freeze the display and stop the traffic (a pause button) | `enabled` keeps only the identity terms (a connection id, a picked database); the pause gates the poll loop |
| stop traffic in another view mode, then show stale rows at once on return | the same: stay attached, and let the mode gate the loop |
| a refetch on the flip back | an explicit action (`togglePause` in `clusterMonitor.controller.ts`, `setViewMode` in `slowQueries.controller.ts`), or, when the flag is a pushed input, an edge-detecting effect over a plain `let wasPaused` in `slowQueries.controller.ts` |
| detach and refetch on reattach as the wanted way to get fresh data | keep the gate. `getProfilerStatus` is this case (`statusSub` in `slowQueries.controller.ts`): nothing polls it, so an attached subscription stays stale for the life of the tab |

The detach is sometimes the feature. The sign is a query with a non-zero `staleTime` and no other
refetch path.

## Two consequences

**An attached subscription fetches on every key change**, also while paused and in a mode that does
not show the data. Count that cost for each query. The cluster monitor accepts some such extra
fetches, each bounded to one request or one stretched poll gap. A test pins each one (the group
"accepted deltas from the always-enabled ops query" in `slowQueries.controller.client.test.ts`). One of them is useful:
Operations opened while paused fetches once and shows rows.

**A detached entry's cache survives for `gcTime`** (5 minutes). A reattach restores `data` at once
and refetches only if the entry is stale. The describe block "the profiler status" in
`slowQueries.controller.client.test.ts` pins both sides of the 10s `staleTime`. So a detach is not
a cold start, and the screen flashes only past `gcTime`.

## The rule

Read each `enabled` expression term by term:

- identity terms (ids that key the query, a picked database) stay in `enabled`;
- display and traffic terms (paused, hidden, wrong tab) move to the owner of the cadence: a
  [`pollLoop`](../modules/logic.md#composables), a `ctx.effect` or an action, unless the detach is
  the refresh mechanism;
- issue the refetch on the flip back yourself. `refetch()` rejects on a detached subscription, so
  the call needs a `.catch(() => {})` (`tick` in `pollLoop.ts` catches the rejection).

Test the pause: press the button and assert that the last sample is still on screen. Nothing else
in the stack can see the loss.

## Related

- [modules/logic](../modules/logic.md): the queries, and `pollLoop` as the place for display and
  traffic terms.
- [pitfalls/olas-fixed-refetch-interval](olas-fixed-refetch-interval.md): the interval belongs to
  the entry, is not reactive and sees only the data, so the pause term cannot move into it.
- [pitfalls/olas-reset-aborts](olas-reset-aborts.md) and
  [pitfalls/olas-invalidation-needs-a-subscriber](olas-invalidation-needs-a-subscriber.md): two more places where olas
  differs from react-query.
