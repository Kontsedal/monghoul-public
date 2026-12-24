---
title: Two font-size scales that agree only at the default theme
type: pitfall
covers:
  - src/renderer/assets/main.css @1579cf4fa804
  - src/renderer/assets/base.css @ad12ebade28e
  - src/renderer/theme/resolver.ts @a213e5cf8257
  - src/shared/theme/defaults.ts @cdb110871537
  - src/renderer/results/components/header/resultHeader.tsx @749e25e69a7c
edges:
  - {type: documented-in, target: ../guides/ui-guide.md}
  - {type: related, target: native-html-vs-shared-primitives.md}
last_verified: 2026-12-23
confidence: high
---

# Two font-size scales, and they agree only at the default theme

The renderer has two families of font-size utility, `text-10` and `text-xs` for example. Read this
page before you pick one. They resolve to the same pixels at the default theme, so a mix of them
looks right. They follow different inputs, so under a custom theme the mix comes apart.

## The two families

**Numeric: `text-9` to `text-13`.** Declared as `@utility` rules in
`assets/main.css` over `--text-9px` … `--text-13px`. The resolver computes each one **from
the theme's base size**: in `themeToCSSVariables` (`resolver.ts`), `basePx = parseInt(sizeBase)` and
`px(N/14) = round(basePx × N/14)`. They set the font size only, and no line-height.

**Tailwind's: `text-xs`, `text-sm`, `text-base`, `text-lg`, `text-xl`, `text-2xl`, `text-3xl`.** The
resolver overwrites Tailwind's own values with the theme's independent size fields
(`themeToCSSVariables`), and also sets a line-height for each. Those fields come from
the `sizes` field of the fonts in `shared/theme/defaults.ts`:

```
xs: '10px'   sm: '12px'   base: '14px'   lg: '16px'   xl: '18px'   2xl: '20px'   3xl: '24px'
```

## The trap

**`text-xs` is 10px in this app, not Tailwind's 12px, and `text-sm` is 12px, not 14px.** The vars
are written with `root.style.setProperty` (`writeThemeVariables` in `resolver.ts`), inline on
`<html>`, so they beat the stylesheet once a theme has applied.

So at the stock 14px base:

| | `text-xs` | `text-10` | `text-sm` | `text-12` |
|---|---|---|---|---|
| px | 10 | 10 | 12 | 12 |
| line-height | 1.35 | inherited | 1.4 | inherited |
| driven by | theme field `sizes.xs` | theme field `sizes.base` | theme field `sizes.sm` | theme field `sizes.base` |

The pairs match on size and differ on line-height. Change the base and they come apart, in either
direction:

- **base 16**: `text-10` → `round(16 × 10/14)` = **11px**, `text-xs` stays **10px**.
- **base 12**: `text-10` → `round(12 × 10/14)` = **9px**, `text-xs` stays **10px**.

A surface built out of both is therefore correct only at one theme, and a row that reads as one size
there can read as two under a custom theme. `text-10` and `text-xs` are not synonyms; they are two
answers to "what should this scale with".

## The rule

**Inside one dense chrome surface, use the numeric family and nothing else**, so the surface moves
as one system with the base size. The doc comment on the type scale in `resultHeader.tsx` carries
the role table for the result panel and is the pattern to copy. The table is: metadata `text-10`, control label
`text-11 font-medium`, chip `text-9 font-bold`, body and cell `text-12`, panel heading
`text-13 font-semibold`.

Use `text-lg` and up only for a display figure, such as the visual view's single result, and for the
heading of a full-page state, such as an empty tab. Those have no small text beside them to match.

**Never hardcode a literal.** A literal `font-size`, inline or in view CSS, cannot follow the
theme. Table cells use `.tv-cell` and `.tv-cell--small`, with `var(--text-12px)` and
`var(--text-11px)`. Do not shrink text with `transform: scale()`: it leaves the scale, and it can go
under the smallest size of the scale.

## How to check a surface

```sh
# Both families and every raw arbitrary value, per file, for one directory.
grep -rno "text-\[[0-9]*px\]\|text-9\b\|text-1[0-3]\b\|text-xs\|text-sm\|text-base\|text-lg" <dir> \
  | awk -F: '{print $1" "$3}' | sort | uniq -c
```

A file listing both `text-xs` and `text-10`, or both `text-sm` and `text-12`, is running both
scales. `text-[Npx]` is always wrong when a token exists.
