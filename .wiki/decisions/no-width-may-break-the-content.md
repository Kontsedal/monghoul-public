---
title: No panel width may break the content
type: decision
covers:
  - scripts/storybook/layout-check.ts @6bbb7a6f706a
  - scripts/lib/browser/storybookHarness.ts @90dad4df0589
edges:
  - {type: related, target: ../guides/story-catalog.md}
  - {type: related, target: ../pitfalls/a-container-query-measures-one-element-and-the-children-obey-another.md}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/__tests__/clusterMonitor.view.client.test.tsx}
last_verified: 2026-12-22
confidence: high
---
# No panel width may break the content

Every window and panel of the app can be resized. This page holds the rules for narrow and short
sizes and describes `bun run layout:check`, the command that tests them. Read it before you change a
layout, or when that command reports a finding.

A view has to hold at every width its panel can be dragged to. Text stays readable or stays
reachable, boxes do not sit on each other, and nothing runs off the edge with no way to get to it.

`bun run layout:check` enforces the mechanical half of that, over the story catalog, at widths from
280px to 2400px: eleven for a named selector, four for a whole-app run. Each run also measures four
heights.

## Why it is a command

happy-dom computes no layout. A rendered test cannot tell `columns-4` from `columns-9`, because both
are strings on a `className`, and it reports every width as the same width. A screenshot only
answers for the width someone shot. Only a real layout, measured at more than one width, sees these
defects:

| Defect | Where it hides |
|---|---|
| A container query asks about the scroller, not the capped grid | only above 2000px, where the cap stops the grid widening |
| A column flow has as many columns as cards | only at the top step, where columns catch up with the card count |
| A multicol box trims its last card's margin | every width, and only a screenshot shows the missing gap |
| `table-fixed` hands its flexible column a negative remainder | only below about 500px, where every row loses its name |
| An icon sits in a fixed column narrower than it needs | every width |

## What it checks

These are the main findings. The check also reports `vclip` and `offscreen` (both below), and
`threw` and `unmeasured`.

- **`overflow`** — content wider than its box with nothing between it and the viewport that
  scrolls. An ancestor with `overflow-x: auto` only excuses it if that ancestor overflows: a
  scroller with nowhere to scroll to cannot reveal anything.
- **`clipped`** — an ellipsis hiding text with no `title` or `aria-label` behind it. Truncation is
  fine and often right; truncation with no way to recover the value is a dead end. **This one is a
  rule about the source**: a `truncate` needs a recoverable full value. Where the visible text is already a
  shortened preview, the tooltip carries the longer form rather than the same string.
- **`overlap`** — two in-flow siblings whose boxes intersect, on **both** axes. Testing the
  vertical bite alone reports every column layout in the app as broken, because cards in a
  multicol flow are DOM siblings sitting side by side.
- **`sideways`** — the document itself scrolls horizontally.

It judges no taste. It cannot see that a row of cards is ragged or that a heading is too faint to
find. That needs `bun run shot` and a pair of eyes.

The findings are necessary and not sufficient. A percentage column squeezed to nothing does not
overflow anything, because no content sticks out of a box. To check a table beside a fixed pane,
read the column widths with a browser probe (CDP).

## What is excluded

Some elements occupy boxes that the user does not look at, so measuring them is not a claim about
the interface:

- **`.sr-only`, and the same technique written without the class** — a 1px box clipping text only
  a screen reader consumes. Overflowing its box is the entire technique. The class is in the
  scaffolding selector; `isVisuallyHidden` recognises the RECIPE instead — absolutely positioned,
  `overflow: hidden`, and a `clip: rect(0 0 0 0)` or `clip-path: inset(50%)`. react-day-picker
  writes that inline on its caption live region. The test is the clip and not the size: a box squeezed to a pixel by a layout bug still holds unreachable text and is
  still a finding.
- **Monaco's ARIA containers** (`.monaco-aria-container`), which only a screen reader reads.
- **SimpleBar's auto-height observers** — offscreen probes it uses to detect resizes. They report
  overflow on every scroller.
- **`colgroup` / `col`** — they size a table's columns and paint nothing. As a DOM sibling of
  `thead`, a colgroup spans the whole table and "overlaps" the header row by its full height.
- **Monaco's whole subtree** (`.monaco-editor`, `.monaco-diff-editor`) — Monaco is a virtualised
  editor that lays out a synthetic canvas and scrolls it itself. It reports millions of pixels of
  overflow on `monaco-scrollable-element` and on every `view-lines`. Matched by root with
  `closest()`, not by class name: a list of its internal class names would go stale with the next
  Monaco version. The exclusion stops at that root: the pane that *contains* an editor is app layout
  and stays in scope, which is where a real editor-pane defect would appear.

And one rule rather than a list: **overflow caused only by out-of-flow children is not a clip.**
A child placed deliberately outside its parent extends that parent's scroll area while nothing is
wrong. For example, the tree's column-resize handle is `absolute; right: -3px` so it can be grabbed from both
sides of the border. The sidebar's validation shield sits at `right: -3`, and `.sr-only` is
absolute with a negative margin. Without the rule, each of those is a finding. An element with no element children keeps its finding: there the
overflow is its own text, which is the case the rule exists for.

## Portals and fixed boxes

The `createPortal` call sites in the renderer target `document.body`, all but the tab-fullscreen
one: dropdowns, menus, tooltips, popovers, the toast stack and the tab drag preview. So the scan
walks the story root and every body child that is not Storybook's own chrome.

A `position: fixed` element is measured against the viewport. The other checks ask whether a box
fits inside its parent, and `sideways` asks about the document's scroll width, which a fixed box
does not extend. So the `offscreen` check reports, for a fixed element whose containing block is the
viewport, the edges its box passes. It has two exclusions:

- A fixed element under a transformed, filtered or paint-contained ancestor is positioned against
  that ancestor, so its geometry says nothing about the screen edge.
- An element lying entirely outside the viewport is parked: a tooltip waits at `top: -9999` until it
  has been measured. Only a box that is partly visible is reported.

## Below a floor, a region shows a summary of itself

Some regions cannot be made to work at any small size, and for those the answer is neither a smaller
layout nor a minimum drag width. The region renders a summary of itself instead of its contents.

`features/sidebar/index.tsx` drops the whole tree for a single chevron under 120px. A summary is
plain text, not a smaller version of the real layout, because at this width there is no layout left
to shrink. It has no header card and no coloured pills. Severity still colours the value, because
that is signal rather than decoration.

| region | floor | what it shows instead |
|---|---|---|
| Sidebar | 120px | a chevron |
| MongoDB query tab (editor + results) | 260px | the collection and the row count |
| Redis key browser | 240px | the database number and how many keys are loaded |
| Cluster monitor, Metrics | 260px | the host and the health values, as text |
| Cluster monitor, Operations | 260px | the operation counts, as text |
| User management, Users | 320px | the user count, and the degraded-mode word |
| User management, Roles | 320px | the role count, how many are custom, and that word |
| Any drawer, and the theme editor | 200px | its header, and one line of its own state |
| Cluster monitor, Operations lists | 540px | a stacked row for each operation: the operation and the namespace, then the duration and the time |
| Cluster monitor, Statements and Query Log | 360px | the same stacked row: the database and the text's first line, then the time and the calls or the time it ended |
| A modal's form rows | a 24rem dialog | each label above its input, and every input at the full width |

The stacked rows and the form rows are a second step, not a summary. A table in a scroll container
is reachable, so `layout:check` accepts it, but it reads badly. Below `OPERATIONS_TABLE_FLOOR`
(540px) each row of the live, history and profiler lists is two short lines in one cell, and a click
opens the same detail. The plan and the other columns go, but a collection scan keeps a `COLLSCAN`
chip with the plan as its title. A live row keeps its Kill, Cancel or row menu at the end of its
second line. The switch has the toolbar's 10px dead band, so stacked rows go back to the table only
at the floor plus 10px. The focused row or its Kill keeps the focus across the switch
(`useKeepRowFocus`, `data-row-key`). Stacked rows have no header, so the nested toolbar's count says
the order and a small sort `Select` changes it: "12 ops, by Duration"
(`slowQueriesStackedSort.tsx`). The width comes from the monitor's toolbar, which every branch
draws, so the measuring ref stays attached. A modal is the same rule at a different place: below
`--container-modal-floor` the shared `FormField` and `FormRow` stack, so one rule covers every
modal. [Modal size, typography and colours](../guides/modal-conventions-layout.md) has the details.

The shell holds the drawer floor, not each drawer. A drawer is `min(its own width, 33vw)`, so a
320px window gives it 105px. The 200px comes from the theme editor's colour rows: after a 24px
swatch and the gap, 105px leaves about 49px for a seven-character hex field. `Drawer` owns the
number and the theme editor reads it, because a second copy of a shell drifts.

The user management floor is wider than the other tabs'. 260px is where a query editor stops
breaking mid-token, and a table of names and chips needs more. Its stripped toolbar needs 311px in
the widest capability mode, and its two identity columns need about 250px, because a role chip is
`whitespace-nowrap`. `userManagement.widths.client.test.ts` holds the floor against the toolbar. A
floor belongs to its content, not to the pattern. In its Roles view the detail pane sits under its
row, because a fixed pane beside a `table-fixed` table squeezes the table to nothing.

A drawer's summary says what the drawer holds, not only that it is too narrow. AI Activity
leads with the count waiting for an answer, because that is the fact that decides whether a reader
widens the panel; Settings names the section that is showing. A bare "widen this panel" is the
fallback for a drawer that passes nothing, and it is worth less.

Each view of a tab needs its own summary state, not the tab as a whole.

A region's toolbar collapses with its body. The monitor keeps the view switch and Pause (navigation,
and a control over a poll that still runs). It drops the icon, the interval, the live clock and the
`flex-1` spacer between them. A `flex-1` spacer takes a wrapped line's whole remaining space, so it
pushes each row's content to opposite edges. Do not hide Pause: a story scene clicks it, and
`bun run shot` reports the failed step as a console error, which neither the layout check nor the
unit tests notice.

A pixel `minSize` on the panel was rejected. It works (`minSize="320px"` is clean from a 560px
window up), but a summary is better where squeezing destroys content. At 130px a query editor shows
one token per line, and the result grid gives its key column the whole panel. A collection name and
a row count can be read at that width.

### There is no window minimum

`tauri.conf.json` sets no `minWidth`, on purpose. The window can be dragged to any size the platform
allows, so a view holds at every width, and below a region's floor it shows what it is. A pixel
floor on a split panel would stop it from reaching the summary state.

Keep the measuring ref attached inside the summary branch. Drop it and the container stops being
measured the moment the branch renders, the width never updates again, and the panel can never widen
its way back out. `queryTab.view.client.test.tsx` asserts against it.

## Height is swept too

A run also measures four heights from 380px to 1400px, at a width of 1520px. `--heights` names your
own. One width is enough, because vertical breakage is mostly
independent of width and pairing every width with every height multiplies the run for nothing.
The sweep reports `vclip`: a box that clips vertically with nothing able to scroll it. The rule is
stricter than the horizontal one, because vertical overflow is how pages work: only an explicit
`overflow-y: hidden`/`clip` counts, never `auto` or `scroll`.

It also skips overflow that comes only from out-of-flow or transformed children, as the horizontal
rule does. React Flow moves a full-size viewport container of the Database Map with `translate()`,
so the pane looks too tall on paper while every box is on screen.

There is no vertical summary state. A result grid squeezed vertically shows fewer rows, and they
stay readable and scrollable, so a summary would remove the ability to read them.

## The escape hatch, and the bar for using it

`data-layout-check-ignore` on an element opts its subtree out, and it needs a written reason next
to it that says why the geometry there is deliberate. No element in `src/` uses it. A finding that
seems to need an exemption is usually a finding the rule should not produce, so fix the rule or the
layout first. An exemption is for geometry that is meant to leave its box, never for a finding that
is inconvenient.

## Running it

```
bun run layout:check                        # every whole-app scene, 4 widths
bun run layout:check 'Query Tab/*'          # a selector, and the FULL 11-width ladder
bun run layout:check --all                  # adds Components/*, and uses the 11-width ladder
bun run layout:check --widths 280,420,2400  # your own ladder
```

The ladder scales with the scope. A selector run takes all eleven widths, because those brackets
catch a breakpoint that is wrong immediately past itself. The default run has too many scenes for
that (eleven widths is over an hour of browser), so it takes four widths. They are narrow enough
that everything must give way, two ordinary sizes, and wide. Point it at what you changed to get the
fuller ladder.

`Components/*` is skipped unless asked for by name. Those stories mount one component with
hand-written props, so measuring one at 320px tests the story's harness rather than the app.

### Run `Modals/*` in batches

The group is too large for one run: a scene takes minutes, because a `320w` step that times out
burns its full wait before it reports `unmeasured`. Run about five scenes at a time. The command
takes several selectors, for example `bun run layout:check 'Modals/Export*' 'Modals/Import*'`. Take
the scene names from `bun run shot --list`.

It starts Storybook if it is not already up, which is slow; keep `bun run storybook` running while
iterating. It is not in CI: it drives a real browser over every width, and a whole-app sweep
takes hours.

## Run `bun run check` first

Vite keeps serving the last module that compiled. A file with a syntax error does not break the
story: HMR fails, the previous version stays live, and `layout:check` measures it and reports
clean. So run `check`, then `typecheck`, then `layout:check`.
