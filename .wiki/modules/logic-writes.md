---
title: data/writes, the write functions that more than one caller shares
type: module
covers:
  - src/renderer/data/writes/tabs.ts @d5060b4f05f7
  - src/renderer/data/writes/favorites.ts @96c474829879
  - src/renderer/data/writes/shellPatches.ts @4c13f5c9302e
edges:
  - {type: uses, target: logic.md}
last_verified: 2026-12-22
confidence: high
---

# `data/writes` — the shared write modules

`src/renderer/data/writes/` holds the renderer's writes that more than one caller shares, such as
the close of a tab or the open of a saved query. Read this page before you add a write that changes
a cached query. The trap: a write that touches a cache must have one implementation here. A copy at
a call site refreshes only its own half of the app, and the other half shows an old list.

Each file holds plain async functions whose first argument is a tRPC client:

```ts
export async function removeTabOptimistically(trpc: TrpcClient, vars: { id: string }): Promise<void>
```

## Why a function taking a client, and not a `trpcMutation`

A `trpcMutation(ctx, …)` needs a controller `ctx`. These writes are called from both olas
controllers and React hooks. Several carry cache effects: optimistic `patchShell` with
`Snapshot` rollback, `tabGetQuery` prefills, the closed-tabs and shell invalidations, the rename's
favorites pair.

The functions take the client and do not import it, so `ctx.deps.trpc` stays a controller's mock
boundary. A controller passes `ctx.deps.trpc`, a React caller passes the vanilla `trpcClient` from
`@renderer/platform/client`, and no test has to `vi.mock` these modules.

## The shape rule

What a write does decides its shape, not who calls it:

| The write… | Shape |
|---|---|
| has no cache effect (a toast and nothing else) | may live at its call site: a `trpcMutation` in a controller, or a direct call (`tab.stopOperation`) |
| touches a cache (patch, prefill, invalidation) | one implementation here |

`cloneTab` shows only a toast and is here anyway, which is allowed.

Do not add a hook that wraps one procedure. Add a `defineQuery` in `data/queries/` or a
`trpcMutation` at the consumer, or a function here when the write touches a cache.

## What is in each file

- **`tabs.ts`**: the writes that create, close, activate, order, name and move tabs. A setting of
  one tab, such as its page size or its code, is written by the controller that owns it.
  - Lifecycle: `removeTab`, `removeTabOptimistically`, `removeTabsOptimistically`, `restoreTab`, `activateTab`,
    `activateTabOptimistically`, `cloneTab`.
  - Creators: `addQueryTab`, `addMarkdownTab`, `addClusterMonitorTab`, `addUserManagementTab`,
    `openDatabaseMapTab`.
  - Order and names: `reorderTabs`, `updateTabTitle`, and `collectionTabTitle`, the title
    `connection:database:collection` of a tab that the palette or the tree opens on a collection.
  - Placement: `moveTabToPanel`, `splitAndMoveTab`, `detachTab`, `reattachTab`. `detachTab` builds
    its window from `detachedWindowOptions`.
  - The tab strip, the hotkeys and the detached window call the root's `closeTab`, `closeTabs`,
    `detachTab` and `reattach`, which flush the tab's save lanes first. Call those, not the
    functions here.
  - Run and Stop are not here. The window's Run action is in `workspace/providers/runSubmissions.ts`.
    See [flows/run-action](../flows/run-action.md).
- **`favorites.ts`** — the three writes a tab can perform on `favoriteQueries`, and the saved-query
  open. `openFavorite` opens the `pick-connection` modal for a query favorite with no connection and
  no open tab. `openFavoriteOn` opens a tab on the connection the user picked. A favorite with a
  stored request opens as a SQL draft or a Redis console. A favorite that this version cannot
  open shows `UNAVAILABLE_FAVORITE_TEXT`. `openFavorite` marks a new query tab or SQL draft as
  fresh, so the connection's Auto-run on open setting can run it. `openFavoriteOn` does not, and
  neither open runs a favorite that an assistant saved (`savedBy`). `noConnectionLabel` gives the label "No connection (was Prod)" that the
  sidebar row and the Ctrl+K row share. `queryTabOf` builds the tab input of a MongoDB favorite for
  both opens.
- **`savedQueryCredentials.ts`**: the warning for a favorite or a snippet whose saved text holds a
  credential. Pure text.
- **`shellPatches.ts`** — the pure structure patches (`closeTabOptimistic`,
  `activateTabOptimistic`, `renameTabOptimistic`, `reorderTabsOptimistic`,
  `moveTabToPanelOptimistic`, `splitAndMoveTabOptimistic`, `removePanelFromLayout`). No I/O,
  no cache: `WorkspaceShell → WorkspaceShell`.

## Rules these writes follow

1. **A close paints first.** `removeTabOptimistically` and `removeTabsOptimistically` patch the
   shell before the round trip, and every close in the app goes through them (the root's
   `closeTab` and `closeTabs`). `removeTab` waits for the sidecar, and only tests call it.
2. **Who rejects is chosen per write.** A write whose caller goes on only after a success toasts
   and rejects: `activateTab`, the creators, `reattachTab` and the favorite writes. The other
   writes resolve after the toast, because a caller that does not wait would leak an unhandled
   rejection. The header of each file says which.
3. **Cancel before an inventive patch.** `splitAndMoveTab` calls `getShellQuery.cancel()`
   before patching, because its patch invents a panel id the server has not seen. A refetch that
   lands afterwards paints the pre-split layout and strands the new panel.

## Testing

`tabs.client.test.ts` and `favorites.client.test.ts` call the functions with a plain object
client, with no react-query and no rendering. So they can assert that a rollback happened, which
functions reject, and what a failure leaves not invalidated.

In a caller's test, `addQueryTab` formats the code before calling the procedure, so the sidecar call
lands a microtask later than the click. Prettier is a dynamic import whose first call spans several
ticks — stub `@renderer/editor/formatCode` to identity rather than trying to await it.
