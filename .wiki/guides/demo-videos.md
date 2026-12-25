---
title: Demo videos — recording the real app being used
type: guide
covers:
  - scripts/video/record-video.ts @98bb2d863222
  - scripts/lib/video/scenes/index.ts @03719e9213bf
edges:
  - {type: uses, target: ../decisions/playwright-drives-the-video-harness.md}
  - {type: related, target: story-catalog.md}
  - {type: related, target: demo-videos-stage.md}
  - {type: related, target: demo-videos-scenes.md}
  - {type: related, target: demo-videos-selectors.md}
  - {type: related, target: demo-videos-picture.md}
  - {type: related, target: demo-videos-catalog.md}
  - {type: related, target: demo-videos-films.md}
last_verified: 2026-12-25
confidence: high
---

# Demo videos — recording the real app being used

Read this page to record a video of the running app or to add one. A scene is a script that sets the
app up and then uses it with a pointer and a keyboard, in front of a recorder. For a still of a
scene's state, see [scene-stills](scene-stills.md).

```bash
bun run video --list             # the scenes
bun run video hero               # record one, and encode it
bun run video --all
bun run video hero --headed      # watch it happen in a real window
bun run video hero --probe       # arrange, print the visible testids, keep the window open
bun run video hero --seed 12345  # reproduce a take exactly
bun run video hero --no-encode   # keep the raw recording, skip ffmpeg
```

Output lands in `out/videos/<id>/`: `master.webm` (what the recorder wrote), `<id>.mp4`,
`<id>.webm`, `<id>-poster.webp` and `chapters.json`. A scene with captions also gives
`<id>-captioned.mp4`, `<id>-captioned.webm` and `<id>.ass`. With `--no-encode` the recording stays in
`raw/` under the recorder's own name. A scene with `captureScale: 2` is a take for a film, so it gives
`master.mp4` and no `<id>.webm`. `out/` is gitignored.

## Which page to open

| To | Open |
|---|---|
| Install what a take needs, or see which processes it starts | [demo-videos-stage](demo-videos-stage.md) |
| Write or change a scene | [demo-videos-scenes](demo-videos-scenes.md) |
| Fix a step that misses a control, types wrong or scrolls wrong | [demo-videos-selectors](demo-videos-selectors.md) |
| Fix how a take looks: size, poster, captions, encode | [demo-videos-picture](demo-videos-picture.md) |
| Find a scene and what it shows, or record PostgreSQL, ClickHouse, Redis or SQLite | [demo-videos-catalog](demo-videos-catalog.md) |
| Join segments into a film | [demo-videos-films](demo-videos-films.md) |

## Rules every scene keeps

- **`arrange` sets up over tRPC, and `act` uses only the pointer and the keyboard.**
- **Do not edit `src/renderer/` while a take runs**, because hot reload stops the scene.
- **Watch every encoded take.** No typecheck, lint or test sees a wrong picture.
- **Keep a scene's id and its beat labels.** The site names scenes by id, and the home film cuts its
  takes by beat label (`scripts/lib/video/scenes/hero/heroFilm.ts`).

## The site ships these scenes

**`monghoul.com` shows these scenes.** The site lives in another repository, with a manifest that
names scene ids from `scenes/index.ts`. So a renamed scene id breaks the site, and changing what a
scene demonstrates changes what a page of the site claims.

Read this test before you add a video. A video earns its place
only when the claim is about a sequence or a reaction. A still cannot show one, because the
point is what happens next. Examples are completions narrowing as you type, a stage changing the
documents under it, an assistant asking and waiting, a whole window repainting. A panel's layout, a
dialog's fields and a theme sitting still are what `bun run shot` is for.

## How this differs from `bun run shot`

Both drive a real browser over the real renderer, and they answer different questions.

| | `bun run shot` | `bun run video` |
|---|---|---|
| subject | a Storybook story | the running product |
| world | `.storybook/mocks/` fixtures | a real server, real SQLite, real tRPC |
| output | one PNG | mp4 + webm + poster + chapters |
| answers | does this look right | what is it like to use |
| cost | low | much higher: a take runs in real time and then encodes |
| driver | `scripts/lib/browser/cdp.ts` | Playwright |

Neither replaces the other and a still is still the right tool for "is this panel laid out
correctly". See [../decisions/playwright-drives-the-video-harness.md](../decisions/playwright-drives-the-video-harness.md).
