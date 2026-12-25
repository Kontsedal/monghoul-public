---
title: Demo videos: the picture, the poster and the encode
type: guide
covers:
  - scripts/lib/video/stage.ts @365cea245c0b
  - scripts/lib/video/screencast.ts @ef3f17000e40
  - scripts/lib/video/cursor.ts @a56a8f7b2096
  - scripts/lib/video/encode.ts @9eb35cc73ce0
  - scripts/lib/video/captions.ts @0107750c2be6
  - vite.video.config.ts @df5cc16e9c7c
edges:
  - {type: part-of, target: demo-videos.md}
  - {type: related, target: story-catalog.md}
last_verified: 2026-12-25
confidence: high
---

# Demo videos: the picture, the poster and the encode

Read this page when a finished take looks wrong, or to choose its size, its poster and its captions. The map of the video pages is [demo-videos](demo-videos.md).

## Traps in the picture

- **Geometry is the window and nothing else.** 1280×800 by default, and the delivered file is that
  size. The encoder only rounds an odd side to an even one, and the captioned cut adds its band. If a panel does not fit, the window was the wrong size,
  so raise `viewport`. Two shortcuts both fail silently. `deviceScaleFactor: 2` with
  a bigger `recordVideo.size` letterboxes the page into a corner of a black frame. CSS `zoom`
  breaks every component that measures itself with `getBoundingClientRect`. It draws a
  chart 1.5× its container and pushes the x-axis off the bottom of the video. `stage.ts` carries
  the full account.
- **`captureScale: 2` is the one way to a sharp close view.** The window keeps its size, and the file
  has two pixels for each CSS pixel. Use it only for a take that a film zooms into. `screencast.ts`
  records it from Chromium's own screencast, because Playwright's recorder writes one pixel for each
  CSS pixel. The scale must be a launch flag, because an emulated `deviceScaleFactor` still gives
  frames of the CSS size. With `--headed` such a scene records at 1x, because a window on the desktop
  has borders. `scripts/video/stitch-film.ts` reads `master.webm`, so it cannot join such a take.
- **A still in an ffmpeg concat list opens at 25 fps.** Every frame time is then rounded to 40 ms, and
  a 60 fps take loses frames. `concatList` gives each frame `option framerate 1000`.
- **Playwright draws no cursor.** `cursor.ts` injects one that follows the real `pointermove` and
  `mousemove` events in the capture phase, so the drawn pointer cannot disagree with what the app reacted to.
- **Pick a generated theme from stills, not from takes.** A take is slow and shows one seed. A scratch
  story (never committed) can call `applyThemeToDocument` with `buildThemeFromSeed` output over a
  whole-app scene, and `bun run shot` then gives one still per seed. Show the candidates and let a
  person pick.
  - A token typed in the editor is not the same as a colour given to the form. The form shades every
    surface from its background, and the editor changes the one token. So check a colour with stills
    again after you move it from one to the other.
  - The showcase's seed is `SEED` in `showcase/build.ts`.
- **A `posterAtSec` past the end of the take is clamped to two seconds before the end**, and the
  run says so. A scene's length moves every time it is edited, and `ffmpeg` alone fails with exit
  244 and no output.
- **A `posterAtSec` measured against an older take is a poster of the wrong moment**, such as a
  half-typed stage or an empty editor. Pick a
  second inside a long hold, then open the `.webp` and look at it. It is the picture a reader sees
  before deciding whether to watch.
- **The recording's language and time zone are pinned.** The app formats relative times with the
  platform's locale, and the videos go on an English site, so `stage.ts` sets `locale: 'en-US'` and
  `timezoneId: 'UTC'` on the browser context. The date helper computes its presets in the selected
  zone, so without the pin `Yesterday` picks a day that depends on the hour of the take.
- **The video's Vite keeps its own cache, `node_modules/.vite-video`** (`vite.video.config.ts`).
  The Tauri stub aliases change the dependency hash. So with one shared `node_modules/.vite` a take
  and a running `bun run dev` would re-optimize it over each other, and each re-optimize reloads the
  other server's page. With the separate cache, a take can run while `bun run dev` serves 5173.
- **A take takes port 5273.** `ensureVite` stops whatever holds the port before it starts, and
  `stopVite` stops by port as well as by handle, so the next run cleans up after one that died.
- **Do not check a take by seeking `master.webm`.** The recorder writes VARIABLE frame rate. A
  screencast emits a frame when the page changes, so a still second produces none. `ffmpeg
  -ss` on that lands wherever the nearest frame is, not where you asked. So a toast can look
  missing from a take that has it. **Seek the encoded `<id>.mp4`, which is constant 30 fps**, and map beats to
  it with `chapters.json` (whose timestamps are against the delivered file). For a single moment,
  `page.screenshot()` inside the scene is exact.
- **A scene can be wrong about the product, and nothing here will tell you.** A scene
  can say one thing in its `description` and show another while typecheck, lint and the tests stay
  green. Watch the recording.
- **A menu that scrolls can hold your claim below its own fold.** The theme list caps at 400px, so
  an assertion on its Custom section passes while the frame shows only the built-ins. **Assert presence AND scroll to it**, or the
  beat says one thing while the picture says another.

## The caption strip

A scene may carry `captions: { '<beat label>': '<text>' }`. Given one, `encode` delivers everything
it delivered before AND a `<id>-captioned.*` cut: the same take with a 44px band added below the
picture and the text burned into the band. `captions.ts` has the whole account.

- **It is burned in post, not drawn in the page.** The cursor overlay lives in the page because it
  has to agree with the events the app received. A caption has no such constraint, and an in-page
  strip would have a cost:
  - Caption copy pinned to the take: a reworded line would mean re-recording the take.
  - A strip that RECOLOURS with the app during the theme walk and so reads as part of the product.
  - No clean master to cut without captions or in another language.
- **It pads the frame instead of sitting over the app.** `viewport` IS the delivered resolution, so
  there is no dead space in frame. Every in-frame position this film could use is somewhere it
  clicks: the status bar (the theme control), the tab strip, the sidebar. A strip that dodges those
  has to move, and one that moves has to sometimes disappear.
- **The map is keyed on beat labels, and an absent label INHERITS.** A label mapped to a string
  shows that caption, mapped to `null` clears the strip, and absent from the map leaves the previous
  caption up. That is how one caption spans several beats. Do not map a beat to `null` mid-shot: it blanks
  the band during the gesture it describes.
  Two beats closer together than two seconds collapse into one cue rather than flashing, which also
  means an opening caption needs a `read()` long enough to earn its own hold.
