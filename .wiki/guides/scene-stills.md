---
title: Scene stills, screenshots of the real app after a script drives it
type: guide
covers:
  - scripts/video/scene-shot.ts @2e30f0c22a8b
  - scripts/lib/video/still.ts @7d0476623fc9
  - scripts/lib/video/stills/
  - scripts/lib/video/probe.ts @bb12a0c42d04
edges:
  - {type: uses, target: ../decisions/playwright-drives-the-video-harness.md}
  - {type: related, target: demo-videos.md}
  - {type: related, target: story-catalog.md}
  - {type: related, target: visual-baselines.md}
last_verified: 2026-12-22
confidence: high
---
# Scene stills

`bun run scene:shot` starts the real app on the demo data, drives it to a state and saves a
screenshot. Read this page when you need a picture that a Storybook story cannot give: a state
behind a click, or real data. The trap: the picture can show the wrong state and no check reports
it, so open every PNG and look at it.

```bash
bun run scene:shot --list                    # the worlds and the declared stills
bun run scene:shot                           # the workspace, as it opens
bun run scene:shot --probe                   # the same, and print every visible testid
bun run scene:shot --all                     # every declared still
bun run scene:shot hero --out tmp_img/x.png  # borrow a video scene's world
```

The parts are real: a Bun sidecar, real SQLite in a temp directory, the demo MongoDB on 27099, and
the real renderer in Playwright's Chromium. It is `bun run video` with the recorder off, and that is
all `record: false` on `openStage` means.

## Which tool to use

| Question | Tool | World |
|---|---|---|
| Is this panel laid out correctly? | `bun run shot` | Storybook, typed mock fixtures |
| Did this appearance change on purpose? | `bun run visual:check` | Storybook, typed mock fixtures |
| What does the app look like in THIS state? | `bun run scene:shot` | The real product, real data |
| What is this flow like to use? | `bun run video` | The real product, real data |

`bun run shot` stays the first answer. It is about thirty times cheaper, it needs no Docker and no
sidecar, and most questions about a panel are answered by a story.

Use a still in either of these cases:

- **The state is behind an interaction.** A story is a state and not a sequence, so it cannot run a
  query and show what came back.
- **The data is the point of the picture.** A fixture is written by hand, and it can show a state
  the product cannot produce.

## The two modes

**Ad-hoc.** A world, some `--do` steps, and a file. This is the mode for repairing an interface:
it answers "what does this actually look like" from pixels instead of from CSS.

```bash
bun run scene:shot \
  --do 'click:[data-testid="result-view-tree"]' \
  --clip '[data-testid="result-panel"]' --clip-pad 8 \
  --expect-visible '[data-testid="result-viewer"]' \
  --expect-hidden '[data-testid="table-view-container"]' \
  --out tmp_img/tree-view.png
```

The step vocabulary is the one of the website's own page screenshot tool, word for word: `click`,
`dblclick`, `type:<selector>=<text>`, `press`, `hover`, `scrollTo`, `waitFor`, `wait`. A person uses
both tools, so the verbs are the same.

**Declared.** A file in `scripts/lib/video/stills/`, registered in its `index.ts`. A still declares
its own `arrange` over tRPC and an optional `pose` that drives the page. These are the ones
the website's list of shots can name in a `scene` entry.

The catalog is deliberately short. A still belongs there when the picture needs the real product.
Everything else is cheaper as a story.

## The engine workspaces

`stills/engines.ts` holds one still per engine beside MongoDB: `clickhouse-workspace`,
`postgresql-workspace`, `sqlite-workspace` and `redis-workspace`. Each one is the whole window on
the demo server: the tree open on one table with its columns, a read in the draft, and its rows in
the grid. Redis shows the key browser in folders and the sorted set `leaderboard:global`. They are
the lead figures of `monghoul.com`'s `/databases/<engine>/` pages. The data is the claim there,
because a story of a draft shows one pane over a hand-written fixture.

For a still that types into a draft:

- `runInDraft` pastes each line with `insertText` and deletes the indent the editor repeats after
  Enter. One paste of the whole statement comes out as a staircase, because the editor indents each
  pasted line again.
- The grid of the first read stays on screen while the second read runs. A wait for a cell value of
  the new answer can match the old grid, so the helper waits for a column header that only the new
  statement returns.
- The test id of a segment in a segmented group is on its hidden radio input, so a click on it
  times out. The Redis still clicks the label text. A folder row in the key list opens on the right
  arrow key, and its id is `g:` and the prefix with the separator in base64.

## Worlds

`--list` prints two sets. The declared stills each carry their own world and pose. The video
scenes are borrowable for their `arrange` alone, which is most of the value of the ad-hoc
mode. They give a replica set under the cluster monitor, a protected collection, or an MCP server
on a port.

**A borrowed scene's `act` is NOT run.** The console says `(video scene, arranged only)` for this
reason. The scene's name suggests its finished state, and what you get is its opening one.

**`--at '<beat label>@<ms>'` runs the act and photographs a moment inside it.** The
picture is taken that many milliseconds after the act names the beat. Then the act runs to its end
and the scene's `cleanup` runs, so the data ends where a recording leaves it. The pointer is not
parked, because the act still owns it. The site's listing screenshots are taken this way, from the
home film's scenes, at 2x.

```bash
bun run scene:shot hero-film-postgresql \
  --at 'nothing is written yet: review the draft@1800' \
  --testid-boxes --out out/listing/postgresql-review.png
```

- **The timing follows the act's own waits.** `read()` draws its pause from a seeded normal
  distribution, and scene:shot seeds 1, not the take's seed. A moment that lasts under half a
  second can be missed. Pick a moment that holds, and look at the picture.
- **`--box <name>=<selector>` and `--testid-boxes` write a JSON file beside the PNG.** It holds the
  viewport, the scale and each box in CSS pixels; `--testid-boxes` adds the first box of every
  visible `data-testid`. The boxes are read right before the shutter, so a row that is still
  animating can be a few pixels off. A caller can then place a callout on any testid after one
  capture.
- **The arguments go to bun without a shell.** On Windows a spawn with `shell: true` splits a beat
  label at its spaces, and scene:shot then reads the second word as a world id.

## Traps

**The pointer stays where the last click left it, and this app reacts to hover.** After a
double-click on a collection, the pointer rests on that tree node, and the hover preview popover
covers the first rows of the result table. No gate reports it, so the tool moves the pointer beyond
the bottom-right corner before the shutter and waits out the settle. Use `--keep-pointer` when the
hover state is the subject, which is what the site's `hover-preview` image is.

**Park outside the window, not in a corner of it.** Every point inside is over something: the
status bar has buttons, the tab strip has tabs, and Monaco shows a widget of its own. Outside the
viewport, hit-testing finds no element.

**Bump before you capture anything you will publish.** The renderer prints `__APP_VERSION__`,
which `vite.config.ts` defines from `package.json`, so a capture taken mid-cycle stamps the last
shipped version in the status bar. `scripts/lib/capturedVersion.ts` has the account, and this tool
warns when the two numbers disagree.

**Geometry is the window and nothing else.** `--viewport WxH`, and the file comes out at that size
times `--scale`. Do not reach for CSS `zoom`: under it `getBoundingClientRect()` reports the scaled
box while layout happens in the unscaled one, so anything that measures itself gets it wrong.
`stage.ts` has the account: under `zoom`, ECharts pushes a chart axis off the bottom of the
frame. The app's own zoom control cannot help either, because `platform.setZoom` is a Tauri webview
call that is swallowed outside the shell.

**A 2x master exists here and cannot exist for a video.** `--scale` defaults to 2, matching
`bun run shot`, because the website's image sync hard-codes a 2x master. Playwright's
recorder scales a frame DOWN into `recordVideo.size` and never up, which is why the video path is
stuck at 1x. A screenshot has no such limit, so `openStage` applies `deviceScaleFactor` only off the
recording path.

**`--clip` names a panel, not a rectangle.** The clip follows the panel when the layout moves,
and a hand-measured rectangle goes stale and cuts through a control. The clip is in CSS pixels and
the file comes out at `--scale` times it. Do not multiply by the scale again, because that writes a
4x master for a 2x request.

**Assertions run before the shutter.** `--expect-visible` and `--expect-hidden` are repeatable, and
either failing exits non-zero with the picture still written. They exist because a camera only sees
the state you drove it to. If every command opens a dialog first, no shot shows the page with it
shut, so assert what must be hidden.

**Import and export cannot be reached.** Both open a native file picker through
`@tauri-apps/plugin-dialog`, and the browser stub returns nothing, so the flow stops at the dialog.
Everything else in the app is reachable.

**`--probe` is how you find a selector.** It prints every visible `data-testid` and still writes the
picture. Do not search the `.tsx` files for one, because the attribute can be on a wrapper and not
on the control.

**No check can tell you that a picture shows the wrong state.** Open the PNG and look at it.

## Requirements

`bun run demo:up` for the demo servers and their data. `--list` names the server each still needs. Playwright's Chromium, from `bunx
playwright install chromium`, because Bun does not run postinstall for untrusted dependencies. A
tree no one edits during the run: saving any file under `src/renderer/` fires Vite HMR and kills the
run.

**The demo data is reproducible, so a scene may name a document.** A new scene can cite a customer
or an `_id` and stay right across a re-seed. The conditions are in
[seeding-a-generator-is-not-seeding-the-data](../pitfalls/seeding-a-generator-is-not-seeding-the-data.md).
`DEMO_REF_DATE` is fixed, so the data ages until somebody moves it, and `seed-demo.ts` warns about
that. `documentDiff.ts` asks the database for a customer with two orders rather than naming one.
