---
title: "Monaco and Vite: one worker path for dev and one for the build, and chunks without cycles"
type: pitfall
covers:
  - vite.config.ts @04af1035ded1
  - src/renderer/editor/monacoSetup.ts @42a94ff41cad
  - scripts/checks/boot-budget.ts @eebe5b0f3430
edges:
  - {type: related, target: bun-bson-v8-snapshot.md}
  - {type: related, target: ../decisions/boot-critical-path.md}
last_verified: 2026-12-24
confidence: high
---

# Monaco and Vite: two worker paths, and chunks without cycles

Monaco is the code editor, and its files are large. Three settings in `vite.config.ts` exist for it:
how the dev server serves its workers, how the build bundles its editor worker, and how the build
splits it into chunks. Read this page before you change one of them, or when a build crashes with
`is not a constructor`.

## Dev: `vite-plugin-monaco-editor-esm`, for `serve` only

The plugin bundles each Monaco worker with esbuild into a standalone file, serves it from a dev
middleware and sets `self.MonacoEnvironment.getWorkerUrl` through `index.html`. So the large
`typescriptServices.js` inside the TypeScript worker does not go through Vite's import analysis. It
needs:

```ts
// 1) Workers through customWorkers with explicit .js paths. The plugin's own entries do not
//    resolve through monaco-editor's package.json exports, and esbuild then fails with
//    `Could not resolve .../editor.worker`.
monacoEditorPlugin({
  languageWorkers: [],
  customWorkers: [
    { label: 'editorWorkerService', entry: 'monaco-editor/esm/vs/editor/editor.worker.js' },
    { label: 'json', entry: 'monaco-editor/esm/vs/language/json/json.worker.js' },
    { label: 'typescript', entry: 'monaco-editor/esm/vs/language/typescript/ts.worker.js' }
  ]
})

// 2) An absolute base in dev. The plugin mounts its middleware at `config.base + publicPath`, and
//    './monacoeditorwork/...' does not match a `/monacoeditorwork` request, so the worker fetch
//    gets index.html. The packaged Tauri build needs the relative base.
base: command === 'build' ? './' : '/',

// 3) Monaco excluded from optimizeDeps, so its modules are served one by one and not as one
//    pre-bundled chunk of several megabytes.
optimizeDeps: { exclude: ['monaco-editor'], ... }
```

`monacoSetup.ts` must not set `self.MonacoEnvironment`, because that replaces the plugin's wiring.
It must not use `?worker` imports. It points the loader at the bundled module with
`loader.config({ monaco })`.

Before you remove the plugin, open an editor, a diff view and a JSON view in dev: the plugin is what
answers the worker labels there.

## The build: Vite bundles the workers, and one needs help

Do not run the plugin in the build. Its `writeBundle` joins `root`, `outDir`, `base` and
`publicPath`. With `root: 'src/renderer'` and an absolute `outDir` that is a wrong nested path, so
the packaged `index.html` would get a 404 for its workers. In the build, Vite bundles Monaco's
language workers from their `new Worker(new URL(…, import.meta.url))` calls.

The editor worker is the exception. `monacoEditorWorkerPlugin` in `vite.config.ts`
(`apply: 'build'`) rewrites its descriptor to a `?worker&url` chunk, and fails the build when Monaco
no longer holds the string it rewrites. Without it every diff view renders blank (see
[monaco-editor-worker-not-bundled](monaco-editor-worker-not-bundled.md)).

## Never split Monaco by size: a circular chunk is a crash

In an ESM cycle a binding can be read before its initializer runs. A class then comes out
`undefined` where it is used, and the app dies with `TypeError: dt is not a constructor` the first
time anything mounts an editor. Monaco's core (`vs/base`, `vs/platform`, `vs/editor/common`) is one
large set of modules that import each other, so byte boundaries cut through it.

`chunkGroups` in `vite.config.ts` declares three Monaco groups, and they are the only groups that
keep `includeDependenciesRecursively: true`. That closes each group under its dependencies, so the
core lands whole in one chunk.

With the installed Monaco, only the last group, `monaco`, takes the code, so all of Monaco's main
thread code is one chunk of more than 4 MB. The first group looks for folders under
`basic-languages/`, and Monaco now keeps its languages under `vs/languages/definitions/`. That chunk
is off the boot path, so its size is accepted. Each other split makes a cycle:

- A group with `maxSize` cuts through the core.
- A group for the languages with the recursion off cuts between the languages and the core. The core
  imports the languages to register them, and they import names back from it.

No test loads real Monaco, so only a launched build would show the crash.
`scripts/checks/boot-budget.ts` looks for cycles in the static imports of every emitted chunk
(Tarjan's algorithm), and CI runs it after the renderer build.

## Chunking traps that cost start-up time

Whatever is statically reachable from the entry chunk is parsed before the webview can paint. No
import statement in the source shows these, and typecheck, lint and tests stay green.

1. **`includeDependenciesRecursively` defaults to `true`.** A group then takes its modules and their
   dependencies, so a high-priority group steals shared code from a lower one. For example, an
   `echarts` group takes `tslib`, and the command palette then imports ECharts. Keep it `false`
   outside the Monaco groups.
2. **`manualChunks` names are hints, and `codeSplitting` names are not.** Vite emulates
   `manualChunks` with `entriesAware`, which regroups a group by the entries that reach it and
   merges small subgroups into a neighbour. Declare groups in `output.codeSplitting.groups`, so a
   name means a chunk.
3. **A stylesheet is not JavaScript.** A stylesheet grouped into a JS chunk makes every importer of
   the stylesheet import the whole chunk. Every group tests `!isStylesheet(id)`.
4. **Vite's own helpers need a group.** Every dynamic import needs the preload helper. Without a
   group it can land in the Monaco chunk, and the entry then imports Monaco. The `boot` group takes
   it.
5. **`monaco-editor` also matches `@monaco-editor/react`** in a plain text test. The wrapper has its
   own group with a higher priority.

Run `bun run scripts/checks/boot-budget.ts --verbose` after `bun run build:renderer` to print the
boot path and, on a breach, the chain of static imports that reaches the chunk.

## When a large file reports a syntax error

An "invalid JS syntax" or "name the file .jsx/.tsx" error on a large file in `node_modules`,
`.vite/deps` or a build chunk is rarely real syntax. The second command runs the repository's copy of
the lexer, and Vite carries its own, so its result can differ:

```sh
node --check <file>.js                                   # passes => not syntax
node -e 'import("es-module-lexer").then(async m=>{await m.init;
  m.parse(require("fs").readFileSync("<file>","utf8"))})' # throws the real cause
```
