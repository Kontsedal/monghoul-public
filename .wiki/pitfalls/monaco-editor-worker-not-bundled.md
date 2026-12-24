---
title: Monaco's editorWorkerService worker is not bundled by default, and without it the packaged app draws every diff blank
type: pitfall
covers:
  - vite.config.ts @04af1035ded1
  - src/renderer/features/modals/query/documentDiffModal/diffView.tsx @be94a88d2c2b
  - src/renderer/features/modals/system/logsModal/detail/diffPanel.tsx @ea1205f702b9
edges:
  - {type: related, target: vite-monaco-optimize-chunk.md}
  - {type: related, target: ../decisions/boot-critical-path.md}
last_verified: 2026-12-22
confidence: high
---

# Monaco's editorWorkerService worker is not bundled by default

Monaco, the code editor, computes diffs in a web worker. Vite does not bundle that worker on its
own, so `monacoEditorWorkerPlugin()` in `vite.config.ts` does it. Read this page before you change
that plugin or bump Monaco. The trap: a break shows only in the packaged app, and the app shows no
error.

## The symptom, which reads as a UI bug

Without the worker, Document Diff (`features/modals/query/documentDiffModal/`) and the Logs modal's
query comparison (`features/modals/system/logsModal/detail/diffPanel.tsx`) open, lay out two panes,
highlight both documents and mark nothing as changed. There are no red or green backgrounds, no `+`
or `-` gutter marks and no line alignment. Two documents that differ look identical.

It looks like theming or diff editor options, and both are dead ends. The diff is never computed.
`DiffEditorWidget` gets its changes from `IEditorWorkerService.computeDiff`, a web worker round
trip in `monaco-editor/esm/vs/editor/browser/services/editorWorkerService.js`. With a dead worker
the diff never arrives, and Monaco draws two plain editors.

## Why only the packaged app

`bun run dev` is unaffected, so the bug is invisible in the build you iterate in, and there is
nothing in the source to review. Monaco 0.58 resolves that worker through two paths:

| Build | Path taken | Result |
|---|---|---|
| `serve` | `StandaloneWebWorkerService.getWorkerUrl` → `MonacoEnvironment.getWorkerUrl('workerMain.js', 'editorWorkerService')`, which `vite-plugin-monaco-editor-esm` injects into `index.html` and answers from its esbuild bundle | works |
| `build` | plugin is `serve`-only, so no `MonacoEnvironment` → falls through to `descriptor.esmModuleLocationBundler` | broken without the fix |

And `esmModuleLocationBundler` is the part a bundler has to get right
(in `editorWorkerService.js`):

```js
static { this.workerDescriptor = new WebWorkerDescriptor({
    esmModuleLocation: () => FileAccess.asBrowserUri('vs/editor/common/services/editorWebWorkerMain.js'),
    esmModuleLocationBundler: () => new URL('../../common/services/editorWebWorkerMain.js', import.meta.url),
    label: 'editorWorkerService'
}); }
```

That is a bare `new URL(…, import.meta.url)`, not `new Worker(new URL(…))`. Vite only
recognises the latter as a worker entry. A bare `new URL` is an asset reference, so Vite copies the
file instead of bundling it. Because the file is a few lines, it goes under `assetsInlineLimit` and
becomes a data URI. The chunk then reads:

```js
esmModuleLocationBundler: () => new URL("data:text/javascript;base64,aW1wb3J0IHsgYm9vdHN0cmFwV2ViV29ya2Vy…")
```

…whose decoded body is monaco's **unbundled source**, relative specifiers intact:

```js
import { bootstrapWebWorker } from '../../../base/common/worker/webWorkerBootstrap.js';
import { EditorWorker } from './editorWebWorker.js';
bootstrapWebWorker(() => new EditorWorker(null));
```

A `data:` URL has no hierarchical base, so the first import throws inside the worker:

```
Uncaught TypeError: Failed to resolve module specifier
"../../../base/common/worker/webWorkerBootstrap.js".
Invalid relative url or base scheme isn't hierarchical.
```

The throw happens in a worker whose bootstrap blob then never posts `vscode-worker-ready`, so
`whenESMWorkerReady` (`platform/webWorker/browser/webWorkerServiceImpl.js`) never resolves. It
rejects when the worker fires `error`, but the diff does not hear of that. `postMessage` sends only
once the worker is ready, so the request is never sent and its promise never settles. At most the
console shows an unhandled rejection.

## The fix

`monacoEditorWorkerPlugin()` in `vite.config.ts` is an `apply: 'build'` transform that
rewrites that one call to a `?worker&url` import. That query makes Vite bundle a real worker chunk
and hand back its URL. Build output goes from a data URI to `assets/editorWebWorkerMain-<hash>.js`,
which contains `$computeDiff`.

Details that matter:

- The import specifier must be relative, resolved against `editorWorkerService.js` itself. A bare
  `monaco-editor/esm/…/editorWebWorkerMain.js?worker&url` does not resolve: the package's `exports`
  map sends `./*` to `./esm/vs/*.js`, so the path and its query name no file, and rolldown reports
  `failed to resolve import`. The `exports` map also forces the `.js` suffixes in the dev plugin's
  `customWorkers` (see [vite-monaco-optimize-chunk](vite-monaco-optimize-chunk.md)).
- `apply: 'build'` is deliberate. In dev another plugin already answers the worker label: see
  [vite-monaco-optimize-chunk](vite-monaco-optimize-chunk.md).
- The plugin throws if the string moves. It throws in `transform` when the needle is absent, and in
  `buildEnd` when Monaco loaded but was never patched. A string patch that silently stops matching
  would reproduce this bug on the next Monaco bump. The `buildEnd` arm is guarded on `sawMonaco`,
  because `.storybook/main.ts` builds on the same resolved config and reaches Monaco only when a
  story renders an editor. An unconditional guard would fail `storybook:build` when the last such
  story is deleted.

## What else a dead worker takes with it

`EditorWorkerService`'s constructor registers a link provider and a
`WordBasedCompletionItemProvider` on `'*'`, and both await the same worker. They return nothing,
silently. A report of "the editor stopped suggesting words it can see" next to a blank diff is this
one bug.

## How to verify a fix like this without shipping it

Run `bun run build:renderer` and then check the built artifact: the chunk must exist, and the
reference must not be a data URI.

```sh
ls out/renderer/assets | grep editorWebWorkerMain
grep -o "esmModuleLocationBundler:()=>new URL(.\{0,80\}" out/renderer/assets/monaco-*.js
```

A runtime proof is also cheap, because "the chunk exists" is not "the worker boots". Serve
`out/renderer`, then from a page on that origin recreate monaco's own handshake: the
`getWorkerBootstrapUrl` blob, the `-please-ignore-` message, `$initialize`, two `$acceptNewModel`
calls and one `$computeDiff`. Then assert `changes.length > 0`. Run the **broken shape (the raw
source in a `data:` URL) as a control in the same page**. It must still fail, or the test is passing
for the wrong reason. The fixed chunk returns inner char ranges, and the control fails with the
specifier error quoted above. The protocol is
`{type: 0, vsWorker, req, channel: 'default', method, args}` in and `{type: 1, seq, res, err}` out.
It is in `base/common/worker/webWorker.js`.

## The general rule

**A dependency that asks the bundler for a worker through anything other than
`new Worker(new URL('…', import.meta.url))` is not bundled, and the failure is silent.** Grep a
dependency's `new URL(…, import.meta.url)` calls after a major bump and confirm each one landed as
a chunk rather than an asset. Vite will not warn: emitting an asset *is* the documented behaviour
for that expression.
