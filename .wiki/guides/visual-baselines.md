---
title: Visual baselines, the check that compares Storybook scenes with saved pictures
type: guide
covers:
  - scripts/storybook/visual-check.ts @a528ec6581d3
  - scripts/lib/browser/pixelDiff.ts @92af4ccc2a55
  - tests/visual/set.ts @4551c9f4b3f8
  - tests/visual/baselines/
  - scripts/lib/browser/cdp.ts @0eb6b747893c
edges:
  - {type: uses, target: story-catalog.md}
  - {type: related, target: ../decisions/playwright-drives-the-video-harness.md}
  - {type: related, target: ../decisions/no-width-may-break-the-content.md}
  - {type: related, target: scene-stills.md}
last_verified: 2026-12-24
confidence: high
---
# Visual baselines

`bun run visual:check` compares a set of Storybook scenes with committed pictures, so an
unplanned change of the look fails. This page says how to run it, what the set may hold and what to do when
it is red. The set is in `tests/visual/set.ts`, and the pictures are in `tests/visual/baselines/`.

The trap: a baseline of something that moves by itself, such as a clock, is red with no change in the
code. Mask it or leave the scene out.

```bash
bun run visual:check                        # every entry in tests/visual/set.ts
bun run visual:check marketing--hero        # one, or any id substring
bun run visual:check --accept               # rewrite the baselines from what renders now
bun run visual:check --accept marketing--charts   # re-accept one entry
```

**It answers one question: did the appearance change, and was the change on purpose?** It captures
each listed story and compares it against a committed PNG. It fails when more than a tolerance of
the pixels moved.

## What the other checks do not cover

`bun run shot` takes a picture and a person looks at it, so it reports nothing on its own. `bun run
layout:check` measures geometry: overflow, a clipped ellipsis, two boxes on top of each other.
Between them sits everything that is visible and correct-by-geometry. A retoned palette, a border
that lost its colour, a shadow that came back, a control that moved four pixels. All of those can
pass every other gate in this repo.

Rendered chart colors are one case. A change to how the series colors are derived can leave one
series faint in every custom theme, and a picture of a chart shows it. `marketing--charts` and
`marketing--chart-grid` are in the set for that reason.

## The limits

**The per-channel threshold is 8**, in `scripts/lib/browser/pixelDiff.ts`. PNG is lossless, so an identical
render gives identical bytes and this could be zero. It is 8 because two Chromium builds antialias
text a shade apart, and a shade the eye cannot see is not worth a red run.

**The per-entry tolerance is 0.05%**, about 512 pixels of a 1280x800 window. A moved one-pixel
border on a modal is several thousand pixels and a re-shaded chart series is more, so the tolerance
is far below anything worth catching. Raise one entry's `tolerance` only with a written reason: a
tolerance wide enough to hide a moved control is a gate that reports nothing.

**The capture is 1280x800 at scale 1.** An entry can name its own `viewport`: the chart grid needs
1680x1000, because ECharts draws nothing in a panel that is too small. A 2x baseline is four times
the bytes for the same answer.
`bun run shot` writes 2x because the website publishes those files. Nothing publishes these.

## What may not go in the set

**Anything whose content moves on its own.** A pixel gate is only as useful as it is quiet, and one
flaky entry teaches the team to ignore a red run. The comment at the top of `tests/visual/set.ts`
names what is out and why:

- **Live numbers.** `movingServerStatus()` gives other numbers at each read.
- **A countdown.** `PENDING_APPROVALS` takes `expiresAt` from `Date.now()`.
- **Relative times**, such as "3 minutes ago" from a fixed date.
- **Today's date.** The anchored editor's `Calendar` scene is out, because the month grid marks today.
  The editor's sheet is in the set, with its calendar masked.
- **An answer that arrives after the mount.** The update button of the app menu is masked, and its
  drawer stays in the set.

The scenes that are out still get `bun run shot` and `bun run layout:check`.

The set is a list and not every story. It holds the scenes the website publishes, the result
views, two MongoDB plans, the surfaces that carry the most layout, and the design scenes of the
anchored editor (`Components/Anchored Editor`).

## Masks

A masked element is hidden with `visibility: hidden` before the capture, so it keeps its space and
loses its pixels. `display: none` would reflow everything after it, and the baseline would then be
a picture of a layout the app never shows.

**One mask is on every whole-app entry: the version stamp in the status bar.**
`appInfo.view.tsx` carries `data-testid="footer-app-version"` for it. The version is the one string
in the interface that changes on a release with nothing else moving. An unmasked baseline would
break for every scene at once on the next `bun run bump`. Masking the whole button instead would
drop the gear and the label out of cover. A component scene draws no status bar, so its entry
says `component: true` and masks only the selectors it names. A component entry with no mask of its
own masks nothing, and the check below does not apply to it.

## What fails, though it looks like it should be skipped

Each of these is a way a gate goes quietly green over something it no longer checks.

- **A missing baseline.** A gate that seeds itself passes the first time it sees a regression.
  Accept it by hand: `bun run visual:check --accept <id>`.
- **A set entry with no story in the index.** The story was renamed and the entry now matches
  nothing. Fix `tests/visual/set.ts`.
- **A baseline on disk no entry claims.** The same rename, from the other side.
- **An entry whose masks matched nothing.** This is how a baseline quietly becomes wrong. The version
  stamp's selector stops matching, nothing masks it, and the accepted baseline carries a string
  that changes on the next release. It also catches a Storybook dev server on the port serving a
  module graph from before the attribute existed. The check counts all masks of an entry together, so
  a second mask that stops matching beside the version stamp is not reported.

## When a run is red

Look at the diff before you accept anything. `out/visual/<id>.diff.png` is the new render dimmed to
35%, with every changed pixel in magenta, so the marks have somewhere to be. The new render itself
is written beside it as `out/visual/<id>.actual.png`. Magenta because no theme in this app draws
it.

Then re-accept the entries whose change you intended, one id at a time. `--accept` with no filter
rewrites every baseline, which is the wrong move on a run where one of them is a real regression.

## Why it does not use Playwright

It captures and compares, and it drives nothing. The reasons, and why only the Storybook scenes can be
a gate, are on [playwright-drives-the-video-harness](../decisions/playwright-drives-the-video-harness.md#where-the-other-tools-fall).

## Requirements

A Chromium the machine already has, which `scripts/lib/browser/cdp.ts` finds, and Windows. The
baselines were recorded there, and fonts and text rendering differ on Linux. `CdpPage.open` pins
the time zone to UTC and the system colour scheme to dark, so a picture does not depend on the
machine's settings. `launchBrowser` turns the coloured text smoothing off, because Chrome chooses it
for each layer and a popover's text could then come out in two ways. CI runs the check on
Windows after a merge into `main`, for information only. The script
uses the Storybook on port 6006 only when it serves this checkout, and else starts its own on a
free port. Its browser is its own, so it can run beside `bun run shot` or `bun run layout:check`.
[story-catalog.md](story-catalog.md) says how the harness keeps runs apart. Run `bun run check` first: Vite serves the last
module that compiled, so a run on a broken tree compares against stale pixels.
