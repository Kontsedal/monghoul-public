---
title: The code that loads before the first window has a size budget, checked on every build
type: decision
covers:
  - scripts/checks/boot-budget.ts @eebe5b0f3430
  - vite.config.ts @04af1035ded1
  - src/renderer/main.tsx @ee3a0e6cbe90
  - src/renderer/editor/lazy.tsx @9b2ba32c8784
  - src/renderer/app.tsx @be94d549a2b7
  - src/sidecar/app.ts @ba9512107000
  - scripts/release/build-server.ts @feb72eb60d07
  - src/renderer/workspace/modals/registry.tsx @9106713514fe
  - src/renderer/workspace/modals/controllerCatalog.ts @401e754777d3
  - src/renderer/features/redis/redisTab.controller.ts @23bdc91dffa7
  - src/renderer/platform/lazyModule.ts @e282712eda0b
  - src/renderer/features/sqlQuery/plan/providerQuery.plan.ts @5fc140289c69
  - src/renderer/results/views/chartView/chartView.load.ts @f4a8f7d05226
  - src/renderer/platform/bridge.ts @7f02c949a498
edges:
  - {type: related, target: ../pitfalls/vite-monaco-optimize-chunk.md}
  - {type: related, target: ../flows/sidecar-startup.md}
  - {type: related, target: ../flows/renderer-sidecar-handshake.md}
  - {type: uses, target: ../modules/renderer-app.md}
last_verified: 2026-12-22
confidence: high
---

# The code that loads before the first window has a size budget, checked on every build

The boot path is the JavaScript that must load before the app draws its window. Read this page when
`scripts/checks/boot-budget.ts` fails, or before you add an import to code that runs at start-up.
The trap: one static import can pull megabytes onto the boot path, and no other check sees it.

The shell must draw before the heavy code loads. Monaco, ECharts, the MongoDB driver, ssh2, exceljs,
`@faker-js/faker` and the MCP SDK are not needed to draw it.

## The decision

The boot path is a budget, and `scripts/checks/boot-budget.ts` fails the build when it is exceeded. It
asserts these things after `bun run build:renderer`:

- The static closure of the entry chunk stays under 400 KB (`ENTRY_BUDGET_BYTES`).
- The boot union stays under its budget, 2660 KB (`BOOT_UNION_BUDGET_BYTES`). The union is the
  entry closure plus the static closure of every chunk the entry imports dynamically. That is every
  module `main.tsx` awaits before `render()`.
- The tab-open path stays under 600 KB (`TAB_OPEN_BUDGET_BYTES`). It is the static closure of the
  `mongodbQuery-*` chunk minus what the boot union already loaded.
- No chunk that matches `FORBIDDEN_AT_BOOT` is on the boot path: `monaco`, `echarts`, `editor-`,
  `mongodbQuery-`, `prettier` and `sql-formatter`.
- No group of chunks imports itself in a cycle. This is a correctness check. A `maxSize` on
  Monaco's group cuts its mutually dependent core along byte boundaries. That makes circular chunk
  groups and `TypeError: dt is not a constructor` on the first editor mount, while the byte budgets,
  typecheck, lint and the tests all pass, because no test loads real Monaco. The
  table of arrangements is in
  [../pitfalls/vite-monaco-optimize-chunk](../pitfalls/vite-monaco-optimize-chunk.md).

A size ceiling for each chunk was rejected: the Monaco chunk is over 4 MB, is off the boot path and
cannot be split safely. Vite 8 bundles with rolldown, and the build passes with a chunk that size.

This is a guard and not a review rule, because review cannot see the chunk graph. On a breach the
script prints the exact chain of static imports that reaches the offending chunk. "Monaco is on the
boot path" is not enough to act on when the edge is four chunks away.

The union is an upper bound on purpose. `main.tsx` imports either `./app` or `./detachedWindow`
by the window's hash route. The script cannot tell which branch runs, so it counts both. The union also counts
`@renderer/features/startupFailure`, which `bootFailure.tsx` imports only when startup stops. `main.tsx` imports
`bootFailure.tsx` statically, and that module imports only the bridge.

## The rules that keep the path small

Chunk grouping is declared natively with `output.codeSplitting.groups` in `vite.config.ts`, with
`includeDependenciesRecursively: false`. `manualChunks` names are hints that rolldown may merge. The
traps of chunk grouping are in
[../pitfalls/vite-monaco-optimize-chunk](../pitfalls/vite-monaco-optimize-chunk.md).

- One lazy seam serves every Monaco surface: `src/renderer/editor/lazy.tsx`. The wrappers cover
  the Monaco viewer, the query, SQL, Redis and stage editors, and the code preview panel. Each
  Suspense fallback is an empty rectangle in the editor's own colour at its own size. It covers the
  chunk download and nothing else. A per-feature `lazy()` fixes one path and leaves the next
  importer to meet the same problem. Modal views that reach Monaco use the same seam.
- App code does not import a module that re-exports editors, and takes a dependency-free helper
  from its own module. Importing one value from such a module pulls all of them, and they reach
  `monaco-editor`, which adds megabytes to the path.
- `app.tsx` pre-warms Monaco in a `requestIdleCallback` with a dynamic import of
  `editor/monacoSetup`. A static import would stop the shell's own chunk from starting until Monaco
  had loaded, because `monacoSetup` does `import * as monaco from 'monaco-editor'`.
- Both modal catalogs are installed by `workspace/modals/install.tsx`, not by `trpc.tsx`.
  `main.tsx` awaits `import('./trpc')` before the first render. Naming the catalogs there would make
  the empty shell wait on the modal components, their controllers and the Monaco behind them.

Both windows must import `install.tsx`. A detached window does not load `app.tsx`, and its query tab
opens modals. `src/renderer/workspace/modals/__tests__/modalCatalogWiring.client.test.ts` asserts this. The inversion that
keeps many test files from importing every modal controller holds because only the two window
modules import `install.tsx`.

The olas root is created in `main.tsx`, not in `TRPCProvider`. Creating it subscribes
`workspace.getShell`, `uiState.get`, `providerProfiles.list`, `providerProfiles.get`,
`snippets.getAll` and the theme reads. These go out as one `httpBatchLink` request.
That request then overlaps with the load of the provider and app chunks, because it starts when the
sidecar port is known. An explicit `prefetch()` would be redundant and would reject, because
`query.prefetch()` needs a root that has already subscribed. For what else `prefetch()` does not do, see
[olas prefetch is a cache read](../pitfalls/olas-prefetch-is-a-cache-read.md). A root built outside React also cannot
be built twice by StrictMode.

`SERVER_READY` is printed before anything the renderer does not need (`src/sidecar/app.ts`).
The MCP dependencies are set, the MCP HTTP server starts and the launch is recorded (with the
`app:started` telemetry event) after it. Binding the MCP port or writing a settings row first
would delay the port the renderer waits for.

The handshake is event driven. The shell emits `sidecar-ready` when it parses `SERVER_READY`.
`src/renderer/platform/bridge.ts` races that event against the `get_server_port` poll
(`POLL_INTERVAL_MS`, 100 ms). The poll is the fallback, and it is the path for a reloaded or
detached window where the sidecar is already ready.

## The tab-open path has its own budget

A boot budget alone misses what the user waits for, the query result. A `React.lazy` boundary is
excluded from the boot union by design, so a lazy chunk can grow unseen.
`workspace/surfaces/surfacePresentation.tsx` reaches the tab views through `lazy()`, and `lazy` requests its
module on the first render. That render waits for `workspace.getShell`, so the bytes load after the
boot round trip, in series with it. A table of documents needs no Monaco, no `.d.ts` blob for
Monaco's TypeScript worker and no ECharts.

- `ChartView` and the `.d.ts` blob are dynamic imports. The chart renders only for the chart view.
  `injectedTypes.ts` reads the blob after the editor has mounted. Neither deferral changes what a
  user sees.
- `app.tsx` warms the tab chunk at module scope (`import('@renderer/features/mongodbQuery')`). That
  runs while the boot round trip is in flight, so the fetch overlaps the wait.
- An assertion that has not been seen to fail is not a guard. To check `TAB_OPEN_BUDGET_BYTES`,
  import an editor module statically and watch the script fail with the import chain.
- `hasBeenActive` stops N tabs from mounting N editors, although the code looks as if it does not.
  The tab panel mounts the content of every open tab and keeps it mounted, and `queryTab.view.tsx`
  has no `isActive` gate around its `<Editor>`. The `tabGetQuery` subscription of a tab that was not
  yet shown has `enabled: hasBeenActive`, so `record` is null and `isError` is true (`isError` ORs
  in `record === null`). The view returns "Tab not found" before it reaches the editor, so only the
  active tab mounts one. The latch is seeded from the shell with `initialActive`, so the first
  active tab does not flash that frame. Do not add a second gate.

## `--bytecode` is not used

`bun build --compile --minify --bytecode` makes the sidecar boot faster, because Bun's bytecode
cache skips parsing and parsing is most of what the process does at startup. It saves well under a tenth
of a second, and adds several megabytes to every installer and every update download. So only
`--minify` ships.

`--trim` ships. See [sidecar-trim](sidecar-trim.md).

`--bytecode` does not need CommonJS output. `--bytecode --format=esm --compile` builds the entry
with its top-level awaits in `src/sidecar/index.ts` and `src/sidecar/workerEntry.ts`. To revisit the
trade, measure again on the Bun version in use.

## `onSettingsChange` is awaited

`mcp.updateSettings` returns `getMCPUrl()` in the same response, and the MCP transport is behind a
dynamic `import()`. So `onSettingsChange` is `() => void | Promise<void>`, and `mcp.ts` awaits it.
Without the await, the answer goes out before the port is set.
`mcpPush.client.integration.test.ts` covers this.

## The large parts of the boot path

The largest chunks are `vendor`, the npm packages with no group of their own, and `root`, the
controller tree. Rolldown names a shared chunk after one of its members, so a name such as
`windowBounds` says little about what the chunk holds. `boot-budget.ts --verbose` lists every chunk
on the path with its size.

To see what is in a chunk, run `npx vite build --sourcemap` and read the `sources` array of the
`.map`. `sourcesContent[i].length` gives a size for each member.

## Traps when you move bytes off boot

- `attachWhen` defers the lifetime of a controller and not its module graph. A controller that
  attaches on demand is still constructed, imported and bundled when the registry is built. To
  defer bytes, use a dynamic `import()`, as `aggregationBuilder.controller` does for the `acorn`
  parser (`computeFieldPathsPerStage`).
- A forbidden-name rule only sees chunks that have a name. The `vendor` catch-all group matches
  `id.includes('node_modules')` at priority 10 and can take a chunk before its name exists, which
  blinds a rule such as `/^editor-/`. A budget over chunk names is only as good as the grouping
  above it.
- Read the consumer before you cost a deferral. `aggregationBuilder.view.tsx` reads
  `fieldPathsPerStage[index] ?? fieldPaths`, so before the parser chunk lands the view falls back to
  the base collection fields.

## What stays on the boot path on purpose

This is a desktop app that loads from local disk, so 2 MB costs tens of milliseconds of parse. The
controller registry is one static chain: `root.ts` imports the registry, the registry imports
`queryTab.controller`, that imports `resultViewer.controller`, and that imports every result view
controller. Lazy controller registration would be an architectural change with its own risks,
against no measured user. The budget bounds growth without it. The trigger for that work is a
measured cold-start complaint: a number from a real machine, not a bundle size.

A restored query tab builds its result viewer at boot, so the result logic (the result viewer and
`results/values/`) loads at boot. Deferring it behind the first menu open would only move it behind
`workspace.getShell`, where it loads in series with the round trip. The chart and Explain logic load
on first use (the section "The plan and the chart load on first use"). The aggregation builder's
logic loads at boot.

The boot union budget rises only by a decision. A raise is right when a restored workspace draws the
new code at boot, because a deferral would only load it after the shell's round trip. Code that
waits for a user action loads on first use instead. Before a feature adds to the sidebar, load its
relation rows only when a relation opens.

## The windows load on their first open

A static modal catalog would put every window's view and controller in the boot union, about
400 KB, and every new window would add its share. So a window loads its view and its controller on
its first open. `loadRegistryModal` in `workspace/modals/registry.tsx` runs one dynamic import for each, from
`viewLoaders` and from `MODAL_CONTROLLER_LOADERS` in `workspace/modals/controllerCatalog.ts`.

`React.lazy` was rejected for a window, because it shows its fallback on each cold open.
`ModalProvider.openModal` asks the installed loader (`installModalLoader`), waits for the load, and
only then puts the window on the stack. The first frame of the window is the whole window, and its
controller is in the registry before the stack publishes it. A second open is synchronous. A close
before the load ends opens nothing.

A failed load puts a window on the stack under the same id. It names the reason and has Close and
Retry. A failed load is not kept, so Retry imports again. The packaged app reads its chunks from the
app bundle and not from a network, so a failure means a damaged install.

Two windows, with three ids, stay in the static catalog:

- The connection form (`add-connection`, `edit-connection`) opens at boot on a first run
  (`useAppController.tsx`), and it is the window a user opens most.
- `pick-connection` is a command palette target, and a favorite's open goes through it.

A covered window comes back without a load, because it loaded when it first opened. Storybook
scenes load every window before their steps (`loadWindows` in `.storybook/scene.tsx`), so a shot
never catches a window on its load.

The mutation review dialog loads behind `lazy()`
(`features/modals/prompts/mutationReview/mutationReviewDialog.tsx`) and is drawn only while a review
is open, because its provider sits in `trpc.tsx` and so in the boot tree.

## The Redis tab's members load with the first tab

The browser and console controllers bring the inspector, the edits, the key writes and the console
result logic. A static import of them in `redisTab.controller.ts` puts all of that in the boot
union, because the controller registry imports `redisTabController`. So they load the way the
Cluster Monitor's members do. `loadRedisTabMembers` imports the two controllers once. The tab
controller starts the load when the tab is first shown, so it overlaps the fetch of the tab record.
The browser and console collections use the factory form and stay empty until the load ends. A
failed load is not kept, and the tab shows the reason with a Retry. The Redis tab's views are not in
the boot union, because `surfacePresentation.tsx` reaches the Redis tab view through `lazy()`.

The members load in chunks of their own after the shell. The Redis tree, its rows and menus, and the
tab controller stay in the root, because a restored workspace draws them at boot.

## The plan and the chart load on first use

The code behind a Chart view or a plan is in the logic root unless it is deferred, and it puts the
union over its budget. That code is the result profile, the suggestions, the chart kinds and editor,
and the plan models, readers, findings and history. A user needs none of it until a Chart view or a
plan shows.

`lazyModule.ts` holds the load-once shape of `loadRedisTabMembers`. `loadWhen` gives a controller
the module as a signal and starts the load while a condition holds. A module that loaded before is
there at construction, so a later tab builds its member in the same turn. These parts load this way:

- The SQL plan. `providerQuery.plan.ts` keeps a cheap `planShape` test per engine
  (`sqlClientAdapters.ts`). A result of that shape, or the first open of the Explain menu, loads
  `providerQuery.planMember.ts`. That chunk holds the readers (`sqlPlanReaders.ts`), the plan
  models, the history and the Explain view's controller. The member then stays for the tab's life,
  so the history outlives a read. The Explain prefixes and the shape tests are in light modules
  (`postgresqlExplain.ts`, `sqliteExplain.ts`, `clickhouseExplain.ts`), and the reader modules
  re-export them for the server and the tests.
- MongoDB's Explain view. `resultViewer.views.ts` loads its controller with the first Explain view.
  The chunk also holds MongoDB's plan model and the tab's plan history, which the viewer
  builds then and keeps. The scan badge of an ordinary find reads the sidecar's `explainStats` and
  needs none of it.
- The chart. `chartView.load.ts` loads `chartView.parts.ts` with the first Chart view, for MongoDB's
  result viewer and for a SQL or Redis result's chart (`providerQuery.chart.ts`). A SQL result's
  documents are made after the load, because their marks come from that chunk.

While a chunk loads, the view has no member and draws its empty state. A plan-shaped result shows
the plan view with an empty body, and a chart shows its `Suspense` fallback. The view's own chunk
imports the same code, so after a tab view loads, the import ends at once. A failed load shows a
toast, and a plan result then shows its rows. The next result or view tries again. A ClickHouse
result of one `explain` column has the shape. So the first Pipeline or Syntax answer can show the
empty plan view until the readers load and find no plan.

## How to change the common things

- To add code to the shell: run `bun run build:renderer && bun run scripts/checks/boot-budget.ts
  --verbose` and read the chunk sizes before you raise a budget.
- To raise `BOOT_UNION_BUDGET_BYTES`: follow the rule in "What stays on the boot path on purpose",
  set it a little above the measured size, and state the reason in the commit.
- To reach an editor from a feature: import a wrapper from `@renderer/editor/lazy`.
- To defer a controller module: use `lazyModule` and `loadWhen` (`platform/lazyModule.ts`), as the
  plan and the chart do.
