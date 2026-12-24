---
title: Aggregation builder state, and how its three copies of one pipeline stay equal
type: flow
covers:
  - src/renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.controller.ts @48c4289f8b34
  - src/renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.seed.ts @5c6cbab39828
  - src/renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.codePanel.ts @12657338da64
  - src/renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.schemaFields.ts @9f959913a3c7
  - src/renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.previewRunner.ts @832c746b0e9a
  - src/renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.preview.ts @c2a187d3db07
  - src/renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.stageActions.ts @ebf8da4a5f58
  - src/renderer/features/mongodbQuery/aggregationBuilder/codegen/pipelineCodegen.ts @05f3188806c4
  - src/renderer/features/mongodbQuery/aggregationBuilder/codegen/stageBodyScanner.ts @bf4a73f7777e
  - src/renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.view.tsx @c3e425e75fd4
  - src/renderer/features/mongodbQuery/aggregationBuilder/stageError.ts @5f0dc6132cd1
  - src/renderer/features/mongodbQuery/aggregationBuilder/codegen/lookupFields.ts @fe998bd92b51
  - src/renderer/features/mongodbQuery/queryTab.controller.ts @b0e6067a4f69
  - src/renderer/features/mongodbQuery/queryTab.modeSwitch.ts @2aae7b6533c8
edges:
  - {type: uses, target: ../guides/client-architecture.md}
  - {type: related, target: query-execution.md}
last_verified: 2026-12-23
confidence: high
---
# Aggregation builder state

The aggregation builder edits a MongoDB pipeline as a list of stage cards. The same tab can also
show the pipeline as code. So one pipeline exists in three places at once, and each holds something
the others cannot. Read this page before you change the builder, its save or the switch between the
two modes. The trap: a write from the wrong copy replaces a newer edit with an older pipeline.

| Copy | Holds | Written by |
|---|---|---|
| the controller's `stages` signal | everything, while the builder is open | every edit, through `writeStages` |
| the tab's code | the enabled stages only, as `db.collection(…).aggregate([…])`, where the collection name is a string literal made by `collectionCall` (`codeLiterals.ts`), inside the code the builder keeps | the 300ms code sync, and the dispose flush |
| the tab's saved `builderStages` | skipped stages, collapse state, stage ids | the 1000ms persist, and the dispose flush, both through the builder save lane |

Switching to the code editor disposes the controller (`attachWhen` in `queryTab.controller.ts`),
and switching back builds a new one. So every round trip is a seed from the other two copies.

## The one way into code mode

The toolbar's Builder toggle emits `editorModeSwitch`, and the query tab's listener sends a
builder → code switch through `switchToCode` (`queryTab.modeSwitch.ts`), in this order:

1. `aggregationBuilder.flush()` writes an edit the 300ms sync still holds.
2. The formatter runs over the buffer, and a changed result is written as the tab's code.
3. Only then does the mode flip, which disposes the builder.

The builder stays editable while the formatter runs. So after the formatter answers, the switch
flushes again, and if the code moved, it formats the newer code instead (`FORMAT_ATTEMPTS`, three
times). After the third it keeps the newest code unformatted. So the switch never writes formatted older
code over a newer edit.

A switch back to the builder while the formatter runs wins, because the listener records the last
requested mode, and the switch then writes nothing. The restore of a saved mode at tab open sets the
mode before it emits, so it does not take this path.

Back to Code Editor and a stage's Edit in Code Editor take the same path. The second first asks the
code editor to open at that stage (`onEditAsCode` with the stage id).
The ask is a locator, not an offset:
`deps.editorBuffer.requestRevealOnMount` keeps it until the query editor mounts, which is after the
format. The editor then runs `stageOffsetInCode` over the code it holds. A skipped stage is not
in the code, so the editor opens as usual.

## The seed rule

The saved stages win only while they still produce the tab's code. `applySeed` checks that
synchronously first with `sameCodeText`, which is the common case and needs no formatter. When the
texts differ it parses the code and asks `describesSamePipeline`. If the code describes a
different pipeline, the code editor changed it, and the builder seeds from the code.

The saved stages do not win unconditionally. Otherwise a pipeline edited as code would come back in
the builder as it was before the edit. The next builder edit would then write that old pipeline over
the code.

These rules keep the saved copy current:

- **The dispose flush.** A debounce that dispose cancelled would lose an edit made less than
  300ms before a switch. So `ctx.onDispose` writes what either still owes.
  The persist goes to the window's builder save lane (`submitBuilder`). The lane belongs to the
  root and not to this controller, so the write still reaches the sidecar after the dispose. A
  failed save of the pipeline or of its code shows "Could not save the pipeline" with its reason,
  once per episode (`createUnsavedToast`), and the tab strip marks the tab Not saved. See
  [flows/tab-save-lanes](tab-save-lanes.md).
- **The record cache.** `tab.setBuilderState` broadcasts nothing, so the `tabGetQuery` record would
  keep the stages the tab was opened with. Every persist also writes that record with
  `tabGetQuery.write`.

The writes wait for `seedSettled`, which turns true when the seed has set the stages. The seed
parses the code asynchronously, and until it sets the stages the builder holds its empty start. A
flush in that window would write the empty start as an edit, and a quick switch to the code editor
would replace the tab's query with `aggregate([])`.

The persist also skips a revision that `lastPersistedRevision` holds. The seed sets it to its own
result only when it restores the saved stages and their collection name unchanged. So a mount does
not write back what it loaded. The other arms leave it at the revision from before the
seed, so they persist once. That write matters for the parse arm, because the saved stages then
match the code and the next mount skips the parse.

## The code the builder does not own

The builder owns the collection name and the pipeline array. It keeps the rest of the tab's code as
it was typed (`KeptCode` in `pipelineCodegen.ts`), in three parts:

| Part | Holds | Example |
|---|---|---|
| `before` | the code before `db.` | `const since = new Date('2024-01-01');` |
| `afterArray` | the code between `]` and the call's `)` | `, { allowDiskUse: true }` |
| `after` | the code after the call's `)` | `.toArray()`, or a statement after the call |

`generatedCode` writes the pipeline inside these parts, so an edit keeps them. Nothing saves them
with the builder stages. The seed reads them from the tab's code on every mount, whichever arm wins,
because the code is where they live. So the synchronous check generates the saved stages inside the
kept code (`keptCodeOf`) before `sameCodeText` compares, and `describesSamePipeline` compares the
pipelines only.

`parsePipelineCode` takes the stage bodies from the formatted code and the kept code from the code
as typed. The formatter puts a chain such as `.aggregate([…]).toArray()` on lines of its own, so the
call regex accepts whitespace around each `.`. `closingBracket` in `stageBodyScanner.ts` finds the end of the array and of
the call, past brackets in strings, comments and regex literals.

The parser also refuses an array it cannot write back whole (`holdsWholeArray`): a variable, a
spread, or an object with no `$operator` key. Dropping one would let the next edit delete it from
the code.

A comment between two stages goes into a stage body (`parseStageObjects`). A comment on the line
after a stage ends that stage's body, because it is about that stage. Any other comment starts the
next stage's body, and `stageCode` writes it back on the lines above the stage. A comment after
the last stage ends the last body. So `holdsWholeArray` compares the code and the comments apart
(`splitComments` in `stageBodyScanner.ts`): the same code, and the same comments in the same order.
`stageCode` also puts the stage's ` }` on its own line after a body that ends in a line comment,
where the comment swallowed it.

### Code the builder cannot read

When the code is not a pipeline the builder can hold, the seed sets `unreadableCode`. The view then
shows a warning above the stages that names the code and says the first edit replaces it, with a
Back to Code Editor button. The notice goes when the sync or the flush writes the code. It clears
300ms after the edit that moved the stages, so the bridge lists it as a value that moves alone.

The builder shows a notice and does not refuse the switch. Every collection tab opens with a
`find()`, and the builder is how a user starts a pipeline from one. The restore of a saved builder
mode at tab open has no switch to refuse.

## The code panel shows the code formatted

`codePanelCode` is `generatedCode` run through `deps.formatter`, the formatter `switchToCode` uses.
It runs only while the panel shows, 300ms after the code stops moving, and the panel keeps the last
formatted copy until the next one lands. Copy copies the same text. A body the formatter cannot read
shows as it was typed. It is for display only: the sync, the persist and the seed still use the
code as generated.

The panel's width is a view preference, not tab state: `codePanelSize` reads `deps.kv` at
construction and `onCodePanelResize` writes it when a drag of the edge ends. That is the view's
`onLayoutChanged` with `isUserInteraction`. The width is held to the panel's own bounds, 18% to 60%, and starts at 30%.

## The preview rules

A stage's preview is the pipeline run down to that stage, so it depends on every stage above it.
`aggregationBuilder.preview.ts` holds the pure checks, `aggregationBuilder.stageActions.ts` drops
previews on an edit, and `aggregationBuilder.previewRunner.ts` runs them.

- **An edit after the preview landed** drops every preview from the edited position down
  (`dropStalePreviews`). The one exception is a body edit on the stage itself: its preview stays,
  so the card does not blank under the typing.
- **That kept preview is out of date, and says so.** `isPreviewStale` compares the body the
  preview ran with (`PreviewResult.forBody`) against the body now. It is derived, not a stored
  flag, so typing the old body back makes the preview current again.
- **An edit while the preview ran** is checked when the answer arrives (`previewArrival`). A
  changed stage above the target drops the answer. A changed target body keeps it, marked stale.
- **A newer run of the same stage wins.** `latestPreviewRequest` numbers each request, and an
  overtaken answer is not stored. Only the latest request clears the spinner.
- **A scope change clears everything.** An effect clears all previews when the collection, the
  database or the connection changes.
- **The count is a floor when capped.** `PreviewResult.capped` is true when one of two cuts
  shortened the output. Either the output cap's `$limit: 20` was appended and filled, or the
  sidecar stopped at its own preview limit and said so with `hasMore`. The second cut is the only one a
  stage that is its own `$limit` can hit, and the only one with the output cap off. The server
  still runs every stage before the cut.
- **A failure can point above itself.** The error lands on the stage that was run, but MongoDB
  may have rejected one above it. `findNamedEarlierStage` names that stage when the message names
  exactly one stage operator and only one enabled stage above the target uses it, and the runner
  stores it as `PreviewResult.namedStage`. Anything less certain names nothing.
- **Auto preview does not write.** The timer re-reads Auto when it fires, and it skips a prefix that
  holds an enabled `$out` or `$merge`. Run to here runs one, and asks first only where write
  protection covers the target. After the confirm the runner sends `confirmedWrite`, the digest of the pipeline code the confirm showed, and
  the server checks it. The runner sends no bypass flag.
- **A stage's output opens in a tab, not in this one.** The preview's Open in new tab
  (`openStageInNewTab`) opens the enabled stages down to that stage as a new query tab
  beside the builder's. The new tab is on its connection, database and collection, and it runs nothing. The tab's
  one stored result stays the tab's own, so a preview needs no result slot of its own. The code
  keeps the options after the array (`keptCode.afterArray`), the title names the last enabled
  stage, and a prefix with an enabled `$out` or `$merge` opens nothing.
- **A tab under an assistant's review previews nothing.** Run to here shows the Run hint and
  sends nothing (`blockRunUnderReview`), and the sidecar refuses the tab's preview anyway.
- **A rerun keeps the last answer.** `StagePreview` shows the spinner only for a stage with no
  answer yet. A rerun keeps the last answer on screen with a Running again note, so the documents
  the user opened stay open.
- **A row stops its own preview.** `stopPreview` finds the running operation of kind `preview` on
  this tab in the operations feed (`operationsMap`), because `tab.executePreview` takes no
  operation id. It cancels it with `operations.cancelTask`, as the footer's Cancel does. The
  answer comes back as a cancelled preview.

## The Lookup Helper edits text

`lookupFields.ts` reads the four form fields out of the stage body with a scanner
(`stageBodyScanner.ts`, shared with the `$facet` branch reader) and writes one value back in
place. It evaluates nothing. An edit never writes a fresh four-key object, because that would delete a pipeline `$lookup`'s `let` and `pipeline`, and every comment. A body
the scanner cannot walk turns the form off.

A value ends after its last token, so a comment after it is not part of it. Replacing the value
keeps the comment, and a new key's comma goes before a line comment, not inside it.

## Traps

- **Prettier does not normalise for a comparison.** It keeps an object expanded when the source
  broke the line after `{`. So `{ a: 1 }` and the same object on three lines stay different after
  formatting. `canonicalBody` drops whitespace, quote style, identifier-key quotes and trailing
  commas instead, and keeps comments, because a comment added in the code editor is an edit.
- **`canonicalBody` has to read tokens.** A string, a regex literal and a comment are copied as
  written. If it removed the spaces inside `/a b/` or the `,` inside `'a,}'`, a code edit to either
  would compare equal, and the saved stages would overwrite it. When it cannot tell, it says
  "different", because then the code wins.
- **The codegen test mocks the formatter as the identity.** So it cannot see a shape Prettier makes.
  For example, an `.explain()` chain can parse there and fail in the app, because Prettier moves
  `.aggregate` to a line of its own. The controller test runs the real formatter, so a claim about
  formatted code belongs there.
- **A module query has no cache in a root with no subscriber to it.** In the controller test
  nothing reads `tabGetQuery`, so a `tabGetQuery.write` there is not observable with `peek`. The
  test spies on `write` and runs the updater it was given.

## Not built

These layouts were rejected:

- **The flow rail**, a column of per-stage document counts. The counts are floors under the
  20-document output cap, so they say little.
- **The focus split**, one stage beside its output. It changes how a pipeline is read.

Revisit them for pipelines well over fifteen stages, where the dense outline starts to scroll.
