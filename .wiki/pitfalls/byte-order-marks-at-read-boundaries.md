---
title: Byte-order marks at read boundaries
type: pitfall
covers:
  - src/sidecar/dataTransfer/export/exportWriters.ts @17cb25c9fc4a
  - src/sidecar/dataTransfer/import/jsonValueStream.ts @281ad9235cc3
  - src/sidecar/dataTransfer/import/jsonImportFile.ts @f80888440ee9
  - src/sidecar/dataTransfer/import/importTypeCoercion.ts @036f22cefbda
  - src/sidecar/system/system.ts @74b064495092
edges:
  - {type: uses, target: ../modules/dataTransfer.md}
  - {type: tested-by, target: ../guides/testing.md}
  - {type: related, target: tests-that-cannot-fail.md}
last_verified: 2026-12-23
confidence: high
---
# Byte-order marks at read boundaries

Read this page before you add a reader of a user's file, or before you change the CSV export.
Every file Monghoul reads for a user can start with a UTF-8 byte-order mark, and on Windows many
do. Notepad, PowerShell's `Out-File` and `Set-Content -Encoding utf8`, and Excel's "CSV UTF-8"
export all write one. It is three bytes (`EF BB BF`). `readFile(…, 'utf-8')`,
`Buffer.toString('utf-8')` and `StringDecoder` hand them back as a real `U+FEFF` character at the
front of the string. It renders as nothing in every editor, diff and terminal.

## Without the strip: JSON fails loudly

`EJSON.parse` refuses a leading `U+FEFF` with `JSON Parse error: Unrecognized token`, quoting a
character the user cannot see. The mark also changes which code path the file takes. `sniffShape`
(`jsonValueStream.ts`) skips whitespace and then requires `[` or `{`, and a BOM is neither. So an
ordinary `mongoexport` dump answers `unstreamable`, and the import falls through to the whole-file
read, whose per-line fallback fails on the same character.

## Without the strip: CSV fails quietly, which is worse

`csv-parse` has a `bom` option that defaults to `false`, so the mark becomes part of the first
header cell, and the import succeeds:

```
no BOM  : [{"id":1,"name":"Ada"}]
with BOM: [{"<U+FEFF>id":1,"name":"Ada"}]
```

Every row reports success. The documents land with a first field named `<U+FEFF>id`, which looks
like `id` on screen and matches no query for `id`.

## Where to strip it

A leading BOM is an encoding marker and not content. So each reader removes it in one place, where
bytes become text, and no consumer has to know the rule:

| Reader | Seam | How |
|---|---|---|
| Streamed JSON import | `decodeUtf8` → `stripLeadingBom` (`jsonValueStream.ts`) | wraps the decoded chunk stream, strips once from the first non-empty chunk |
| Whole-file JSON import | `readJsonImportFile` (`jsonImportFile.ts`) | `stripBom` on both the plain and the `.gz` return |
| CSV import | `csvParseOptions` (`importTypeCoercion.ts`) | `bom: true` |
| Theme import | `system.readFile` (`system.ts`) | strips before returning to the renderer; the route takes a read grant, not a path |

The import of one file and the import of a folder share the first three through
`openDocumentSource` (`import/documentSource.ts`), so one edit in a reader covers both.

The other import readers remove the mark too. Import into Table reads JSON with
`openJsonValueStream` and CSV with its own `bom: true` (`sqlImportFile.ts`). The Redis keys import
decodes each line with a `TextDecoder`, which drops the mark (`redisKeysImportFile.ts`).

Only a leading mark is removed. A `U+FEFF` inside a value is content and survives; both the
import tests and `tests/integration/routers/system.integration.test.ts` pin that separately, because a
`replaceAll` here would corrupt data instead of repairing it.

## Two rules for writing about this

1. Never put a literal BOM in source or in a test, because it is invisible to the next reader.
   Build it from its code point, `String.fromCharCode(0xfeff)`, and in prose write `<U+FEFF>`.
2. Assert on the key, not the count. The CSV case passes with the bug present if it only
   checks `result.success === 2`. `expect(Object.keys(inserted[0])).toEqual(['id', 'name'])` is
   what fails. Same shape as [tests-that-cannot-fail](tests-that-cannot-fail.md).

## The export side writes one for CSV

`CSV_BOM` in `exportWriters.ts` leads a CSV export by default, because Excel otherwise shows every
non-ASCII value as mojibake. `csvBom: false` turns it off, and the collection-export dialog offers
the switch. Writing it is safe because every import strips it.

- The mark is written to the gzip's input, not to the file stream. In front of the gzip magic it
  would corrupt the archive.
- Assert on bytes. `readFileSync(path, 'utf8')` strips a leading BOM and
  `String.prototype.trim()` treats `U+FEFF` as whitespace, so a string-level assertion cannot see
  whether the bytes were written (see [tests-that-cannot-fail](tests-that-cannot-fail.md)).

Strip on every read, and write only for CSV. No one expects a BOM in JSON, and `EJSON.parse`
refuses it.
