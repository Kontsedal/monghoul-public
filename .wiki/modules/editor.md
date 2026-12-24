---
title: The Monaco editor layer (src/renderer/editor/), the map of its pages
type: module
covers:
  - src/renderer/editor/
  - src/renderer/editor/useMonacoEditor.ts @145a66f781a2
  - src/renderer/editor/lazy.tsx @9b2ba32c8784
  - src/renderer/editor/widgetEscapeClaim.ts @2d161c7b5190
  - src/renderer/editor/monacoSetup.ts @42a94ff41cad
  - src/renderer/theme/monaco.ts @1b79d0347b84
  - src/renderer/editor/mongodb/queryEditor.tsx @6783d1b311ee
  - src/renderer/editor/mongodb/useEditorReveal.ts @f2e767bbdc18
  - src/renderer/editor/mongodb/useIntellisenseReadiness.ts @68e9b4f37762
  - src/renderer/editor/mongodb/completion/query/useQueryCompletionProvider.ts @7b1f3d6bf044
  - src/renderer/editor/mongodb/stageEditor.tsx @9336609eeccf
  - src/renderer/editor/monacoViewer.tsx @dd7039677dca
  - src/renderer/editor/codePreviewPanel.tsx @91eed5252ff1
  - src/renderer/editor/formatCode.ts @1fdcce228946
  - src/renderer/editor/codeStore.ts @f27a6ad5b8e4
  - src/renderer/editor/editorModeStore.ts @853fe20db161
  - src/renderer/editor/revealStore.ts @b657622bd84c
  - src/renderer/editor/mongodb/queryEditorState.ts @db8cd7f662cb
  - src/renderer/editor/mongodb/completion/completionRegistry.ts @06d205f75189
  - src/renderer/editor/mongodb/completion/completionTelemetry.ts @3920b3e23b0d
edges:
  - {type: related, target: theme.md}
  - {type: related, target: ../pitfalls/monaco-paints-before-its-theme-and-its-tokenizer-exist.md}
  - {type: related, target: renderer-app.md}
  - {type: uses, target: editor-completion.md}
  - {type: uses, target: editor-types.md}
  - {type: related, target: postgresql-runs-editor.md}
  - {type: related, target: postgresql-runs-completion.md}
  - {type: related, target: redis-console.md}
  - {type: documented-in, target: ../decisions/boot-critical-path.md}
  - {type: tested-by, target: ../../src/renderer/editor/__tests__/widgetEscapeClaim.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/editor/mongodb/__tests__/stageEditor.client.test.tsx}
last_verified: 2026-12-24
confidence: high
---

# The Monaco editor layer

Monaco is the code editor inside the app. This page is the map of `src/renderer/editor/`. It holds
the rules that each Monaco surface shares: the hook, the theme and the font, the lazy seam, Escape
in a modal and the per-tab state. The MongoDB autocomplete is on
[editor-completion](editor-completion.md), and the injected types are on
[editor-types](editor-types.md).

The trap: Monaco keeps completion providers, compiler options and extra libraries per language,
not per editor. A provider or a setting that one editor registers applies to each editor of that
language.

## Which page to open

| To change or understand | Open |
|---|---|
| Where the cursor is in a MongoDB query, which operators and fields the list offers, the two MongoDB providers | [editor-completion](editor-completion.md) |
| The injected `.d.ts`, the schema types, the projection and pipeline result types, the sandbox's globals | [editor-types](editor-types.md) |
| The SQL editor's date helper, Format and query parameters | [postgresql-runs-editor](postgresql-runs-editor.md) |
| SQL completion, hover and signature help | [postgresql-runs-completion](postgresql-runs-completion.md) |
| The Redis console's editor and its completion | [redis-console](redis-console.md) |
| The Monaco theme that the app palette builds | [theme](theme.md) |

From a source file, `bun run wiki:for <path>` names the page.

## Where the code is

| File | What it holds |
|---|---|
| `useMonacoEditor.ts` | The hook of each surface: theme registration, font options, the editor ref. |
| `lazy.tsx` | The lazy wrapper of each Monaco surface, and `warmEditorChunks`. |
| `mongodb/queryEditor.tsx` | The MongoDB query editor, in the `typescript` language. |
| `mongodb/useEditorReveal.ts` | The query editor's entries in `revealStore.ts`. |
| `mongodb/useIntellisenseReadiness.ts` | The schema types in the worker, and whether it has read them. |
| `mongodb/completion/query/useQueryCompletionProvider.ts` | The query editor's completion datasets and its entry in the registry. |
| `mongodb/stageEditor.tsx` | The editor of one aggregation stage body, in the `javascript` language. |
| `monacoViewer.tsx` | A viewer for JSON, JavaScript, TypeScript, Markdown, SQL or plain text. Read-only by default. |
| `codePreviewPanel.tsx` | The read-only panel with the aggregation builder's generated code. |
| `formatCode.ts` | `formatCode`: Prettier with its Babel plugin, loaded at the first call. |
| `widgetEscapeClaim.ts` | Escape closes an open Monaco widget before the modal around it. |
| `codeStore.ts` | The latest code of each tab, and `subscribeEditorCode`. |
| `editorModeStore.ts` | The code or builder mode of each tab. |
| `revealStore.ts` | Per-tab functions that move, focus or insert into a tab's editor. |
| `mongodb/queryEditorState.ts` | The current selection of each query tab. |
| `mongodb/completion/completionRegistry.ts` | One completion provider for every query editor, routed by model URI. |
| `mongodb/completion/completionTelemetry.ts` | The count of accepted completions. |
| `sql/` | The SQL editor. See the PostgreSQL pages. |
| `redis/` | The Redis console's editor. See [redis-console](redis-console.md). |
| `src/renderer/editor/monacoSetup.ts` | Module-scope setup: the loader, the JavaScript diagnostics, the Escape claim, the font measurement. |
| `src/renderer/editor/fontRemeasure.ts` | Has Monaco measure its fonts again when a web font arrives. |
| `src/renderer/theme/monaco.ts` | `registerMonacoTheme`, `monacoFontOptions` and `applyMonacoFontSettings`. |

`src/renderer/editor/README.md` lists the query editor's completion phases and the sandbox's
globals.

## The hook and the first paint

- Each surface calls `useMonacoEditor` and passes its `beforeMount`, `onMount` and `fontOptions`
  to `@monaco-editor/react`.
- `beforeMount` registers the theme synchronously, and `registerMonacoTheme` returns `void`.
  `@monaco-editor/react` sets the theme in the same block that creates the editor, and Monaco
  answers an unknown theme name with its light built-in theme.
- The hook returns `fontOptions` and does not apply it. Spread it into the surface's `options`
  prop. A font written from `onMount` arrives after the first paint, and the text then changes
  its typeface and size.
- A surface with its own font size passes it to `useMonacoEditor` as `fontOverrides`. The hook
  merges it into each font write, so a theme change does not overwrite it.
- The hook has no readiness flag. `monacoSetup.ts` configures Monaco at module scope, and
  `useMonacoEditor.ts` imports it statically. Do not make that import dynamic.
- Keep a surface's `options` object stable across renders. `@monaco-editor/react` calls
  `updateOptions` when the object identity changes, so an inline literal applies the whole set on
  each render of the panel around it.
- A theme change registers the theme again and updates a live editor with
  `applyMonacoFontSettings`. A font edit in the theme editor panel arrives through
  `events.themeEditorFontChanged`.
- The pitfall
  [monaco-paints-before-its-theme-and-its-tokenizer-exist](../pitfalls/monaco-paints-before-its-theme-and-its-tokenizer-exist.md)
  shows what a late theme or font looks like.

## The lazy seam

- A feature renders a Monaco surface through `lazy.tsx` only: `LazyEditor`, `LazyStageEditor`,
  `LazyMonacoViewer`, `LazyCodePreviewPanel`, `LazySqlEditor` and `LazyRedisEditor`.
- A static import of a surface module pulls Monaco and the injected types, about 6 MB, into the
  importer's chunk. An `import type` is erased at build, so it is safe.
- Two modals hold a `DiffEditor` of their own: `diffView.tsx` of the document diff and
  `diffPanel.tsx` of Operation Logs. Each loads behind a `lazy()` in its modal.
- Each Suspense fallback is an empty box at the size of the editor, in the editor's colour. The
  stage editor's has no colour, as that editor draws no box. Keep the size, so nothing moves when
  the editor arrives.
- `app.tsx` calls `warmEditorChunks` at boot, so the download overlaps the shell's first round
  trip. It warms the MongoDB editors, the viewer and the code preview, not the SQL and Redis
  editors. The reasons are in [boot-critical-path](../decisions/boot-critical-path.md).

## Escape in a modal

- The app's dispatcher runs `app.closeDialog` from a capture-phase `window` listener. Monaco
  listens for `keydown` in the bubble phase on the editor's container. So the app sees Escape
  first, and with no claim one Escape in the find box closes the modal.
- `monacoSetup.ts` attaches `claimEscapeWhileWidgetOpen` to each editor through
  `monaco.editor.onDidCreateEditor`. That also reaches the two sides of a diff editor and the
  editor in a peek view, which no component mounts.
- The claim holds while a context key in `ESCAPE_WIDGET_KEYS` is true. Each key is the condition
  of Monaco's own Escape binding for one widget.
- The widgets are the suggestion list, parameter hints, find, rename, references, the problem
  peek, the quick fix menu and an inline message.
- The claim answers `'target'`, so the command leaves the key alone and Monaco closes the widget
  that it picks. The claim answers only for a key pressed inside the editor's container.
- A selection, extra cursors and a snippet are not widgets, so Escape closes the modal there.
- The claim reads Monaco internals that its public types leave out: the editor's
  `contextKeyService` getter, `getContextKeyValue` and `onDidChangeContext`. A Monaco without the
  getter gets no claim.
- `widgetEscapeClaim.client.test.tsx` drives a real editor in happy-dom, so an upgrade that renames them
  fails there. It also checks each key of the list against `RawContextKey.all()`.
- In happy-dom only the find box and the suggestion list can open, with the minimap and the
  overview ruler off because both paint on a canvas. The other widgets need the TypeScript worker.

## Per-tab state outside Monaco

- The editors are uncontrolled. Code that needs the current text reads `getEditorCode` from
  `codeStore.ts`, and not the workspace cache.
- `subscribeEditorCode` serves the MCP review banner, which must update as the user types. Each
  tab has its own listener set, so a keystroke updates the subscribers of that tab only.
- `revealStore.ts` keeps the functions that move, focus or insert into a tab's editor, by tab ID,
  in this window. An editor registers on mount and must unregister on unmount, because a stale
  entry holds a disposed editor.
- `editorBufferService.clear` in `src/renderer/platform/services/platform.ts` clears a closed
  tab's code, mode, SQL editor state and selection.

## One provider for each language

- `completionRegistry.ts` registers one completion provider for every query editor. It finds the
  editor by the URI of the request's model in `queryEditorProviders`. N providers would each
  answer for all N editors.
- The stage editor does the same with `editorContextMap` in `stageCompletions.ts`.
- `monacoSetup.ts` turns off the syntax, semantic and suggestion diagnostics of `javascript`. The
  stage editor's body is a bare `{ … }`, which JavaScript reads as labelled statements, so it would
  show "Unused label." markers.
- `completionTelemetry.ts` counts a completion when the user accepts it, through the item's
  `command`, because Monaco has no acceptance event. One frozen command object for each kind
  keeps the cost low on a list of a thousand items.

## How to change the common things

- **Add a Monaco surface.** Write the component in `src/renderer/editor/`, call
  `useMonacoEditor`, and spread `fontOptions` into a memoized `options`. Add a wrapper with a
  sized fallback to `lazy.tsx`, and import only the wrapper.
- **Fix editor colours that do not match the theme.** Read `registerMonacoTheme` in
  `src/renderer/theme/monaco.ts` and the active palette.
- **Let Escape close one more widget.** Add its context key to `ESCAPE_WIDGET_KEYS`. The test
  fails when Monaco does not declare the key.
- **Add an operator or a completion.** Follow [editor-completion](editor-completion.md).

## Related

- [theme](theme.md): the app palette and its Monaco theme
- [renderer-app](renderer-app.md): the renderer around the editors
- [query](query.md): the sandbox that runs the query editor's code
- [modal-conventions-stack](../guides/modal-conventions-stack.md): Escape and the modal
- [monaco-language-services-moved](../pitfalls/monaco-language-services-moved.md)
