---
title: Renderer utilities (src/renderer/utils/)
type: module
covers:
  - src/renderer/utils/
  - src/renderer/platform/bridge.ts @7f02c949a498
  - src/shared/tree/treeChildIds.ts @1e9484e01f4b
edges:
  - {type: related, target: renderer-app.md}
  - {type: related, target: ../flows/renderer-sidecar-handshake.md}
last_verified: 2026-12-22
confidence: high
---

# Renderer utilities (`src/renderer/utils/`)

Helpers that the React app uses in many places, most of them pure. Code that touches React state or contexts lives in `hooks/`, not here.

The trap: `initBridge` in `platform/bridge.ts` must finish before any tRPC client exists, because the client needs the sidecar URL and token. A tree id built by hand breaks the sidebar, so use `treeIds.ts` and `src/shared/tree/treeChildIds.ts`.

## Where the code is

| File | What it holds |
|---|---|
| `logger.ts` | Renderer logger. `logger.info/warn/error/debug` write to the console and go through tRPC into the sidecar pino sink, so they end up in the sidecar log file. A release build sends only `warn` and `error` |
| `dateDisplayText.ts` | The date display format and the text of a displayed date, with no React. The logic layer formats dates through it. The hook `useSyncDateDisplayFormat` copies `ui_state.date_display_format` into it |
| `dateDisplayFormat.tsx` | The `useDateDisplayFormat` hook and `formatDateNode`, the drawn date with its relative suffix. It exports the names of `dateDisplayText.ts` too |
| `pendingYearChange.ts` | `setPendingYearChange` and `consumePendingYearChange`: the year that a date picker field just committed, passed to the month-change handler in the same call stack. It sits here so a logic file imports no presentation module |
| `placement.ts` | `pickSide` and `shiftInside`: the flip rule and the move inside the window's edge that a menu (`components/menu/menuPosition.ts`) and the anchored editor (`results/grid/anchoredEditor/anchorPlacement.tsx`) share. The preferred side wins when the box fits, else the side with more room wins |
| `treeDrop.ts` | The tree drop names (`DropZone`, `DropVerdict`, `TREE_ROOT_DROP_ID`, `isDescendantOf`). The logic layer and the drag components share them with no dnd-kit import |
| `treeIds.ts` | Sidebar tree node id encoding. `encodeTreeId(type, ...parts)` gives `<type>:` plus the parts joined by the separator from `@shared/tree/treeIdSeparator` (ASCII Record Separator), and `decodeTreeId` reverses it. It does not build the rows under a collection: see the Tree ids section |
| `formatters.ts` | Number, byte, duration and date formatting helpers (`5.4 MB`, `12.3K`, `1m 23s`) |
| `freshTabs.ts` | Session-only set of the tab ids that the "add tab" flow created. The auto-run-on-open connection setting reads it to tell a new tab from one restored at startup |
| `platform.ts` | Platform detection (`isMac`, `IS_MAC`) |
| `highlight.tsx` | `highlightText` and `highlightPositions`: React helpers that wrap matched substrings in a styled `<span>`, for fuzzy-match highlighting in tree and list views |
| `writeProtection.ts` | Re-exports `checkWriteProtection` from `@shared/writeProtection`. It adds `adminProtection`, the one place where the administration call sites get their confirmation props and their `bypassWriteProtection` flag |
| `cn.ts` | `cn()`: tailwind-merge, taught the app's five custom font sizes (`text-9` to `text-13`) so they do not conflict with text colours |
| `focusInTextField.ts` | `focusInTextField`: whether a key event belongs to a text field or a Monaco editor, so a view-level Ctrl+Z leaves the field's own undo alone |
| `telemetry.ts` | `trackEvent`: sends one renderer telemetry event through tRPC, fire and forget. `countBucket` buckets a count |
| `telemetryRollup.ts` | Counts shortcuts, autocomplete acceptances and palette actions. It sends one event per distinct action per 10-minute window of active use |
| `windowBounds.ts` | `readLogicalWindowBounds`: a window's bounds in logical units, or `null` when they must not be stored |

Tests are in `src/renderer/utils/__tests__/`.

## Helpers outside `utils/`

These helpers live beside the code that owns them. The paths are under `src/renderer/`.

| File | What it holds |
|---|---|
| `platform/bridge.ts` | Finds the sidecar URL and auth token. Exports `initBridge`, `StartupFailedError`, `openDataFolder`, `getTrpcUrl`, `getAuthHeaders`, `MIGRATION_BOUND_MS`. See the Bridge section |
| `platform/cspViolations.ts` | Reports each Content Security Policy violation, 20 at most, to the logger and so to `app.log`, with the addresses cut to origin and path. `main.tsx` installs it. See [webview-content-security-policy](../decisions/webview-content-security-policy.md) |
| `editor/monacoSetup.ts` | `initializeMonaco()` and the `monaco` namespace export. `useMonacoEditor` ([modules/editor](editor.md)) imports it, and that import configures the loader. It also attaches the Escape claim for open widgets (`editor/widgetEscapeClaim.ts`) to every editor Monaco creates |
| `editor/monacoErrorFilter.ts` | The predicates that decide which uncaught Monaco errors `monacoSetup` may suppress. It has no `monaco-editor` import, so a unit test can load it |
| `workspace/codeTemplates.ts` | Builds query starter code from the defaults in `src/shared/snippetDefaults.ts`. `fillCollectionName` from `src/shared/snippetPlaceholder.ts` fills in the collection name, and keeps a name with quotes, a backslash, a backtick or `${` intact |
| `platform/diagnostics.ts` | Renderer-side diagnostic info builder for support and debug flows |
| `features/modals/dataTransfer/fakerMappings.ts` | Maps faker function names to UI labels and categories for the data-generation modal. It picks each new field's default generator from the field name for a conventional string (`email`, `phone`, `city`) and from the type otherwise |
| `results/views/highlightNode.tsx` | `highlightNodeText`: wraps search matches inside an already-rendered node tree, so a matched table cell keeps its normal rendering |
| `features/modals/dataTransfer/fileFormats.ts` | `detectFileFormat` (json, csv or excel, from the extension) and `extractCollectionName` (the default collection name from a file path) |
| `data/writes/savedQueryCredentials.ts` | The warning text for a favourite or a snippet saved with what looks like a credential |
| `platform/tauriWindow.ts` | `currentWindow()`: the one import site of `@tauri-apps/api/window` for the detached window, so a test can mock it |
| `features/mongodbQuery/aggregationBuilder/arrayMove.ts` | A list move with no dnd-kit import |

## Bridge

- `bridge.ts` first reads the `?port=` and `?token=` query params of the page (standalone Vite dev, used by `csp-check.ts` and the video stage). The token then goes only in the `Authorization` header, and `/trpc` refuses `?token=`.
- Inside Tauri it races the `sidecar-ready` event against a poll of `get_server_port` every 100 ms. Then it reads `get_server_token`.
- The deadline is 20 seconds. The first `STORE_MIGRATING` line moves it to 10 minutes from that moment, and no later line moves it again.
- A `sidecar-failed` event, a failure that `get_startup_state` reports, or the deadline rejects with a `StartupFailedError`.
- Outside Tauri it falls back to `window.location.origin`.
- See [flows/renderer-sidecar-handshake](../flows/renderer-sidecar-handshake.md).

## Tree ids

- `encodeTreeId` and `decodeTreeId` cover the rows that `treeIds.ts` owns.
- A row under a collection has a prefix before the collection's id, and its id comes from `src/shared/tree/treeChildIds.ts`: `collectionChildId` (`indexes:<collection ID>`, `schema:`, `validation:`) and `indexRowId` (`index:<encoded name>:<collection ID>`). `parseCollectionChildId` reads one back.
- A collection id starts with `collection:` and a child id never does, so no collection name can read as a child row.
- See [modules/sidebar](sidebar.md). Do not hand-roll the format.

## Conventions

- Most files here are pure: no React hooks, no tRPC, no contexts. `logger.ts` and `telemetry.ts` call tRPC, as `platform/diagnostics.ts` does, and `dateDisplayFormat.tsx` exports the `useDateDisplayFormat` hook. Code with React lifetime belongs in `hooks/` or a controller.
- Never use `console.*` in renderer code. The rule applies on both sides: see [pitfalls/console-log-in-sidecar](../pitfalls/console-log-in-sidecar.md).
- A renderer helper may re-export shared code (`writeProtection.ts`). The rest of the renderer then imports from one prefix and does not care whether the code crosses the boundary.
- Keep the font sizes in `cn.ts` in step with the `@utility text-N` blocks in `main.css`.

## How to change the common things

- Add a query starter template: edit `defaultSnippets` in `src/shared/snippetDefaults.ts`. `workspace/codeTemplates.ts` reads it.
- Add a sidebar tree id for a row under a collection: add it to `src/shared/tree/treeChildIds.ts`, not to `treeIds.ts`.
- Change how the renderer finds the sidecar at boot: edit `platform/bridge.ts` and read the handshake flow first.

## Related

- [flows/renderer-sidecar-handshake](../flows/renderer-sidecar-handshake.md): what `bridge.ts` does.
- [modules/editor](editor.md): consumes `monacoSetup`.
- [modules/sidebar](sidebar.md): consumes the tree ids.
- [pitfalls/console-log-in-sidecar](../pitfalls/console-log-in-sidecar.md): the no-`console.*` rule applies to renderer code too.
