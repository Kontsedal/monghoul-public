---
title: An awaited olas invalidation waits only for a watched entry
type: pitfall
covers:
  - src/renderer/features/modals/system/logsModal/logsModal.actions.ts @19e9b2534902
  - src/renderer/features/modals/system/connectionModal/mongodb/connectionModal.controller.ts @708da8dc2390
  - src/renderer/data/serverPush/serverPush.controller.ts @b4aff3f41d2e
edges:
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: ../decisions/why-olas.md}
  - {type: related, target: olas-refetch-rejects.md}
last_verified: 2026-12-22
confidence: high
---

# An awaited olas invalidation waits only for a watched entry

Olas is the renderer's state library, and invalidating a query marks its cached data as old. An
awaited invalidation is often a sequencing step: do not run the next line until the new data has
landed. olas `invalidate()` and `invalidateAll()` return a promise that resolves after the refetch
settles, with three limits (olas-core 1.1.0, `invalidateEntry` in `query/client.ts`). Read this page
before you `await` one, or write state after it:

- **An entry with no subscriber is only marked stale, and the promise resolves at once.** No
  refetch runs, so nothing waits for new data.
- **A fetch error does not reject it.** The error goes to the root's `onError`, and the promise
  resolves.
- **A superseded refetch waits for the newer fetch only when the rejection is named `AbortError`.**
  The app's abort link does that ([olas-refetch-rejects](olas-refetch-rejects.md) §2).

So an awaited invalidation sequences only while a subscriber holds the entry.

## Order matters: clear all logs

`LogsModal`'s clear-all handler (`handleClearLogs` in `logsModal.actions.ts`) refreshes first and
drops the selection after. A selection dropped while the deleted rows are still in the cache does
three things. The effect selects a deleted row again, sends a wasted `getById` for it, and then
leaves a row from a later poll unselected, because the selection is no longer `null`.

```ts
await logs.refetch().catch(() => {});
bindFor(ctx.deps.trpc, activityCountQuery).invalidateAll();
bindFor(ctx.deps.trpc, operationLogsStorageSizeQuery).invalidate();

selectedLogId.set(null);
```

- **`refetch()` on the modal's own subscription** refreshes the list on screen and waits for it.
- **Do not call `invalidateAll()` and `refetch()` together.** A new fetch aborts the one in flight,
  so both calls send two requests and abort the first.
- **`.catch(() => {})`** keeps a failed follow-up read from reporting a clear that worked as a
  failure.
- **Known limit:** `refetch()` refreshes the subscribed key only. A page or filter set viewed
  before can show rows from before the clear until it is fetched again.

`logsModal.controller.client.test.ts` pins it: "confirms, clears, refreshes all three views and
drops both selections", and the case that starts "auto-selects the first row that arrives after a
clear".

## The rule

For each awaited invalidation, ask what the `await` is for. If state writes follow it, the order is
behaviour. If nothing follows, the await can go.

`ConnectionModal`'s save needs the order (in `connectionModal.controller.ts`). It awaits the
`profilesQuery` invalidation and then `refreshSidebarSection('connections')`, and closes only after
both resolve. The tree subscription is live while the modal is open, so the invalidation waits for
the refetch. A hold-the-refresh test in `connectionModal.controller.client.test.ts` pins it.

## Invalidation from a server push

The MCP `activity_clear` tool sends the push `operationLogs:invalidate`, and its case in
`data/serverPush/serverPush.controller.ts` invalidates the log queries. The effect depends on the
entry:

| The logs modal | Effect |
|---|---|
| never opened | none, because the root holds no entry |
| open | stale and refetched |
| closed, inside the 5-minute `gcTime` | marked stale only, so the next open refetches |
| closed, after `gcTime` | none |

It uses `invalidateAll()` and not a keyed `invalidate(...)`, because the list is keyed per filter
set and a clear affects every key.
