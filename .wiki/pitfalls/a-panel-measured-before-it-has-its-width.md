---
title: A panel measured before it has its width
type: pitfall
covers:
  - src/renderer/components/autocompleteInput/index.tsx @1d05c5ac2c68
edges:
  - {type: related, target: an-estimatesize-change-is-invisible-to-the-virtualizer.md}
  - {type: related, target: a-container-query-measures-one-element-and-the-children-obey-another.md}
  - {type: related, target: ../guides/demo-videos-picture.md}
last_verified: 2026-12-22
confidence: high
---

# A panel measured before it has its width

`offsetHeight` answers about the box the element has now, not the box it is about to have. A panel
whose width arrives one render later reports its height at the wrong width. A position computed
from that number is wrong by the difference.

`AutocompleteInput` positions its list from a measurement:

```ts
const actualHeight = dropdownRef.current?.offsetHeight;
const estimatedHeight = Math.min(256, filteredOptions.length * 40 + 8);
const dropdownHeight = actualHeight || estimatedHeight;
```

`dropdownPosition` starts at `{top: 0, left: 0, width: 0}`, and the panel takes its width from it.
Without the rule below, a first open lays the panel out at zero width: every option wraps and the
content runs past `max-h-64`. Then `offsetHeight` reads the 256px cap whatever the list holds. A list
that opens upward then floats far above its field, because `top = rect.top - dropdownHeight - gap`.

## The rule

Give the element the geometry it will have, then measure it. The width is known from the input's
own rect:

```ts
if (dropdownRef.current) dropdownRef.current.style.width = `${rect.width}px`;
const actualHeight = dropdownRef.current?.offsetHeight;
```

Position it in `useLayoutEffect`, not in `useEffect` behind a `setTimeout(0)`. A layout effect
already has a committed DOM, and the delay lets the panel paint once at the position the previous
open left behind.

A short list is the test case. A panel with ten options fills its cap, so a position computed for
the cap is right by accident. The story `ShortListNearBottom` is the case that fails.

## Why no gate sees it

- happy-dom computes no layout, so `offsetHeight` is 0 in a rendered test and the estimate is used.
- `layout:check` cannot see it. For a fixed panel it reports only a box that passes the viewport's
  edge, and a panel that floats far from its field is still inside the viewport.
- `bun run shot` shows the list only while the input holds focus, and no app story focuses one.
  `Marketing/Autocomplete` is Monaco's suggestion widget, a different component.

So only a picture of the open panel shows it, such as a frame of a demo video.
