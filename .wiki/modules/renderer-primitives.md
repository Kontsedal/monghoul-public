---
title: Renderer primitives (src/renderer/primitives/)
type: module
covers:
  - src/renderer/primitives/
edges:
  - {type: related, target: ../pitfalls/native-html-vs-shared-primitives.md}
  - {type: related, target: renderer-shared-components.md}
  - {type: documented-in, target: ../guides/modal-conventions.md}
last_verified: 2026-12-22
confidence: high
---

# Renderer primitives (`src/renderer/primitives/`)

Primitives are the smallest shared UI parts: a button, a field, a badge. They hold no app state,
they take their colours from the theme, and they carry their own accessibility. Read this page
before you build any new piece of UI, and use a primitive first.

The trap: a native `<button>`, `<select>` or checkbox works, but it ignores the theme and the shared
sizes ([native-html-vs-shared-primitives](../pitfalls/native-html-vs-shared-primitives.md)).

## Inventory (grouped by directory)

### `form/`

- `Button` — variants: `primary`, `secondary`, `danger`, `ghost`, `dangerGhost`, `tint`, `link`.
  Sizes: `2xs`/`xs`/`sm`/`md`. Loading and disabled states baked in. Use `size="sm"` inside modals,
  per [modal-conventions-layout](../guides/modal-conventions-layout.md).
  - `secondary`'s border is `--color-border-control`, the edge every field uses, and not
    `--color-border`, the divider hairline. A secondary button is a control on the same surface as
    a field, and the two stand side by side in `FileLocationPicker`. The disabled border stays
    `--color-border`.
  - A disabled `primary` button drops its fill and does not fade. It takes
    `--color-background-secondary`, `--color-foreground-tertiary`, a border and weight 500. That
    gives about 5:1. `disabled:opacity-50` was rejected. It fades the label and its fill by the same
    amount, so no alpha gives contrast, and the label reads at 1.5:1 to 2.6:1 across the built-in
    themes. `loading` keeps the fill, because a button that greys out on click reads as a failure.
  - `dangerGhost` is the remove control in a row: `ghost` at rest, and the error colour with a 15%
    error wash under the pointer. The role modal's privilege card, the user modal's scope row and
    the theme editor's Delete use it.
  - `link` is a button that reads as a link in a line of text: primary text, an underline under the
    pointer, and no box. A compound variant drops every size's height, padding and text size, so it
    takes the line's. "View in AI Activity" and "Show it" in a log's detail use it.
  - Every hover rule is `enabled:`-guarded, because `:hover` matches a disabled button. Unguarded,
    hovering an inert Approve repaints it in the `secondary` fill, and it reads as live. `:active`
    needs no guard, because a disabled element never matches it.
- `Input` — text input with error states, `aria-invalid`, `aria-describedby`.
  - An `error` or `invalid` field sets `aria-invalid`, and its error text is named by
    `aria-describedby`, because colour alone fails WCAG 1.4.1. `Textarea` does the same. A valid
    field has no `aria-invalid`. Both attributes sit before the `{...props}` spread, so a caller
    can override them.
  - A `FormField` error describes the field inside it. `FormField` prints the message with an id
    and provides the id through `formSection/formFieldContext.ts`. `Input` and `Textarea` point
    `aria-describedby` at it when they have no `error` of their own. A nested `FormField` provides
    its own value, so it never takes the outer message.
  - A `FormField` label names the control inside it. The field's label sits on a `role="group"`,
    which leaves the control with no name. So when the caller gave no name, these point
    `aria-labelledby` at the label's id from the same context. They are `Input`, `Textarea`,
    `Select` with its list, `SegmentedGroup`, a `Checkbox` with no text and the `AutocompleteInput`
    list. A caller's `aria-label`, `label` prop or `<label htmlFor>` wins. A screen reader reads
    "(required)" in place of the required star.
- `SearchInput` — the search or filter box, with a magnifier and an optional clear button.
- `Slider` — picks a number from a bounded range by dragging.
- `Select` — single/multi select. Replaces native `<select>` everywhere. Each option row carries its
  label as a `title`, because the row truncates.
- `Checkbox` — accessible checkbox + label.
- `Switch` — toggle switch.
- `SegmentedGroup` — pick one of two to four alternatives, as one bordered row. Sizes `xs`/`sm`/`md`
  off the shared ladder, with the height on the group and the type on the segments. Do not build
  such a row by hand: hand-built copies differ in height, edge, surface and the chosen state.
  - `layout="tiles"` is for up to six choices that each show a picture, such as the New theme
    form's style.
  - Each segment is a `sr-only` `<input type="radio">` with a `<label>` as the box. That is the
    shape `Checkbox` uses, and it hands the browser the keyboard: one tab stop for the group, and
    arrows that move the choice and wrap. A screen reader says "radio button, selected, 1 of 3".
  - `layout="wrapped"` is for names that may not fit one row, such as the MCP window's six client
    names at 280px. Each segment is its own bordered box, the boxes flow onto more lines, and a
    long label wraps inside its box. The height is a least height off the ladder.
  - The gate in `segmentedGroup.client.test.tsx` flags `aria-pressed` buttons drawn in a `.map` or
    side by side in the app's views and `components/`. Its allowlist gives a reason per file. Two
    pickers on it are not converted: the command palette's category pills and the zoom presets.
  - Re-selecting the chosen segment writes nothing, because React fires `onChange` only when a
    radio's checked value moves.
  - Reach for `modal/ModalTabBar` instead for a modal's or a drawer's tab strip.
- `Textarea` — the multi-line field, with the edge and the error rules of `Input`.
- `TagList` — removable tag/chip list (e.g. filter lists). Empty list renders nothing.
- `FileLocationPicker` — file/folder input + browse button (calls Tauri dialog plugin under the hood).

### `layout/`

- `FormSection` — titled form group with optional icon. Variants: `default` / `outlined` / `subtle`.
  - The icon is 13px on `--color-foreground-tertiary`, not the primary colour, because a saturated
    mark on every section header leaves the colour meaning nothing. `iconColor` overrides it where
    the colour is the message.
- `FormField`, `FormGrid` and `FormRow`: a labelled field, a grid of fields and a row of fields.
  They are in `formSection/` too.
- `Disclosure`: native `<details>`/`<summary>` collapsible. Variants: `compact` / `heading` /
  `inline`. Its `icon` takes `FormSection`'s exact treatment: 13px on `--color-foreground-tertiary`.
- `ResizablePanelHandle` — the one resize handle of the `react-resizable-panels` splits.

### `modal/`

- `ModalContent` — scrollable body with standard padding (`p-4 space-y-4`). It has no maximum height of its own, because the dialog around it holds the limit.
- `ModalBreadcrumb`: a path indicator of connection, database and collection. Last segment
  auto-highlighted.
- `ModalFooter` — bottom action bar with Cancel + action slot + optional `leftContent`. With `task` set, it is a running task's progress bar and the one cancel that stops it, and nothing else ([modal-conventions-tasks](../guides/modal-conventions-tasks.md), Cancellation).
- `ModalTabBar` — segmented tab bar with icons + `indicator` / `hasError` dots.

The modal **shell** itself (`Modal`) lives in `workspace/modals/modalSystem.tsx`. It reads the modal context (`useModals`/`useModalSettings`) and depends on the registry, so it is not a primitive.

### `feedback/`

- `AlertBox` — info/warning/error callout. `variant`-controlled border + icon + title.
- `ProgressBar` — operation progress with percentage and description. `compact` mode for inline use.
- `Loader` — the spinner, in three sizes, with an optional message.

### `display/`

- `Badge` — a small label chip with an edge and no ground. Its colour is a signal.
- `JSONViewer` — read-only JSON display primitive (distinct from the `JSONViewer` tab type and from
  the Monaco-based viewer in `editor/`).

## Conventions

- All colors via CSS variables — never hardcoded hex. See [modules/theme](theme.md) and "Theming" in
  [modal-conventions-layout](../guides/modal-conventions-layout.md).
- Stateless or near-stateless (`dropdown open/close`, `input focus` are allowed). Full app state
  never lives here.
- Accessibility is built in at the primitive level (`aria-disabled`, `aria-busy`, focus traps in modals, arrow keys in menus, etc.) so feature views get it for free.
- No `*.controller.tsx` files, because primitives don't have controllers ([decisions/controller-view-pattern](../decisions/controller-view-pattern.md)).

## Import paths

The code is under `primitives/<category>/`. Import from
`@renderer/primitives/<category>/<Name>`. There is no barrel: Biome's `style/noRestrictedImports`
rule blocks an import from `@renderer/components`. The `FeatureVisible` gate is not a primitive. It is in
[featureVisibility/](../decisions/ui-feature-visibility-debloater.md).

## Related

- [renderer-shared-components](renderer-shared-components.md) — the composite/stateful components layer above primitives.
- [modules/theme](theme.md) — the CSS variables primitives read.
- [modal-conventions](../guides/modal-conventions.md): how to build a modal.
