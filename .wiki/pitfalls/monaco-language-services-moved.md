---
title: monaco.languages.typescript typechecks and is always undefined: use the top-level export
type: pitfall
covers:
  - src/renderer/editor/monacoSetup.ts @42a94ff41cad
  - src/renderer/editor/mongodb/stageEditor.tsx @9336609eeccf
  - src/renderer/editor/mongodb/queryEditor.tsx @6783d1b311ee
  - src/renderer/editor/mongodb/useIntellisenseReadiness.ts @68e9b4f37762
  - src/renderer/editor/mongodb/__tests__/monacoTypescriptNamespace.client.test.ts @e60b7a775390
edges:
  - {type: related, target: vite-monaco-optimize-chunk.md}
  - {type: related, target: ../modules/editor.md}
last_verified: 2026-12-24
confidence: high
---

# `monaco.languages.typescript` typechecks and is always undefined

Read this page before you change the TypeScript or JavaScript settings of the code editor, Monaco.

## The rule

Reach the TypeScript language service through the package's top-level export:

```ts
import { typescript } from 'monaco-editor';
typescript.javascriptDefaults.setDiagnosticsOptions({ noSyntaxValidation: true });
```

Do not use `monaco.languages.typescript`. From `monaco-editor@0.56` on, 0.58 included, that property
has no runtime value. `esm/vs/index.js` exports `typescript`, `json`, `css` and `html` as named
exports, and the `languages` namespace does not carry them. A search over
`node_modules/monaco-editor/esm/` finds nothing that assigns the property.

## Why it is silent

The things that normally catch a dead accessor do not catch this one.

1. **It typechecks.** `editor.api.d.ts` in `monaco-editor` still declares `languages.typescript`, as
   `{ deprecated: true }` with a `@deprecated Use the new top level "typescript" namespace instead`
   note.
2. **It lints clean.** Biome has no rule for a property that is declared and absent.
3. **An optional chain turns it into a plausible story.** `languages.typescript?.javascriptDefaults`
   reads as "the contribution has not loaded yet", which is a real Monaco pattern, so the natural
   response is to retry. No retry can help, because the property is not lazy.

## What a dead accessor looks like

- The optional chain makes `setDiagnosticsOptions` a no-op, so an aggregation stage body with more
  than one key shows a red squiggle. Monaco parses a bare `{ name: 'x', ts: 1 }` as a labelled
  statement, a comma operator and then an unexpected `:`. The markers are `';' expected.`,
  `Declaration or statement expected.` and two `Unused label.`.
- `getTypeScriptWorker()` through it throws on every try, so an "IntelliSense ready" state never
  arrives.

Do not blame a lazily loaded contribution for either: no retry helps.

## Two things the settings need

- **`noSuggestionDiagnostics`** as well as `noSemanticValidation` and `noSyntaxValidation`. Without
  it a two-key body still gets two `Unused label.` markers at Hint severity.
- **Set them at module scope, not in a `beforeMount`.** They are one setting on one Monaco instance,
  and a `beforeMount` makes the result depend on which editor opened first. They live in
  `monacoSetup.ts`, beside `loader.config({ monaco })`.

## How it is pinned

`src/renderer/editor/mongodb/__tests__/monacoTypescriptNamespace.client.test.ts` asserts the runtime
shape both ways: `typescript.javascriptDefaults` is defined and `languages.typescript` is undefined.
It also reads the call sites for the dead accessor: `stageEditor.tsx`, `queryEditor.tsx`,
`useIntellisenseReadiness.ts`, `typescriptDefaults.ts` and `monacoSetup.ts`. It reads their parse with comments and strings
blanked, so the files that explain the accessor by name do not fail the check. A control finds
the top-level `typescript.typescriptDefaults` calls. The test imports Monaco for real. That takes
seconds, and far longer with a cold transform cache, so the import is in `beforeAll` with its own
timeout.
