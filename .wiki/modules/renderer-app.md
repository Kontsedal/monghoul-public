---
title: Renderer (src/renderer/)
type: module
covers:
  - src/renderer/
edges:
  - {type: documented-in, target: ../guides/client-architecture.md}
  - {type: related, target: ../decisions/controller-view-pattern.md}
  - {type: uses, target: editor.md}
  - {type: uses, target: theme.md}
last_verified: 2026-12-22
confidence: high
---

# Renderer (`src/renderer/`)

The renderer is the React app that draws every window. Vite builds it, and it runs in the webview of
Tauri, the desktop shell. It talks to the sidecar, the server process, over HTTP with tRPC
([why](../decisions/trpc-over-http-not-tauri-ipc.md)). A feature is a controller that holds the
state and a view that draws it ([controller-view-pattern](../decisions/controller-view-pattern.md)).
Read this page to find the folder that a change belongs in.

The trap: a static import in `main.tsx` runs before the first paint, so an import added there slows
every start.

## Top-level layout

| Path | Holds |
|---|---|
| `app.tsx`, `app.view.tsx`, `app.view.types.ts`, `useAppController.tsx` | The App entry, its view, the view's contract and the App bridge, a React hook (every path under `src/` is camelCase, see [../guides/naming](../guides/naming.md)) |
| `app.controller.ts`, `detached.controller.ts`, `root.ts` | The olas root controllers and the root factories ([modules/logic](logic.md)) |
| `detachedWindow.tsx`, `serviceBridge.tsx`, `bootFailure.tsx` | The detached window, the React services published into `ctx.deps`, and the boot failure screen |
| `main.tsx` | The Vite entry point, and the first code that a start runs. See below |
| `trpc.tsx` | The provider stack (`ToastProvider`, `ThemeProvider`, `ModalProvider`, etc.). It provides no tRPC client of its own |
| `platform/` | The plumbing: `client.ts` (the one tRPC client, vanilla, used from controllers and the shell; it builds the link chain of `trpcLinks.ts`, which has the abort link), `deps.ts`, `events.ts`, `services/` behind `ctx.deps` ([modules/logic](logic.md)) |
| `data/` | One query module per tRPC router (`queries/`), the shared writes (`writes/`), the server-push controller (`serverPush/`) and the shared reads |
| `workspace/` | The shell that composes the tabs: the surface registries, the tab strip, panel and content, the layout, the menus and the modal system (`workspace/modals/`) |
| `results/` | The result viewer and its views, the shared grid (`grid/`) and the value helpers (`values/`), which every query tab uses |
| `features/` | One folder per feature, each with its controllers and its views: the sidebar, the command palette, the footer, the tab surfaces and every modal (`features/modals/<group>/<name>/`) |
| `components/` | Shared composite components — Menu, Toast, Tree, Tabs, Dropdown, ErrorBoundary, etc. |
| `primitives/` | Design-system atoms — Button, Input, Select, Checkbox, etc. |
| `contexts/` | React contexts: `drawerContext` and `tabDragContext`. See [renderer-hooks-and-contexts](renderer-hooks-and-contexts.md) |
| `editor/` | Monaco integration (own architecture — see [modules/editor](editor.md)) |
| `theme/` | Theme system (color resolver, Monaco themes, defaults) — see [modules/theme](theme.md) |
| `hooks/` | Shared utility hooks (`useGlobalCommands`, `useContainerWidth`, `useFlushOnClose`, etc.) |
| `keybindings/` | Chord parsing, the command registry and `useKeybindings`. `keybindingProvider.tsx` sends each save as a command-level change (`overridesChange` in `commands.ts`, `uiState.updateKeybindingOverrides`), so the sidecar keeps the overrides of a command this build does not know, and a window with an old copy changes only the commands it edits. Each write pushes `uiState:keybindingOverrides`, and every window reads the map again. A window takes no pushed map while its own write is on the wire, and a failed write shows "Could not save the shortcut". `Command.tabTypes` names the tab types a command acts on, `runEvent.ts` is the event `executeCommand` passes, and the `palette` context holds the `palette.*` commands. See [palette-commands-and-keys](../flows/palette-commands-and-keys.md) |
| `featureVisibility/` | The registry of features a user can hide (the UI debloater) and the `FeatureVisible` wrapper |
| `workers/` | `searchIndex.worker.ts` — the result-search index, driven from `platform/services/platform.ts` |
| `assets/` | `base.css` (the token defaults) and `main.css` |
| `utils/` | Pure utility functions (incl. renderer-side `logger.ts` that forwards via tRPC) |
| `stories/` | Storybook stories |

## main.tsx — the boot path

Whatever `main.tsx` imports **statically** is parsed and executed before its first statement runs.
So its static imports are the smallest set it needs: React, the fonts and stylesheets,
`platform/bridge`, `platform/cspViolations`, the menu key (`components/menu/menuKey`) and
`bootFailure`. `bootFailure` draws the boot failure screen, and its one static import is the bridge.
Everything else loads concurrently: the provider stack, the olas root and the window's route
component. It also **creates the olas root** (rather than `trpc.tsx` doing it in a ref). Constructing
the root subscribes the shell's queries and so fires them as one batched request while
the remaining chunks are still loading.

`scripts/checks/boot-budget.ts` fails when an import breaks this rule. Read
[../decisions/boot-critical-path](../decisions/boot-critical-path.md) before adding an import here
or to `trpc.tsx`.

## app.tsx wiring

`app.tsx` calls `useAppController()` and draws `<AppView controller={controller} />`. It also does
some work when the module loads. It imports `workspace/modals/install.tsx`, which names both modal
catalogs. The decision above says why that import is here and not in `trpc.tsx`. It starts the fetch
of the query tab's chunk, and it schedules the idle Monaco pre-warm. The controller
(`useAppController.tsx`) composes child controllers (sidebar, tab panel, footer, etc.) and passes
them to `app.view.tsx`, which threads each into the corresponding child view.

## Notable folders

- **features/sidebar/** — connection tree, pinned collections, favorite queries, user folders, drag/drop.
- **workspace/tabPanel/** — multi-tab panel with split/detach, drag-reorder, context menu (rows from `workspace/tabStrip/tabStrip.actions.ts`).
- **features/footer/** — status bar (current operations, the AI access pill, theme selector, zoom control, app info and version).
- **workspace/modals/** and **features/modals/** hold the modal system with its registry
  (`registry.tsx`), and each modal as a folder. See
  [modal-conventions](../guides/modal-conventions.md).
- **workspace/tabContent/** and **workspace/surfaces/**: `tabContent/index.tsx` renders the active
  tab by calling `surfaceViewFor`. `surfaces/surfacePresentation.tsx` is the registry of lazy views,
  one per surface ID. Its behavior half is `workspace/surfaces/providerRegistry.ts`. See
  [client-architecture](../guides/client-architecture.md).
- **The tab surfaces** — one feature each: `mongodbQuery/` (the largest), `sqlQuery/`, `redis/`, `databaseMap/`, `clusterMonitor/`, `userManagement/`, `markdownViewer/`, `jsonViewer/`. `mongodbQuery/` holds the editor toolbar (`queryToolbar/`) and `aggregationBuilder/`. The result viewer and its views (TreeView, TableView, ExplainView, ChartView, RawView, VisualView) are in `results/`, because every query tab shows results.

## Tauri plugin usage

What belongs to the native shell does not use tRPC. It goes through a Tauri plugin or API, always
by a dynamic import:

- `@tauri-apps/plugin-dialog`: file and folder pickers.
- `@tauri-apps/plugin-opener`: a link in the browser.
- `@tauri-apps/plugin-updater` and `@tauri-apps/plugin-process`: the update and the restart.
- `@tauri-apps/api`: the windows, their sizes, the zoom, the close request and the shell's own
  commands and events.

A controller reaches them through a service in `platform/services/`. The window hooks in `hooks/`
and `platform/bridge.ts` call them themselves. A view does not.

## Related

- [decisions/controller-view-pattern](../decisions/controller-view-pattern.md), [decisions/trpc-over-http-not-tauri-ipc](../decisions/trpc-over-http-not-tauri-ipc.md).
- [pitfalls/native-html-vs-shared-primitives](../pitfalls/native-html-vs-shared-primitives.md), [pitfalls/modal-id-from-context](../pitfalls/modal-id-from-context.md).
- [client-architecture](../guides/client-architecture.md): the full architecture.
