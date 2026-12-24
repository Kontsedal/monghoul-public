---
title: The logic layer
type: module
covers:
  - src/renderer/root.ts @34b3c676eb1c
  - src/renderer/platform/deps.ts @64be1c65d63b
  - src/renderer/app.controller.ts @e9dbc6ffdcb5
  - src/renderer/detached.controller.ts @8632e80bd52f
  - src/renderer/workspace/providers/commandPort.ts @c1e4eccdb79c
  - src/renderer/workspace/providers/leaveGuard.ts @b16a0686b2fe
  - src/renderer/workspace/tabCollection.ts @6e01e3e84d8f
  - src/renderer/workspace/tabMemberFactory.ts @036eda7bcba5
  - src/renderer/workspace/providers/navigation/providerNavigationHost.ts @7dfbc160ee55
  - src/renderer/workspace/providers/navigation/providerNavigationRegistry.ts @ca901011ee14
  - src/renderer/platform/events.ts @8c1f237ae53a
  - src/renderer/data/queries/defaults.ts @3597c0e88c6b
  - src/renderer/data/queries/rootQueries.ts @0f01f214b8e3
  - src/renderer/data/queries/connections/providerProfiles.ts @1ef9a338a0fa
  - src/renderer/platform/services/index.ts @834d795a03a9
  - src/renderer/platform/services/platform.ts @1ecc30dd8e4d
  - src/renderer/serviceBridge.tsx @edebea430b97
  - src/renderer/platform/trpcLinks.ts @cefed69e8520
  - src/renderer/main.tsx @ee3a0e6cbe90
  - src/renderer/platform/attachOnce.ts @f03055028946
  - src/renderer/platform/attachWhen.ts @696c82404831
  - src/renderer/workspace/modals/modalChild.ts @96989c081ec9
  - src/renderer/workspace/modals/whileLive.ts @c9be69728d37
  - src/renderer/workspace/longTask.ts @87a723433bdf
  - src/renderer/workspace/pollLoop.ts @90c98dc8613c
  - src/renderer/data/operationsFeed.ts @db868194911c
  - src/renderer/workspace/queryCollectionTarget.ts @bc36ab3c8189
  - src/renderer/testRootDisposal.ts @f034a09c246d
  - tests/helpers/client/useSession.ts @87e618e128d0
edges:
  - {type: documented-in, target: ../guides/client-architecture.md}
  - {type: related, target: ../decisions/why-olas.md}
  - {type: related, target: ../decisions/event-bus-atomic-events.md}
  - {type: related, target: ../flows/run-action.md}
  - {type: related, target: ../flows/detached-windows.md}
  - {type: related, target: ../flows/dialog-grant.md}
  - {type: uses, target: renderer-app.md}
  - {type: uses, target: logic-writes.md}
  - {type: uses, target: renderer-hooks-and-contexts.md}
  - {type: related, target: ../pitfalls/olas-detached-setters.md}
  - {type: related, target: ../pitfalls/olas-invalidation-needs-a-subscriber.md}
  - {type: related, target: ../pitfalls/olas-refetch-rejects.md}
  - {type: related, target: ../pitfalls/olas-reset-aborts.md}
  - {type: related, target: ../pitfalls/olas-strictmode-construction.md}
  - {type: related, target: ../pitfalls/olas-fixed-refetch-interval.md}
  - {type: related, target: ../pitfalls/olas-enabled-detaches.md}
  - {type: related, target: ../pitfalls/olas-write-vs-replace.md}
  - {type: related, target: ../pitfalls/bridge-seam-testing.md}
  - {type: tested-by, target: ../../src/renderer/__tests__/root.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/data/queries/__tests__/rootQueries.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/platform/__tests__/trpcLinks.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/platform/__tests__/eventBus.client.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/trpcAbort.client.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The logic layer

The renderer keeps its state outside React, in controllers. A **controller** is a plain TypeScript
object that owns the state and the actions of one part of the window. The library
`@kontsedal/olas-core` (olas) builds the controllers as one tree for each window, and runs the cached
queries. This page covers the files that hold across all controllers: the roots, the deps, the attach
shapes, the queries, the event bus and the shared composables. To write a controller, read
[client-architecture](../guides/client-architecture.md) first. The reason for olas is on
[why-olas](../decisions/why-olas.md).

The trap: olas 1.x refuses a query's own `peek`, `write` or `invalidate` once two live roots have
touched the query. Call those operations through `bindFor(trpc, query)`.

## Where the code is

| File | What it holds |
|---|---|
| `root.ts` | `createAppRoot`, `createDetachedRoot`, `onRootError` and `buildDeps`. |
| `platform/deps.ts` | `AppDeps`, the type of `ctx.deps`. |
| `app.controller.ts`, `detached.controller.ts` | The root controllers of the main window and of a detached window. |
| `workspace/providers/commandPort.ts`, `workspace/providers/leaveGuard.ts` | The window's command port, and the guard before a tab leaves its window. |
| `workspace/tabCollection.ts`, `workspace/tabMemberFactory.ts` | The tab controllers, the driver that parks inactive tabs, and the member built by tab type. |
| `data/queries/` | The `defineQuery` definitions, in files named after the router they read, plus `defaults.ts` and `rootQueries.ts`. The catalog and connection ones are in subfolders. |
| `platform/services/` | The services of `ctx.deps`: `index.ts` for the React-backed ones, `platform.ts` for the rest. |
| `platform/events.ts` | `AppEvents`, the typed event bus. |
| `platform/attachOnce.ts`, `platform/attachWhen.ts`, `workspace/modals/modalChild.ts` | The shapes that attach a child controller. |
| `data/themeReads.ts`, `data/uiReads.ts`, `data/connectionReads.ts` | Subscriptions a root keeps for a React reader. |
| `data/serverPush/serverPush.controller.ts` | The SSE stream, turned into cache operations bound to its root. |
| `platform/viewTypes.ts` | Plain shapes for the views, so a logic file imports no React type. |
| `platform/trpcLinks.ts` | `appLinks` and `abortLink`, the app's tRPC link chain. |

- The paths in the table are under `src/renderer/`. A logic file is a `.ts` file that is not
  `*.bridge.ts`, `use[A-Z]*.ts` or `*.view.*`, outside the view folders. It sits beside the views
  of its feature, and it imports no React or view-layer module:
  `tests/rules/renderer/clientBoundaries.client.test.ts` holds the rule. There is no barrel.
- The palette is on [palette-commands-and-keys](../flows/palette-commands-and-keys.md), the action
  menus on [providers](providers.md), the write modules on [logic-writes](logic-writes.md), and
  server push on [event-bus-atomic-events](../decisions/event-bus-atomic-events.md).
- Some controllers are React hooks, in files named after the hook, such as
  `src/renderer/useAppController.tsx`. They are view-layer files.

## The roots

- `createAppRoot(depsOverrides?)` and `createDetachedRoot({ tabId, deps? })` are factories.
  `main.tsx` must finish `initBridge()` before a tRPC client exists, so a root built at import
  time would fire queries before the sidecar port is known.
- `main.tsx` builds the root once, after the port is known, and passes it to `TRPCProvider`. No
  code disposes it. A root in `useState` would build two trees under StrictMode and leak one.
- Both roots pass `queryEngine({ defaults: QUERY_DEFAULTS })` and `onError: onRootError`.
- `onRootError` is the one sink for uncaught errors of effects, mutations, caches, emitters and
  construction. It drops an abort with olas `isAbortError`, because an abort is not a failure.
- `depsOverrides` serves the client integration suite only: a real tRPC client to a test sidecar
  and fake platform services. `ctx.deps` is the mock seam.
- A detached window (`index.html#/detached/{tabId}`) is a separate webview with its own root.
  `deps.detachedTabId` carries its tab, because `createRoot` takes no props. It has its own Run
  action, palette, `reattach` and `beforeClose`. See
  [detached-windows](../flows/detached-windows.md).

## Query defaults and root binding

- `QUERY_DEFAULTS` sets `staleTime` to 5 minutes, `retry` to 1 and `refetchOnWindowFocus` to
  false. The olas built-ins are 0 and 0, and a missing default looks like a slow app, not an error.
- Under Vitest only, `retryDelay` is 0 and the retry count stays, so a test does not wait for the
  1000 ms backoff.
- Each root factory calls `registerRootQueries(deps.trpc, root)`. A second live root on one client
  is refused, and `registerOrDispose` disposes it.
- `bindFor(trpc, query)` returns that root's handle. A controller passes `ctx.deps.trpc`, a write
  module the `trpc` it takes, and React code `trpcClient`.
- After its root is disposed, a handle's `peek` answers `undefined`, writes do nothing and
  invalidations resolve. Late async work can call these with no check. Only `prefetch` rejects.
- A client that no root registered, such as a unit test's fake, makes `bindFor` return the query.
  A subscription (`createQuery(ctx, …)`) needs no binding.

## The abort link

`appLinks` is the one link chain. `client.ts` and `tests/clientIntegration/testTrpcClient.ts`
both build it, so the harness tests the chain the app runs.

- `abortLink` watches each call's own signal and rejects the call at once with `trpcAbortError`,
  a `TRPCClientError` named `AbortError`. It maps no other error. It solves two problems:
- tRPC wraps each error in a `TRPCClientError` and keeps the `AbortError` only in `cause`. Olas
  `isAbortError` reads the `name`, so without the link an abort reads as a failure.
- `httpBatchLink` aborts a request only when each call of the batch is aborted, so without the link
  an aborted call in a batch stays pending.

## The deps contract

`AppDeps` is a `type` and not an `interface`, because `createRoot` needs `TDeps extends
Record<string, unknown>` and only a type alias has the implicit index signature.

| Group | Members | How it is wired |
|---|---|---|
| Infra | `trpc`, `events`, `log`, `now`, `detachedTabId`, `commands`, `pendingWrites` | `buildDeps` in `root.ts`. |
| Commands | `toast`, `modals`, `confirm`, `passwordPrompt`, `mutationReview`, `tips` | `ServiceBridge` registers each at mount. |
| Mixed | `keybindings`, `drawer`, `features`, `theme` | Value half published, command half registered, on separate effects in `serviceBridge.tsx`. |
| No React | `diagnostics`, `clipboard`, `dialog`, `formatter`, `opener`, `updater`, `platform`, `health`, `kv`, `editorBuffer`, `searchWorker` | Adapters in `services/platform.ts`, live from construction. |

- A command called before its bridge mounts is dropped with a warning (`dropped`). `confirm.ask`
  then answers false, `passwordPrompt.ask` null and `mutationReview` `back`.
- `dialog` lives in `services/dialogService.ts`, with the grant methods and `hasDialogHost()`.
  See [dialog-grant](../flows/dialog-grant.md).
- `commands` is a new port for each root. `saveLanes()`, `runs()`, `pendingEdits()` and
  `consoleLane()` throw until the root installs its command owner, before it builds its tabs.
- Read a published value inside a `computed`. The provider publishes after the root is built, so
  a read at construction keeps the value from before the first publish.
- A value's default before the first publish is the React provider's initial state.
- The three theme values land on three effects, so `isLoading() === false` does not prove that
  `themes()` holds the list.
- `drawerService.isOpen` reads the whole stack signal, so read it through a `computed`.
- A read-then-write over a published value belongs in the provider. `DrawerService.toggle`
  forwards to it, because two clicks in one tick read the value from before the click.
- Registration is last-write-wins with a disposer that checks identity. Without the check,
  StrictMode's first cleanup clears the second mount's registration.
- `__resetServicesForTest()` clears each slot and signal. Call it in each test file that renders
  the real provider stack. See
  [module-level-service-state-in-client-tests](../pitfalls/module-level-service-state-in-client-tests.md).

## How a controller comes to exist

| Shape | Lifetime | Use it when |
|---|---|---|
| `ctx.child`, `ctx.collection` | The parent's | The parent knows how many children there are. |
| `attachOnce(ctx, def)` | The parent's, built on the first `ensureX()` | The view mounts and unmounts but the controller stays: sidebar, footer, palette, drawers, server push. |
| `attachWhen(ctx, def, …)` | Driven by a predicate the parent owns | The controller ends with its feature, such as the date helper. |
| `useSession(def, props)` | The React mount's | Tests only (`tests/helpers/client/useSession.ts`). No code under `src/` calls it. |

- `useSession` builds in a `useLayoutEffect`. A ref with creation in render breaks under
  StrictMode, because the cleanup disposes the instance and nothing builds it again.
- See [olas-strictmode-construction](../pitfalls/olas-strictmode-construction.md).

## Modals

- `ModalProvider` publishes its top entry into `modalStack.ts`. Both roots build a 0-or-1
  `ctx.collection` from it in `modalChild`, and a modal's `index.tsx` attaches through
  `useModalApi()`. A cover disposes the controller, and an uncover builds a new one.
- `api` ends in `?? null`, because a modal renders once before the provider publishes it and each
  mount point guards on `api === null`. `openId` names the modal that `api` belongs to.
- `modalsWhileLive(ctx)` opens nothing after `ctx` is disposed, and the dispose withdraws an open
  that waits for its load. A tab member that opens a modal after an `await` uses it.

## Tabs and navigation

- `tabCollection.ts` suspends each tab that is not its panel's active tab and resumes the active
  one. Nothing else wakes a suspended member.
- A cluster monitor is not parked, because only a hidden window may pause its polls.
- `lanesSaved` flushes the save lanes and the console lane before a tab leaves. A failed save keeps
  the tab and its text. A close also asks about pending grid edits and an open transaction.
- The roots' `closeTab`, `closeTabs`, `detachTab`, `cloneTab`, `reattach` and `beforeClose` call
  the guard. See [tab-save-lanes](../flows/tab-save-lanes.md).
- `SHIPPED_NAVIGATION` gives mode `tree` to MongoDB, PostgreSQL, ClickHouse, SQLite and Redis.
  The navigation host builds one member a connection on its first expand, suspends it while
  collapsed, and disposes it with its profile. See
  [sidebar-tree-sync](../flows/sidebar-tree-sync.md).

## Queries

- Each `defineQuery` has an `id`. It is the name of the procedure it reads, or a name of its own when
  it reads several, such as `providerProfiles.records`.
- `profilesQuery` reads `providerProfiles.list`, then `providerProfiles.get` for each available
  row. It returns MongoDB `ProfileRecord`s with no secret field.
- Its fetcher writes the list into `providerProfilesListQuery` with `replace`, so one change costs
  one list read. `structuralShare: true` keeps the array's identity on an equal refetch.
- A `refetchInterval` belongs to the shared cache entry. A thunk that throws stops that entry's
  timer: [olas-fixed-refetch-interval](../pitfalls/olas-fixed-refetch-interval.md).
- A subscription detaches on `enabled: false`:
  [olas-enabled-detaches](../pitfalls/olas-enabled-detaches.md). See also
  [olas-invalidation-needs-a-subscriber](../pitfalls/olas-invalidation-needs-a-subscriber.md),
  [olas-refetch-rejects](../pitfalls/olas-refetch-rejects.md) and
  [olas-optimistic-needs-cancel](../pitfalls/olas-optimistic-needs-cancel.md).

## Composables

A composable is a plain function over `ctx` whose lifetime is its caller's.

- `longTask(ctx, …)` follows a server task for the data transfer modals, `SchemaModal` and
  `RenameDatabaseModal`. It reads `operationsFeed` first and the poll as a fallback, because the
  feed drops a row that settled inside its display gate.
- `follow(operationId)` tracks a job already sent, so a modal built again sends no second job.
  `workspace/modals/coveredLongTask.ts` keeps a form and its run across a cover, for the import
  modals and Generate Data.
- `longTaskRuns.ts` holds the count the operations poll reads. It is its own module, because in
  `longTask.ts` it would close a runtime import cycle.
- `pollLoop` gives a cadence for each tab, which `refetchInterval` cannot. It catches each
  `refetch()` rejection, because an escaped one ends the polling for the controller's life.
- `operationsFeed.ts` merges `operation:*` pushes with the poll, behind a 500 ms display gate.
- `searchIndex.ts` keeps the previous index until a rebuild arrives.
- `trpcMutation(ctx, procedure, opts)` infers input and result and shows the error toast.

## Which collection a query tab is about

- `queryTabCollectionTarget` answers what is on screen, so the last result's `collectionName`
  leads. The sidebar's active row and `refreshCollection.ts` read it.
- `queryTabRevealTarget` answers what the user works on, so the code leads. Reveal in Sidebar
  uses it.
- Both fall back to the `connection:db:collection` tab title. `collectionNameFromCode` skips
  `getSiblingDB` and the other `db` methods.

## The event bus

- A controller subscribes with `ctx.on(ctx.deps.events.x, handler)`. React code uses
  `useAppEvents()`. A real DOM event stays a DOM listener.
- `eventBus.client.test.ts` catches a return to `window` CustomEvents only. A dispatch with no listener
  throws nothing, so each emit site needs its own test.

## Testing

- A controller test uses `createTestController(def, { deps, props })` with a fake `deps`.
- `src/renderer/testRootDisposal.ts` disposes each root a client test builds.
  `OLAS_TEST_ROOT_DISPOSAL=off` turns it off.
- `importsAreInert.client.test.ts`, `rootListeners.client.test.ts` and `rootErrorSink.client.test.ts` pin that an
  import builds nothing, a disposed root listens to nothing, and `onRootError`.
- See [bridge-seam-testing](../pitfalls/bridge-seam-testing.md) and [testing](../guides/testing.md).

## How to change the common things

- **Add a dep.** Add the field to `AppDeps` and `buildDeps`. A React-backed command also needs a
  `register*` function, a call in `serviceBridge.tsx` and a line in `__resetServicesForTest`.
- **Add a query.** Add a `defineQuery` to the router's file in `data/queries/`. Use `bindFor` for its
  operations. [how-to-sidecar](../guides/how-to-sidecar.md#a-trpc-procedure-end-to-end) has the
  steps from the route to the view.
- **Add an app event.** Add it to `AppEvents` and `createAppEvents`, and test the emit site.
- **Add a persistent child.** Use `attachOnce` in the root controller, or `attachWhen`.

## Related

- [client-architecture](../guides/client-architecture.md): the rules for writing in this layer
- [renderer-app](renderer-app.md): the presentation half
- [renderer-hooks-and-contexts](renderer-hooks-and-contexts.md): the React side of the services
