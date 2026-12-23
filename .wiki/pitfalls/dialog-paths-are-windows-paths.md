---
title: A path from deps.dialog is a WINDOWS path on Windows
type: pitfall
covers:
  - src/renderer/features/modals/dataTransfer/fileFormats.ts @cc13b4ff523c
  - src/renderer/platform/deps.ts @64be1c65d63b
  - src/renderer/features/modals/system/connectionModal/sqlite/sqliteForm.draft.ts @2811308e7e4d
  - src/renderer/features/modals/system/connectionModal/sqlite/sqliteForm.controller.ts @435771ba058d
edges:
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: shell-quoting-eats-escapes.md}
last_verified: 2026-12-22
confidence: high
---

# A path from `deps.dialog` is a WINDOWS path on Windows

Read this page before you split a file path in the renderer. The renderer has no `node:path`. Every filesystem path that reaches a logic file comes from
`deps.dialog.*`, the Tauri file-dialog plugin, and on Windows those paths are separated by `\`,
not `/`.

## The rule

Any logic file that splits a dialog path must split on **both** separators:

```ts
// src/renderer/features/modals/dataTransfer/fileFormats.ts
export function extractCollectionName(filePath: string): string {
  const filename = filePath.split(/[/\\]/).pop() || '';
  return filename.replace(/\.(json|jsonl|ndjson|gz|csv|tsv|xlsx|xls)$/i, '');
}
```

A `split('/')` here returns the whole `C:\Users\…\orders.json` string as one segment, so the
derived collection name becomes the entire path.

## Who reads a dialog path

These functions derive a basename from a dialog path, and split on both separators:
`extractCollectionName`, and `fileBaseName` in `sqliteForm.draft.ts`. `detectFileFormat` and the
`hasExtension(…, '.tsv')` checks of the import modals read only the extension, so the separator does
not matter to them.

One site splits on `/` only: `allowFolder` in `sqliteForm.controller.ts` uses
`path.lastIndexOf('/')` to name the folder in an error message. It runs only after
`dialog.folderAccess` answers something other than `granted`, which is the Mac App Store case, so
the paths there use `/`. Do not copy that line into code that also runs on Windows.

The sidecar does not have this problem, because it uses `node:path`, which knows the platform's
separator.
