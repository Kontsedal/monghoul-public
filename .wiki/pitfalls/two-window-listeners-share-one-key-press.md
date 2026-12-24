---
title: Two window listeners share one key press
type: pitfall
covers:
  - src/renderer/features/themeEditor/themeEditorPanel.bridge.ts @77f8f763fdde
  - src/renderer/features/themeEditor/hooks/useUndoKeys.ts @56a08e27eb6b
  - src/renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.bridge.ts @6c1b55cd6f17
  - src/renderer/utils/focusInTextField.ts @d4bda3955f88
  - src/renderer/keybindings/keybindingProvider.tsx @40cee179755a
  - src/renderer/features/themeEditor/__tests__/themeEditorPanel.bridge.client.test.tsx @d5e49216eee3
edges:
  - {type: related, target: bridge-seam-testing.md}
  - {type: related, target: ../guides/modal-conventions-stack.md}
  - {type: related, target: biome-a11y-rules-and-their-blind-spots.md}
last_verified: 2026-12-22
confidence: high
---

# Two window listeners share one key press

Read this page before you add a keyboard shortcut to a panel or a view. A `window` keydown listener
gets every key press in the app. When two surfaces each attach one for
the same chord, one press runs both. The theme editor and the aggregation builder both use Ctrl+Z,
and with a query tab in builder mode one press can undo a theme edit and a pipeline edit together.

`focusInTextField` does not stop it. It steps aside only for a text field, and a hue slider or a
button is not one (`src/renderer/utils/focusInTextField.ts`).

The theme editor is a drawer and not a modal. The query tab behind it stays usable, so the builder
stays mounted with its listener. The focus can be in the query tab while the drawer is open, so
"the drawer is open" does not say which surface the key is for.

## Undo: two handlers, one for each place a key comes from

1. **From inside the panel, portals included:** `useUndoKeys` is the `onKeyDown` of the panel's
   `<section>`. React events follow the React tree, so a key from a portal of the panel reaches it.
   It calls `stopPropagation`, which stops the native event at React's listener, before `window`,
   so the builder's listener never sees it.
2. **From nowhere:** a click on the panel's background leaves the focus on `document.body`, outside
   the React tree. For that case only, the bridge keeps a `window` listener in the capture phase,
   and it stops the event too.

With the focus in the query tab, neither handler takes the key, and the builder does.

One `window` listener with a DOM test such as `closest('#theme-editor-panel')` was rejected: the
colour picker's popup and the `Select` dropdown render into `document.body`. The picker takes
the focus on pointer-down. A key from there looks outside the panel.

The `<section>`'s handler needs an a11y suppression, and the reason is in
[biome-a11y-rules](biome-a11y-rules-and-their-blind-spots.md), family 7.

## A key that a keybinding command also holds

The keybinding dispatcher runs in the capture phase, before every other listener. The global
`editor.format` command and the theme editor's save are both Cmd+S. Without a context the command
formats the query behind the drawer and stops the event.

The dispatcher cannot ask the React tree, so the panel tells it through the DOM.
`editor.format` carries `notWhen: ['themeEditor']`, and the dispatcher adds the `themeEditor`
context in two cases:

1. The focus is inside an element with `data-kb-context="themeEditor"`. The `<section>` carries it,
   and so do the colour picker and the font list, because they are portals.
2. Nothing has the focus and an element with `data-kb-context` and `data-kb-idle` is open. The
   `<section>` carries both.

With the focus in the query tab the context is absent, and the command formats the query.

## Rule

For a shortcut on a surface that is not modal, let the focus decide which surface owns the key. A
React `onKeyDown` on the root counts its portals, and a DOM containment test does not. The owner
stops the event. Test it with a second `window` listener attached, and from inside a portal, as
`themeEditorPanel.bridge.client.test.tsx` does.

When a keybinding command holds the same key, give the command a `notWhen` context, and mark the
surface and each of its portals with it. `keybindingProvider.client.test.tsx` tests it from the
panel, a portal, nowhere and the code editor.

A command can also decline a chord. A declined chord goes on to the element's own handler, but the
dispatcher keeps the WebView's find bar shut. The palette's own keys use the `palette` context and
no `notWhen`. See [palette-commands-and-keys](../flows/palette-commands-and-keys.md).
