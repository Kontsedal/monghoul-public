---
title: A screenshot shows that a view looks wrong, not why
type: pitfall
covers: []
edges:
  - {type: related, target: ../guides/story-catalog.md}
  - {type: related, target: ../guides/ui-guide.md}
  - {type: related, target: tests-that-cannot-fail.md}
last_verified: 2026-12-22
confidence: high
---

# A screenshot shows that a view looks wrong, not why

A screenshot is good evidence that something looks wrong, and poor evidence of the cause. A
finding that names a cause from a picture alone is a guess.

## What pictures get wrong

- A colour read from a downscaled image. A light sidebar can look dark, amber and red can look like
  one red, and completion rows that carry different icon kinds can look the same.
- A disabled control read as a weak one. A disabled primary button looks like an enabled secondary
  one.
- A scroll viewport read as clipping. A cut-off tab title at the edge of a strip that scrolls is
  the next tab, not a clip.
- A bad fixture read as the product. One stale array in the Storybook fixtures, such as tree IDs in
  the wrong encoding, makes every full-app scene look wrong in the same way.

## How to avoid it

1. Use the pictures to find candidates: "this looks wrong".
2. Before you write down a cause or a fix, open the component and its story, and read the code that
   draws the thing. Check the state: is the control disabled, selected, or cut by a scroll edge?
3. Check the fixture behind the scene when many scenes show the same oddity.
4. Look at a changed control at native resolution, not in a downscaled full-window shot.
   [story-catalog](../guides/story-catalog.md) shows how to crop one.

Both passes are needed. The picture finds what a reader of the code does not notice, and the source
shows why. The source pass also finds behaviour defects that no picture can show.
