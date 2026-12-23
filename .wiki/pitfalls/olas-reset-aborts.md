---
title: olas Mutation.reset() aborts in-flight runs, and react-query's does not
type: pitfall
covers:
  - src/renderer/features/modals/system/connectionModal/mongodb/connectionModal.controller.ts @708da8dc2390
  - src/renderer/features/modals/system/connectionModal/mongodb/connectionModal.pending.ts @cd8b0ff1476c
  - src/sidecar/providers/profile/providerProfiles.ts @5f893572e3c8
  - src/sidecar/providers/profile/providerProfilesTest.ts @b46a402bb0e3
edges:
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: ../decisions/why-olas.md}
last_verified: 2026-12-22
confidence: high
---

# olas `Mutation.reset()` aborts in-flight runs

A mutation is a write call that a controller makes through olas, the renderer's state library. Its
`reset()` looks like the one of react-query and is not. Read this page before you call `reset()` or
build a Cancel button:

| | react-query | olas |
|---|---|---|
| in-flight request | left to finish, and the observer detaches | **aborted** |
| `isPending` | drops at once | cleared, after the abort |
| `data`, `error`, `status` | cleared | cleared |

So `reset()` in olas means "kill this request", and not "stop watching it". Awaiters reject with an
`AbortError`, and queued `serial` runs are rejected (the doc comment on `Mutation.reset` in
olas-core's `query/mutation.ts`, checked on 1.1.0). Use of `reset()` only to stop watching a request
changes what the user sees, with no type error and no failing test.

Check a library's behaviour in its implementation, and not only in its prose. Files under
`node_modules/` cannot be `covers`, so check this again after an olas bump.

## `ConnectionModal`: the Cancel button does not use `reset()`

The controller owns the pending flags (the `pendingGauge` calls in `connectionModal.controller.ts`).
They let Cancel release the buttons at once without touching the request. Nothing reads `data`, `error` or
`status`.

An abort would not stop the sidecar, because the test route (`providerProfiles.test`) does not read
`req.signal` (`src/sidecar/providers/profile/providerProfilesTest.ts`). So the controller makes an
operation id for each test, and Cancel sends that id to `operations.cancelTask`
(`handleCancelRequest` and `runTest` in `connectionModal.controller.ts`). The test request itself
is not aborted.

## A controller-owned pending flag needs a sequence number

A react-query `mutate()` removes the superseded observer, so only the latest run can write the
flag. A hand-made boolean has no such rule. Cancel only asks the sidecar to stop, and the first
request settles when the sidecar answers. So "Test, Cancel, Test again" can leave two live
attempts. The first to settle must not release the flag of the second, or Save goes live while the
footer still offers Cancel (`connectionModal.pending.ts`):

```ts
async function tracked<T>(gauge: PendingGauge, run: () => Promise<T>): Promise<T> {
  const attempt = ++gauge.seq;
  gauge.active.set(true);
  try {
    return await run();
  } finally {
    if (attempt === gauge.seq) gauge.active.set(false);
  }
}
```

`handleCancelRequest` drops the flags and does not bump the counters. A cancel is not a new attempt,
and the cancelled run's `finally` then clears a flag that is already false.
`connectionModal.controller.client.test.ts` pins the counter: "keeps the busy flag up when an
abandoned attempt answers before the live one".

## Rules

1. Do not use `reset()` to stop watching a request. Decide what the call is for, detaching an
   observer or clearing shown state, and write that.
2. A controller-owned pending flag needs an attempt token when two attempts can overlap.
3. `mutation.isPending` is fine when the controller wants the mutation's own flag. It releases
   before any cache invalidation that follows, so a submit button can enable again for a frame.
   Modals that care keep a `submitting` signal over both.

## Dispose aborts too

A modal aborts its controller's in-flight work when it closes. A write that must finish after a
close passes `detached: true` (olas §6.5). The import modal's three start writes do
(`importCollectionModal.controller.ts`): a cover disposes the controller, the start request must
still get its answer, and the controller built again waits for it.

## Related

- [decisions/why-olas](../decisions/why-olas.md)
- [pitfalls/olas-strictmode-construction](olas-strictmode-construction.md): the other lifetime trap.
