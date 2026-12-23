---
title: Demo videos: clicking, typing and scrolling traps
type: guide
covers:
  - scripts/lib/video/human.ts @6ef878e1d333
  - scripts/lib/video/scenes/
edges:
  - {type: part-of, target: demo-videos.md}
  - {type: related, target: demo-videos-scenes.md}
last_verified: 2026-12-22
confidence: high
---

# Demo videos: clicking, typing and scrolling traps

Read this page when a step of a take misses its control, types the wrong thing or scrolls the wrong
panel. The map of the video pages is [demo-videos](demo-videos.md).

## Finding and clicking a control

- **Add a `data-testid` rather than matching words**, because a label-matched selector breaks the
  day someone rewords a button. The scenes address ids such as `modal-cancel-btn` on the shared
  `ModalFooter`, `scan-badge`, `command-palette-result-<id>`, `theme-color-<token>`,
  `agg-add-stage-btn`, `chart-field-x` and `-y-<n>`, and `<select>-option-<value>` on every `Select`
  that is given an id. Context-menu items need none: every one renders `menu-item-<id>`, which is
  what `menuItem()` addresses.
- **`react-resizable-panels`' `Separator` drops unknown props.** A `data-testid` passed to it never
  reaches the DOM and nothing warns. It renders its own `data-separator`; scope that to an
  ancestor you can name (`[data-testid="query-tab"] [data-separator]`).
- **A double click needs `clickCount: 2`** on the second press. Two ordinary clicks synthesize no
  `dblclick` and fail by doing nothing at all.
- **`a.waitFor` waits for a visible match.** `waitForSelector` takes the first match and asks
  whether that one is visible, which is a different question. A tab stays mounted when it loses
  focus, so two query tabs mean two `result-viewer` elements and the first is hidden. So the helper
  appends `>> visible=true`.
- **Scoping matters as much as naming.** Every aggregation stage draws its own preview, so an
  unscoped `stage-preview-doc-0` is `$match`'s, not the one under the stage you mean. Scope to the
  card: `` `${test('agg-stage-2')} ${test('stage-preview-doc-0')}` ``.
- **A table cell carries `data-column`.** The column order is the projection's and
  it changes, so an index silently starts editing a different field. No frame can show that failure.
- **`bringIntoView` scrolls smoothly, on both axes.** `locator.scrollIntoViewIfNeeded()` before a
  click or hover is a teleport. So an off-screen target gets
  `scrollIntoView({ behavior: 'smooth', block: 'center' })`, and `scrollIntoViewIfNeeded` stays
  after it as a no-op safety net. Do not use a wheel burst there. A wheel scrolls whatever is under
  the pointer, so it can scroll the result table instead of the builder, and the next click lands on
  a row.
- **A drop zone is an EDGE BAND, not a half.** `splitZones.ts` arms a split from the outer
  `EDGE_BAND_PX` (96) of a panel, or from 30% of a small one, with a `SPLIT_DWELL_MS` of 150 before it commits. A drop in the
  middle of a half is a move, so the film shows a tab lifted, flown across the window and put back.
  Aim inside the band, and let `dragBy`'s
  own dwell before release cover the delay.
- **Tab ids are generated per session**, so a scene cannot name one in advance. `workspace-layout`
  reads them off the DOM in strip order; the filter matters because a tab's own close button is
  `tab-close-<id>` and sits inside it, and the strip also holds `tab-add-btn`.
- **A view TAB is not a view.** `result-view-chart` is on screen whenever the result could be
  charted, so waiting on it to prove a chart appeared matches instantly and films the table. The
  rendered chart is `chart-display`. The same shape catches anything with a mode switcher.
- **Close a dropdown by picking an option.** An open `Select` takes the first Escape, and a second one
  closes the dialog around it. `primitives/form/select` names each option
  `<the select's testid>-option-<value>`, and the id has to carry the select's own because the list
  renders in a PORTAL, outside the element the caller can scope to.
- **With several tabs open, neither the first nor the last match is reliably the one on camera.**
  `page.waitForSelector('<selector>:visible')` asks the question the scene means,
  and `showcase/build.ts` uses it.
- **`bringIntoView` asks the two axes DIFFERENT questions, and that asymmetry is load-bearing.**
  Vertically a 72px margin is right: a control flush against the top or bottom reads as cut off.
  Horizontally the same margin is wrong, because the right edge is where several things legitimately
  live. A margin there treats every colour input in the theme editor (a drawer pinned to that edge)
  as off screen. It then scrolls inside the drawer, lands the click outside it and dismisses it
  mid-scene. Horizontally the test is only whether the element is outside the viewport. **Deliberate
  sideways movement belongs in the scene**, as `a.scroll(target, { x })`, where it is visible and
  paced. It is not a side effect of aiming at something.
- **A click that needs a long horizontal scroll first can land in the wrong place.** `pointOf` scrolls
  the target into view, waits about half a second and then measures the box. A scroll that is still
  moving after that moves the target away from the press. Scroll there on purpose first.

## Editors and cells

- **Monaco auto-closes brackets and quotes.** Typing the closing character types OVER the inserted
  one, which is what a person's fingers do, so a literal query usually comes out right. Verify it
  with `expectEditor`. A completion accepted inside a quoted string leaves the caret BEFORE the
  closing quote; the next thing typed has to step over it.
- **Aggregation stages arrive pre-filled** with a template body. Select all and Backspace before
  typing, or the two run together into a syntax error.
- **The formatter joins a short query rather than indenting it.** `Ctrl+S` on two short flush-left
  lines gives one line, so a format beat there films a line break being removed. Format-on-save needs
  something long enough to reflow. `showcase-explore` skips the keystroke for that reason, and
  `showcase-work`'s pipeline has something to show.
- **Run a query with the KEYSTROKE.** `query.execute` is `mod+Enter`, and the hand is already on the
  keyboard after typing a query. Reaching for the Run button is the one moment in a film where the
  scripted person does something a real one would not. It runs the ACTIVE tab, so click into the
  panel you mean first. After a drag that creates a panel, the new one has focus, so the chord goes
  to whatever it holds.
- **`expectEditor` throws on a mismatch.** A completion that lands on the wrong row would record,
  encode, stitch and ship a query that was not meant to be written, and the app would execute it.
  Throwing costs one segment.
- **The inline editor is typed, so there is not always an input to click.** A `null` cell
  shows only the type choice and no value field. The type has to be changed first, so a wait for
  `edit-value` times out. A field the schema analysis found enum values for renders a combobox
  instead. That combobox filters on what is in the box: it opens holding the cell's current value,
  so clicking straight in shows a list of one. Clear it before reading the list.
- **Commit the inline editor with its Save button, `edit-save`.** Enter works only while the value
  field has the focus, and a multi-line box takes Ctrl+Enter. After a click on a preset of the calendar
  the keystroke goes nowhere: the editor stays open, the date is never written and nothing fails.
- **Pick a date with a PRESET, never a day in the calendar grid.** A clicked coordinate is a
  different date every month and lands on a disabled cell in some of them. `edit-date-preset-<label>`
  — `Now`, `Today`, `Yesterday`, `Start of week`, `Start of month`, `Start of year` — is the same
  instruction whenever the scene is re-recorded.
- **The chart editor draws a suggestion before the scene picks anything.** The Chart view opens on
  `chart-editor` with its first suggestion drawn and not saved. A scene that films the pick opens
  `chart-field-x` and `chart-field-y-0` with `pickField`, which clicks the option
  `<picker>-option-<path>`, and then clicks `chart-save` and waits for `chart-display`. The pick is
  worth filming: the list is reading the RESULT's own fields.

## Scrolling in a take

- **Scroll through `a.scroll`, never through `element.scrollTo`.** `scrollTo` moves the table and
  leaves the drawn pointer where it was, so the page travels under a cursor that is somewhere else.
  It also arrives in one frame. `a.scroll` takes either axis (`a.scroll(target, { x: 900 })`),
  moves the pointer there first, and turns the distance into an eased burst of real wheel events.
  A wheel is delivered wherever the pointer is, so moving first decides which panel scrolls.
