---
title: tailwind-merge reads an unlisted text-N size as a colour and drops one of the pair
type: pitfall
covers:
  - src/renderer/utils/cn.ts @484799cae007
  - src/renderer/features/mongodbQuery/reviewBanner/reviewBanner.view.tsx @ee613978396b
edges:
  - {type: related, target: ../guides/ui-guide.md}
last_verified: 2026-12-22
confidence: high
---
# `cn()` drops a custom text size that it does not know

`cn()` joins the CSS classes of a component. Read this page when a text size or a text colour in the
source does not show on screen, or when you add a text size. `cn` is `cx` from
`class-variance-authority` plus `tailwind-merge`, which resolves conflicts by group and keeps the
last class of each group. It groups by class prefix,
and the custom sizes `text-9` to `text-13` share the prefix `text-` with every text colour. So
`utils/cn.ts` builds its merger with `extendTailwindMerge` and puts those sizes in the built-in
`font-size` group:

```ts
const twMerge = extendTailwindMerge({
  extend: { classGroups: { 'font-size': [{ text: ['9', '10', '11', '12', '13'] }] } }
});
```

**`main.css`'s `@utility text-N` blocks and that array must stay in step.** A size added to the
stylesheet and not to `cn.ts` is read as a colour, and nothing warns.

## What the failure looks like

The class is in the source and not in the DOM, and the element looks almost right: a tab bar at
12px instead of 10px. It fails in both directions:

```tsx
// The size is dropped, and the text takes the inherited size.
cn('px-2 py-1 text-10 font-medium', active ? 'bg-primary text-action-text' : 'text-foreground-tertiary')

// The colour is dropped, and the text takes the ordinary foreground.
cn(button({ size: 'xs' }) /* = '… text-11 …' */, 'text-error')
```

`src/renderer/utils/__tests__/cn.client.test.ts` pins both directions, and the conflicts that must
still resolve: size against size, size against `text-xs`, and colour against colour.
