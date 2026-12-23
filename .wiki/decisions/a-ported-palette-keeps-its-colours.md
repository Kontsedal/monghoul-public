---
title: A ported palette keeps its colours
type: decision
covers:
  - src/shared/theme/defaults.ts @cdb110871537
edges:
  - {type: related, target: the-brand-themes-are-fitted-not-picked.md}
  - {type: related, target: ../modules/theme.md}
  - {type: tested-by, target: ../../tests/rules/renderer/themeContrast.client.test.ts}
last_verified: 2026-12-23
confidence: high
---

# A ported palette keeps its colours

Monghoul ships written themes, whose colours are listed by hand, and it derives a custom theme from
a few colours. Some written themes copy a published palette, such as Catppuccin Mocha. This page
says which of them may be adjusted for contrast. Read it before you change a theme's colours.

## The problem

A **derived** theme gives every BSON type label 4.5:1 on both content surfaces, and a **written**
theme must do the same. The four absence types (`null`, `undefined`, `minKey`, `maxKey`) share one
colour in every theme and are the most common to fail. `deriveMongoTypeColors` solves them with
`fitLightness`.

## The decision

**Fit every written theme except the two that keep a published palette as ported.** Nord Aurora is
a port too, and it is fitted; see [Nord Aurora is fitted](#nord-aurora-is-fitted).

Rose Pine and Catppuccin Mocha stay as ported. Their colours are not this product's to change. A
theme named after someone else's palette and then adjusted is no longer that palette, and a user who
picks it is asking for the original. `PORTED_PALETTES` in the test names them by id, so a new
exemption is a visible edit.

## How the themes were fitted

Each failing colour keeps its **hue and its saturation** and moves only its **lightness**, away
from the theme's own surfaces. It stops at the first value that clears. That is the rule
`fitLightness` already follows. The default style's targets are 4.6 on a light ground and 4.8 on a dark one.

## What a fit can break, and what bounds it

**Collapsing two type colours onto one.** The same constraint `keeps every chart series distinct`
records for the charts. Ink and Paper are the risky pair: they are monochrome ramps carrying exactly
two type colours between them, one for every value type and one for absence. So raising the absence
grey walks it towards the only other colour in the map. Distinctness cannot be asserted type by
type, because sharing is deliberate everywhere. `long`, `int32`, `double` and `decimal128` are one
colour on purpose in every polychrome theme. What may never happen is **absence landing on a
value**, and that is the assertion.

**Absence starting to shout.** A `null` raised to the floor stops reading as absence if it goes
past the values around it. "Quieter than every value type" does not hold: in Monghoul Dark, `null`
has more contrast than `boolean`. So the bound is the loudest colour in the map, and every theme
clears it.

## Nord Aurora is fitted

Nord is fitted because its ported colours are hard to read in a PostgreSQL grid: Nord's darkest
blue, `#5e81ac`, gives numbers 2.14:1 on a hovered row.

- **Nord's colours keep their hue.** A lift of the lightness alone was rejected because it turns
  them pastel (numbers at `#b4c4d8`, close to the text and to `null`). So each one keeps its hue and
  its chroma. Its lightness rises to the floor on the hovered row: numbers `#9ec1ec`, strings
  `#acc795`, dates `#8ec6d6`, absence the theme's own `foregroundTertiary`, `#b4bcca`. The JSON
  view uses the same colours. The tree's expander has a lift of its own, to 3:1 on the hovered row.
- **The floor covers the grid's rows.** A value sits on the grid's plain, alternate and hovered
  rows, and the hovered row is the lightest in a dark theme. `themeContrast.client.test.ts` asserts
  all three rows for the type colours, and the plain and alternate rows for the JSON view's colours.

## Related

- [the-brand-themes-are-fitted-not-picked](the-brand-themes-are-fitted-not-picked.md) — the
  derivation this brings the written themes up to.
- [modules/theme](../modules/theme.md) — the pipeline.
