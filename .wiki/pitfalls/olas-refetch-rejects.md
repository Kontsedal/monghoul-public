---
title: olas refetch() rejects on a fetch error, and a superseded tRPC call needs the abort link
type: pitfall
covers:
  - src/renderer/platform/trpcLinks.ts @cefed69e8520
  - src/renderer/app.controller.ts @e9dbc6ffdcb5
  - src/renderer/data/queries/rootQueries.ts @0f01f214b8e3
edges:
  - {type: related, target: olas-invalidation-needs-a-subscriber.md}
  - {type: related, target: olas-write-vs-replace.md}
last_verified: 2026-12-22
confidence: high
---

# olas `refetch()` rejects, and a superseded tRPC call needs the abort link

Olas is the renderer's state library. Two of its rules differ from react-query's (olas-core 1.1.0,
`query/use.ts` and `query/client.ts`): `refetch()` rejects, and a call that a newer one replaced
must carry the error name `AbortError`. Read this page before you await a `refetch()` or change the
tRPC links.

## 1. `refetch()` rejects, `invalidate()` resolves

| Call | Answer on a real fetch error |
|---|---|
| olas `refetch()` | rejects |
| olas `invalidate()` | resolves, and the error goes to `onError` |
| react-query `refetch()` | resolves with an error result |

So a re-read after a write needs its own catch. Without it, a failed re-read inside the write's
`try` reports a write that worked as a failure. `refetchConnections` on the App root swallows the
error for its callers (`app.controller.ts`), and the other call sites add `.catch(() => {})`. Keep
those catches. The TSDoc of `refetch()` does not mention this rejection.

A query's own helpers refuse to run once two live roots have touched the query ("Query operation is
ambiguous across multiple roots"). So the app binds each operation to its root with
`bindFor(trpc, query)` (`data/queries/rootQueries.ts`), and a bound `invalidate()` reaches its own
root only. The query cache is per root.

## 2. A superseded call over tRPC must be named `AbortError`

A second fetch on the same entry aborts the first. olas then settles the first caller with the
newer fetch's outcome, but only when the rejection is an abort by its `name` (`isAbortError` in
olas-core `utils.ts`). tRPC wraps every error in a `TRPCClientError` and puts the `AbortError` in
`cause`. olas reads that as a failure: the first `refetch()` rejects while the newer fetch is still
on the wire.

The abort link in `src/renderer/platform/trpcLinks.ts` fixes this. It names every aborted call
`AbortError`. It also rejects the call at once, inside a batch too, because `httpBatchLink` aborts
the request only when every call of the batch is aborted. With the link, a superseded `refetch()`
or `invalidate()` waits for the newer fetch, and the root's error sink uses olas's `isAbortError`.
`src/renderer/platform/__tests__/trpcLinks.client.test.ts` and
`tests/clientIntegration/trpcAbort.client.integration.test.ts` pin the link and a superseded
re-read over a real sidecar.

Related: [olas-invalidation-needs-a-subscriber](olas-invalidation-needs-a-subscriber.md).
