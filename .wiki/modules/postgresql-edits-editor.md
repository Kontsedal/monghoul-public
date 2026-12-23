---
title: Grid edits of a SQL result, the editor in the cell and the JSON node editor
type: module
covers:
  - src/renderer/features/sqlQuery/edit/providerQuery.edit.ts @946cdbb8a8d5
  - src/renderer/features/sqlQuery/edit/cell/providerQuery.cellEdit.ts @e3c44d91dece
  - src/renderer/features/sqlQuery/edit/cell/providerQuery.cellOpening.ts @41c055764f8b
  - src/renderer/features/sqlQuery/edit/cell/providerQuery.cellMarks.ts @1917e79d6408
  - src/renderer/features/sqlQuery/edit/providerQuery.editOrder.ts @e3627977b3fe
  - src/renderer/features/sqlQuery/edit/providerQuery.editValue.ts @b2092bff624c
  - src/renderer/features/sqlQuery/edit/providerQuery.gridEdit.ts @a3989072a7a9
  - src/renderer/features/sqlQuery/json/providerQuery.nodeEdit.ts @53ec756144e1
  - src/renderer/features/sqlQuery/json/providerJsonEdit.ts @7f97a5081984
  - src/renderer/features/sqlQuery/edit/sqlDateText.ts @caf6b63caf98
  - src/renderer/features/sqlQuery/edit/providerCellEditor.tsx @f58d906d11e7
  - src/renderer/features/sqlQuery/json/providerNodeEditor.tsx @b325c7e09bbb
  - src/renderer/features/sqlQuery/edit/useGridEditLayer.tsx @bbceff713229
  - src/renderer/features/sqlQuery/edit/useEditScroll.ts @bae60205eda3
  - src/renderer/features/sqlQuery/edit/editLayerParts.tsx @d08ce880e24a
  - src/renderer/features/sqlQuery/edit/sqlEditTypes.tsx @93a4578f3841
  - src/renderer/features/sqlQuery/grid/useProviderGridKeys.ts @aa9ae82d658b
  - src/renderer/results/grid/anchoredEditor/anchoredEditor.tsx @e9f6a0292aef
  - src/renderer/results/grid/anchoredEditor/anchorPlacement.tsx @58e716407c0e
  - src/renderer/results/grid/anchoredEditor/useAnchorRect.ts @9f22b922f534
  - src/renderer/results/grid/anchoredEditor/layerFields.tsx @28bc0a764171
  - src/renderer/results/grid/anchoredEditor/layerDrops.tsx @f886dece90d0
  - src/renderer/results/grid/anchoredEditor/layerShapes.tsx @89662a25b5e1
  - src/renderer/results/grid/anchoredEditor/toolbar.tsx @f1534f4c6d2f
  - src/renderer/results/grid/anchoredEditor/keepEditedRows.ts @0afd9a353f30
  - src/renderer/results/grid/anchoredEditor/useEditFocusReturn.ts @84f1edc971f4
  - src/renderer/results/grid/inCellEditor.tsx @d89cca795ad4
  - src/renderer/results/grid/useGridKeyboard.ts @09077ab4667b
edges:
  - {type: uses, target: postgresql-edits.md}
  - {type: uses, target: postgresql-edits-draft.md}
  - {type: related, target: postgresql-runs-result-views.md}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/edit/__tests__/providerQuery.edit.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/json/__tests__/providerQuery.nodeEdit.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/json/__tests__/providerJsonEdit.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/edit/__tests__/sqlDateText.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/grid/__tests__/inCellEditor.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/results/grid/__tests__/useGridKeyboard.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/results/grid/anchoredEditor/__tests__/anchoredEditor.hiddenLayer.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/results/grid/anchoredEditor/__tests__/anchorPlacement.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/grid/anchoredEditor/__tests__/useAnchorRect.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/grid/__tests__/providerResultGrid.edit.client.test.tsx}
last_verified: 2026-12-22
confidence: high
---

# Grid edits of a SQL result, the editor

This page covers how the user edits one value of a SQL result in the anchored editor's layer over
the cell. It says which editor each value gets, what the keys do and where the layer goes. It also
covers an edit under a scroll and the edit of one node of a JSON cell. A stage only puts the value
in the draft. The draft and the apply are on [postgresql-edits-draft](postgresql-edits-draft.md).

The trap: the field lives in the layer's host and not in the row. A change that moves the field
into the row, or hides it with `visibility: hidden`, loses its text or its focus on a scroll.

## Where the code is

| File | What it holds |
|---|---|
| `features/sqlQuery/edit/providerQuery.edit.ts` | `createProviderEdit`: the open cell edit, `start`, `setText`, `expand`, the Add row form. |
| `features/sqlQuery/edit/cell/` | `CellEdit`; `editOf`, the editor a cell opens or why it cannot; `markOf`, what the grid draws on a cell. |
| `features/sqlQuery/edit/providerQuery.editOrder.ts` | `editorFor`, `AREA_TEXT_LIMIT` and `stepCell`, the Tab order. |
| `features/sqlQuery/json/providerQuery.nodeEdit.ts` | `createNodeEdit`: the edit of one JSON node. |
| `features/sqlQuery/json/providerJsonEdit.ts` | `setNode`, `removeMember`, `inputOf`, `valueTextOf`. |
| `features/sqlQuery/edit/sqlDateText.ts` | `sqlDateCodecOf`: the calendar's codec of a date or a timestamp. |
| `features/sqlQuery/edit/providerCellEditor.tsx` | `SqlEditLayer`: the layer over a cell. |
| `features/sqlQuery/json/providerNodeEditor.tsx` | `NodeLayer`: the layer over a JSON node. |
| `features/sqlQuery/edit/useGridEditLayer.tsx` | The grid's side: the kept row, the scroll and the focus return. |
| `results/grid/anchoredEditor/anchoredEditor.tsx` | `AnchoredEditor`, the shared layer view, and `editHint`. |
| `results/grid/anchoredEditor/anchorPlacement.tsx` | `placeLayer`: the side, the edge and the cut. |
| `results/grid/anchoredEditor/useAnchorRect.ts` | `useAnchorRect`: the measures of the anchor, the clip and the layer. |
| `results/grid/anchoredEditor/layerFields.tsx` | `TextBoxField`, `BooleanField`, `CellFrame`. |
| `results/grid/inCellEditor.tsx` | `InCellEditor`: the one-line field of every engine. |

The renderer paths in the table are under `src/renderer/`.

## The editors

- Each SQL edit, of a cell and of a JSON node, draws in the anchored editor's layer. The SQL grid
  has no edit bar, and the result header stays live.
- `editorFor` picks the editor from the value and the column, never from the engine:

| Editor | When |
|---|---|
| `json` | A `json` or `jsonb` column. A text box in monospace. |
| `boolean` | A boolean column. A `SegmentedGroup` of true and false. |
| `date` | A type that `sqlDateCodecOf` reads, also as a domain's base type. A `DateCalendar` under the cell. |
| `enum` | A column with enum labels. A list under the cell. |
| `area` | A text with a line break, longer than 200 characters (`AREA_TEXT_LIMIT`), or grown by the user. |
| `text` | Any other value. One line in the cell. |

- One line is the shared `InCellEditor` in the cell's frame (`CellFrame`): the cell's padding and
  type, a number to the right, a date or JSON in monospace.
- The text box is at least 320 px wide (`TEXT_BOX_WIDTH`) over the next cells. It has 4 rows that
  grow to 10 and then scroll, and the user can resize its height.
- True and false are as wide as the cell, from 90 px to 140 px (`booleanFieldWidth`), so a wide cell
  keeps true and false together. On NULL or DEFAULT neither is chosen until a pick. A SQLite BOOL
  cell that holds another value than 0 or 1 edits as text.
- An enum's list shows each label until the user types, then the labels that hold the text. A typed
  text that is no label stays allowed, and the server checks it.
- The calendar keeps the codec's text. A date is `YYYY-MM-DD`, a timestamp is the wall clock, and a
  timestamptz is the instant in UTC with `+00`. The calendar keeps the milliseconds and the year
  through a pick, and the codec keeps a longer fraction while it matches.
- A text the codec cannot read, such as `infinity`, opens the calendar on today and stays as typed.
  A ClickHouse date and a SQLite `DATE`, `DATETIME` or `TIMESTAMP` column take their own codec.

## The text box and line breaks

- `CellEdit.expanded` says that the field is a box. It comes from the text when the edit opens.
  Alt+Enter (`expand`), a paste with a line break, or a typed text with a line break or over 200
  characters sets it.
- `expanded` stays on once set, so the box keeps its size when the last line break goes.
- A text area turns each CR into LF. Therefore the edit of a SQL value with a lone CR is refused
  with `CARRIAGE_RETURN_TEXT`, because the edit would change characters the user did not touch.
- A value whose line breaks are all CRLF keeps them: `CellEdit.crlf` makes `setText` turn LF back
  into CRLF. A typed text drops the old text's CRLF.

## The toolbar and the type chip

- The toolbar under the field has the type chip, then Cancel and Stage, or Save with Stage edits
  off, as icon buttons. Their words are their names and their tooltips, with the key.
- The chip shows only when there is a choice (`cellTypeOptions`): Value, NULL when the column takes
  it, and DEFAULT when the column has one.
- `CellEdit.nullable` is false when the insert descriptor names the column required. This is why a
  NOT NULL column with no default has no chip.
- With no chip, `EditToolbar` shows `CellEdit.toolbarLabel` in its place. Redis sets it. A SQL edit
  sets none, because the column's header names it.
- NULL and DEFAULT show as the field's placeholder, and a typed text makes the kind a value. On
  NULL or DEFAULT, a typed text and then an empty field goes back to that kind (`fromKind`).

## The keys

- Double-click, F2 and Enter open the editor on an editable cell. On any other cell they warn
  (`editOrWarn`). On a JSON cell that expands, Enter opens or closes its panel instead.
- A typed character on an editable cell opens the editor with that character (`onTypeChar`, `start`
  with a `seed`). On another cell it does nothing and warns nothing. It does not replace an open
  node edit.
- In one line, on true and false, in a list and in a calendar, Enter stages and Escape cancels. Tab
  and Shift+Tab stage and open the next or the previous editable cell. With Stage edits off each of
  them saves, and a write runs (see [postgresql-edits-draft](postgresql-edits-draft.md)).
- `stepCell` walks the row, then the rows shown after or before it. It passes a read-only column, a
  deleted row and a cut cell, and it stops at the ends.
- In the text box, Enter adds a line, Ctrl or Cmd with Enter stages, and Tab goes to the toolbar.
- On true and false, T and F pick and the arrows move. In a list the arrows move, and Enter picks
  the label and stages.
- Escape closes an open list or calendar first (`useEscapeClaim`), and Down opens it again. Alt+Down
  opens the chip's list, and a pick gives the focus back to the field.
- Escape on a toolbar control cancels. The Enter of an IME candidate (`keyCode` 229) does not stage.
- `editHint` gives the field's description: "Enter stages. Escape cancels.", with "Ctrl Enter" for a
  box, and "Alt Down changes the type." with a chip. `GridEdit.commit` names the word: Save ("Enter
  saves.") while an edit writes at once, for SQL and for Redis.

## The focus and a click elsewhere

- A press on the layer's buttons, list or calendar keeps the focus in the field.
- A click elsewhere stages the value, but only while the window has the focus. A switch to another
  window is no blur of the edit.
- The layer hears the focus leave it one task later, for a place that is not its own. The chip's
  list is in a portal and counts as the layer's own.
- Enter and Escape give the focus back to the grid on the edited cell (`useEditFocusReturn`,
  shared with MongoDB's table and tree). It happens one task after the close, and only when nothing
  else took the focus.
- `InCellEditor` takes the focus as it mounts only when the focus is on nothing or in its grid.
  Therefore a row that scrolls back does not take the focus from another control.

## A refused staging

- The reason shows under the field with `role="alert"`, the field's `aria-errormessage` and
  `aria-invalid`. Stage is off until the value changes, and the value stays.
- The draft does not check JSON text. The server's prepare checks it (`codecRefusal`).
- A cut cell and a value of bytes that are not UTF-8 cannot be edited (`CUT_VALUE_TEXT`,
  `BYTES_VALUE_TEXT`).

## One edit at a time

- `start` on another cell stages the open edit first. A refusal keeps the open edit with its
  reason and opens nothing.
- A node edit closes the cell edit, and a cell edit closes the node edit.
- `edit.active` names the cell and the target (`cell` or `node`), and changes only with them.
  Therefore a keystroke and a growth draw the layer and not the grid.
- The cell under edit carries `tv-cell--editing`: a 2 px outline in the edit's focus colour and a
  light fill. The layer finds its anchor by that class. MongoDB's table sets it too.
- A tree row and a JSON node take no outline of their own. The layer's frame over the value is
  their mark.

## The place of the layer

- `useAnchorRect` measures the anchor, the clip and the layer in the host's coordinates. It
  measures in a layout effect after each render, then on a scroll or a resize in one animation
  frame. At most six new measures land in one frame, so the layout effect cannot loop.
- The clip is the grid's scroll viewport less the sticky header. For a cell that is not pinned it
  is also less the index gutter and the pinned columns.
- `placeLayer` is pure. The layer goes below the cell, and above it when the room below is less
  than the layer and the room above is larger.
- When neither side fits, the layer takes the larger side, cut to that room and to no less than
  three rows (`MIN_LAYER_HEIGHT`). Its box then scrolls.
- Left edges align. A layer past the clip's right edge aligns its right edge to the cell's, then
  moves to stay 8 px inside the clip (`CLIP_INSET`).
- The layer is never wider than the clip less 16 px. Wider content, such as a calendar on a 280 px
  panel, scrolls in the layer's box.
- `pickSide` and `shiftInside` of `utils/placement.ts` hold the side rule and the move. A menu's
  `anchorPosition` uses them too.
- The layer is `max-content` wide, so its place does not change its width. The refusal line adds
  220 px at most and wraps.
- A field that covers its cell (one line, a list, a calendar, true and false: `fixedField`) stays
  on the cell when the clip cuts it. A CSS `clipPath` cuts the field where the cell is cut. The
  toolbar's panel moves into the clip alone (`panelShift`).
- A text box is not on its cell and moves as a whole. A cell out of the clip hides the layer.

## A scroll under an open edit

- `keepEditedRows` adds the row under edit to the virtualizer's range, so its cell stays in the DOM
  and can be measured. MongoDB's views share it.
- The layer measures again on a scroll anywhere in the grid, through a capture listener.
- A node in the expanded object's panel clips to the panel's own scroll box too (`clipOf`), so it
  hides when the panel scrolls it away.
- While the cell is out of the clip the layer hides by opacity, takes no pointer, and stages
  nothing on a blur. A field under `visibility: hidden` would lose the focus.
- A key in the hidden layer scrolls the cell back (`reveal` of `useEditScroll`). The layer asks for
  it in the capture phase, before the field, because the field stops Enter and Ctrl+Enter when it
  commits. Without that, a key could commit a cell the user cannot see.
- `useEditScroll` mounts the row through the virtualizer, then scrolls the cell in the grid's own
  scroller, so Tab to the next cell keeps it on the screen. A row off the page scrolls nothing.
- A result panel dragged to a sliver draws no grid. An open edit then stages, with a toast that
  says so (`stageHidden`, from `onCollapse`). A refusal keeps the edit, and the toast says why.
- A page change, a sort or a find that takes the edited row off the page stages the edit, with a
  toast. A refused one closes, and the toast says why, because the grid draws no layer for a row
  off the page.
- A new result closes the edit with no stage.

## The edit of a JSON node

- A value at a key of a `json` or `jsonb` cell edits in the layer on the node's row in the open
  panel (`NodeLayer`). With no open panel the layer covers the cell.
- The field covers the node's value from 160 to 280 px and leaves its key in view
  (`layerShapes.tsx`).
- The kinds are String, Number, Boolean, Null and JSON. Null is JSON's null and not SQL NULL. A
  typed text on Null makes it a String.
- String and Number are one line in monospace. JSON is the text box for an object, an array or a
  long text, else one line. A node edit has no Tab chain: Tab goes to the toolbar.
- **Start.** A double-click on a leaf, or Edit Value on the node's menu. The cell's own checks come
  first, then the JSON ones: no staged NULL or DEFAULT, the draft not held by a review, and the node
  in the text.
- `inputOf` starts from the node's text: a number with its digits, a string decoded, an object or an
  array as JSON. A string with a control character starts as JSON with its escapes, because a
  one-line field drops a line break.
- `valueTextOf` refuses a number JSON does not take (`01`, `.5`, `NaN`) and text that is not JSON.
  For `jsonb` it refuses a string or a key that decodes to U+0000. The six characters `\u0000` typed
  as text are allowed.
- **Save.** It reads the cell's text at that moment, staged or read, and changes the node by
  position (`setNode`). Each other byte stays: digits, key order, a `json` value's spaces.
- The whole new text stages as a cell edit (`mutation.setCell`), so two node edits of one cell are
  one change, and a change that came meanwhile stays.
- A node that is gone says "The value is not in the cell any more." A result with a repeated key, or
  deeper than 512 levels (`MAX_DEPTH`), gives the cell's own reason.
- **Unset Field** removes an object member with one comma (`removeMember`). An array item and the
  whole value cannot be removed.
- After the commit the grid reads again, and a `jsonb` cell shows the server's key order.

## How to change the common things

- **Add an editor kind.** Add it to `EditorKind`, pick it in `editorFor`, draw it in
  `providerCellEditor.tsx`, and say whether it is a text box in `isTextBox`.
- **Change when a text grows.** Edit `AREA_TEXT_LIMIT` or `needsArea` in
  `providerQuery.editOrder.ts`.
- **Change the layer's place.** Edit `placeLayer` and add a case to
  `src/renderer/results/grid/anchoredEditor/__tests__/anchorPlacement.client.test.ts`. The design scenes
  `Components/Anchored Editor` are in the pixel gate, so update their baselines.
- **Take a new date type.** Add its codec to `sqlDateCodecOf` in `sqlDateText.ts`, with a case in
  `src/renderer/features/sqlQuery/edit/__tests__/sqlDateText.client.test.ts`.

## Related

- [postgresql-edits](postgresql-edits.md): the map of the grid edit pages
- [postgresql-edits-draft](postgresql-edits-draft.md): what a stage does to the draft
- [postgresql-runs-result-views](postgresql-runs-result-views.md): the result grid
