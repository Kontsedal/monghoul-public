---
title: Renderer hooks and contexts
type: module
covers:
  - src/renderer/hooks/
  - src/renderer/contexts/
edges:
  - {type: related, target: renderer-app.md}
  - {type: related, target: ../decisions/controller-view-pattern.md}
  - {type: related, target: logic.md}
last_verified: 2026-12-22
confidence: high
---

# Renderer hooks and contexts

This page lists the shared React hooks and contexts of the renderer. Read it before you write a
hook, because the one you need may exist. A controller calls no React hook. A view calls only the
DOM-bound ones (see Conventions). See
[decisions/controller-view-pattern](../decisions/controller-view-pattern.md).

Olas is the renderer's state library. A logic file, such as a controller, gets the same services
through `ctx.deps` and the composables of [modules/logic](logic.md). Olas reads the contexts through
a bridge.

The trap: a context value read in a plain function body is a snapshot, and nothing warns you. Read
it inside a `computed` or an effect.

## Contexts (`src/renderer/contexts/`)

| Context | Purpose | Provider mounted by |
|---|---|---|
| `tabDragContext.tsx` | Tab drag-drop state across panels (drag id, drop targets, preview rects) | `workspaceLayout.view.tsx`, always: a single panel needs its drop targets to split |
| `drawerContext.tsx` | `DrawerProvider` + `useDrawer()` — coordinates the docked right-side drawer (`theme-editor`, `app-menu`, `mcp-activity`). One drawer is open at a time: opening one closes the other. The state stays an array of drawer ids because callers read its length. `toggleDrawer` is the flip a footer trigger needs, and is the reason the write stays here rather than in the caller | `trpc.tsx` |

### The contexts that olas reads

An olas controller reads these contexts through `ctx.deps`: `DrawerContext` as `ctx.deps.drawer`,
`FeatureVisibilityContext` as `ctx.deps.features`, and `ThemeProvider` as `ctx.deps.theme`. The last
two live in `featureVisibility/` and `theme/context`, not in this directory. The provider stays the
source of truth for each of them. `ServiceBridge` (`serviceBridge.tsx`) mounts inside them. It
pushes each live value into a module-level signal and registers each command, so olas reads the
provider's state and holds no second copy. React consumers keep reading the context directly and are
unaffected.

Rules for these contexts:

- **A live value read in a plain function body is a snapshot with no warning.** These values change after a controller is constructed, so a gate or label must read them inside a `computed`/`ctx.effect`. This applies to the *React* side too: a context accessor called during a view's render subscribes to nothing under olas.
- **`ServiceBridge` must sit below every provider it reads**: Toast, Tip, Confirm, PasswordPrompt, Theme, MutationReview, Keybinding, Modal, Drawer and FeatureVisibility. Adding a read means checking its position in `trpc.tsx`'s stack. `src/renderer/__tests__/appProviders.client.test.ts` pins the set.

## Hooks (`src/renderer/hooks/`)

Their tests are in `src/renderer/hooks/__tests__/`.

| Hook | Role |
|---|---|
| `useAutoUpdater` | The banner's five-second background check and its view of `platform/updater.ts`, the one update state the App Menu drawer's check shares. `usePostUpdateChangelog` wires `platform/releaseNotes.ts` (every release since the last-seen version, newest first) to the sidecar's KV store, the sidecar's `system.releasesSince` read of GitHub, and the note tab |
| `useGlobalCommands` | Registers global command handlers via the keybindings layer (`useCommand`): close/clone/restore tab, go-to-tab-number, next/previous tab and panel, execute, explain, stop and review a query, run a whole script, refresh the collection, export the result, format editor, save favorite, new connection, open the database map, the four log commands, close dialogs, toggle sidebar. Close tab and Execute query decline a run (`runEvent.ts`) with nothing to act on but take a key press. See [palette-commands-and-keys](../flows/palette-commands-and-keys.md) |
| `useFlushOnClose` | Drains the pending-write registry (`platform/services/pendingWrites.ts`) when the window is asked to close. Closing a window destroys the webview and does not unmount React, so no effect cleanup runs. Tauri's `onCloseRequested` awaits the handler, so the awaited writes finish first. A window with an open transaction that wrote asks first, and "Quit and roll back" closes it. Called once, by `useAppController.tsx` |
| `useContainerWidth` | `ResizeObserver` wrapper — returns current container width, with a ±10 px dead band at the breakpoint |
| `useScrollEdges` | Reports which edges of a scroller still have content past them (`'none'`, `'start'`, `'end'`, `'both'`), for a `data-overflow` attribute. The tab strip uses it, because `main.css` hides that scrollbar. A 2 px tolerance covers fractional-DPR displays |
| `useTransitionEffect` | A `useEffect` that runs only when its deps change, never on a mount. A tab view remounts when it moves to another panel, so a reset written as a plain effect also undoes state on arrival. It compares dep values with the last run rather than skipping the first run, because StrictMode runs a mount effect twice |
| `useIsFullscreen` | Reports/changes window fullscreen state via Tauri |
| `usePlatformInsets` | OS-specific UI insets (macOS title bar and traffic-light spacing) |
| `useUiReads` | The olas-owned `uiState` reads off whichever root this window built. `FeatureVisibilityContext`, `KeybindingProvider`, `TipProvider` and the hooks here read `uiState` through it, as `useQuery(useUiReads().x)` |
| `useTabMember` | Attaches a tab view to the tab controller the root's collection owns, by the tab id (`useRoot` and `useValue` over `app.tabs.items`). It lives here, because it is a React hook and a logic file may not import it |
| `useAppEvents` | The typed event bus for React code: `useRoot().events`. It lives here, because it is a React hook and a logic file may not import it |
| `useSyncDateDisplayFormat` | Keeps the active date display format synced with `ui_state.date_display_format` |
| `useWindowBounds` | Reads/writes window position and size (Tauri) |
| `useZoom` | In `features/footer/components/zoom/useZoom.ts`, not in this folder. Zoom's input half only: the three `useCommand` registrations and the ctrl+wheel `window` listener. The level, the ladder, the `localStorage` write and the `setZoom` call are in `features/footer/components/zoom/zoom.controller.ts`, a root child reached via `app.ensureZoom()`. The status bar's zoom control reads the level too, and it could not read a hook's `useState` |

## Conventions

- A hook returns a value, such as `useContainerWidth`, or an interface object, such as `useAutoUpdater`. A hook that only registers side effects, such as `useGlobalCommands`, returns nothing.
- Async state goes through olas queries (`useQuery` from `@kontsedal/olas-react`). A hook here does not cache a fetch of its own.
- DOM-bound hooks (`useContainerWidth`, `useWindowBounds`, `usePlatformInsets`, `useIsFullscreen`,
  `useScrollEdges`) are allowed inside views (per
  [client-architecture](../guides/client-architecture.md)), but anything that does data work belongs
  in controllers.
- **A new shared dependency of a controller belongs in `platform/services/`, not here.** Wrap the module or web API behind an interface so a controller test can hand over a plain object instead of a `vi.mock`.

## How to navigate

- "Before writing a new utility hook" — check this inventory, then `platform/services/index.ts` and
  `platform/services/platform.ts`.
- "Need to track tab drag/drop state" → `TabDragContext`, don't roll your own.
- "Need to know if a feature is hidden" → `useFeatureVisibility()` from React, `ctx.deps.features.isVisible()` inside a `computed` from a controller.
- "Need to pick a file or a folder" → `ctx.deps.dialog` (`platform/services/dialogService.ts`).
- "Need to search a large list" → `searchIndex(ctx, …)` (`workspace/searchIndex.ts`).
- "Need the server pushes" → add a case to `data/serverPush/serverPush.controller.ts`.
- "Need to wait for a long task" → `longTask()` from a controller; don't `setInterval` manually and don't declare a second olas query for the operations list.

## Related

- [decisions/controller-view-pattern](../decisions/controller-view-pattern.md) — who's allowed to call hooks.
- [modules/logic](logic.md): the `ctx.deps` contract that these contexts reach.
- [flows/operation-lifecycle](../flows/operation-lifecycle.md) — how a controller waits for a long task.
