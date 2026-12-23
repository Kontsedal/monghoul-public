---
title: Redis data transfer (Export keys and Import keys)
type: module
covers:
  - src/sidecar/dataTransfer/export/partFile.ts @cefe43d9d9be
  - src/shared/providers/redis/redisKeysExport.ts @08289850b71b
  - src/shared/providers/redis/redisKeysImport.ts @c774c24fa383
  - src/shared/providers/redis/redisLimits.ts @4d2e8acc9af9
  - src/sidecar/providers/redis/transfer/redisKeysExportLines.ts @4bbf8b37237c
  - src/sidecar/providers/redis/transfer/redisKeysExportRead.ts @9ff9636618e1
  - src/sidecar/providers/redis/transfer/redisKeysImportLines.ts @5528c630c55c
  - src/sidecar/providers/redis/transfer/redisKeysImportBlock.ts @47a4f0fa9214
  - src/sidecar/providers/redis/catalog/redisScan.ts @a4962dbe0d61
  - src/sidecar/providers/redis/redisTrack.ts @3df665f27acf
  - src/sidecar/dataTransfer/export/redisKeysExport.ts @54a9ddea05f9
  - src/sidecar/dataTransfer/export/redisKeysExportRouter.ts @f17ccf9f7714
  - src/sidecar/dataTransfer/import/redisKeysImport.ts @534d689fd1a0
  - src/sidecar/dataTransfer/import/redisKeysImportFile.ts @148b6c386944
  - src/sidecar/dataTransfer/import/redisKeysImportRouter.ts @5305988e2aa8
  - src/renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.redis.ts @a8a59121caad
  - src/renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.redis.ts @1a3160decc81
  - src/renderer/features/modals/dataTransfer/components/redisExportOptions.tsx @7c11970f4b5d
  - src/renderer/features/modals/dataTransfer/components/redisImportOptions.tsx @ed32c5b818cb
  - src/renderer/features/redis/browser/redisFilterBar.tsx @9930080b28e7
  - src/renderer/features/redis/browser/redisBrowser.filterBar.ts @4491c4a77d22
  - src/renderer/features/redis/browser/redisBrowser.controller.ts @6a3ed55c313b
  - src/renderer/features/sidebar/menu/sidebar.redisMenu.ts @fb24c217976a
edges:
  - {type: uses, target: redis.md}
  - {type: uses, target: redis-key-browser.md}
  - {type: uses, target: redis-writes.md}
  - {type: uses, target: redis-connections.md}
  - {type: uses, target: dataTransfer.md}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/export/__tests__/redisKeysExport.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/import/__tests__/redisKeysImport.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/transfer/__tests__/redisKeysExportRead.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/transfer/__tests__/redisKeysExportLines.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/redis/__tests__/redisKeysImport.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/__tests__/redisTrack.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/redisKeysExport.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/redisKeysImport.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Redis data transfer

Export keys writes the keys of one database that match a pattern to a JSON lines file. Import keys
reads such a file back into a database. This page covers the file, the two operations, their
routes and their windows. Read it before you change what the file holds or how a key is read or
written. Export of a console's reply is on [redis-console](redis-console.md).

The trap: a file with no `summary` line is not whole. The export gives the file its name only
after it writes the summary, and the import refuses a file with no summary. Keep both halves.

## Where the code is

| File | What it holds |
|---|---|
| `shared/providers/redis/redisKeysExport.ts` | The file's types and the skip reasons. |
| `shared/providers/redis/redisKeysImport.ts` | The import's counts, faults, limits and words. |
| `sidecar/providers/redis/transfer/redisKeysExportLines.ts` | The writers of the three kinds of line. |
| `sidecar/providers/redis/transfer/redisKeysExportRead.ts` | `readExportKey`: the read of one whole key. |
| `sidecar/dataTransfer/export/redisKeysExport.ts` | `startRedisKeysExport`: the export and its toasts. |
| `sidecar/dataTransfer/export/redisKeysExportRouter.ts` | The route `redisExport.exportKeys`. |
| `sidecar/providers/redis/transfer/redisKeysImportLines.ts` | `parseImportLine`: a line back to exact bytes. |
| `sidecar/providers/redis/transfer/redisKeysImportBlock.ts` | `redisImportBlock`: the commands of one key. |
| `sidecar/dataTransfer/import/redisKeysImportFile.ts` | `checkImportFile` and `importFileLines`. |
| `sidecar/dataTransfer/import/redisKeysImport.ts` | `startRedisKeysImport`: the import and its toasts. |
| `sidecar/dataTransfer/import/redisKeysImportRouter.ts` | The route `redisImport`. |
| `exportCollectionModal.redis.ts`, `redisExportOptions.tsx` | The export window's Redis part. |
| `importIntoCollectionModal.redis.ts`, `redisImportOptions.tsx` | The import window's Redis part. |
| `sidecar/providers/redis/redisTrack.ts` | Each Redis telemetry payload and the allow list. |

The paths in the table are under `src/`. The four window files are under
`src/renderer/features/modals/dataTransfer/`.

## The file

- The file is JSON lines in UTF-8: a header, one line a key as `{key, type, ttlMs, value}`, and a
  last summary line.
- The header has the version (`monghoulRedisKeys`), the server's kind and version, the database,
  the time, and the user's pattern and type. It has no host, profile or user.
- The summary has the keys written, the skipped keys by reason, and how the export ended:
  `complete`, `keyLimit`, `seenLimit` or `time`.
- A byte string is `{text}` when it is valid UTF-8, and `{base64}` when it is not (`bytesJson`).
  A leading U+FEFF and a NUL stay in the text, because JSON escapes them exactly.
- A score, a stream ID and `ttlMs` keep the server's digits. `ttlMs` is `null` for no expiry.
- A hash is `fields` pairs with no field expiry. A stream is `entries` with no groups.
- A `ReJSON-RL` key has the type `json`, in the header too, and the text of `JSON.GET key`. The
  reader sends no path, because a path of `$` answers a JSONPath array and not the document.
- The skip reasons are `otherType`, `gone`, `changed`, `denied` and `tooLarge`.

## Export: the read of one key

- `readExportKey` reads a key whole in pages of 500. It has its own walk, because the inspector's
  readers cut a cell at 1 MiB.
- A string sends `STRLEN` before `GET`, so a value over the cap is not sent.
- A hash and a set send `HSCAN` and `SSCAN` to cursor 0, and write a repeated item one time.
- `LRANGE`, `ZRANGE ... WITHSCORES` and `XRANGE` read a list, a zset and a stream to a short page.
- Each page counts its bytes when it comes. A key stops at the page that passes 32 MiB and is
  `tooLarge`. Only a JSON document comes whole before the count.
- Each round ends with a closing `TYPE`. `none` is `gone`. Another word reads the key again one
  time with its new type, then counts it `changed`.
- A list and a zset read under `WATCH`, because an index page can repeat or miss an item. The
  first round sends `WATCH`. `MULTI` and `EXEC` after the last page say whether the items changed.
  A null `EXEC` reads the key again one time, then `changed`.
- A refused `WATCH` reads with the closing `TYPE` only.
- After a `WATCH` that holds, a refused `MULTI` or `EXEC` checked nothing, so the value is not
  written. `NOPERM` is `denied`. Another error fails the export.
- A refused `EXEC` first sends `DISCARD`. A refused `DISCARD` fails the export, because each later
  command would only be queued.
- A walk that stops sends `UNWATCH`. A refused `UNWATCH` fails the export, because a `WATCH` left
  on the connection makes a later `EXEC` answer null. A Stop and a closed connection send none.
- `NOPERM` is `denied`. A type outside `REDIS_EXPORT_TYPES` is `otherType`, and so is a JSON key on
  a server that does not know `JSON.GET`. A reply that closes the
  connection at the reader's bound is `tooLarge` with `connectionClosed`. Another error throws.
- `ExportReadBounds` takes the export's `deadlineAt`. A round past it throws `ExportDeadline`. The
  export then ends `time` with a whole file, and the key in the walk is left out.

## Export: the operation

- `startRedisKeysExport` holds one lease of the profile's pool. It takes a new lease after a reply
  over the reader's bound.
- The export scans from cursor 0 with `runRedisScan`, the scan the key browser uses. A key that a
  later action sends again is read one time.
- The export writes `<name>.<operation>.part`. It renames the part file when the summary is
  written. Stop and a failure remove the part file.
- The rename is the commit point. Before it, the operation turns off Stop, Cancel and the stop on
  disconnect (`setStopOnRequestOnly`, `setNotCancellable`). So a done export keeps its new file,
  and a Stop before the rename leaves an old file at the chosen name as it was.
- A failed rename keeps the part file and says where it is.
- An error toast names a part file that the export cannot delete (`partNotRemovedText`).
- The log row is `transfer` and `export`. It has the keys written as `returned`, and the skipped
  keys other than `otherType` as `transfer.failed`. It has no key, pattern or value.
- Each error text passes `scrubRedisExportError`. It cuts the echoed arguments and hides the
  passwords and a pattern that is more than a wildcard.
  A profile that keeps no result data logs the error's code only.

## Export: the bounds

The bounds are `RD_EXPORT` in `src/shared/providers/redis/redisLimits.ts`: 32 MiB a key, 500
items a call, 200 keys a facts read, 1,000,000 keys, 128 MiB of keys seen and 4 hours.

- A seen key costs its base64 name and 64 bytes (`seenCostOf`). The export holds the seen keys to
  find a key that `SCAN` sends two times.
- The export checks each new key against the seen limit before it keeps it, on the last page too.
- The export ends itself at the key limit, the seen limit or the time limit, with a whole file.
- At the key limit with a cursor that is not 0, one more scan action says whether another key
  matches. The end is `complete` only when that action reaches cursor 0 with no new key. When it
  finds no new key and no end, the toast adds "More keys may match."

## Export: the route and the window

- `redisExport.exportKeys` checks that the profile is a Redis one, reads the profile,
  redeems the file grant and starts the export. It answers at once, and the operation runs on.
- The schema bounds the pattern at 4 KiB, the type at 64 characters and the key limit at 1,000,000.
- The window is `export-collection` with a `redis` prop: `database`, `pattern`, `type` and
  `source`. Its title is Export Keys, and its breadcrumb shows `db<N>`.
- The window has one format, JSON Lines, and the fields Key pattern, Key type and Max keys. Max
  keys has the placeholder "No limit" and the help "At most 1,000,000."
- A note says what the file leaves out: keys of other types, keys over 32 MiB, hash field expiry
  times and stream groups.
- Export is off with no file, a pattern over 4 KiB, or a key limit that is not a whole number
  from 1 to 1,000,000.
- A module type, such as `MBbloom--`, cannot be exported. The Key type field says so
  (`TYPE_NOT_EXPORTED_TEXT`) and Export stays off.
- The save dialog offers `<profile>-db<N>-keys.jsonl`.
- The end toast names the count, the database and the file, why the export ended early, and what
  it skipped. The early end names the limit's number.
- With no key and no skip, the toast reads as follows. "No key matched the pattern. The file holds no keys."
  With a chosen type it reads "No key of type T matched the pattern." When keys matched and all
  were left out, it reads "Exported 0 keys" with the skip text.

## Export: where it starts

- The key browser's strip has the Export button (`redisFilterBar.tsx`). Its label hides below
  480 px. It runs `exportKeys` of `redisBrowser.filterBar.ts`.
- A bad pattern or type shows the field's error. Else the window opens with the tab's pattern and
  type and `source: 'tab'`.
- The button is off during a scan, and its title says "Export is off while a scan runs".
- The tree's database menu has Export Keys (`redis.keys.export` in `sidebar.redisMenu.ts`). It
  opens the window with the pattern `*`, any type and `source: 'sidebar'`.
- The Export toggle of the Interface settings hides both entries. Ctrl+K and the console's menu
  have no Export keys row.

## Import: the file checks and the lines

- `checkImportFile` refuses a file before any key is read: a file that is not a keys file or a file
  of a newer version. It also refuses a gzip file and a file with no summary line. A summary with no whole key
  count or no known end is no summary line. Each refusal has its own
  words, such as "The file is not whole: it has no summary line. Export the keys again."
- `checkImportFile` decodes the header and the summary with a fatal `TextDecoder`. A bad one is
  refused with `NOT_UTF8_TEXT`.
- `importFileLines` decodes each line the same way. A line that is not UTF-8 is a bad line
  (`utf8`) and counts as invalid. A line over 64 MiB is a bad line too (`tooLong`).
- `parseImportLine` reads a line back to exact bytes. It does not throw. A bad line names its
  reason only, and not its text, and nothing of it is sent.

## Import: the write of one key

- `redisImportBlock` gives the commands of one key. The run sends `MULTI`, the block and `EXEC` in
  one pipeline, so a key is written whole.
- In the replace mode the block starts with `UNLINK key`, so the old and the new value do not mix.
- The value goes in commands of at most 500 parts (`IMPORT_CHUNK`).
- `PEXPIRE` is last in the same block, so a key does not land with no TTL. A `ttlMs` of 0 had run
  out at export time, and the key counts as `expired`.
- In the skip mode the run first sends `WATCH` and `EXISTS`. A key that exists is kept. A key that
  another client makes before `EXEC` is not written over, and counts as `conflict`.
- In the skip mode a refused or failed `WATCH` or `EXISTS` counts the key as an error and sends no
  block. A failed read does not count as "absent".

## Import: the operation

- `startRedisKeysImport` holds one connection of the pool, leased with no stop signal. So a Stop
  ends the run between keys, and the key in flight is written whole.
- An import runs 4 hours at most (`RD_IMPORT_TIME_MS`).
- After 20 keys refused with `NOPERM` and none written, the run ends, because the user may not
  write the database.
- The import has no write receipt. It is one operation with one log row.
- A lost connection and a stop reply name the line and the count of keys written before it. The
  toast of a Stop says that those keys stay.
- The run keeps the first five lines of each fault: invalid, denied, unsupported, failed.
- `importSummaryText` says each fault one time with its lines. A refused key and a key that needs
  the JSON module "were not written". A failed key "may be written in part".
- The end toast notes a summary that does not match the key lines. It says "Scan again to see the
  keys." when a key was written. The Stop toast (`importStopText`) keeps the lines too. A toast
  that lists lines persists.
- The operation's final text is the end toast's text. The log row keeps the words in
  `transfer.endText`.
- The log row counts a `conflict` as kept, in `duplicates`, with the keys that existed. Each
  error text passes `scrubRedisExportError`.

## Import: the route and the review

- The route `redisImport` has `preview`, `prepare` and `start`.
- `preview` reads the file only: its server, database and key count, and its first five keys. It
  also says whether the connection may write.
- A read-only profile refuses `prepare` and `start`.
- The replace mode asks in each case, with the reason `import-replace` and the count of the file's
  keys that exist now. The skip mode asks only on a write-protected profile.
- The token binds the connection, the database, the mode and the file's size and time. A file that
  changed after the review is refused.
- `countExistingKeys` counts a key whose `EXISTS` the server refuses as `unknown`, and not as
  absent. The review answers `existing`, `unknown`, `refusal` and `checked`.
- The count stops at 1,000,000 keys or 20 seconds, and then says it is a part count.

## Import: the window

- Import Keys on a database row (`redis.keys.import`) opens MongoDB's import window with `redis`.
- `redisImportPart` reads the file after a pick. It keeps Start off for a read-only connection.
- The skip mode starts with no review. The replace mode, and a skip on a write-protected
  connection, ask `prepare` and then the shared confirm (`redisImportConfirm`).
- The confirm says "N keys of the file exist in dbM" (`replaceCountText`). It says that no key
  exists only when the count read each key and the server checked each one.
- The confirm shows the file and the mode as values. It has no `IMPORT` line, because such a line
  reads as a command.
- `RedisImportOptions` shows the mode in Redis's words: "Skip keys that exist" and "Replace keys
  that exist". It shows the file's facts and first keys, and what the file does not restore.
- The window names the database one time, labels each first key with its TTL at export, and wraps
  a long key.
- On a connection that may not import, the window turns the mode and the Replace warning off and
  puts the refusal last, above Start.

## Telemetry

- `redisTrack.ts` holds each Redis payload. `redisKeysExportPayload` and `redisKeysImportPayload`
  send `format: 'jsonl'` and the counts as buckets.
- `REDIS_TELEMETRY_FIELDS` is the allow list. A test holds each payload to it, with planted keys,
  passwords, hosts and names. Export and import add no event name.

## How to change the common things

- **Add a field to a key line.** Edit `keyLineOf` in `redisKeysExportLines.ts` and the types in
  `redisKeysExport.ts`. Then teach `parseImportLine` to read it. If an older build must refuse the
  file, raise `REDIS_KEYS_EXPORT_VERSION`, and raise the highest version `checkImportFile` takes,
  which is written there as a number.
- **Export one more key type.** Add it to `REDIS_EXPORT_TYPES`, `exportTypeOf` and a walk in
  `redisKeysExportRead.ts`. Add its parse to `importValueOf`, its commands to `redisImportBlock`,
  and the type to the export window's list.
- **Change a bound.** Edit `RD_EXPORT` in `redisLimits.ts`. The window's help text and its note
  name 1,000,000 and 32 MiB in words, so change them too.
- **Add a skip reason or an import fault.** Add it to `REDIS_EXPORT_SKIPS` or
  `REDIS_IMPORT_FAULTS`, and give it words in `exportSkipText` or `importSummaryText`.
- **Check the look.** `bun run shot 'Modals/Export Redis Keys'` and `'Modals/Import Redis Keys'`.
  The import also has the scenes Read Only and Replace Confirm.

## Related

- [redis](redis.md): the map of the Redis pages
- [redis-key-browser](redis-key-browser.md): the strip that holds the Export button
- [redis-connections](redis-connections.md): the tree's database menu
- [redis-writes](redis-writes.md): write protection and the review of a write
- [dataTransfer](dataTransfer.md): the operations, the grants and the windows all engines share
- `docs/features/redis.md` §23: the user-facing description
