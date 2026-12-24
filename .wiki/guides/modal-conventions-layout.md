---
title: Modal size, typography and colours
type: guide
covers:
  - src/renderer/workspace/modals/modalSystem.tsx @c4c765337c1b
  - src/renderer/theme/resolver.ts @a213e5cf8257
  - src/shared/theme/defaults.ts @cdb110871537
  - scripts/checks/token-lint.ts @5a26e7022037
edges:
  - {type: part-of, target: modal-conventions.md}
  - {type: related, target: ui-guide.md}
  - {type: related, target: ../decisions/no-width-may-break-the-content.md}
last_verified: 2026-12-23
confidence: high
---

# Modal size, typography and colours

Which width a modal takes, what happens in a narrow window, which text size each role takes and
which colour variable to use. The map of the modal pages is [modal-conventions](modal-conventions.md).

## Theming

All colors must use CSS variables. Never use hardcoded hex values.

| Purpose | Variable |
|---|---|
| Primary text | `var(--color-foreground)` |
| Secondary text | `var(--color-foreground-secondary)` |
| Tertiary/muted text | `var(--color-foreground-tertiary)` |
| Primary background | `var(--color-background)` |
| Secondary background | `var(--color-background-secondary)` |
| Tertiary background | `var(--color-background-tertiary)` |
| Borders (dividers, panels, cards) | `var(--color-border)` |
| A control's edge | `var(--color-border-control)` |
| Hover state | `var(--color-hover)` |
| Accent/primary | `var(--color-primary)` |
| Info callouts | `var(--color-info)` |
| Warnings | `var(--color-warning)` |
| Errors | `var(--color-error)` |
| Success | `var(--color-success)` |

## Sizing

`Modal`'s `size` is a width, not a ceiling, and the scale is ordered. Every step is `w-full` with
a gutter, so the same modal is the same width every time it opens.

| `size` | max width | for |
|---|---|---|
| `sm` | 448px | short prompts, such as Create Collection, Create Database, Rename Panel, the confirm and password dialogs |
| `md` | 672px | standard forms, such as Rename Collection, the imports and exports, Create Index, Report Issue, Create User, Create Role |
| `lg` | 896px | editors and tabbed forms, such as Connection, Schema, Generate Data, AI Access, Validation Rules, Review Changes |
| `xl` | 1152px | workspaces: Operation Logs, AI Activity, Document Diff |

**A form does not become a workspace by having a lot of fields.** Create User and Create Role are
one column of `size="sm"` inputs, so both are `md`. Their widest children stop at two columns
(`resourcePicker.tsx`'s `FormRow` and `groupedCheckList`'s `sm:grid-cols-2`), so more width only
lengthens the line between a group's name and its chevron.
The `Modals/Edit Role Action Filter` story shows that the longest action name fits.

### Below the modal floor

In a narrow window every step is the window less its edge, so `size` stops deciding anything. The rule for that width is one rule, and it lives in
`Modal` and the form primitives, never in one modal:

- **The edge gets smaller.** `Modal` draws a 16px edge on each side, and 8px below a 25rem
  (400px) window. A 280px window gives a 264px dialog. The container query measures the dialog's
  content box, inside its 1px border, so the form stacks below a 418px window. The edge changes
  only where the form has stacked already, so no width stacks it and then unstacks it.
- **The dialog is the `modal` container.** Its class is `@container/modal`, and the floor is
  `--container-modal-floor` (24rem) in `src/renderer/assets/main.css`. A form primitive asks
  `@max-modal-floor/modal:`, so the rule holds in every modal at once. 24rem is under the `sm`
  step's 448px, so no modal reaches the floor at its own width.
- **Below the floor the form rows stack.** An inline `FormField` puts its label above its input.
  No modal uses an inline `FormField` yet.
  A `FormRow` wraps: each `FormRowField` takes a full line, and the small controls go on the line
  under the fields. Every input is then full width, and nothing scrolls sideways.

So a row of controls in a modal is a `FormRow`, not a hand-written `flex` or `grid-cols-2`. Create
Index's field rows are an example. A `FormRow` outside a modal never wraps, because no `modal` container is around it.
`FormGrid` already stacks under its `md` breakpoint, which is above every window that reaches the
floor.

A step is never `w-auto`: an auto width follows the longest line of text, so two similar modals
render at different widths. `src/renderer/workspace/modals/__tests__/modalSystem.client.test.tsx`
pins the order of the steps and the absence of `w-auto`.

Never set a height or a `max-height` in a modal body. The dialog is a flex column with its own
`max-h-[calc(100vh-6rem)]`. So `flex-1 min-h-0`, which `ModalContent` has, derives the space
that is left. A hand-computed height for the chrome goes stale when the header gains a subtitle,
and it costs height to a modal whose chrome is shorter than the guess. A modal that must fill the
height, such as Operation Logs, passes `fullHeight` to `Modal`.

## Typography

A modal takes its text from four sizes, and **two of them do not render at the pixel value Tailwind
gives them.** At the stock 14px base:

| Class | Renders | Where the number comes from |
|---|---|---|
| `text-10` | 10px | `round(base × 10/14)` — moves with the theme's BASE (`src/renderer/theme/resolver.ts`) |
| `text-11` | 11px | `round(base × 11/14)` — same |
| `text-xs` | **10px**, not Tailwind's 12px | the theme's own `sizes.xs` field, copied through verbatim (defaults in `src/shared/theme/defaults.ts`) |
| `text-sm` | **12px**, not Tailwind's 14px | the theme's own `sizes.sm` field, same |

The two families are not interchangeable even where they coincide. At 14px `text-xs` and `text-10` are both 10px. At a 16px
base `text-10` becomes 11px while `text-xs` stays 10px, and at 12px they cross the other way. So
mixing them inside one row looks right at the stock base and wrong at another base. That is why the
table below assigns roles and not pixels.

Each role takes exactly one of them.

| Role | Treatment | Supplied by |
|---|---|---|
| Modal title | `text-sm font-semibold` | `Modal` |
| Section heading | `text-10 font-mono uppercase`, no tracking | `FormSection` |
| Field label | `text-xs font-medium` on `--color-foreground-tertiary` | `FormField`, `Input`, `Select` |
| Description / help text | `text-xs` on `--color-foreground-tertiary` | `FormField` |
| Breadcrumb | `text-xs` | `ModalBreadcrumb` |
| Alert body | `text-xs` | `AlertBox` |
| Empty state | `text-xs` | the view |
| Chrome — chips, badges, keyboard hints, dense list captions | `text-10` / `text-11` | the view |
| Buttons | `size="sm"` (28px) | `Button` |
| Icons in buttons | `size={14}` with `className="inline mr-1"` | the view |
| Icons in a section heading | `size={13}` on `--color-foreground-tertiary` | `FormSection`, `Disclosure` |

Rules:

- **Prose is never smaller than `text-xs`.** Help text, descriptions, empty states and field
  labels are read, not scanned; `text-10` is for a chip or a keyboard hint.
- **Never an arbitrary size.** No `text-[9px]`, no inline `fontSize`. A Monaco `options={{
  fontSize }}` bag is that library's API and is exempt.
  The `modal-font-size` rule of `bun run lint:tokens` (`scripts/checks/token-lint.ts`) holds both.
- **`text-11` is the dense-chrome tier**, and it is used consistently *within* a modal or not at
  all. Operation Logs and AI Activity are tabular surfaces built on it throughout, which is why
  they keep it.
- **Small labels are cased by what the text IS**, per `ui-guide.md`. A heading above a group
  takes `uppercase` with **no tracking**. A label naming one value is Capitalized with no
  transform. Data, identifiers and user input get no transform at all.
  The `caps-tracking` rule of `bun run lint:tokens` bans the letter-spaced pair at any step
  (`tracking-wide`, `-wider` and `-widest`) outside a listed badge.

**The alert body is `text-xs`, not `text-sm`.** At `text-sm` the advisory note about a control
outranks the control's own label.
