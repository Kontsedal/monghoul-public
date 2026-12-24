---
title: A flex item's children are not flex items
type: pitfall
covers:
  - src/renderer/primitives/form/button/index.tsx @0321afd9b6d8
edges:
  - {type: related, target: ../modules/renderer-primitives.md}
  - {type: related, target: ../guides/ui-guide.md}
last_verified: 2026-12-22
confidence: high
---
# A flex item's children are not flex items

**Wrapping the children of a flex container changes how they lay out.** That holds even when the
wrapper is invisible. `Button` dims its label while loading by putting the children in a `<span>`. A
plain span there breaks each button that passes an icon and a label into two lines. Read this page
before you wrap the children of a flex or grid container.

## The symptom

With a plain span, Report Issue's Download button shows the download arrow stacked above
"Collecting...", with the spinner beside the pair. The log viewer's bulk Delete does the same at
`xs`.

Both call sites pass two children:

```tsx
<Button loading={exporting} size="sm" className="w-full">
  <MdFileDownload size={14} />
  {exporting ? 'Collecting...' : 'Download Diagnostics'}
</Button>
```

## Why

Tailwind's preflight sets `svg { display: block }`.

In the ordinary branch that costs nothing. The icon is a direct child of an `inline-flex` button,
so it is a FLEX ITEM, and a flex item's `display` is blockified by the layout it is in. `block`
against `inline-block` stops mattering.

The loading branch wraps both children so one `opacity-75` can dim them together. A plain `<span>`
is a block box once it becomes a flex item. Its children are then in a BLOCK formatting context.
There `display: block` on the icon means what it says: the icon takes a line, and the label goes
into an anonymous block under it.

`whitespace-nowrap` on the button does not help, because no text wraps. The icon takes a whole line
for itself.

The label then stacks on two lines, so the button grows. At size `xs` the span is 27px tall in a 24px
button. The `inline-flex` wrapper is 15px tall, because it holds one line.

## The fix

```tsx
<span className="inline-flex items-center gap-[inherit] opacity-75">{children}</span>
```

Use `gap-[inherit]` and do not repeat the sizes. The button's own `gap` comes from its size variant,
so taking it keeps the icon-to-label rhythm the same whether or not the button is loading. `gap`
does not inherit on its own.

## What can catch it

A story with one string child cannot show the defect, because there is no block box to break the
line. `Loading` in `button.stories.tsx` is `children: 'Saving...'`, so it is such a story.
`LoadingWithIcon` shows the defect, at all three sizes.

happy-dom computes no styles, so no rendered test can see it. `button.client.test.tsx` checks the
class that produces the layout, and it fails when the wrapper is a plain span.
`primitiveTypeLadder.client.test.ts` checks classes for the same reason.

## The general rule

Wrapping the children of a flex or grid container moves them into a different formatting context.
That is true whatever the reason was: dimming, a tooltip, a conditional fragment. Give the wrapper
the display the parent was providing. Without it, a style change is also a layout change.
