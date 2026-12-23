---
title: Tab conventions, the toolbar of a tab and its mark in the tab strip
type: guide
covers:
  - src/renderer/components/tabToolbar/
  - src/renderer/features/userManagement/userManagement.widths.ts @f465ff9775bf
  - src/renderer/features/clusterMonitor/clusterMonitor.widths.ts @fbb116f4f053
  - src/renderer/workspace/tabContent/
  - src/renderer/components/tabs/
  - src/renderer/features/
  - src/renderer/workspace/tabPanel/tabPanel.view.tsx @945b4b638f7c
edges:
  - {type: related, target: modal-conventions.md}
  - {type: related, target: ui-guide.md}
  - {type: related, target: ../decisions/no-width-may-break-the-content.md}
  - {type: documented-in, target: ../modules/renderer-shared-components.md}
last_verified: 2026-12-22
confidence: high
---
# Tab conventions

This page holds the rules for the toolbar at the top of a tab and for the marks a tab carries in the
tab strip. What a tab draws below its toolbar is not here. The rules for dialogs are on
[modal-conventions](modal-conventions.md).

## The box: `TabToolbar` owns it

```tsx
import { TabToolbar } from '@renderer/components/tabToolbar';

<TabToolbar right={<><Pause /><LiveDot /></>}>
  <SegmentedGroup options={VIEWS} value={view} onChange={setView} ariaLabel="Monitor view" />
  <Select selectSize="xs" … />
</TabToolbar>
```

Do not hand-roll the row. `components/tabToolbar` carries the numbers and the reasons; this page
carries the rules.

**A tab with no controls wears no toolbar.** The JSON viewer wears none. A strip that holds only the
title and a language chip repeats what the tab strip already shows. `tabToolbar.client.test.tsx`
lists such a tab in `NO_TOOLBAR`, and a new tab type has to appear in that list or in `TOOLBAR_OF`.
`redis` is in `NO_TOOLBAR` too, because its entry view only hosts two parts. The key browser's
filter bar and the console's toolbar are each a `TabToolbar`.

**33px, and the query toolbar is why.** A 24px control row sits inside 4px of padding over a 1px
edge. The query toolbar is the reference because it is the strip a user spends the day in. The low row
also leaves the most screen for the data the tab is about, which is the direction of [the UI
guide](ui-guide.md).

| Property | Value |
|---|---|
| Height | 33px — `py-1` around a 24px control row, plus the edge |
| Padding | `px-2 py-1` |
| Gap | `gap-x-2 gap-y-1` — 8px between items, 4px between wrapped lines |
| Ground | `bg-background-secondary`, or `bg-background` when `nested` |
| Edge | `border-b border-border` — the divider token, because that is what it is |
| Flow | `flex flex-wrap items-center shrink-0` |
| Container | `container-type: inline-size` |

## Three regions, and the middle one is a margin

`children` is the **left group**: the view switch first when the tab has one, then the tab's own
controls. `right` is the **right group**: status, and actions about the tab rather than about what
is in it.

The split is `ml-auto` on the right group, which the component supplies. It is not
`justify-between` on the row, and [modal-conventions-components](modal-conventions-components.md) gives the reason about
`ModalFooter`. Under `flex-wrap` a line holding one item packs that item to the START. So
`justify-between` puts the right group on the LEFT of its own row, the moment the toolbar wraps.

Do not use an empty `ml-auto` div or a `flex-1` spacer instead. A spacer eats a whole wrapped
line's slack, so one control sits at the right edge of a row while its neighbour sits at the left
of the next.

**A tighter cluster is its own group.** The row spaces items 8px apart. A tab that wants a tighter
pair wraps it in `<div className="flex items-center gap-1.5">`, which is 6px. The right group has
that gap already.

## A nested toolbar takes the page ground

The Cluster Monitor has two strips: its own, and Slow Queries' below it. Two rows on
`background-secondary` with an edge each read as one 66px block, so the inner one passes `nested`
and takes `background`.

## Everything in it is `xs`

The 24px rung, across the board. `Button size="xs"`, `Input inputSize="xs"`, `Select
selectSize="xs"`, `SegmentedGroup` (its default), `ToolbarButton`. `primitiveTypeLadder` holds the
primitives to one height and one type per size name.

| Role | Value |
|---|---|
| A label | `text-10` — the numeric family, never `text-xs` |
| An icon beside a label | 13px |
| An icon that IS the button | 15px |
| A status figure | `text-10 font-mono tabular-nums` |

The two icon sizes come from `queryToolbar.view.tsx`. 13px is where the icon decorates a word that
carries the meaning. 15px is where it carries the meaning itself.

**A button in this row is `px-1.5 gap-1`, and its label is `text-10 font-medium` with no
tracking.** A button reads as too big by weight and letter-spacing, not by size: a `font-semibold
tracking-wide` label looks large even when it is the narrowest labelled control in the row.

**Emphasis is one thing at a time.** Run is allowed its saturated fill, because it is the tab's own
verb. The fill alone says "this is the verb", so the label is neither semibold nor tracked.

## What does not go in a tab toolbar

- **A saturated fill**, unless the button is the tab's own verb. `Run` qualifies, on
  `--color-action`, and `New User` does not. The other permanent saturated fills are a modal footer, an
  empty state and the crash banner. See [ui-guide](ui-guide.md) principle 2.
- **A decorative icon.** An icon beside a switch that says "Metrics" marks no state and names
  nothing the words do not.
- **An icon inside a segmented control whose labels stay visible**, because two words are what
  that control is. Slow Queries keeps its icons. Its labels drop below a 300px panel, and the icon
  is then the only thing left. The Users tab has no icons there, because its group is `shrink-0` in a
  wrapping row and keeps its words.
- **`uppercase` on anything the server or the user supplied.** See [ui-guide](ui-guide.md)'s
  casing table.
- **A `--color-border` edge on a control.** Controls take `--color-border-control`, which is solved
  per theme for the contrast a boundary needs. A divider-token edge on a chip can measure under
  1.3:1 against its own fill.

## Width, not viewport

A tab toolbar narrows because its PANEL narrows, which a viewport query cannot see: a split
workspace has two panels at one viewport width. The row is its own container, so a `@max-[…]:`
class inside it answers about the strip. `TabToolbar` sets `container-type` for that.

**A break point is added up from the parts in the row, not written down.** A constant such as
`550 + (favourite ? 34 : 0)` knows one variable part and nothing else. A replica set adds a
read-preference dropdown, and then the right-hand group drops onto a second line.
`queryToolbar.widths.ts` adds the parts up instead.

**Keep one mechanism for one decision.** A container query in `assets/main.css` beside a
controller threshold lets the two disagree, and the numbers stop being derivable.

## A row that may not wrap

`nowrap` is for a toolbar whose elastic items can give way. In the query toolbar, each of them is a
`Dropdown` that holds a name, and each is `min-w-0` with a `truncate` label.

It matters because **flex wraps an item to a new line BEFORE it shrinks the line**. A row of
`shrink-0` children wraps the moment it is one pixel short, and the strip's height doubles. With
wrapping off the dropdowns absorb it, and a name is the right thing to shorten.

**Order the sacrifice by what it costs the reader.** Derive each threshold from what is left
readable. Measure each step with the dropdowns still readable, at 96px, not at their structural
floor of 45px. Otherwise a step fires only when the row is about to overflow. The dropdowns are then
ground down to a dot and a chevron while `Run`, `Explain` and `Builder` keep their words.

In the query toolbar, button labels go first. Then the dropdowns' leading icons, the date helper,
the dividers, and last the selectors. A label has a `title` and an icon behind it. A name has
neither.

**In User Management, a status word goes last.** Button labels go first. The capability chip's word
goes last, after every one of them. Its glyph says severity and cannot say which degraded mode this
is: `no auth` and `read-only · self` wear the same triangle. Its elastic item is the search field,
priced at the 92px its placeholder still fits in. Left to itself that field shrinks to about 40px,
which is 9px of text room behind 30px of padding, on the one control in the row a user types into.
Measure the elastic item's readable width, not its structural one, in every such budget.

**Hiding a control is not removing access.** See [ui-guide](ui-guide.md) principles 7 and 9.
`display: none` on the Builder toggle would leave a user in builder mode with no route back to the
editor. Drop a label at a width. Drop a control only when it has a keybinding or a command-palette
entry.

## One mark in the tab strip, carrying two facts

A tab wears ONE leading glyph. Its SHAPE says what kind of tab it is. Its COLOUR says which
connection it belongs to, and `--color-foreground-tertiary` says it belongs to none.

`components/tabs/tabIcons.ts` holds the table. The tab strip, the drag preview, the tab switcher,
the command palette and the titlebar of a detached window all read it, and nothing else may keep its
own.

| The mark | Value |
|---|---|
| Size | 12px, the same as the MCP marker beside it, and 14px in a detached window's titlebar. The 13px rung above is about the TOOLBAR |
| Colour | the connection's colour, or `--color-foreground-tertiary` |
| Order | type glyph, then the MCP marker, then the title |
| Where the colour comes from | `connectionId`, which every tab that belongs to a connection carries |

One glyph carries both facts. A second mark, such as a separate connection dot beside the type
glyph, is two marks for a pair of facts that fit in one.

**A glyph carries less colour than a dot.** Rasterised at 12px, `MdCode` covers 14.9px² against an
8px dot's 50.2px², which is 10% of the slot against 35%. It is a thin glyph, and the query tab is
the only tab whose title does not name its connection. Start there if connection colours are hard to
find. `MdTerminal` covers more, at 93% of the dot, and it is not used because it says shell and the
tab is an editor.

Other surfaces draw the dot, because a dot is right where it names a connection beside words. They
are `components/dropdown`, which is a list of connections, and the logs modal and the AI activity
list, which put a connection beside a row's context.

## What a check holds

| Rule | The check |
|---|---|
| Every tab type has a glyph | `Record<TabType, IconType>` in `tabIcons.ts`. A new tab type fails to COMPILE until it has one |
| One table, and everything reads it | `src/renderer/components/tabs/__tests__/tabIcons.client.test.ts`. It sweeps the whole renderer for any object keyed by three or more tab types that is not typed by `TabType` |
| Every tab type with a toolbar uses `TabToolbar` | `src/renderer/components/tabToolbar/__tests__/tabToolbar.client.test.tsx` reads the tab types out of `SURFACE_VIEWS` (`workspace/surfaces/surfacePresentation.tsx`), so a NEW tab type fails until its toolbar file is named and imports the component |
| The box | the component. There is one implementation, so there is nothing to drift |
| `xs` everywhere | `primitiveTypeLadder.client.test.ts` for the primitives; a call site that picks the wrong SIZE NAME is not gated, and a story is the instrument |
| Holds at every width | `bun run layout:check`: four heights, with eleven widths for a named story and four for a run of every scene |
| A row that may not wrap adds up its parts | `queryToolbar.widths.client.test.ts`, `userManagement.widths.client.test.ts` and `clusterMonitor.widths.client.test.ts`. None can check that the measured numbers still match the rendered controls — a padding change moves them, and a browser is what says so |
| A label that goes at a width goes ONE way | `clusterMonitor.widths.client.test.ts`'s `shouldShowPauseLabel` cases. A budget alone is not monotonic: a content floor that removes two parts can free more room than a label costs, and the label comes back as the panel narrows |
| A tab below its floor shows what it IS | the floor table in [no-width-may-break-the-content](../decisions/no-width-may-break-the-content.md). `userManagement.widths.client.test.ts` holds that tab's floor against its own stripped toolbar, so the two cannot drift apart |
| The rest | judgement, and this page |

**What no check sees**, because these checks read source text, is this. A tab renders a second strip
of its own without the component, or a call site passes `sm` where the row is `xs`.
