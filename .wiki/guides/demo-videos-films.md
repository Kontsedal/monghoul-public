---
title: Demo videos: films of several segments
type: guide
covers:
  - scripts/lib/video/films.ts @54f305c0b708
  - scripts/video/stitch-film.ts @d9b3198773ac
  - scripts/lib/video/scenes/showcase/
edges:
  - {type: part-of, target: demo-videos.md}
last_verified: 2026-12-22
confidence: high
---

# Demo videos: films of several segments

Read this page before you record a video made of several scenes. It says how segments join, where a cut
may go and how a film follows a reference. The map of the video pages is [demo-videos](demo-videos.md).

## Films: several segments, one video

`bun run film showcase` joins recorded scenes into one delivered file. `scripts/lib/video/films.ts`
names which scenes, in which order.

**Why the hero is recorded in pieces.** Nothing in `act()` is transactional. A take writes to
MongoDB, opens tabs, moves panels and saves favourites and themes into SQLite. So a step that fails
two minutes in cannot be retried from where it stopped, and the whole take is lost. With
segments, a failure costs one of them.

**Where a cut goes.** Not wherever the runtime got long. A segment ends where the film changes
subject, and the next one arranges the state the previous one finished in. Two rules follow from
that:

- **An arranged query tab has no RESULT, and that decides where every cut goes.** The auto-run kick
  in `queryTab.bridge.ts` is gated behind `consumeFreshTab`, which only the renderer's own open
  marks. So a tab created over tRPC shows its code and an empty grid. A cut that lands while a
  result is on screen therefore shows a populated grid blink to `Run a query to see results` before
  anything is clicked. That is the first thing a viewer notices. Opening the next segment with a Run does NOT fix it. The blink
  happens before the run, at the cut.
  **Cut where the picture is one `arrange` can rebuild.** A **markdown** tab qualifies, because it
  renders entirely from its content. So does a tab that loads its own data, such as a **cluster
  monitor**, which polls, or a scanned Database Map. `showcase` cuts on a full-width monitor. That is also why `showcase-explore` OPENS the
  monitor at its end rather than `showcase-work` opening it at its start.
  **A split panel cannot be cut on at all** once either half holds a query result. So the film has
  two segments. Everything from the pipeline to the saved theme is one take, because every frame in
  it has a result on screen somewhere.
  **A monitor at a cut needs history on both sides.** A fresh page's monitor has no samples, so a
  segment that opens on one shows every number at 0 and every sparkline flat for its first
  second, then jumps. The cut reads as the monitor restarting. `showcase-work` sets `settleMs:
  9000`, which is pre-roll the encoder trims. So the monitor has about the history segment 1's
  had. Both segments run the same `showcase/load.ts` traffic, so the query rate does not jump at
  the cut.
  **Record the two segments back to back, in film order.** The monitor prints the server's
  uptime, so the gap between the takes shows as an uptime jump at the cut.
  `bun run video showcase-explore --seed … && bun run video showcase-work --seed …` keeps it
  small.
  Match the PANEL as well as the tab: `tab.addClusterMonitor` takes a `panelId`. Without it the
  tab lands in whichever panel is active, which can be the other side of the window across a cut.
- **`chapters.json` is measured against the DELIVERED segment**, lead-in added and pre-roll already
  trimmed. So a beat's place in the film is its own `atSec` plus the delivered durations in front of
  it. `stitch-film.ts` recovers each segment's trim by subtracting its delivered duration from its
  master's, rather than storing a second copy of a number `encode.ts` already decided.

The join encodes once from the masters through ffmpeg's concat FILTER, not by concatenating the
finished MP4s. That would compress the picture twice.

### A scene that follows a reference

The showcase's lookup beats follow these rules:

- **Each segment scans in `arrange`.** A take boots a fresh sidecar with an empty SQLite, so the
  scan of the take before is gone, and without one an id in a result is plain text.
  `showcase/workspace.ts` runs `databaseMap.startScan`, polls `databaseMap.get` until the scan
  ends, and throws unless the references the film follows are Verified. A Likely reference gets
  no link, and a take that waits for a link that is not drawn fails a minute in.
- **Scan after `analyzeSchema`.** A scan saves a collection's schema with `onlyIfLarger`, so the larger
  schemas that the completions come from stay.
- **A link is drawn only under the pointer or on a selected row** (`.tv-ref-link`, no test id).
  Hover the cell first, as a person's hand does, then click the link inside it. A link inside a
  peek is always drawn.
- **A peek opens to the right when it fits, else to the left, else against the window's right edge**
  (`placement` in `referencePeek.tsx`). A chain of more than two peeks overlaps the first, so film two
  peeks per chain.
- **The Database Map fits again when its panel grows, so widen the panel, not the zoom.**
  The sidebar, the map's rail and its inspector leave a narrow canvas and small boxes. Ctrl+B widens it, as the map stills do, and the scene opens the sidebar again
  before the cut, because the next segment has it open. Stay in All fields: Keys draws
  smaller boxes at a smaller zoom, in more empty canvas.
- **A caption is at most 55 characters**, and `record-video.ts` refuses a longer one before the
  take starts.
- **The cluster monitor's interval is a `SegmentedGroup`**, so the rule for its segments on
  [demo-videos-selectors](demo-videos-selectors.md) applies: click `` `${test('monitor-interval-1s')} + label` ``. A click on the test id leaves the
  interval at 5s with no failure, and the next segment, arranged at 1s, jumps at the cut.
