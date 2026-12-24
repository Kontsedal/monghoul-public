---
title: A badge's background snaps to pixels and its text does not
type: pitfall
covers:
  - src/renderer/features/footer/footer.view.tsx @ef9b8b58d373
edges:
  - {type: related, target: ../guides/ui-guide.md}
last_verified: 2026-12-22
confidence: high
---
# A badge's background snaps to pixels and its text does not

**A small count badge at a fractional position draws its digit off centre.** Chromium snaps a
box's background to whole device pixels. It draws the text at the box's exact fractional
position. The two disagree by the fraction, and in a 14px circle that is visible. Read this page before you
centre a number in a small filled shape.

## The example

Without a fix, the footer AI pill's pending count (`footer-mcp-pending`) shows its "1" right of
centre. At 130% zoom the gap is about 6 device pixels on the left and 5 on the right.

The badge's layout box is centred. The circle is not where the layout box is: a badge at x 1503.34
paints at 1503. The digit draws at the unsnapped position, so it lands about a third of a pixel to the
right of the painted circle. The fraction comes from the widths of the pills to the badge's right, so it is different in
every window and every theme.

## The fix

`will-change-transform` on the badge. The badge gets its own layer, and the circle and the digit
rasterize on one pixel grid. The horizontal error is then at most half a device pixel at every scale. The digit also loses its ClearType
colour fringes, because Chromium draws text on a transparent layer with greyscale antialiasing.

These fixes do not help:

- `text-box: trim-both cap alphabetic` on an inner block. The trim applies (the box is the cap
  height), but the snapping error is the same.
- `inline-flex` centring with `line-height: 1`. It moves the digit about 1px down at every scale.
- `tabular-nums` or `proportional-nums`. IBM Plex Sans figures are tabular already, and neither
  changes the ink.

A vertical offset of half a device pixel can remain. When the circle and the digit have an odd
and an even pixel height, no box can centre one inside the other.

## How to measure it

Measure the ink against the PAINTED circle, not against the layout box. The layout box is where
the background would be before snapping, so it reports the digit as centred when it is not.

Paint the badge white on black and its parent a flat colour. Take a screenshot at a device scale
factor, and take the bounding boxes of the white pixels and of the non-parent pixels. Calibrate with
a white rectangle the width of the advance box first. If the rectangle also measures off centre, the
error is in the circle, not in the font.
