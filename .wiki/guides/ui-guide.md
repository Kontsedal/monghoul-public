---
title: The UI guide
type: guide
covers:
  - src/renderer/assets/base.css @ad12ebade28e
  - src/renderer/assets/main.css @1579cf4fa804
  - src/renderer/primitives/
  - src/renderer/components/
  - src/renderer/features/
  - src/renderer/theme/resolver.ts @a213e5cf8257
  - src/renderer/results/grid/
  - src/renderer/results/views/tableView/
  - src/renderer/utils/formatters.ts @949f6b521a00
  - src/renderer/utils/dateDisplayText.ts @2721c242d478
  - src/renderer/keybindings/chord.ts @7d8411501e8d
  - src/renderer/hooks/usePlatformInsets.ts @f79bcc6573eb
  - src/renderer/featureVisibility/featureRegistry.ts @f2718835797c
  - src/renderer/data/operationsFeed.ts @db868194911c
edges:
  - {type: related, target: code-smells.md}
  - {type: related, target: modal-conventions.md}
  - {type: related, target: tab-conventions.md}
  - {type: related, target: ../decisions/ui-feature-visibility-debloater.md}
  - {type: related, target: ../decisions/no-width-may-break-the-content.md}
  - {type: related, target: ../decisions/a-named-stacking-scale.md}
  - {type: related, target: ../decisions/the-brand-themes-are-fitted-not-picked.md}
last_verified: 2026-12-23
confidence: high
---

# The UI guide

This page says how the interface of Monghoul looks and behaves, and why. Read it before you design or review a view.

The trap: an existing view can break a rule here. [Known gaps](#known-gaps) lists where, so read it before you copy one.

Two pages hold the exact rules of one surface: [modal-conventions](modal-conventions.md) for dialogs and [tab-conventions](tab-conventions.md) for the toolbar of a tab.

## The direction

Monghoul is a tool that a person leaves open all day. They read data they did not write, in a database they are often afraid to break. Most of the screen is their data, and everything else takes attention from it.

So the app is dense, quiet and exact:

- **The data comes first.** The app's own controls are small and grey, and the data has the contrast.
- **Dense, but not cramped.** Tree rows and toolbar controls are 24px high. Text that a person reads has its own size role.
- **Colour means something.** The brand colour marks what is chosen or what happens next. Red, amber and green mark a real state.
- **Flat surfaces.** An edge or a step in the ground separates two areas. A gradient is only for a job, such as the fade that says a strip scrolls on ([gap](#gaps-in-colour-edges-and-states)).
- **Two kinds of type.** IBM Plex Sans is for the interface, and a monospace face is for code, data and small headings. The editor uses JetBrains Mono, and `font-mono` is the system's own face.
- **Still.** Something moves only when the user caused it, when a message arrives, or to show that work runs.
- **One UI for every database engine.** A new engine uses the shared components through an adapter. It gets no lookalike view of its own.
- **The user's theme.** Every colour comes from a theme token, and each decision holds in all the built-in themes, dark and light.

When two rules disagree, the first of these wins: the user's data is safe, the state is clear, the view is readable, space is saved, it looks good.

## The principles

The numbers are stable, because comments in the code cite them.

### 1. One fact, one mark

A fact gets one visual carrier. A second one says nothing new.

- The Cluster Monitor's pause button says "running" or "paused" with its verb, its icon and its colour. So the status area beside it names a state only when there is an error.
- `InfoTip` marks its words with a dashed underline and adds no icon. A dashboard would draw about forty underlines, so its rows use `underline="hover"`.

The exception is colour. A state that only a colour shows also needs a word, an icon or a shape, because some people cannot see the difference.

### 2. Colour is the last tool, not the first

Use position, order, size, weight and space first.

- **The brand colour marks a state.** `--color-primary` means "this is what you chose" or "this is what will happen". It fits a check mark and a sort arrow, and not the icon of a section heading.
- **A view has one main action.** Only that button has the saturated fill, which is `--color-action`.
- **Never put small text in `--color-primary` on `--color-selection`.** In some themes the pair is under 4.5:1. The label of a chosen row is `--color-foreground`.
- **Dimming has a floor.** `--color-foreground-tertiary` is the dimmest text allowed. Separate a label from its count with weight before you dim the count.
- **Alarm colours are for alarms.** Several series in a chart take `--color-chart-N`. A single line in its own labelled row is grey.
- **Do not tint a ground with the colour of the text on it.** The tint takes contrast away, so `Badge` has an edge and no ground. A `ToolbarButton` that is on and the `tint` variant of `Button` keep a 12% primary tint on purpose.

The contrast test measures tokens. Measure a colour that a component mixes at the component.

### 3. Every value is picked by role, from a named scale

A number picked by eye is right for one theme and one window. Ask what the thing is, then take the value of that role.

| Scale | The roles | Where |
|---|---|---|
| Control size | `xs`, `sm` and `md`: 24, 28 and 36px high. `Button` also has `2xs`, 20px, for a thin band | `primitiveTypeLadder.client.test.ts` |
| Layer | modal, popover, toast, menu, tooltip and the rest | [a-named-stacking-scale](../decisions/a-named-stacking-scale.md) |
| Edge | `--color-border` divides, and `--color-border-control` bounds a control | `src/renderer/theme/resolver.ts` |

The scales of type, icons and space are in [Sizes](#sizes), and the tokens of each state are in [The states of a control](#the-states-of-a-control). When no role fits, the scale lacks one. Add the role, and do not write a literal.

### 4. A control beside a control shares its box

Two controls in one row have the same height, corner and edge token. Measure the element that draws the border. In `SegmentedGroup` that is the group and not the segments.

### 5. Four corners, and each one names a layer

| Radius | What has it |
|---|---|
| `rounded-lg`, 8px | a surface: a modal, a menu, a popover, a panel with a border |
| `rounded-md`, 6px | a control: a field, a button, a menu row |
| `rounded`, 4px | a mark in a row: a chip, a badge, a small icon button, a tooltip |
| `rounded-full` | a dot, a pill, a track |

A box that sits a few pixels inside the edge of another takes the next smaller corner, as a tab does in `ModalTabBar`. A panel well inside the padding of a dialog, such as `FormSection`, keeps 8px.

Give a surface an edge or a shadow, and not both. A menu and a popover have an edge. A dialog and the command palette have both, because they float over the whole app ([gap](#gaps-in-colour-edges-and-states)).

### 6. Nothing appears or moves until it has earned it

- **Wait before you show a wait.** A background operation gets a row after 500ms, so a fast one never flashes.
- **Motion confirms what the user did.** Hover, open and close get a short change. A toast and an approval card slide in, because they arrive. A poll result, a scroll or a page load gets none.
- **A neighbour does not jump.** When a toast leaves, the ones beside it move into the space.
- **Name what a transition changes.** Never write `transition-all`.
- **Answer reduced motion.** Each animation has a `prefers-reduced-motion` answer that stops the movement and keeps the element. A chart goes through `chartOptionForMotion`.

### 7. The user decides what is extra

A user can hide many parts of the interface ([ui-feature-visibility-debloater](../decisions/ui-feature-visibility-debloater.md)). "Someone will want this" is a reason to list a part there, and not to show it by default.

- Hiding a control does not remove the ability. The shortcut and the palette command stay.
- [feature-visibility-guardrails](../pitfalls/feature-visibility-guardrails.md) names the parts that can never be hidden.

### 8. Keep the user's place

The app does not quietly undo what the user set up.

- A dialog names the connection, database and collection it acts on, and gives the focus back when it closes.
- A saved split, a scroll position and a typed text survive a refresh. A failed save keeps the text.
- A list that refreshes keeps the selected row, and nothing moves under the pointer.

### 9. A view holds at every width

A panel can be narrow in a wide window, so ask about the width of the panel and not of the window. At each width, text stays readable or reachable, and nothing covers anything else.

**At a narrow width a button loses its words, and never the button.** It keeps its icon, and its `title` holds the words. Drop a whole control only when a key or a palette command does the same.

Give up space in this order: decoration, then the words of buttons that have an icon, then secondary columns. Names and values go last. A cut text carries its whole value in a `title`. Below a floor, a region shows what it is and not a squeezed copy of its content. The Cluster Monitor's operations table then becomes two short lines for each row.

`bun run layout:check` measures a story in a real browser from 280px to 2400px. See [no-width-may-break-the-content](../decisions/no-width-may-break-the-content.md).

### 10. "It looks off" is not a finding

Say which element, which property and which number. A screenshot shows that something is wrong and often [suggests the wrong cause](../pitfalls/a-screenshot-shows-what-not-why.md). Read the box and the computed style in a story, then fix that number.

Some faults look like bad taste and are CSS traps. Check these first:

- [an unlayered rule beats a utility class](../pitfalls/unlayered-css-beats-every-tailwind-utility.md)
- [two states share one CSS property](../pitfalls/two-states-one-css-property.md)
- [a badge's ground snaps and its text does not](../pitfalls/a-badge-background-snaps-and-its-text-does-not.md)
- [the children of a flex item are not flex items](../pitfalls/a-flex-items-children-are-not-flex-items.md)

## Sizes

### Type

There are two families of text size, and one surface uses one of them. `text-9` to `text-13` follow the theme's base size. `text-xs` and `text-sm` are theme fields of their own, 10px and 12px by default. The two agree only at the default size ([the pitfall](../pitfalls/two-font-size-scales-that-agree-only-at-the-default-theme.md)).

| Role | In a tab, a result or the status bar | In a modal or a form |
|---|---|---|
| Text that is read: help, a message | `text-12` | `text-xs` |
| Title | `text-13 font-semibold` | `text-sm font-semibold` |
| Heading above a group | `text-10 font-mono uppercase` | the same |
| Label of a control | `text-10` in a toolbar, `text-11 font-medium` in the status bar | `text-xs font-medium` |
| Chip, key hint, count | `text-10`, or `text-9 font-bold` for a badge | `text-10` |

A tree row is `text-sm`, a menu row `text-13`, and a tab's title `text-xs`. Operation Logs and AI Activity are dense lists on `text-11`. The other roles of a modal are in [modal-conventions-layout](modal-conventions-layout.md#typography).

`text-10` is for text that is scanned, and never for text that is read. In a modal the two still draw at one size ([gap](#gaps-in-type-icons-and-space)).

### Icons

| Size | Use |
|---|---|
| 12px | a tab's type mark, a sort arrow |
| 13px | beside a label in a toolbar or a segment, a section heading |
| 14px | a modal's button, a menu row, a tree's chevron |
| 15px | a toolbar button that is only an icon |
| 16px | a tree row |

### Space

| Space | Use |
|---|---|
| 2 to 4px, `gap-0.5`, `gap-1` | the icon and the word in one control |
| 6px, `gap-1.5` | controls that act together, a row's icon and name, a label above its field |
| 8px, `gap-2` | items of a toolbar, buttons of a footer, the sides of a grid cell or a menu row |
| 10px, `space-y-2.5` | fields in one section |
| 12px, `p-3` | the inside of a section box |
| 16px, `p-4` | the inside of a dialog, and between its sections |

More than 16px is for an empty state.

## The states of a control

Use the shared control. When there is none, take these tokens:

| State | Ground | Text | Mark |
|---|---|---|---|
| Rest | `--color-background-secondary`, or none for an icon button | `--color-foreground`, or `--color-foreground-tertiary` for an icon button | `--color-border-control` around a field or a button |
| Hover | `--color-hover` | one step brighter if it was grey | none |
| Pressed | `--color-active` | no change | none |
| Open menu's trigger | `--color-hover` | `--color-foreground` | `aria-expanded` |
| Selected, one of a set | `--color-selection` | `--color-foreground` | in a `Select`, a check in `--color-primary` |
| On, for a toggle | `--color-primary` at 12% | `--color-primary` | `aria-pressed` |
| Active tab | `--color-background-tertiary` | `--color-foreground` | a 2px bottom line in `--color-primary` |
| Focus | no change | no change | a 1.5px ring, `--color-border-focus` at 60% |
| Focus in a field | no change | no change | the border and a 1px ring in `--color-primary` |
| Disabled | quiet, with no hover | `--color-foreground-tertiary` | `--color-border` |
| Wrong value | no change | the message in `--color-error` | the border in `--color-error` |

- **A selected thing keeps its ground** under a hover and a focus.
- **The filled button** is `--color-action` with `--color-action-text`, and its hover is `--color-secondary`. A `danger` button is an outline in `--color-error`.
- **Do not fade a disabled control.** Its words must stay readable, as in `Input` and the filled `Button` ([gap](#gaps-in-colour-edges-and-states)).
- Write a button's hover as `enabled:hover:`, because `:hover` also matches a disabled one.

```tsx
// Good: one height, one corner, one edge, and every state is built in.
<Button variant="secondary" size="xs">Refresh</Button>
<Select selectSize="xs" … />

// Bad: no focus, no key, a surface's corner, a divider's edge, primary with nothing chosen.
<div onClick={refresh} className="rounded-lg border border-border text-primary">Refresh</div>
```

## The states of a view

A view is not done when it looks right with good data. Draw each of these, and give each one a story:

| State | What it shows |
|---|---|
| First use | What this area is for, and the action that fills it. |
| Empty result | That the work finished and found nothing. If a filter hides the rows, say so and offer to clear it. |
| Loading | A mark that work runs. Never "No data" before the answer is there. |
| Loading again | The old data, still readable, with a quiet mark. |
| Partial | What is missing and why, such as a cut result or a server that did not answer. |
| Error | What failed, why, and what to do. The input stays. |
| No permission | What the login may not do. An empty list would be a false statement. |
| A lot | Ten thousand rows, a name of 200 characters, a value of 1 MB. |

**The parts of a first-use screen**, in order:

1. A heading that states the fact, such as "No Connections Yet": `text-lg font-semibold`, or `text-base` in the sidebar.
2. One sentence in `--color-foreground-secondary`: what the area is for.
3. One button with the action that fills it. It is `primary` only when nothing else can come first.
4. One hint in `--color-foreground-tertiary` with another way, if there is one.

An empty result has a sentence and a hint only. `EmptyResult` draws them for MongoDB and SQL: "No rows matched this query.", then what to edit. It has no icon and no entrance ([gap](#gaps-in-forms-and-empty-states)).

### Time and feedback

| The wait | What the user needs |
|---|---|
| up to 1 s | The control shows that it took the click. A spinner here is only a flash. |
| over 1 s | A sign that work runs, with the name of the work. |
| over 10 s | Progress as a number when it is known, and a way to stop. |

- A stop button names what it stops. After a stop, say what was already done.
- With no total, show the count so far and not a guess.
- A toast is for work whose place is not on the screen.
- An error that the user must act on stays until they act. An error toast stays only 8 seconds, and a success toast 4.

## Actions that can hurt

The user is often connected to a production database. In this order, prefer:

1. **Make the mistake impossible.** Offer a list and not a free text. Do not offer an action that the server will refuse.
2. **Make it reversible.** Stage an edit before it is written. Offer Undo.
3. **Ask first**, only when the action destroys data or cannot be undone.

A confirm names the exact object and what happens to it. Its button is the verb and the noun of its title, and never OK or Yes. Pass `confirmLabel`, because the default is only "Confirm". Put a name in double quotes, and the dialog marks it.

| | Title | Message | Button |
|---|---|---|---|
| Good | Drop Index | Drop the index "email_1" of "users"? This cannot be undone. | Drop Index |
| Bad | Drop Index | Are you sure you want to drop the index? | Confirm |

Many confirms still look like the bad row ([gap](#gaps-in-words-and-confirms)). A destructive action is the last group of a menu, away from the common ones.

When the outcome of a write is unknown, say "unknown". Never report a success or a failure that the app did not see.

## Keyboard, pointer and screen reader

The floor is WCAG 2.2 at level AA. The rules that matter most here:

- **Everything works with the keyboard.** A menu, a tree or a grid is one tab stop, and the arrows move inside it. Escape closes the innermost open layer only, through `useEscapeClaim`.
- **The focus is always visible**, at 3:1, and it does not look like the selection. When the focused element goes, the focus moves to a neighbour.
- **A target is at least 24 by 24px**, or has that much room around it ([gap](#gaps-in-type-icons-and-space)).
- **A drag has another way**, such as a menu row or a key.
- **Contrast.** Text needs 4.5:1. The edge or icon that identifies a control needs 3:1. In a dark theme that edge is 2.3:1 on purpose, because a light line on a dark ground glows.
- **Use the real element or a primitive**, and not a `<div>` with a click handler.
- **Name each control.** An icon button needs an `aria-label`. A decorative icon needs `aria-hidden`, because `react-icons` does not add it.
- **State goes in the markup too**, such as `aria-expanded`. A disabled menu row says why, in its `disabledReason`.

A tooltip never holds something that the user needs to finish the task. It opens on focus as well as on hover, and Escape closes it.

### Keys and the window on macOS, Windows and Linux

- **Write a default key once**, as `mod+KeyK` in `src/renderer/keybindings/commands.ts`. `mod` is Cmd on macOS and Ctrl elsewhere.
- **Show a key with `formatChord`**: `⇧⌘K` on macOS and `Ctrl+Shift+K` elsewhere. Take the key from `getKeys` or `resolveKeys`, because a user can change it ([gap](#gaps-in-lists-and-keys)).
- **On macOS the app draws under the title bar.** The sidebar leaves 36px free at the top. When it is hidden, the tab strip leaves 70px at the left for the window's buttons. Full screen needs neither. `usePlatformInsets` tells which case it is.
- **On Windows and Linux the system draws its own title bar** above the app, so leave no such space.
- **The empty part of the top strip drags the window**, through `data-tauri-drag-region`.

## Words

- **Name a button after what it does**: Create Index, not Submit. Use the same words in the menu, the title of the dialog and the button. The target is title case in all three ([gap](#gaps-in-words-and-confirms)).
- **Use the engine's own words**: collection, table, key.
- **An error says what happened, why, and the next step**, in that order. Put the server's own text below the app's sentence, unchanged, so that the user can search for it.
- **Do not blame, joke or apologise.** "Enter a name" is better than "Invalid input".
- **Cut words that repeat the title** or the label.

### Casing

The case depends on what the text is, and never on where it stands.

| The text is | Treatment |
|---|---|
| a heading above a group | `uppercase` mono with no letter spacing |
| a label that names one value, or the heading of a column | capitalized, with no transform |
| data, an identifier, user input or a sentence | no transform, or `$addFields` reads as `$ADDFIELDS` |

Capitals with letter spacing are banned, except for the sidebar's section titles, which are in the sans typeface. The `caps-tracking` rule of `bun run lint:tokens` holds this in class strings.

### Numbers, sizes and dates

Use the shared formatter, and do not write a new one ([gap](#gaps-in-numbers)). The functions are in `src/renderer/utils/formatters.ts`, and the last one is in `src/renderer/utils/dateDisplayText.ts`.

| Value | Draw it with | It reads |
|---|---|---|
| A count in a sentence | `toLocaleString('en-US')` and the noun | `1,234 rows` |
| A count in a tight place | `formatCount` | `9,999`, then `12.3K`, `1.2M` |
| A size | `formatBytes`, in steps of 1024 | `512 B`, `1.5 MB` |
| A share | `formatPercent` | `<0.1%`, `4.2%`, `57%` |
| How long it took | `formatDuration`, from milliseconds | `850ms`, `12.50s`, `2m 5s` |
| How long ago | `timeAgo` or `formatRelativeTime` | `5m ago` |
| A moment in the app's own lists | `formatDateTime` | in the user's locale |
| A date in the user's data | `formatDate` | in the format the user set, ISO 8601 by default, then the age |

Give a number its unit. An estimate says so: "about 1,200 rows" or "Rows (estimate)".

## Data, tables and forms

- **The first column identifies the row** in words that a person knows. Keep it and the header in view while the rest scrolls.
- **Align numbers to the right** with equal digit widths, and text to the left.
- **Show a value exactly.** Never round, cut or reformat a stored value without a sign. NULL, an empty string and a missing field look different.
- **Say when a filter is on**, and let one action clear it.
- **Keep one or two actions in a row.** The rest go in the menu.
- **The chart follows the data.** A line is for a trend, a histogram for a distribution, stacked bars for parts of a whole.
- **Each field has a visible label**, and a safe default. A placeholder is an example and not a label.
- **Put a field's error at the field**, and do not show it before the user had a chance to type.
- **Leave the submit button on** when only a required field is empty. On the click, mark each problem and focus the first ([gap](#gaps-in-forms-and-empty-states)).
- **Group what belongs together** with space first, then an edge. Put the rare options behind one labelled step.

### The sidebar's tree

It is the shared `Tree` of `src/renderer/components/tree/`. [The sidebar page](../modules/sidebar.md) has the behaviour.

| Part | Value |
|---|---|
| Row | at least 24px high. The chevron, a 16px icon in the connection's colour, the name, then counts and buttons |
| Indent | 16px a level, with a 1px guide |
| The open tab's object | `--color-primary` at 8% and a 2px line at the left |
| The keyboard's row | `--color-hover` and a 1px inner ring in `--color-primary` |
| A count | a bare number in `text-10` and `--color-foreground-secondary`, with no chip |
| Scrolling | an open connection and its open database stay at the top |

### The results grid

MongoDB and the SQL engines share `src/renderer/results/grid/` and the header row. [document-multi-select](../flows/document-multi-select.md) has the rules for selecting rows.

| Part | Value |
|---|---|
| Row | 26px high, or 24px in a panel under 600px. Every second row has its own ground |
| Cell | `text-12` with 8px at each side, or `text-11` with 6px in the small panel |
| Header | sticky, `text-10 font-semibold`, with a SQL column's type in grey. A click sorts up, then down, then off |
| Column | 160px at first and 60px at least. A double click on its edge fits the text |
| Row number | 40px wide, or 32px in the small panel. It becomes a checkbox on hover |
| Alignment | numbers to the right, and the header follows. In MongoDB, only when each value of the column is a number or empty |
| NULL | italic, in the theme's null colour. A missing field is "—" |
| Selected row | `--color-primary` at 12%, and 18% on hover |
| Focused cell | a 1px inner ring in `--color-primary` at 50%. A cell under edit has a 2px outline |
| Search match | `--color-highlight`, because a selected row has the primary colour |

## Patterns to avoid

One of these can be fine. Several of them make a view look careless.

| Pattern | Instead |
|---|---|
| Gradients, glows, frosted glass | a flat ground from a token |
| Cards inside cards | space, a heading or one edge |
| A coloured line on the left edge of a card | nothing, or one badge that names the state |
| A row of equal cards with one big number each | the numbers that answer a question, by weight |
| 16 to 24px gaps between dense data | 4 to 8px |
| An emoji as an icon | an icon of `react-icons` that takes the theme's colour |
| A chart because there is room | the number, or a table |

## Review a view

1. What is this view for, and is that the first thing the eye finds?
2. Does one fact have two marks? Does a colour mean something other than "chosen", "next" or a real state?
3. Does each number come from a named scale, and does each control match its neighbour?
4. Is each state drawn, and does it hold at 280px and 2400px, in a dark and a light theme?
5. Can you do the whole task with the keyboard, and see the focus at each step?
6. Can you lose data here? What brings it back?
7. Which answers did you measure?

## What a check holds

- **Colour, size and layers**: the tests `themeContrast`, `primitiveTypeLadder` and `zIndexScale`.
- **Modal text sizes and spaced capitals**: `bun run lint:tokens`.
- **Motion**: the tests `reducedMotion` and `operationsFeed`.
- **Focus, Escape and the backdrop**: the tests `modalSystem` and `escapeClaims`.
- **Hidden features**: the tests `interfaceDebloater` and `featureVisibility`.
- **Every width**: `bun run layout:check`, which CI does not run.

Only the reviewer holds the rest: one mark, corners, words and states.

## Known gaps

In each case the rule above is the target. Do not copy these.

### Gaps in type, icons and space

- `text-xs` is 10px at the default theme, so help in a modal is no larger than a chip.
- The label of a `Select` is 4px above its field. An `Input` and a `FormField` have 6px.
- Many decorative icons have no `aria-hidden`. Some icon buttons in rows are 18 to 20px, as in the sidebar's tree.

### Gaps in colour, edges and states

- **Disabled.** A `Select`, `SegmentedGroup`, `Checkbox`, `Switch`, menu row and most unfilled buttons fade to 50 or 60%.
- **Selected.** A row of the grid and the open object in the tree use a tint of the primary colour, not `--color-selection`.
- **Focus.** Fields, menu rows, the tree and the grid use `--color-primary`, not `--color-border-focus`. The shared ring is under 3:1 in the light themes.
- **Contrast.** Under 4.5:1 on `--color-selection` are `--color-foreground-tertiary` in most built-in themes and `--color-foreground-secondary` in three. So is the primary label on a 12% primary tint in some light themes.
- **Corners.** The buttons of the crash screens and a swatch of the colour picker have the 8px corner.
- **Edge and shadow.** The reference peek, a table cell's hover popover and a sparkline's tip have both.
- **Flat surfaces.** The update banner, the empty Connections section, the empty tab and the boot failure screen have a gradient. The menus, some popovers and the grounds behind dialogs have a blur.

### Gaps in words and confirms

- **No label.** Ten confirms pass no `confirmLabel`. In the sidebar: Drop Database, Drop Index, Delete Collection, Clear Collection and Remove Validation. Elsewhere: Remove Validation Rules, Clear Logs, Delete Selected in the logs, Clear AI Activity and Decline all AI requests.
- **"Are you sure".** Seven of them start with "Are you sure you want to": the five of the sidebar, Clear Logs and Clear AI Activity.
- **Case.** About half of the button labels of two words or more are in sentence case, such as "Forget key" beside "Drop Index". Some actions that open a form end in "…" and others do not.
- **Spaced capitals.** The command palette's tags, Markdown table headings and the boot loader have them, in CSS.

### Gaps in forms and empty states

- Most forms in modals disable the submit button until the required fields are filled, such as Create Collection. Create User shows no error at the field.
- In a 280px window every modal size is the same width, and a modal has no summary state.
- The empty tab and the empty Connections section fade in from below.
- The empty states of Slow Queries and the chart have an icon. With a filter on, the one of Slow Queries has no button to clear it.

### Gaps in numbers

- The Cluster Monitor has its own formatters for sizes, counts and durations, and the chart has its own `formatNumber`. Both shorten a count from 1,000 and not from 10,000.
- Many full counts use `toLocaleString()` with no locale, so their separators follow the system.

### Gaps in lists and keys

- Some tips hold a fixed key, such as "Search (Ctrl+F)" on the grid and "Undo (Ctrl+Z)" in the theme editor. They are wrong on macOS. The empty tab and the empty Connections section ignore a key that the user changed.
- A name that is cut in the sidebar's tree has no `title`.
- Most tips are a native `title` and not an `InfoTip`, so the keyboard does not open them.
- The height of an expanded grid row changes only by a drag.

## Sources

- Nielsen Norman Group: [ten usability heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) and [confirmation dialogs](https://www.nngroup.com/articles/confirmation-dialog/)
- W3C: [WCAG 2.2](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/) and [keyboard practices](https://www.w3.org/WAI/ARIA/apg/practices/keyboard-interface/)
