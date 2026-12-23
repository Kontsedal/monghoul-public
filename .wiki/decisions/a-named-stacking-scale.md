---
title: A floating surface takes a name, not a number
type: decision
covers:
  - src/renderer/assets/main.css @1579cf4fa804
  - src/renderer/workspace/modals/modalSystem.tsx @c4c765337c1b
  - src/renderer/primitives/form/select/useDropdownPosition.ts @f14b9e76d0cc
  - src/renderer/components/menu/useMenuPosition.ts @027b5ce2f88b
  - src/renderer/components/toast/index.tsx @b43e06ce6f00
  - src/renderer/features/tips/index.tsx @4f61ffb39674
  - src/renderer/features/aiActivity/approvalPresence.tsx @3e38ce240f4b
edges:
  - {type: uses, target: ../modules/renderer-shared-components.md}
  - {type: tested-by, target: ../../src/renderer/__tests__/zIndexScale.client.test.ts}
  - {type: tested-by, target: ../../scripts/checks/token-lint.ts}
last_verified: 2026-12-23
confidence: high
---
# A floating surface takes a name, not a number

**Every surface that leaves its own box takes a `--z-*` level from the scale in
`src/renderer/assets/main.css`.** The order of the levels is written down there, once. Markup
reaches them through `@utility` classes such as `z-modal` and `z-popover`.

Read this page before you add a surface that floats over the app, such as a menu, a dialog or a
toast. The trap: a hand-picked `z-index` looks right alone and draws over or under another surface.

## Why names

Hand-picked numbers encode a stacking order that no page states. The only way to place a new surface
is then to find the largest number and add to it. A toast can cover the TipBar and its dismiss
control. A dropdown portalled to `body` can paint under the popover that owns it, which looks like a
positioning bug rather than a paint-order one.

## Which surfaces take a name

**A name is for a surface that is `position: fixed` or portalled to `document.body`.** Those
surfaces share one stacking context, so those are the ones that compete.

**Everything else keeps its number.** A `z-10` on a sticky table header, a `z-30` on an
autocomplete inside its own positioned parent, a `z-20` on the result preview drawer. Each one is
local to an ancestor's stacking context and competes with nothing outside it. A global name would
overstate its reach. No such number is over 1000, and `bun run lint:tokens` fails on one.

## Why the steps are 10 apart

`dropdownZIndexFor` (`primitives/form/select/useDropdownPosition.ts`) derives a value rather than choosing one.
It walks the trigger's ancestors and takes the highest z-index any of them declares. The dropdown
sits one above that, and never under `--z-dropdown`.

A `Select` inside a popover portals its dropdown to `body`. It stops being a descendant of the
surface it belongs to and starts competing with it. The derivation is what makes that case
correct without the popover having to know `Select` exists.

**A derived child has to land inside its parent's band.** With steps of 1 it would land on top of
the next level instead. `zIndexScale.client.test.ts` holds the 10.

That function is also the one place in the app that does ARITHMETIC on a level, so it is the one
place that needs a number rather than a `var()`. It reads `--z-dropdown` at runtime and falls back
to `Z_DROPDOWN_FALLBACK` for happy-dom, which computes no styles. Without the fallback every
rendered test would place a dropdown at 0. The fallback is a second copy of a number, so the test
asserts it still equals what the CSS says.

## A portalled surface with a low number

A surface portalled to `body` with a number from the local range works only because the portal is
late in `body`, so DOM order decides the paint order. Give it a name instead.

## What keeps it from becoming numbers again

`src/renderer/__tests__/zIndexScale.client.test.ts` and `bun run lint:tokens`, which read the source
rather than render. happy-dom computes no styles, so a rendered test cannot compare two z-index
values.

The test holds these claims. It holds the list of names. The values ascend in the order they are
written, the steps leave room for a derived value, and `Select`'s fallback copy matches.
The lint's `z-index` rule holds one more over the whole renderer: **no literal over 1000 appears
outside `main.css`**, as a class, a style, CSS, or CSS text in a string.

The lint reads CSS text in strings too, because a `z-index` inside a `cssText` string is easy to
miss with a search. The column drag scrim and its indicator line (`useTableColumnSizing.ts`) are
both appended to `document.body`. They share `--z-overlay`, and the line paints over the scrim by
DOM order because it is appended second. **That is the one case where DOM order may decide.** A
reader can see the order there, because one function creates both elements a few lines apart.

## The fullscreen result sits under the dialogs

The window-fullscreen result has its own level, `--z-fullscreen` (1990), under every surface a user
opens from it. It must not use `--z-overlay`, the drag scrim's level. That level is above the modals,
so Review Changes opened from the grid would draw behind the result and the user would see nothing.
The scene `Tab Views/Postgresql Edit Review Window` shows the review over it.
