---
title: Playwright drives the video tool, and the screenshot tools keep a small CDP client
type: decision
covers:
  - scripts/video/record-video.ts @98bb2d863222
  - scripts/lib/video/stage.ts @365cea245c0b
  - scripts/lib/browser/cdp.ts @0eb6b747893c
  - scripts/video/scene-shot.ts @2e30f0c22a8b
  - scripts/storybook/visual-check.ts @a528ec6581d3
edges:
  - {type: related, target: ../guides/demo-videos.md}
  - {type: related, target: ../guides/story-catalog.md}
  - {type: related, target: ../guides/scene-stills.md}
  - {type: related, target: ../guides/visual-baselines.md}
last_verified: 2026-12-25
confidence: high
---
# Playwright drives the video tool, and the screenshot tools keep a small CDP client

The repository has two ways to control a browser, on purpose. `bun run video`, which records the
demo videos, uses Playwright and its bundled Chromium. `bun run shot` and `bun run layout:check` use
a small client for the Chrome DevTools Protocol (CDP), `scripts/lib/browser/cdp.ts`. Read this page
before you add a tool that needs a browser, or before you move one of these to the other driver.

## Why the video harness needs Playwright

`scripts/lib/browser/cdp.ts` serves screenshots: "render a story, hand me a PNG" is one CDP command
plus 150 lines of plumbing, against a browser the machine already has. A video harness does not take
a picture. It **drives**: forty clicks and several hundred keystrokes per take, each one aimed at an
element that has to exist first. That needs a selector engine, auto-waiting, and real input dispatch
with `clickCount`, modifiers and wheel deltas. Writing those against raw CDP would repeat most of
Playwright's work, with more bugs.

Playwright also brings `recordVideo`, and a `--headed` mode that makes authoring a scene possible.

## The install cost

Playwright is a large devDependency and a browser download of about 310 MB. That cost is accepted:
it is paid once on a developer machine that already holds a Rust toolchain and three package
managers. Playwright's own pinned Chromium makes takes reproducible in a way "whatever Edge is
installed" cannot.

## Why the CDP client stays

Playwright would not improve the tools that use it. `storybook-shot.ts` and `layout-check.ts`
capture and measure, they do not drive, and they run on every UI change. On Playwright they would
give the same pictures, and the visual check that runs most often would need a 300 MB dependency.
Both start Storybook through `scripts/lib/browser/storybookHarness.ts`. The video harness takes only
two process helpers from that file.

The rule for a new tool: **capture and measure over CDP; drive over Playwright.**

## What was rejected

- **One driver for everything.** Either direction costs a rewrite and gives only consistency.
- **Playwright without its browser** (`channel: 'msedge'`, reusing `findBrowser()`). It answers the
  size objection, but the download cost is accepted. It also trades reproducibility for the smaller
  size: a take recorded against whatever Edge shipped that month is not a take anyone can reproduce.
- **`@playwright/test` rather than `playwright`.** The runner brings fixtures, config discovery and
  a reporter, none of which a CLI that records videos has any use for.

## Where the other tools fall

The line puts the two screenshot tools on opposite sides.

**`bun run scene:shot` drives, so it uses Playwright.** Opening a modal, running a query and
selecting two rows is the same work a scene does on film. It IS the video harness with the recorder
off: `openStage` takes `record: false`, which drops `recordVideo` and the drawn cursor and changes
nothing else. `bun run shot` cannot reach any of that, because a story is a state and not a
sequence. See [../guides/scene-stills.md](../guides/scene-stills.md).

**`bun run visual:check` measures, so it uses CDP.** It compares each story against a committed PNG.
It navigates, waits on gates this repo already wrote, and captures, and none of those is a thing
Playwright does better. It shares `storybookHarness.ts` with the two tools beside it. See
[../guides/visual-baselines.md](../guides/visual-baselines.md).

**Asserting is no reason to use Playwright.** `visual:check` and `layout:check` both assert over
CDP. A tool needs Playwright when it drives the app or needs real data, as `scene:shot` does.

**Determinism decides which tool may be a gate.** A baseline has to be reproducible, and only the
Storybook mock world is. The real app carries query latency, live server stats and document order,
so `scene:shot` is not a gate.

`sharp` decodes a PNG to raw RGBA in one call, so the pixel comparison is a loop and a threshold
rather than one more dependency.
