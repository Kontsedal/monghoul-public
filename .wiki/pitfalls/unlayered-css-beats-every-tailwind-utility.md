---
title: An unlayered rule in base.css beats every Tailwind utility
type: pitfall
covers:
  - src/renderer/assets/base.css @ad12ebade28e
  - src/renderer/assets/main.css @1579cf4fa804
  - src/renderer/components/tree/index.tsx @5e62aeec4d92
edges:
  - {type: related, target: tailwind-merge-eats-the-text-size.md}
  - {type: related, target: ../guides/ui-guide.md}
last_verified: 2026-12-23
confidence: high
---
# An unlayered rule in base.css beats every Tailwind utility

Read this page before you add a rule to `base.css` or `main.css`, or when a Tailwind class does
nothing on screen.

## Symptom

A Tailwind utility is in the source, the class is in the DOM and the rule is in the stylesheet. The
browser renders as if none of it were there. There is no warning and nothing to grep. The code
looks correct, and the only signal is that the UI looks slightly wrong. The typical case is a
`font-medium` or `font-bold` that renders at 400.

## Root cause: cascade layers, not specificity

`main.css` is the entry point and starts with:

```css
@import "tailwindcss";
@import "./base.css";
@import "react-day-picker/style.css";
```

`@import "tailwindcss"` declares `@layer theme, base, components, utilities;` and emits everything it
generates into those layers. `base.css` is imported without a layer, so its rules are unlayered.
Unlayered normal declarations win over layered ones, whatever the specificity. So an unlayered

```css
*, *::before, *::after { font-weight: normal; }
```

outranks `.font-bold` in `@layer utilities`, although `*` has specificity (0,0,0).

## The fix for a reset: put it in `@layer base`

```css
@layer base {
  *, *::before, *::after { box-sizing: border-box; font-weight: normal; }
}
```

`base` comes before `components` and `utilities`, so the reset still normalises anything left
unstyled, and anything that is styled wins. `ul { list-style: none }` is in `@layer base` for the same
reason, so that `list-disc` works.

## How to check it

Reasoning about specificity gives the wrong answer here, so check the built stylesheet:

```sh
bunx vite build
# then, over out/renderer/assets/index-*.css: find the declaration and walk the braces
# to report the innermost enclosing @layer.
```

The minifier rewrites `font-weight: normal` to `font-weight:400`, so grep for both.

## The focus rules stay unlayered, so `outline-none` is inert

`base.css` also holds unlayered focus rules:

```css
*:focus { outline: none; }
*:focus-visible { outline: 1.5px solid color-mix(in srgb, var(--color-border-focus) 60%, transparent); … }
```

So a bare `outline-none` in the renderer is inert in the one state it exists for.

Do not move these rules into `@layer base`. They are the app's keyboard focus indicator, not a reset,
and they should outrank a stray `outline-none` that a component picked up for its resting state.
Demoting them would bring every such class alive and strip the focus ring from those controls, which
is an accessibility regression.

A rule like that takes a carve-out in the same file:

- Inputs already show a border highlight, so they skip the ring.
- A tree or a listbox that points at a row skips the container ring, because the row's cursor is
  visible. A container with no cursor keeps the ring:

```css
[role="tree"][aria-activedescendant]:focus-visible,
[role="listbox"][aria-activedescendant]:focus-visible { outline: none; }
```

- A control that draws its own focus indicator takes `data-own-focus-ring`.
- A dialog that holds the focus itself (`[role="dialog"][tabindex="-1"]`) and the parts of a Monaco
  editor skip the ring.

## Two kinds of fix

A blanket reset that shadows a utility goes into `@layer base`. A rule that does something wrong
gets removed, because in a layer it does the same wrong thing where no utility overrides it. For
example, `*:focus-visible { border-radius: inherit }` overwrites the focused element's radius with
its parent's, so a rounded control turns square while it holds focus. An `outline` follows the
element's rounding on its own. Ask what a broad rule is for before you demote it.

## Constraints

- Do not unwrap the `@layer base` blocks. Put any new blanket reset in one too.
- Any unlayered rule broad enough to shadow a utility has the same trap. `main.css`'s own rules
  (`button:not(:disabled) { cursor: pointer }`, the scrollbar block, the `react-day-picker`
  overrides) are unlayered and deliberately narrow, and they set properties no utility competes
  for. The reduced-motion block sets `animation: none` over utilities such as `animate-spin` on
  purpose.
- `base.css` must be imported after `tailwindcss`. See the order note in `main.css` about
  `--color-*` winning the `:root` cascade.
