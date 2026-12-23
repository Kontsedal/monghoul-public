---
title: Renderer shared components (src/renderer/components/)
type: module
covers:
  - src/renderer/components/
edges:
  - {type: related, target: renderer-primitives.md}
  - {type: documented-in, target: ../guides/modal-conventions.md}
  - {type: documented-in, target: ../guides/tab-conventions.md}
  - {type: related, target: ../pitfalls/native-html-vs-shared-primitives.md}
last_verified: 2026-12-22
confidence: high
---

# Renderer shared components (`src/renderer/components/`)

This page lists the larger shared parts of the UI, such as the menu, the tree and the toast. They
are built from [primitives](renderer-primitives.md) and can hold state of their own. Read it before
you build a menu, a popover or a list. The trap: a hand-built copy misses the keyboard and focus
rules that the shared part holds. There is no barrel file here, and a Biome
`style/noRestrictedImports` rule blocks one. Import each component from its own module, such as
`@renderer/components/menu`.

## Inventory

| Component | Kind | Notes |
|---|---|---|
| `menu/` | Folder | Context menus, dropdown menus. ARIA `role="menu"`, arrow-key nav, focus return. A row with `checked` set is a `menuitemradio` with `aria-checked`, for a pick-one menu such as the narrow result panel's view switcher. A chosen row (`checked` or `active`) is `--color-foreground` on `bg-selection`, not primary. A string label gets a `title`, because the row truncates. See "The menu shell" below |
| `dropdown/` | Folder | The borderless dropdown of the query toolbar. A form field uses the `Select` primitive |
| `tree/` | Folder | The sidebar tree component: one tab stop with a moving row focus, and drag and drop |
| `tabs/` | Folder | Tab bar component (used inside the app's TabPanel) |
| `tabToolbar/` | Folder | The strip at the top of a tab: the box, the left and right groups, the `nested` ground. Each tab uses it, so the boxes do not drift apart. [tab-conventions](../guides/tab-conventions.md) is the rule |
| `toast/` | Folder | Toast notification queue + `toast.success/error/info(...)` API |
| `autocompleteInput/` | Folder | Typeahead input. The field is a `role="combobox"` that keeps the focus, beside a portalled `role="listbox"`: the arrow keys move the active option through `aria-activedescendant` with wrap, and Enter picks it with no form submit. With no active option, Enter closes the list and goes to the caller |
| `colorPicker/` | Folder | Color picker: a row of ready colors, the system's color input and a hex field |
| `errorBoundary/` | Folder | React error boundary with fallback UI |
| `updateBanner/` | Folder | Auto-update notice banner |
| `drawer/` | Folder | Docked side-drawer shell (pushes layout, no backdrop; reads DrawerContext) |
| `groupedCheckList/` | Folder | A list of checkboxes in collapsible groups, with an optional search and a select-all per group |
| `dayPickerDropdown/` | Folder | Date picker dropdown (`react-day-picker` wrapper) |
| `dndShared/` | Folder | Shared dnd-kit sensors / collision detection config |
| `hoverPopover/` | Folder | Hover-to-show popover wrapper |
| `infoTip/` | Folder | Hover/focus help on the words it explains — wraps the label and marks it with a dashed underline. `underline="hover"` draws the line only on hover (dense metric rows), and `underline="none"` draws none, with a focus ring (the plan view's readout and headings). Falls back to a `(i)` icon only where there is no label to wrap |
| `toolbarButton/` | Folder | Compact button for editor toolbars |
| `engineIcons.ts` | File | `ENGINE_ICON`: each engine's mark as one glyph in one colour. MongoDB, Redis and SQLite use their Simple Icons logo. PostgreSQL and ClickHouse use the app's own cylinder and cube, because their trademark policies forbid the logo. An engine the table does not name gets `MdStorage` |
| `statusIcons.ts` | File | The icon of each state of a piece of work, such as running, error or cancelled |

## The menu shell

Covers: `src/renderer/components/menu/` (`index.tsx`, `menuRow.tsx`, `menuSubmenu.tsx`, `menuKeyStep.ts`, `useMenuFocus.ts`, `useMenuPosition.ts`, `menuNavigation.ts`, `menuKey.ts`, `menuPosition.ts`, `useContextMenu.ts`, `menu.types.ts`, `utils.ts`).

- **The parts of `Menu`.** `index.tsx` filters the rows by the debloater, closes the menu on a click outside, and draws the frame and the sections. `menuRow.tsx` draws one row. `useMenuPosition.ts` places the menu at the pointer or on its anchor, from its
  layout size, because [a rect measured mid-animation is scaled](../pitfalls/a-rect-measured-mid-animation-is-scaled.md). `useMenuFocus.ts` holds the focused row, the open submenu, the focus on open and back, and the submenu's close timer, cleared on unmount. What each key does is the pure `menuKeyStep(key, state)` in `menuKeyStep.ts`, a table test pins it, and `useMenuFocus` applies the step.

- **Focus rules** live in `menuNavigation.ts`: `canFocus`, `visibleRows`, `firstFocusable`,
  `lastFocusable`, `nextFocusable`. Every row but a separator takes the arrow keys' focus, a
  disabled one too, as the WAI-ARIA menu pattern asks. A disabled row runs nothing, and a menu opens
  on its first enabled row. A `disabledReason` is the row's `aria-describedby` text, and it shows
  under the row's label. A second row with the same reason has it in the row's `title`. It takes the full foreground color,
  because the row's 60% opacity dims it with the row, and the tertiary color would be too faint to
  read. `InlineError` (`components/errorBoundary`) draws a server's message as a monospace block.
  With `prose` it draws the app's own sentence in the body font at 72 characters, as a SQL write's
  unknown outcome does. The submenu holds its focused row by ID, and one close routine returns the
  focus to the parent row on every way out, the app's Escape claim included. Tab closes the menu.
  `menuItemStyles.tsx` draws a focus ring on a focused disabled row.
- **Placement** is pure arithmetic in `menuPosition.ts`: `anchorPosition` for a dropdown, `clampToViewport` for a context menu and `submenuPosition` for a submenu. A placement that fits stays as it is. An anchor outside the window, scrolled out or below a short window, moves the menu 8px inside the edge it would pass, and a submenu stays 8px below the top. `src/renderer/components/menu/__tests__/menuPlacement.client.test.ts` pins both.
- **Submenus** are in `menuSubmenu.tsx`. ArrowRight or Enter opens a submenu with focus on its first
  row. Arrows, Home and End move inside it. Enter runs a row. ArrowLeft or Escape closes it and
  gives focus back to the parent row.
- **`MenuItem.actionId`** names the action a row runs. `createActionMenu` gives each row its `actionId`. A row can carry a `hint`, a short text such as "Connects first". A hint that is a sentence sets `hintBelow`, which draws it under the label, wrapping, instead of at the row's end. The menu is never wider than the window less 16 px. See [providers](providers.md), "The action registry".
- **The menu key** is `menuKey.ts`, installed once per window in `src/renderer/main.tsx`. Do not add an app-wide `contextmenu` `preventDefault`. Shift+F10 and the Menu key send the focused element a `contextmenu` event. The element is the `[data-menu-key-target]` child when there is one (the result grid sets it on its focused cell in `results/grid/gridRow.tsx`, and the tree view on its focused row). The native echo of the key is stopped. A menu opened this way takes focus (`openedFromKeyboard`). A text field keeps the native Cut, Copy and Paste menu.

## Conventions

- Components in this layer **may** have local state (dropdown open, toast queue, etc.).
- They **may not** call tRPC directly. That goes through controllers in feature folders.
- They wrap primitives, not raw HTML.
- They consume CSS variables via `var(--color-*)`, never hardcoded hex.

## Notable patterns

- **Modal system** is in `workspace/modals/modalSystem.tsx`, not in this layer, because it depends on the modal registry. `useModals()` exposes `openModal(id, props)` / `closeModal(id)`; inside a modal, get the runtime `id` from `useModalSettings()` (not a hardcoded literal). See [pitfalls/modal-id-from-context](../pitfalls/modal-id-from-context.md).
- **Toast** — fire-and-forget API. For long operations, prefer the [operation lifecycle](../flows/operation-lifecycle.md) over a sequence of toasts. A toast may carry one `action` (a label and an `onClick`), drawn as a `tint` button beside Dismiss. A click runs it once and closes the toast, and a throw or a rejection shows an error toast. A toast with an action does not expire by time. It stays until the user runs it or dismisses it, or a toast with the same `key` replaces it, and `dismiss(key)` takes it down. Its announcement names the action, and `toast.runAction` (Alt+Z, `toastActionShortcut.tsx`) runs the newest one. The theme library's "Theme applied" Undo is one caller. An action with `keepOpen` leaves the toast up and may run again. A `secondaryAction` adds a second button, such as the Cancel of the OIDC sign-in toast, and then both buttons go on a row under the message.
- **Tree** draws the children of an open row only. It is not virtualized, so each open row is in the page.
- **ErrorBoundary** wraps the sidebar, the workspace, each tab's view and toolbar, each modal, a chart and the plan view. A tab that throws in render shows the error in its own place, and the other tabs keep working.

## How to navigate

- "Need a button / select / etc." → primitives first ([renderer-primitives](renderer-primitives.md)).
- "Need a context menu" → `menu/` here.
- "Need a modal" → `workspace/modals/modalSystem.tsx` (shell + provider) + the `primitives/modal/`
  building blocks + [modal-conventions](../guides/modal-conventions.md) for the checklist.
- "Need an info popover" → `InfoTip` wrapping the label it explains, `HoverPopover` for arbitrary
  hover. See "Help text: the label is the trigger" in
  [modal-conventions-components](../guides/modal-conventions-components.md) for the shapes that keep
  the icon.

## Related

- [renderer-primitives](renderer-primitives.md) — the layer below.
- [pitfalls/modal-id-from-context](../pitfalls/modal-id-from-context.md).
- [modal-conventions](../guides/modal-conventions.md): the rules of a modal.
