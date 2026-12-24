---
title: Never use native HTML controls when a shared primitive exists
type: pitfall
covers:
  - src/renderer/primitives/
  - src/renderer/components/
edges:
  - {type: documented-in, target: ../../AGENTS.md}
  - {type: related, target: ../decisions/controller-view-pattern.md}
last_verified: 2026-12-22
confidence: high
---

# Never use native HTML controls when a shared primitive exists

Read this page before you write a control in the renderer. Do not use `<select>`, `<button>`,
`<input type="checkbox">` or `<dialog>` when a styled shared component exists. Use the primitive in
`src/renderer/primitives/` or the component in `src/renderer/components/`.

## Why

- **Themeability.** Every shared component drives off CSS variables (`--color-foreground`, `--color-primary`, etc. — see `src/renderer/theme/`). Native `<select>` rendering is OS-controlled and ignores the user's chosen theme entirely.
- **Accessibility is baked in.** Primitives ship with focus traps, ARIA roles, keyboard navigation (`role="menu"`, arrow keys), `aria-expanded`, `aria-haspopup`, escape-to-close. Reproducing this per call site is how regressions happen.
- **Behavior consistency.** A `Button` with `loading` state shows the same spinner everywhere; a custom button styled with Tailwind classes will diverge.
- **Maintenance.** A change of a control's look touches the primitive and not each call site.

## Available primitives / shared components

| Need | Use |
|---|---|
| Click target | `Button` (primitives) |
| Text / number field | `Input` (primitives/form) — sizes `xs` / `sm` / `md` |
| Single select | `Select` |
| List of typed tags | `TagList` (primitives/form) |
| Checkbox | `Checkbox` |
| On or off setting | `Switch` (primitives/form) |
| Text of several lines | `Textarea` (primitives/form) |
| Modal/dialog | `Modal` + `ModalContent` + `ModalFooter` (workspace/modals/modalSystem + primitives/modal) |
| Dropdown menu | `Menu` (components/menu) |
| Tooltip / info | `InfoTip` (components) |
| Tree (sidebar) | `Tree` (components/tree) |
| Tabs (UI) | `Tabs` (components/tabs) |
| Toast | `Toast` (components/toast) |
| Month and year menus of a date picker | `ThemedMonthsDropdown`, `ThemedYearsDropdown` (components/dayPickerDropdown) |
| Search box | `SearchInput` (primitives/form) |
| Two to four exclusive choices | `SegmentedGroup` (primitives/form) |
| File/dir picker | `FileLocationPicker` (primitives/form) |
| Alert/callout | `AlertBox` (primitives/feedback) |

If the existing primitive doesn't have a variant or size you need, add it to the shared component. Do not build a local one.

## `Input` and `Select` share their size NAMES, and that is a contract

`xs` is `h-6 px-1.5 text-10`, `sm` is `h-7 px-2 text-10`, `md` is `h-9 px-3 text-12`, in both (the
`inputSize` variants of `src/renderer/primitives/form/input/index.tsx`, the `size` variants of
`src/renderer/primitives/form/select/index.tsx`). They are put in the same row constantly, so a name
that resolves to two different heights is a visible bug. The ladder uses one font-size family,
`text-10` and `text-12`, for the reason in [two font-size
scales](two-font-size-scales-that-agree-only-at-the-default-theme.md). Both also take their idle
border from `--color-border-control`, which the theme resolver solves for each theme
(`controlBorderColor` in `src/renderer/theme/colors.ts`). A hand-rolled field with the plain
`--color-border` shows a different border from the dropdown beside it, and is often a pixel or two
off in height too.

A search box that puts its border on a wrapper has its own primitive, `SearchInput`
(`src/renderer/primitives/form/searchInput/`).

**A width goes on `wrapperClassName`, not `className`.** `Input` is a `w-full` div around a `w-full`
field, so `className="w-24"` narrows the field and leaves the div claiming the row.

## How to apply

- Before writing JSX with a native control, check `src/renderer/primitives/` and `src/renderer/components/`.
- If you need a `size` or `variant` that doesn't exist: extend the primitive, then use it.
- For layout inside modals,
  [modal-conventions-components](../guides/modal-conventions-components.md) lists the building
  blocks (`FormSection`, `FormField`, `FormGrid`, `ModalBreadcrumb`, `ModalTabBar`, etc.).
- Import from the specific module path (`@renderer/components/menu`), not from `@renderer/components`: a Biome `noRestrictedImports` rule (`biome.json`) errors on the barrel.

## Related

- [modal-conventions-components](../guides/modal-conventions-components.md): the building blocks of
  a modal. The colour rule is in [modal-conventions-layout](../guides/modal-conventions-layout.md).
- [controller-view-pattern](../decisions/controller-view-pattern.md): how a feature splits its logic
  from its view.
