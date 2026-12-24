---
title: A rect measured mid-animation is scaled
type: pitfall
covers:
  - src/renderer/components/menu/useMenuPosition.ts @027b5ce2f88b
  - src/renderer/components/menu/menuPosition.ts @925f3f8f1ba9
  - src/renderer/assets/main.css @1579cf4fa804
edges:
  - {type: related, target: a-panel-measured-before-it-has-its-width.md}
  - {type: related, target: ../decisions/no-width-may-break-the-content.md}
last_verified: 2026-12-22
confidence: high
---

# A rect measured mid-animation is scaled

`getBoundingClientRect` includes the element's transforms. `offsetWidth` and `offsetHeight` do
not. An element that animates in with a `scale()` reports a smaller rect than the box it will
have, and a position computed from that rect is wrong by the difference. Read this page before you measure
an element to place it.

`Menu` clamps a context menu into the window from the menu's own size. It measures on the frame
after the menu opens, which is the first frame of `animate-context-menu-in` at `scale(0.95)`
(`assets/main.css`). A rect there is 5% too small, so a menu clamped against the right or bottom
edge ends 5% of its size past the 8px margin it should keep. A menu taller than 160px then passes
the window edge, and its last row is cut off.

## The fix

`getContextMenuPosition` reads `offsetWidth` and `offsetHeight`, the layout size, which a
transform never changes. `menuPositioning.client.test.tsx` fakes the rect at 95% and the layout size
at 100%, so a clamp that reads the rect fails.

When you measure an element to place it, ask whether it can be mid-transition. If it can, read the
layout size.

happy-dom runs no animation, so a test that fakes `getBoundingClientRect` at the full size passes
whichever number the code reads. Fake the two sizes apart, as that test does.
