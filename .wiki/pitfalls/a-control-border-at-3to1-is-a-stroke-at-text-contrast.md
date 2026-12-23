---
title: A control border at 3:1 is a stroke at text contrast
type: pitfall
covers:
  - src/renderer/assets/base.css @ad12ebade28e
  - src/renderer/primitives/form/searchInput/index.tsx @b3fbdf08369a
  - src/renderer/features/sidebar/sidebar.view.tsx @287dbc0b53c4
edges:
  - {type: related, target: native-html-vs-shared-primitives.md}
  - {type: related, target: biome-a11y-rules-and-their-blind-spots.md}
  - {type: tested-by, target: ../../tests/rules/renderer/themeContrast.client.test.ts}
last_verified: 2026-12-23
confidence: high
---

# A control border at 3:1 is a stroke at text contrast

WCAG 1.4.11 wants 3:1 for a control's boundary, and plain `--color-border` is under that against
the surfaces it sits on. So controls take `--color-border-control`. `resolver.ts` solves it for
each theme with `controlBorderColor` (`src/renderer/theme/colors.ts`): it walks the theme's border
toward its foreground until the blend clears the target on the control's fill. The mix in
`src/renderer/assets/base.css` is only the fallback before a theme is applied.

The trap: a solved border is still a bright 1px line. A box that stands alone in a quiet surface
reads as the loudest thing on the screen. Read this page before you change the border of a form
control.

## Which controls need the strong border

1.4.11 covers a boundary only when the boundary is the sole means of identifying the control.

- `Input`, `Textarea` and `Select` have nothing but their box. Do not soften their idle border to
  `--color-border`: that puts them under the floor in every theme.
- `SearchInput` always draws a magnifier (`src/renderer/primitives/form/searchInput/index.tsx`) in
  `foreground-tertiary`, which the contrast gate holds at 4.5:1 on every surface. The glyph
  identifies the field, so its border is free to be a hairline.

`boxed` is `SearchInput`'s default variant, because a filter box beside a dropdown lines up with it.
The sidebar filter is `variant="quiet"` (`src/renderer/features/sidebar/sidebar.view.tsx`): it is
the only control in the sidebar, so it has nothing to line up with, and its focus state still goes
to `primary`. Do not raise it to `border-control` "for accessibility".

A fixed intermediate mix of border and foreground was rejected: it clears no threshold, so it is
only less loud, with nothing behind the value. Either the boundary carries identification and needs
the solved target, or a glyph carries it and the border matches the dividers around it.

## A dark theme takes a softer target

A light line on a dark ground glows. So `controlBorderColor` solves to
`CONTROL_BORDER_TARGET_DARK`, 2.3:1, on a dark fill, and to 3.5:1 on a light one. The value 2.3
comes from a comparison of 3.5, 3.0 and 2.3 by eye on one screen.

2.3:1 is under 1.4.11's 3:1, and that is a decision. Do not raise it without a new comparison by
eye. A dark field is also identified by its fill, its label and its focus ring, which keeps the
primary colour. `themeContrast.client.test.ts` holds each kind of theme to its own floor.
