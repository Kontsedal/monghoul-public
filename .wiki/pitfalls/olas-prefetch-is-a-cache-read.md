---
title: olas prefetch answers the cached entry, not the server's current state
type: pitfall
covers:
  - src/renderer/features/sidebar/providerTrees/mongodb/sidebar.catalog.ts @500ed7239671
edges:
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: olas-invalidation-needs-a-subscriber.md}
  - {type: related, target: ../flows/sidebar-tree-sync.md}
last_verified: 2026-12-22
confidence: high
---

# olas prefetch answers the cached entry, not the server's current state

Olas is the renderer's state library, and its queries keep a cache. The call
`bindFor(trpc, query).prefetch(...args)` looks like "read this now". It is a cache read: it answers the entry's
data while the entry is fresh, and fetches only when it is stale or missing. A decision that must
use the server's current state cannot rest on it. Read this page before you call `prefetch`.

A `prefetch` on the query itself, not through a root, also rejects while no root has used the query:
`[olas] prefetch called before any root has subscribed; use root.bindQuery(query)`. In the app
`bindFor` finds the root, so this shows in a test whose tRPC client belongs to no root
(`src/renderer/data/queries/rootQueries.ts`).

## What goes wrong

When a sidebar row expands, or when the sidebar reveals a row, the code reads a list's catalog
listing to decide whether to load it. Through `prefetch`, that read can answer a page from before a
push's re-read, so the decision is wrong. In a test with no root it rejects. A caller that treats a
failed read as "never listed" then loads a list that is already listed.

## What to do

Read the route itself when the answer decides an action. `readListing` in
`src/renderer/features/sidebar/providerTrees/mongodb/sidebar.catalog.ts` calls `fetchListing` (the
`providerCatalog.listChildren` route, no refresh). `readIndexList` does the same for an `indexes`
row through `describeCollection` (the `describe` route). Keep the query for what the view renders.
