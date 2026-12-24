---
title: A hue offset cannot know the hue it landed on
type: pitfall
covers:
  - src/renderer/theme/palette.ts @91de096877ab
edges:
  - {type: related, target: a-control-border-at-3to1-is-a-stroke-at-text-contrast.md}
  - {type: related, target: ../modules/theme.md}
  - {type: tested-by, target: ../../tests/rules/renderer/themeContrast.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/theme/__tests__/palette.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# A hue offset cannot know the hue it landed on

This page is about how a theme derives readable colours from one brand colour. Read it before you
change `palette.ts` or add a derived colour. A series palette can be written as a table of `[hueOffset, satAdj, litAdj]` from the brand hue,
where each row's adjustment assumes the hue it lands on:

```ts
[220, 5, 5],   // blue: boost
[95, -5, -7],  // yellow-green: much darker
[55, -10, -8]  // yellow: pull back hard
```

Those assumptions hold for exactly one brand hue. For a brand at hue 153, `+220` lands on
red-orange and `+95` lands on indigo, which then takes a yellow's lightness cut and falls under
WCAG 1.4.11's 3:1 floor.

## The rule

Compensate on the value you produced, not on the instruction you gave. An offset is an input. The
thing that needs correcting is the output, and only the output knows its own hue.

## How `palette.ts` does it

`fitLightness(hue, saturation, target, surfaces)` solves lightness against the theme's own
surfaces. Meaning fixes a token's hue and the register fixes its saturation, so lightness is the
only free variable. No row carries a lightness adjustment. A few BSON type colours ask for a little
less saturation, and `fitLightness` still solves their lightness.

Equal contrast is also the right target for a categorical scale. Series that range widely in
contrast make one shout and another hide, for no reason in the data.

## A seed is not a safe value either

Do not pass the seed brand or a fixed semantic hex straight through. The derived surfaces are
lighter than a hand-written dark one, because `surfacesOf` steps `bgSecondary` away from the
ground by the style's `surfaceStep` and adds a brand tint. A plain red or blue can then fail the
text floor. A fixed lightness shift is no better: on a dark ground, darkening moves toward the
background.

`fitToFloors` (through `atTextFloor`) handles this. `fitToContrast` is its single-floor form.
Both return a colour that already clears the floor untouched. Only lightness moves, away from the
surfaces, and only as far as the floor requires, so the hue and saturation stay the author's.

## Test the derived output, at several hues

The built-in themes are hand-written literals. A custom theme shows `derivePaletteColors` output,
so measuring only the built-ins misses it. `themeContrast.client.test.ts` measures derived themes for
a green, a red, a blue and an amber brand in every style. This is because a table like the one above
can pass for a red brand and fail for the others.

## Related

- [modules/theme](../modules/theme.md): the derivation pipeline this sits in.
- [the brand themes are fitted, not picked](../decisions/the-brand-themes-are-fitted-not-picked.md):
  why the written themes share the same register.
