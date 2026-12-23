---
title: olas has three ways to write cached data, and the caller must pick the right one
type: pitfall
covers:
  - src/renderer/results/views/chartView/chartView.controller.ts @384cb126e711
  - src/renderer/results/views/chartView/helpers.ts @db475300c623
  - src/renderer/data/serverPush/serverPush.workspace.ts @1660f0bd406a
  - src/renderer/data/serverPush/serverPush.controller.ts @b4aff3f41d2e
  - src/renderer/data/serverPush/serverPush.mcp.ts @f85e96957fb5
  - src/renderer/data/writes/tabs.ts @d5060b4f05f7
  - src/renderer/features/mongodbQuery/queryToolbar/queryToolbar.controller.ts @b5e1b6511a1f
  - src/renderer/features/mongodbQuery/queryToolbar/queryToolbar.explain.ts @8afd084b8d5d
  - src/renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.controller.ts @48c4289f8b34
  - src/renderer/data/writes/favorites.ts @96c474829879
  - src/renderer/results/resultViewer.writes.ts @981b4219d513
  - src/renderer/data/queries/workspace.ts @fc3b01866960
  - src/renderer/data/queries/rootQueries.ts @0f01f214b8e3
  - src/renderer/data/writes/__tests__/tabs.optimisticRace.client.test.ts @5a5ce3d35506
edges:
  - {type: related, target: bridge-seam-testing.md}
  - {type: related, target: olas-optimistic-needs-cancel.md}
  - {type: related, target: olas-refetch-rejects.md}
last_verified: 2026-12-22
confidence: high
---

# olas has three ways to write cached data, and the caller must pick the right one

Olas, the renderer's state library, has three methods that put data into a query's cache: `setData`,
`write` and `replace`. They differ in what happens to a fetch that is already in flight. Read this
page before you add a push handler or an optimistic update. The trap: a `write` does not stop an
older response from overwriting it. This page describes olas 1.1.0.

| Method | Claim | Supersedes an in-flight fetch? |
|---|---|---|
| `setData(...)` | An **optimistic guess**. A server response may overrule it. | No — `cancel()` first, or the response undoes you |
| `write(...updater)` | A canonical **PATCH**. | **No.** A patch has no claim on the fields it did not touch |
| `replace(...keyArgs, value)` | A whole **record**, server-built. | **Yes**, with the exceptions below |

`replace` writes with `{ track: false, whole: true }` and then calls `Entry.supersedeByWrite()`
(`replaceData` in `query/client.ts`, `supersedeByWrite` in `query/entry.ts`). When the fetch it discards belongs to an
invalidation that still stands, the entry fetches once more, if something still holds the entry.
The code calls this fetch the catch-up (`startCatchUp` in `query/entry.ts`).

`replace` does not supersede in these cases:

- The value is `undefined`. The entry would then show `success` with no data and nothing to fetch
  it again before `staleTime` lapses, so `replaceData` skips the supersede.
- Nothing is in flight. The supersede is then a no-op.
- The fetch in flight is a catch-up. It lands over the record, because it carries the server data
  the invalidation waits for. So a burst of pushes shares one catch-up and does not restart it
  on each push.

`write` and `replace` also differ while an optimistic `setData` is live. A `write` re-runs its
updater on each live rollback baseline, so a rollback undoes the guess and keeps the write. A
`replace` sets each live baseline to its value (`setData` in `query/entry.ts`). In the app,
`src/renderer/data/writes/__tests__/tabs.optimisticRace.client.test.ts` pins the `write` case.

## Why the library cannot decide this

Do not make `write` supersede in every case. A one-field patch that supersedes a refetch throws
away newer data for every field it does not mention, and several server-push handlers in this app
write partial merges. Only the caller knows which kind of write it makes, so there are two methods.

## The call sites

Each site binds the query to its root with `bindFor(trpc, query)` (`data/queries/rootQueries.ts`),
so a call reads `bindFor(ctx.deps.trpc, tabGetQuery).replace(tabId, tab)`.

`replace`, each with a record the sidecar built whole:

- `serverPush.workspace.ts` (tab-added).
- `serverPush.controller.ts` (execute-start and execute-complete).
- `serverPush.mcp.ts` (`mcp:activity`). The push carries the whole activity entry for
  `mcpActivityDetailQuery`, and a `peek` gate skips an absent entry.
- `addQueryTab` and `createTab` in `writes/tabs.ts`. The tab creators seed the tab that the create
  procedure returned.
- `data/queries/connections/providerProfiles.ts`. The profile records read seeds the summaries'
  entry with the same list.

`write`, each a partial merge:

- `serverPush.workspace.ts` (tab-updated: a title or connection change whose payload does not
  carry `code`).
- `serverPush.mcp.ts` (`mcpPendingApprovalsQuery`). A request adds one row to
  the queue, and a resolve or an expiry removes one.
- `queryToolbar.controller.ts` and `queryToolbar.explain.ts` (the toolbar's writes).
- `aggregationBuilder.controller.ts` (the saved builder stages).
- `addFavoriteFromTab` in `writes/favorites.ts`.
- `resultViewer.writes.ts` (the result patches).

`writeShell` in `data/queries/workspace.ts` keeps an explicit `cancel()` + `write` rather
than `replace`. Its updater builds a complete shell from the client's own `prev` and not from a
server snapshot, so it cannot claim to be the server's record. The `cancel()` stops an older
`getShell` answer from undoing the change. The cost: what else that answer carried waits for the
next fetch.

## `replace` does not structurally share, so every nested value gets a new identity

This is easy to miss, because olas does structurally share a payload that it fetched
([example](bridge-seam-testing.md#make-sure-the-test-can-fail)). That happens in `Entry.applySuccess` (`query/entry.ts`), the FETCH path,
which collapses a deep-equal payload onto the previous object's identity. `replace` goes through
`replaceData` → `Entry.setData(() => value, { track: false, whole: true })`, which stores the value
verbatim (`query/entry.ts`). So a record that arrives by `replace` is a brand-new object graph every
time, even where nothing in it changed.

So a reference comparison against anything inside a `replace`d record always says "changed". The
value itself is right, so the bug shows up in another feature.

Example: `tab:execute-start` and `tab:execute-complete` both `replace` the tab, so each query run
brings `result.chartConfig` as a new object with an unchanged value. A sync that reads
`cfg !== prevChartConfig` as "an MCP save arrived" then takes every Run for an external save and
discards the settings the user is typing. So the chart view compares the structure
(`sameChartConfig` in `chartView/helpers.ts`).

Compare the value, or track the change some other way. Do not compare with `JSON.stringify` where
the value crosses tRPC through a Zod object schema. Zod rebuilds an object in the schema's key
order, so a round trip can reorder keys and change nothing else.

## Why `write` is not enough for a record

A canonical `write` does not supersede a request already in flight. So a `tab.get` issued before a
run can answer after it and blank the grid, and a `getShell` read in flight can undo an added tab.
