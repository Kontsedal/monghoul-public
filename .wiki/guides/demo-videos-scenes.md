---
title: Demo videos: writing a scene
type: guide
covers:
  - scripts/lib/video/scene.ts @55a270050031
  - scripts/lib/video/human.ts @6ef878e1d333
  - scripts/lib/video/probe.ts @bb12a0c42d04
  - scripts/lib/video/scenes/index.ts @b867e171615b
edges:
  - {type: part-of, target: demo-videos.md}
  - {type: related, target: demo-videos-selectors.md}
last_verified: 2026-12-22
confidence: high
---

# Demo videos: writing a scene

Read this page to write or change a scene: its two halves, what the scripted person can do and the
order to build it in. The map of the video pages is [demo-videos](demo-videos.md).

## Writing a scene

One file in `scripts/lib/video/scenes/`, one line in that folder's `index.ts`. The shape is two
halves that the types keep apart:

```ts
export default defineScene({
  id: 'schema-index',
  description: "Analyse a collection's real shape, then index what it shows",
  server: 'demo',

  // Setup, over tRPC, before the browser exists. Returns what `act` needs to know.
  async arrange({ trpc }) {
    const connectionId = await connectTo(trpc, { name: 'Production', uri: DEMO_URI });
    return { connectionId };
  },

  // The demonstration. Every step is real input, on camera.
  async act({ a, state }) {
    a.beat('open the collection menu');
    await a.click(collection, { button: 'right' });
    await a.waitFor(test('context-menu'), { settle: 500 });
  }
});
```

**`arrange` gets a tRPC client and no page; `act` gets a person and no tRPC client.** That is the
rule the harness exists to enforce. Setup goes through the API and costs the viewer nothing;
everything the video claims happens through the pointer and the keyboard. A scene that could reach
the sidecar from `act` would eventually use it to skip the part that was hard to click, and the
recording would stop being evidence.

### The `a` object

`scripts/lib/video/human.ts`. `click` `hover` `moveTo` `dragBy` `type` `typeInEditor` `newline`
`key` `scroll` `waitFor` `read` `beat` `expectEditor`. What to know about them:

- **Pointer paths are curves with eased velocity and an overshoot on long throws**, and clicks land
  near the middle of a target rather than dead centre. A straight line at constant speed into the
  exact centre of every control is the strongest machine tell there is.
- **`dragBy` glides while the button is held**, with no overshoot: a hand pulling a panel splitter
  decelerates into the size it wanted. `down`, one `move`, `up` teleports, and a layout that
  changes in one frame reads as changing by itself.
- **`newline()`, not `key('Enter')`, in a code editor.** It presses Escape first, because with a
  suggestion open Enter accepts the completion instead of breaking the line. So the same scene
  would sometimes insert a newline and sometimes a word that the scene did not type. Multi-line typing is most of
  what makes code look composed rather than pasted.
- **`read(ms)` is a step, not a wait.** The pauses where a person would be reading are most of what
  makes a video legible. They are also where a video gets boring. So spend them where the app
  is saying something only it could say (the hero's enum list, an aggregation stage's preview) and
  keep everything else short.
- **Typing defaults to 120 ms a keystroke, and 125 ms in a code editor. Going faster is a mistake.** At 60 ms typing reads
  as a paste with a delay on it. A demo is watched by someone reading the code as it
  appears, and much under 90 ms outruns them. Code is slower than prose anyway. Brackets and `$`
  are reaches, which the punctuation multipliers already model. Drop to ~100 for a stretch the
  video is not about, never below.
- **`scene.pace` scales the hand, and the default is right wherever the video is about the
  typing.** The hero asks a viewer to read completions as they arrive, so it stays at 1. A scene
  whose subject is a panel, a preview or a layout is not asking anyone to read keystrokes, so it can set a smaller `pointer` and `typing`.
  Neither changes a `read`. Do not take `typing` below about 0.75: under ~90 ms a keystroke it stops
  reading as typing.
- **`beat(label)` names a moment.** They land in `chapters.json` with timestamps against the
  delivered file, which is what makes a shorter cut possible later without re-recording.

Everything random draws from one seeded PRNG. The seed is printed on every run, and `--seed` repeats
its random choices.

### The checklist for a new scene

In this order, because each step is cheaper than the one after it:

1. **Decide what the video claims** in one sentence, and write it as the scene's `description`.
   A scene without a claim becomes a tour, and a tour is what makes a demo boring.
2. **Split it into arrange and act.** Anything a user did last week, such as adding the
   connection, is `arrange`. Only what the claim is about happens on camera. The harness itself turns
   the tips and the telemetry off.
3. **Add the scene to `scenes/index.ts`.** A run and `--probe` find it there.
4. **Find the ids.** `--probe` prints every visible testid and holds the window open until Ctrl+C. If the control you need has
   none, **add one to the client** rather than matching its words: that is the standing decision
   here.
5. **Write `act` with the beats first**, then fill in the steps between them. The beats are the
   video's structure and they land in `chapters.json`.
6. **Run it with `--no-encode`** until it completes. Any failure prints a screenshot and the
   visible testids, so the loop is fast.
7. **Encode and watch it.** Not the master — see the variable frame rate trap on [demo-videos-picture](demo-videos-picture.md). This step is not optional and
   it is not a formality. Typecheck, lint, both test suites and a check of hand-picked frames
   cannot find these faults:
   - A pointer drawn away from its own clicks.
   - A drag whose motion is over in six frames.
   - An edit that types the value already in the cell.
   - A click on a panel that is already open.
8. **Keep the seed** the run printed if the take came out well.

### Finding what to click

`test('query-run-btn')` builds the selector of a `data-testid`.
`menuItem('create-index')` reaches a row of the open context menu by its id, through the test id
`menu-item-<id>`. For the rest, `--probe` prints every visible testid, and any
failure prints the same list plus `out/videos/<id>/failure.png`. Authoring is mostly this loop.

**A `SegmentedGroup` segment is clicked by its label, not its testid.** The primitive puts
`<prefix>-<key>` on the radio input, which is `sr-only`: a 1px box that `a.click` aims the pointer
at, so the press lands beside the switch. Aim at the label that follows it:
`` `${test('<prefix>-<key>')} + label` ``, as `themesCustom.ts` does with its `option()` helper. A unit
test can still `fireEvent.click` the radio itself.
