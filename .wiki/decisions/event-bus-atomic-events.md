---
title: The sidecar tells the renderer what changed with small, reusable events that carry the new data
type: decision
covers:
  - src/sidecar/platform/eventBus.ts @8390f660b0b7
  - src/shared/events.ts @f0950d50e485
  - src/renderer/data/serverPush/serverPush.controller.ts @b4aff3f41d2e
  - src/renderer/data/serverPush/serverPush.catalog.ts @3c6bc244ca0e
  - src/renderer/data/serverPush/serverPush.mcp.ts @f85e96957fb5
  - src/renderer/app.controller.ts @e9dbc6ffdcb5
  - src/renderer/detached.controller.ts @8632e80bd52f
  - src/renderer/useAppController.tsx @a7b00ade523d
  - src/renderer/detachedWindow.tsx @6581b67ab740
  - src/renderer/platform/services/platform.ts @1ecc30dd8e4d
  - src/renderer/data/serverPush/__tests__/serverPush.controller.client.test.ts @58a38c3f6b10
  - tests/clientIntegration/serverPush.client.integration.test.ts @c5a3546a3034
edges:
  - {type: related, target: ../modules/shared.md}
  - {type: related, target: ../flows/mcp-approval.md}
  - {type: related, target: ../flows/detached-windows.md}
  - {type: documented-in, target: ../guides/client-architecture.md}
last_verified: 2026-12-22
confidence: high
---

# The sidecar tells the renderer what changed with small, reusable events that carry the new data

When the sidecar changes something that a window shows, it sends the window an event. The events go
through one in-memory pub/sub (`eventBus.ts`), and their type is the flat `AtomicEvent` union in
`src/shared/events.ts`. Read this page before you add an event or a mutation. The trap: another
window learns of a write only from an event, so a mutation that sends none leaves it with old data.
The design makes two choices, below.

## The pub/sub itself is trivial

```ts
// src/sidecar/platform/eventBus.ts
subscribe(handler) → unsubscribe
broadcastEvent(event) — calls all subscribers, catches per-subscriber errors
```

The tRPC subscription in `system/system.ts` holds a subscriber and forwards events to the renderer.
It is the only subscriber in the sidecar (search over `src/sidecar/`). There is no event ordering
guarantee beyond "subscribers see events in `broadcastEvent` call order".

## Choice 1: atomic events, not operation-specific events

The `AtomicEvent` union is **flat**: one event per UI action, reusable across operations:

```ts
| { type: 'toast:show'; payload: { message, level } }
| { type: 'workspace:tab-added'; payload: { tab, panelId, insertAfterTabId?, source? } }
| { type: 'pinnedCollections:added'; payload: { connectionId, dbName, collectionName, pinnedAt } }
| { type: 'navigate-to-collection'; payload: { connectionId, dbName, collectionName } }
| ...
```

A long-running export doesn't get its own `export:tab-created` event; it broadcasts the same `workspace:tab-added` that other features use. The backend composes arrays of these atomic events per operation. The renderer has **one** dispatch path, not N operation-specific paths.

This is why MCP and tRPC produce identical UI behavior: the same atomic events fire from both, the renderer reacts the same way.

## Choice 2: carry-over-invalidation, not just invalidate

Where possible, granular events **carry the post-write data** so the renderer can patch its query cache directly without re-fetching. Examples:

- `workspace:tab-added.payload.tab`: the full new Tab. Renderer inserts it locally.
- `tab:execute-start.payload.tab` and `tab:execute-complete.payload.tab`: the authoritative post-write tab state.

A pin or a favorite event carries its fields too, but the renderer only invalidates its list for it.

The `tab` field is the authoritative state. It is absent only when the sidecar could not read the tab back, as the comment above `tab:execute-start` in `events.ts` says, and then the renderer invalidates `tab.get`. The renderer and the sidecar ship in one bundle, so no arm answers a sidecar of another version. `favoriteQueries:removed` always names the unlinked tabs (`tabIds`).

For data that's too large or hot for carry-over (full sidebar tree, query results), the event is a plain invalidation:

- `providerCatalog:invalidate` names one listing: the databases of a connection, the collections of a database or the indexes of a collection. The payload holds the `connectionId` and the `listing`, and the `database` and the `collection` when they apply. For another engine the payload holds the engine as the `listing` and a `parentKey`.
- `connectionTree:invalidate` and `providerProfiles:invalidate`, the broad ones that read every listing again. Only `providerProfiles:invalidate`, and a `providerCatalog:invalidate` of a databases listing (the listing writes `serverVersion`), read the profiles again, through `profilesQuery`, whose fetcher also writes the profile list. The profile push carries `payload.deleted` on a delete, and only then does it read the favorites and the pinned collections again.
- `tab:invalidate` (per-tab, because results can be large)
- `workspace:invalidate` (rare, such as for a split, a detach or a move)

Granular-scope invalidation matters: a `providerCatalog:invalidate` for the indexes of `users` doesn't kick the indexes refetch for `orders`. The renderer keys the invalidation to the exact listing (`serverPush.catalog.ts`).

## Source tagging

`workspace:tab-added.payload.source` is `'user' | 'mcp'`. Drives a renderer-side gating decision: *connection-level auto-run-on-open only fires for `user`-originated tabs.* If an AI client creates a query tab via MCP, it doesn't get auto-executed; the user has to click Run.

This is a privacy/safety boundary in event metadata, not in route guards. If you add a third source,
decide whether that gate treats it as `user` or as `mcp`.

`toast:show.payload.source` is read the other way round: not to gate behaviour but to label it. An
`mcp` toast renders with an AI marker, so a message the user did not cause is never mistaken for one
they did. An absent source means `user`.

### The MCP approval family

Members pushed by the approval broker and the activity model, the two choke points every
gated MCP call passes through:

- `mcp:approval-requested` / `-resolved` / `-expired`: declared as `MCPApprovalEvent` in
  `src/shared/mcp/mcpApprovals.ts` rather than inline here. The broker can then name the type without
  an import of `events.ts` and every type that file reaches. Each carries the **full** `MCPApprovalSummary`, and `-resolved`
  fires on *every* post-pending transition: approved, executing, completed, failed, rejected. So
  the renderer **upserts by `id`** rather than patching a row it may not hold: an SSE reconnect can
  deliver a later transition first. Same contract as the `operation:*` events, for the same reason.
- `mcp:activity` carries the whole `MCPActivityEntry`; `resolve()` re-broadcasts the same row, so this is an upsert
  by `id` too.
- `mcp:sessions-changed`: a bare hint, no payload: the renderer re-reads the session count.

None of it is a replay buffer. All approval state is query-backed and these events are
upsert/invalidate hints over it. See [flows/mcp-approval](../flows/mcp-approval.md).

## Another window learns of a write only from a broadcast

Each window is its own webview with its own olas root and its own event stream, so the windows share
no query cache. A sidecar write reaches the other windows only if the sidecar calls `broadcastEvent`
for it. A write that answers only its caller leaves every other window with old data. So a new
mutation broadcasts an event for each thing that another window can show. Zoom does not go through
the sidecar: the windows share it through `localStorage` and the `storage` event (`useZoom.ts`).

## The renderer reads the stream in a controller

`data/serverPush/serverPush.controller.ts` holds the subscription, and both roots attach it with
`attachOnce` (`app.ensureServerPush()`). A React hook was rejected for two reasons:

- **It is not presentation.** Its cases decide what the client believes after the sidecar changed
  something: which query entry is invalidated, which structure is patched, which ID leaves a cache.
- **A hook cannot be tested end to end.** A query's result reaches the client only through
  `tab:execute-complete`, and so do the connection status after a connect
  (`connectionStatus:changed`) and every tree refresh after a server-side change. A headless root
  must drive a write and see its consequence, as the Run action in
  `workspace/providers/runSubmissions.ts` needs.

The controller reaches the toast and the cleanup through `ctx.deps.toast` and `ctx.onDispose`, the
editor buffers through `deps.editorBuffer.clear(tabId)` and the window bounds through
`deps.platform.setWindowBounds(...)`. It reads the shell with `getShellQuery.peek()`, so it is a child
of either root with no props.

The subscription lives as long as the root: one for each webview, and no component ends it.
`attachOnce` keeps it lazy, because the controller reads `deps.trpc` when it is built, and an eager
`ctx.child` would open a subscription in every `createAppRoot` unit test. Both mount points call
`ensureServerPush()` in an effect (`useAppController.tsx` and `detachedWindow.tsx`).

To test it:

- The unit test needs no module mock for the parts above, and its event-bus assertions run against
  the real emitter.
- `tests/clientIntegration/serverPush.client.integration.test.ts` asserts a push end to end: a
  mutation goes out over HTTP, and the tree's signals move with nothing refetched by hand.
- Closing the last tab of a panel takes the broad `workspace:invalidate` branch. That event names the
  tab (`closedTabId`, sent from `workspace/tabs/tabLifecycle.ts`), and `serverPush.workspace.ts`
  clears its buffers. Without the ID the editor buffers are never cleared.

## What this enables

- **Same UX for AI and human actions.** Atomic events from MCP look identical to atomic events from tRPC.
- **Cheaper renderer updates.** Carry-over saves a refetch round-trip per action.
- **A fallback.** The `tab` field is optional, and without it the renderer invalidates.

## What to watch

- Adding a new mutation? Pick the right atomic event(s) for the renderer side-effects, don't invent an operation-specific one.
- Carrying data? Only when the data is small and the renderer wants it now. Don't carry whole query results.
- New `source` value? Audit auto-run-on-open gating before adding.

## Related

- [modules/shared](../modules/shared.md): where `AtomicEvent` lives.
- [modules/mcp](../modules/mcp.md): the other broadcaster that depends on this contract.
