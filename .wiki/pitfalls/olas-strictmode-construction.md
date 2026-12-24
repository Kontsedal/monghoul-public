---
title: Nothing one-shot may live in controller construction
type: pitfall
covers:
  - tests/helpers/client/useSession.ts @87e618e128d0
  - tests/helpers/client/__tests__/useSession.client.test.tsx @4e960329995f
  - src/renderer/workspace/modals/modalChild.ts @96989c081ec9
  - src/renderer/workspace/modals/modalStack.ts @048ac0484b83
  - src/renderer/workspace/modals/modalSystem.tsx @c4c765337c1b
  - src/renderer/features/modals/dataTransfer/exportQueryProgressModal/index.tsx @e9aa63dcea40
  - src/renderer/features/modals/dataTransfer/exportQueryProgressModal/exportQueryProgressModal.controller.ts @c80fb660887c
  - src/renderer/features/modals/system/logsModal/logsModal.controller.ts @87e47929a9b0
  - src/renderer/features/clusterMonitor/slowQueries/slowQueries.history.ts @c6ac5ddb4ff7
  - src/renderer/features/clusterMonitor/slowQueries/__tests__/slowQueries.bridge.client.test.tsx @776121a17dc5
  - src/renderer/main.tsx @ee3a0e6cbe90
  - src/renderer/trpc.tsx @6d216b685e70
edges:
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: ../decisions/why-olas.md}
  - {type: related, target: bridge-seam-testing.md}
last_verified: 2026-12-22
confidence: high
---

# Nothing one-shot may live in controller construction

A controller holds the logic of a view or a modal, and olas builds and disposes it. Its life can run
**construct → dispose → construct**. In production, a covered modal does this (reason 2 below). In
tests, `useSession` does it under StrictMode, because it builds its controller in a
`useLayoutEffect` (`tests/helpers/client/useSession.ts`). Any side effect in the controller's
construction body therefore fires **twice**. Read this page before you start a job, a write or a
timer from a controller.

Where one-shot work goes:

- **Once for each time the modal shows**: an effect in the modal's `index.tsx` with a `startedRef`.
  It holds through StrictMode, and it runs again when a covered modal returns.
- **Once for the user's action, also across a cover**: outside the modal. Start it in the handler
  that opens the modal, or keep a mark that outlives the modal (`coveredModalMemory`).

## Two independent reasons the cycle happens

**1. StrictMode.** React runs effects mount → cleanup → mount in development. So the first instance
is constructed and disposed before the surviving one exists.

This reason builds a controller twice only through `useSession`, a test helper (the header comment
of `tests/helpers/client/useSession.ts`). A production modal controller is a member of the root's
modal child, a 0-or-1 `ctx.collection` (`modalChild` in `workspace/modals/modalChild.ts`).
`ModalProvider` publishes its stack top from a layout effect with no cleanup (`ModalProvider` in
`modalSystem.tsx`). A StrictMode re-run publishes the same entry again, and the collection keeps the
member of a kept key (`publishTopModal` in `workspace/modals/modalStack.ts`). So StrictMode does not
build a production modal controller twice. It still runs the mount point's own effects twice. With
`<StrictMode>` outermost there is one construction and two runs of the mount point's effect. No test
in the repo pins this.

`useSession` needs its layout effect, because both other shapes break:

- **`useRef` and a build during render** passes a plain mount and breaks under StrictMode. The
  cleanup disposes the instance, and nothing builds it again, because an effect re-run does not
  render again.
- **`useState(() => …)`**: StrictMode calls the initializer twice, so it builds a second tree and
  leaks it.

It is a layout effect and not a passive one, so the state update lands before paint and no empty
frame shows. The root avoids both shapes, because `bootstrap` in `main.tsx` builds it outside React.
`TRPCProvider` in `trpc.tsx` takes it as a prop, and it lives as long as the document.

The test "survives StrictMode: ends with a LIVE controller, not a disposed one" in
`useSession.client.test.tsx` pins the end state as `constructed === disposed + 1`.

**2. A covered modal, also in production.** The modal stack renders only its top entry. So opening
Report Issue over Logs unmounts Logs and disposes its controller, and closing Report Issue
constructs it again (`handleOpenReportIssue` in `logsModal.controller.ts`). Logs comes back where it
was only because it saves its place in `coveredModalMemory` on dispose (`logsModal.place.ts`). An
`await` that lands after the dispose must not act (`handleOpenAiActivity` in `logsModal.actions.ts`).

## What that forbids, and the fix shape

`ExportQueryProgressModal` starts a server export the moment it opens. The controller exposes
`startExport()`, and the one-shot start stays on the React side (`ExportQueryProgressBound` in
`exportQueryProgressModal/index.tsx`). StrictMode runs that effect twice, and the `startedRef` stops
the second run, because React keeps the component instance, and so the ref, through the cycle:

```tsx
const startedRef = useRef(false);
useEffect(() => {
  if (startedRef.current) return;
  startedRef.current = true;
  void api.startExport();
}, [api]);
```

The ref does not survive reason 2. Uncovering a modal mounts its component again with a new ref, and
the tree builds a new controller, so the effect fires again. So `startExport()` also keeps the
operation id in `coveredModalMemory` before it sends the request. The controller built again finds
that id, follows the running export and sends nothing (`exportQueryProgressModal.controller.ts`).
Any modal that fires a one-shot job on open needs both guards.

## What is safe in construction

Building the reactive graph is safe: `signal`, `computed`, `createField`, `createQuery`,
`createMutation`, `ctx.effect` and `ctx.on`. Olas tears their subscriptions down with the instance,
so the second construction starts clean.

In-flight fetches differ by primitive. Dispose aborts a `createCache` fetch and a mutation run
without `detached`. Dispose does not abort a `createQuery` fetch. It releases the shared cache
entry, and the entry aborts its fetch only when it is dropped after `gcTime` or the root disposes. A
second construction that subscribes while that fetch is in flight joins it, so it sends no second
request. The describe block "SlowQueries bridge — StrictMode" in `slowQueries.bridge.client.test.tsx`
pins that.

Boundary cases:

- **`createCache` fetches eagerly at construction.** The `preview` cache in
  `generateDataModal.controller.ts` can live with that: its fetch only reads, and with no enabled
  field it sends nothing. A cache whose first fetch has a real cost is a one-shot job.
- **A timer that must outlive the controller must not be cleared on dispose.** An example is a sweep
  of the modals behind the one that closes. Add a test that proves dispose does not cancel it. Clear
  every other timer in `ctx.onDispose`, as `longTask()` does with its close timer
  (`workspace/longTask.ts`).
- **A `signal.set` after dispose lands.** See the comment on the highlight timer in
  `slowQueries.history.ts`. So a leaked timer still writes. It does no harm only because nothing
  renders a disposed controller, and a test can depend on the write.
- **A mutation run after dispose does not run.** `run()` rejects with `MutationDisposedError`. That
  is not an `AbortError`, so an `isAbortError` filter cannot hide a dropped write. For a write that
  must finish, set `detached: true` (olas §6.5) and do not call the procedure directly. A detached
  mutation finishes after dispose and still runs `onSuccess`, so its invalidation lands. Set it on a
  write the user already committed to: one behind a `confirm.ask`, or one that saves a change
  already on screen.

## Testing this cycle

A construct-twice test works only when StrictMode runs effects twice. Inside React Testing Library's
`wrapper`, `<StrictMode>` renders twice but does not run effects twice. The controller is then built
once, and every claim about the second construction passes without a check. Put `<StrictMode>`
outermost, as `main.tsx` does, and assert `constructions === 2` in the test body. The example is on
[bridge-seam-testing](bridge-seam-testing.md#strictmode-applies-only-from-the-outside).

## Related

- [logic](../modules/logic.md): who owns a controller, and how a mount point attaches to it.
- [pitfalls/olas-reset-aborts](olas-reset-aborts.md): the other lifetime trap. Dispose aborts
  mutations in flight.
