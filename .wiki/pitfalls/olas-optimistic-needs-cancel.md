---
title: An optimistic olas setData needs cancel() first, also for a query that nothing invalidates
type: pitfall
covers:
  - src/renderer/features/sidebar/sidebar.writes.ts @203ceeab80ec
  - src/renderer/features/sidebar/sidebar.inputs.ts @9f58cf0a46c2
  - src/renderer/data/queries/uiState.ts @f8e85e580c1b
edges:
  - {type: related, target: olas-enabled-detaches.md}
  - {type: related, target: olas-invalidation-needs-a-subscriber.md}
last_verified: 2026-12-22
confidence: high
---

# An optimistic olas `setData` needs `cancel()` first, also for a query that nothing invalidates

An optimistic update shows the user's change at once, before the server answers. In olas, the
renderer's state library, that is a `setData` in a mutation's `onMutate`. Read this page before you
write one.

## The trap

In an olas `createMutation`, it is tempting to leave out `cancel()` in `onMutate` because "nothing
invalidates this query, so no fetch can overwrite the optimistic `setData`".

That reasoning is wrong. An olas subscription also refetches on a stale resume or subscribe. When a
suspended `ctx.attach` child resumes, or a `createQuery` acquires an entry again, and the entry is
past its `staleTime`, olas calls `startFetch()` (`resume` and `createUse` in olas-core's
`query/use.ts`). A fetch that lands after an optimistic `setData` replaces the visible value (`applySuccess` in
`entry.ts`). Only the rollback baseline of a live snapshot is rebased. The change snaps back to the
old server value until the next fetch.

A stale acquire or resume that comes while an optimistic layer is live does not fetch.
`isStaleNow()` answers no, and the held fetch runs after the last layer settles (`isStaleNow` and
`runHeldBackFetch` in `query/entry.ts`). An invalidation that still stands fetches at once. So the
fetch that can land over the patch is mostly one already in flight before the `setData`.

## Example: `uiState.get`

`uiState.get` has no server push, and its only `invalidate()` is the re-read after a failed sidebar
write (`rereadUiState` in `sidebar.writes.ts`). The race still exists. The entry is stale after 5
minutes (`data/queries/defaults.ts`). Showing a hidden sidebar resumes its
`createQuery(ctx, getUiStateQuery)` (the `suspend` and `resume` driver in `app.controller.ts`) and
starts a refetch. A click on a section header during that refetch applies the collapse, and the
refetch then opens the section again, although the write succeeded.

## The fix

Call `cancel()` at the top of `onMutate`, before the optimistic `setData`
(`updateCollapsedSectionsMutation` in `sidebar.writes.ts`):

```ts
onMutate: ({ sections }) => {
  const prev = uiStateSub.data.peek();
  // no data yet: apply no overlay
  if (!prev) return;
  // abort a stale-resume refetch so it cannot clobber the patch
  bindFor(ctx.deps.trpc, getUiStateQuery).cancel();
  return bindFor(ctx.deps.trpc, getUiStateQuery).setData(() => ({
    ...prev,
    collapsedSections: sections
  }));
}
```

`Query.cancel()` is synchronous and returns `void` (`cancel` in `query/types.ts` and `query/actions.ts`),
so it fits a synchronous `onMutate`. There is nothing to `await`.

## The rule

Call `cancel()` before every olas optimistic `setData`, also for a query that nothing invalidates.
Pin it with a test: a deferred fetcher stands in for the refetch in flight. Apply the overlay,
resolve the fetch with the old value, and assert that the overlay stays. The test must fail without
`cancel()`. See "cancels an in-flight uiState.get refetch" in `sidebar.controller.client.test.ts`.
