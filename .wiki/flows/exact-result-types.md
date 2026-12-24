---
title: Exact result types through edit, copy, charts and export
type: flow
covers:
  - src/sidecar/platform/exactTypes.ts @e5e07d67e27b
  - src/renderer/results/values/exactTypeIndex.ts @510eff2595c8
  - src/renderer/results/values/documentCodegen.ts @fa01cece2361
  - src/renderer/results/resultViewer.inlineEdit.ts @9e5ac604be79
  - src/shared/chart/chartExactness.ts @c8cea81607f5
  - src/sidecar/mcp/tools/workspace/chartTools.ts @5da04fa6a57d
  - src/renderer/results/views/chartView/components/chartDisplay.tsx @40678c9d8503
edges:
  - {type: uses, target: query-execution.md}
  - {type: tested-by, target: ../../src/shared/chart/__tests__/chartExactness.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/query/chartDuringRun.integration.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/detachedResults.client.integration.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/exactTypes.client.integration.test.ts}
  - {type: documented-in, target: ../../FEATURES.md}
last_verified: 2026-12-23
confidence: high
---

# Exact result types through edit, copy, charts and export

The app shows a MongoDB result as relaxed Extended JSON, and that text loses some of the types
MongoDB has. This page says how the lost types travel beside the text, so that an edit, a copy or an
export writes back the value that was read. Read it before you add code that writes or copies a
result value. The trap: a value taken from the shown text alone can change its type in the database.

The text loses these distinctions. A whole-number Double reads like an Int32 (`2`), -0 reads as `0`,
a small Long reads as a number and an undefined field reads as null. A one-key `$` sub-document
reads as the wrapper it looks like. Every view shows that text. Edit and copy carry the exact types.
A chart says when it rounds, and an export of loaded rows keeps the digits of a wide Long. The call
between the sidecar and the window loses types of its own: see [the tRPC
transformer](../decisions/lightweight-trpc-transformer.md).

## Sidecar: the marks

`serializeResultExact` (`src/sidecar/platform/exactTypes.ts`) stores the relaxed Extended JSON value. Beside it
it stores `QueryResult.exactTypes`: `{ path, type, value? }` per lost value, where `path` is keys and indexes
from the value's root and a `long` carries its exact digits. A result holds at most `MAX_EXACT_TYPES`
(10,000) marks. Past that bound the sidecar drops the list and sets `exactTypesTruncated`, so a
plain number in that result may be a Long its text shows rounded. See
[query-execution](query-execution.md) step 8 for how the kernel reads a returned cursor raw.

## Renderer: the index

`indexExactTypes` (`exactTypeIndex.ts`) keeps, for each result value, its marks by path, and for
each top-level document its home: the latest value it was indexed in and its position there. The
result viewer's `resultValue` computed indexes each value (once per value and marks list). A
document asks "this path inside me" (`exactMarkInDocument`, `exactMarksOf`). So a sorted or
filtered view finds the marks of the document it shows. And a document a refetch reused or a
patch moved resolves against its current position, never an old one. The optimistic delete
renumbers the marks (`renumberExactTypes`) and its rollback restores them; the explain write drops
them. A result with no marks indexes nothing. `exactTypesTruncatedFor(doc)` tells whether the result
of a document dropped its marks.

Each mark applies only while the value is still the one the text shows (a number for
`double`, `negZero` and `long`, null for `undefined`). So a value an edit changed since is written
as it is now.

A result past `MAX_EXACT_TYPES` keeps no marks, so a `literalKey` sub-document reads as the
wrapper it looks like, and Edit Document and Clone write that BSON value. Extended JSON text has
the same limit by its specification: Copy Document, a JSON export and an import cannot tell
`{"$oid": "…"}` from an ObjectId. FEATURES §17 states both.
`tests/clientIntegration/tagKeyDocuments.client.integration.test.ts` reads, edits, clones and copies documents with
every wrapper key, `_bsontype` and the transport keys on the fixture.

## What reads them

- **The code generator** (`documentCodegen.ts`) writes `Double(n)`, `Double(-0)`, `Long("digits")`.
  It writes a marked `$` sub-document as a plain object literal rather than `ObjectId(...)`. Edit Document's
  whole-document `$set` reads the marks from the document itself (its copy without `_id` is a new
  object). It leaves out a field marked undefined, since the driver cannot write BSON undefined. A
  nested one, a clone and an insert write null. Clone and Insert read the marks from the document
  they copy.
- **Inline edit**: `startEdit` finds the mark at the edit path (`exactMarkAtPath`) and starts a
  marked number as `double` or `long` (`exactEditType`).
  `editRefusal` refuses a field whose mark
  is `literalKey` while the mark holds (`LITERAL_KEY_DOCUMENT`): the editor would open
  `{ $oid: '…' }` as an ObjectId and save one in place of the sub-document. The refusal covers the field menu's Edit value too, and a staged edit, which starts there. A path the draft of staged edits changes
  (`resultViewer.staging.ts`, `stagedAt`) takes no mark. The shown value is the staged one, and
  the mark of the value it replaces would name the old type. The views draw no mark, so the shown
  result (`shownValue`) is not indexed; the draft's `before` reads the result as read.
- **Copy Document and Copy selection** (`documentCopyText`, built on `exactCopyOf` in `exactTypeIndex.ts`): `JSON.stringify` with a replacer that
  writes each marked value as its canonical wrapper (`{"$numberDouble": "2.0"}`,
  `{"$numberLong": "5"}`, `{"$undefined": true}`). An unmarked document copies as plain `JSON.stringify` text.
- **Copy Value** (`valueCopyText` in `results/values/copyText.ts`): a value inside a document copies as Extended JSON with the exact types of its marks (`valueWithWrappers`). A Long copies its digits, a UUID its text, other binary its base64, and code its source.
- **Charts**: a chart draws numbers as doubles, so it notes a value it
  rounds. See "A chart does not round in silence" below.
- **Export of loaded rows**: the window sends the rows it shows, with the user's inline edits, and
  `exportRowsOf` wraps each Long that a number cannot hold exactly (`wideLong`) as `$numberLong`. So
  the file keeps its digits. Every other value goes as the text shows it, so a small Long stays a
  number and an undefined field stays empty. When the result dropped its marks and a value is an
  integer past 2^53 (`exportMayRound`), the export stops with the toast "Export failed". It asks
  for All matching, which reads from the server. See [modules/dataTransfer](../modules/dataTransfer.md).

## A chart does not round in silence

A chart draws each number as an IEEE double. A safe integer and a finite double are exact there. A
64-bit integer beyond 2^53, a Decimal128 and a PostgreSQL numeric are not, because the double
rounds them. The rule is that a chart does not round them in silence. The chart draws the field and
shows a note. It does not refuse the field, because a refusal is odd for a chart of money. The
table, the copy and the export keep the exact values.

`src/shared/chart/chartExactness.ts` holds the rule for both sides:

- `inexactChartFields(docs, config, marks, textNumbers)` answers the fields of the chart that hold
  such a value. A `$numberLong` is inexact when its digits pass plus or minus
  `Number.MAX_SAFE_INTEGER`. Any `$numberDecimal` is inexact. A numeric text that the chart reads
  as a number (`textNumbers`) is inexact when a double gives back other digits, which takes more
  than 15 significant digits. It reads each field by its dotted path, and it checks every row,
  because one such value is enough. A `count` aggregation measures nothing, so it answers no value
  field, except on a box plot, which draws every value. Each field comes once, with the first kind
  found.
- `roundedChartNote(fields, language)` is the one sentence both sides show. It names the fields,
  says what they hold, and says the table, copy and export keep the exact values.

The chart view (`chartView.controller.ts`, `chartRoundingNote.ts`) reads the rule for the saved
configuration. `chartDisplay.tsx` shows one line above the chart that names the fields, with the
note behind its Details (`RoundingLine`, `role="note"`, `data-testid="chart-rounded"`), and the
saved PNG carries the note. The chart editor shows the same line above its chart
(`data-testid="chart-preview-rounded"`). The MCP tool
`chart_set` (`chartTools.ts`) runs the same check on the tab's result, saves the config, and adds
the note to its answer.

Tests: `src/shared/chart/__tests__/chartExactness.unit.test.ts` checks the rule.
`tests/integration/routers/query/chartDuringRun.integration.test.ts` checks that a chart saved
during a run keeps both the chart and the run's result, whatever the write order.
`tests/clientIntegration/detachedResults.client.integration.test.ts` checks that a detached window
keeps a Long beyond 2^53 and a Decimal128 wrapped, and copies and exports them exactly. It also
checks that the window notes that its chart rounds them, and saves a count chart on the tab.
