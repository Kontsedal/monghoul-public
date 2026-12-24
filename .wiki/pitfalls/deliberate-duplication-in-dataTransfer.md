---
title: Near-identical functions in dataTransfer that must NOT be merged
type: pitfall
covers:
  - src/sidecar/dataTransfer/export/exportWriters.ts @17cb25c9fc4a
  - src/sidecar/dataTransfer/export/queryResultExportService.ts @002a0502cac0
  - src/sidecar/dataTransfer/import/importTypeCoercion.ts @036f22cefbda
  - src/sidecar/dataTransfer/generate/dataGenerator.ts @e31035bc421b
edges:
  - {type: related, target: ../modules/logic.md}
last_verified: 2026-12-23
confidence: high
---

# Near-identical functions in `dataTransfer` that must NOT be merged

The import and export code holds two pairs of functions that look like copy-paste and are not. Read
this page before you merge either pair. One pair names the exported columns differently. The other
pair does opposite things with a value it cannot read. Its functions mostly agree on a good value,
so they look like duplicates.

## `flattenObject` — two of them, and the column names depend on which

`exportWriters.ts` and `queryResultExportService.ts` both flatten a document into
dotted/bracketed keys for CSV and XLSX. They are not interchangeable:

| | `exportWriters` | `queryResultExportService` |
|---|---|---|
| Array elements | `key[i]` (bracket indices) | `key.i` (dot indices) |
| BSON values | `toString()` of a BSON class instance (`isBsonValue`) | `extractExtendedJSONValue` (an EJSON pattern matcher) |
| `flattenArrays` default | `false` | `true` |

**Merging changes exported column headers.** A user's saved spreadsheet template, a downstream
import mapping, or a diff against last month's export all break on `items[0].sku` becoming
`items.0.sku`. So this is not a refactor, it is a format change: **unify only behind an explicit
decision about which column naming is correct, and treat it as user-visible.**

## Import coercion vs generate coercion — opposite failure semantics

`importTypeCoercion.ts` and `dataGenerator.ts`'s `convertToType` / `parseLiteralValue` both turn
a loose value into a typed one. They disagree about the bad case:

- **Generate's `convertToType` falls back to a default**, such as `0` or `new ObjectId()`. It makes
  documents for the user to insert, so a field gets a value. Its `parseLiteralValue`, which reads a
  literal the user typed, gives `null` for a bad number.
- **Import falls back to `null`** for a number, a boolean, a date or an ObjectId. The user can then
  find a cell that could not be read. A default would invent data from the user's own file.

Merging them means picking one of those, and either choice is a bug in the other caller:
generated documents with `null` holes, or imported rows quietly filled with zeroes.

## How to verify

The distinction is in the fallback arms, not the signatures:

```bash
grep -n 'flattenArrays\|isBsonValue\|extractExtendedJSONValue' src/sidecar/dataTransfer/export/exportWriters.ts \
  src/sidecar/dataTransfer/export/queryResultExportService.ts
```

If a future change makes the two `flattenObject`s agree on indices, BSON handling and the
`flattenArrays` default, then they are one function and this page is out of date. Check
the export column names against a fixture before believing it.
