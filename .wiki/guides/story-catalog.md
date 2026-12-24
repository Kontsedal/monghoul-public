---
title: The story catalog, whole-app Storybook scenes and how to screenshot them
type: guide
covers:
  - .storybook/
  - src/renderer/stories/
  - scripts/storybook/storybook-shot.ts @ea100613541f
  - scripts/lib/browser/cdp.ts @dd33d661cbf9
  - tests/rules/renderer/storiesRender.client.test.tsx @8766bd4fa89f
edges:
  - {type: uses, target: client-architecture.md}
  - {type: related, target: testing.md}
  - {type: related, target: ../pitfalls/monaco-editor-worker-not-bundled.md}
  - {type: related, target: ui-guide.md}
last_verified: 2026-12-24
confidence: high
---
# The story catalog

Storybook shows the app's screens without a server. Every app-level story is the whole window: the
real `App`, a set of mock data behind it, and a short list of steps that put it in one state. `bun
run shot` turns any story into a PNG. Read this page before you add a story or take a screenshot of
one. The trap: a fixture that answers a read with nothing gives a screen that looks like a layout
bug, so check the fixture first.

## Why whole-app scenes and not component stories

A story is the whole window, not a hand-composed slice such as `<TableView documents={…} />`, for
these reasons:

- **The props of a slice are a second implementation.** A slice story proves the component renders
  those props. It says nothing about the code that builds them, so the story keeps looking right
  after that code starts to get them wrong.
- **The context is where the bugs are.** A result view in a bare div has no result header with a
  wrong row count and no tab strip above it. It has no sidebar taking width from it and no footer under it.
  Most of what goes wrong is a relationship between two of those.
- **A whole-app scene forces real fixtures.** `_id: '507f1f77bcf86cd799439011'` renders happily and
  is not what a query result contains. The sidecar sends EJSON, so a real `_id` arrives as
  `{$oid: …}`.

## The pieces

| Where | What |
|---|---|
| `.storybook/fixtures/` | the world: connections, documents, workspaces, schemas, monitoring, users, AI |
| `.storybook/scene.tsx` | `<Scene>` — renders `App`, then runs the story's steps through the app's own seams |
| `src/renderer/stories/*.stories.tsx` | the catalog: `Workspace`, `Query Tab`, `Sidebar`, `Modals`, `Drawers`, `Tab Views`, `Command Palette`, `Workflows`, `Themes`, `Marketing`, `Readme`, `Database Map`, `Redis Console`, `Table Dialogs`, `Startup`, `Password storage` |

The fixtures live under `.storybook/` rather than beside the stories. The production mode of knip
does not read `.storybook/`, while a helper module under `src/` that only stories import is an
unused file there and fails `bun run deadcode:prod`.

A story is short:

```tsx
export const Postgresql: StoryObj = scene({ world: POSTGRESQL_WORLD });

export const CreateIndex: StoryObj = scene({
  steps: [modal('create-index', { ...PROD, dbName: 'shop', collectionName: 'orders' })]
});
```

## The world is typed against the real router

`MockWorld` is derived from `inferRouterOutputs<AppRouter>`, so every fixture is checked against
the procedure it answers for. A missing field or an invented one is a
`bun run typecheck:storybook` failure.

The type check matters, because the failure it prevents is silent. For example, the root seeds
sidebar visibility from `uiState.get` exactly once. A fixture without `sidebarVisible` latches
`false`, and every app-level story renders with no sidebar, which looks like a layout bug. A
`Record<string, unknown>` fixture would accept that shape.

A world can also hold these special values. `NEVER_RESOLVE` is a query that stays pending, for
loading states. `mockError(msg)` is one that rejects, for error states. A function value is called
with the procedure's input for reads keyed by id. A function may also answer `mockError(msg)`, so
one procedure can fail for some inputs and succeed for others. `Sidebar/List States` needs that:
`providerCatalog.listChildren` with `refresh` fails for some of its databases (the sidebar's lists
load through that route). `mockError(msg, appCode)` rejects with a `TRPCClientError` whose
`data.appCode` is the code, as a sidecar refusal arrives. A plain `Error` has no `data`, so a
controller that reads the code (`catalogErrorCode`) shows its generic failure (`Sidebar/Postgresql
States`, `Modals/Postgresql Details Refused`).

A failure the app logs fails `bun run shot`, because the shot fails a story on any console error.
A scene that fails a call on purpose names the log line it expects:
`scene({ expectedErrors: ['Failed to save theme'] })`. While the scene is mounted, `fixtures/expectedErrors.ts` sends an
error line to `console.warn` when it holds one of the texts. It marks that line `expected:`. Any other error still
fails the run. `Drawers/Theme Editor Save Failed` and its Light twin use it.

`fixtures/index.ts` answers `providerCatalog.listChildren`, `describeChildren`, `describe` and `listCachedResources` from the nested tree of the world's own connections, through `fixtures/catalogFromTree.ts`. That tree is a fixture type of its own, `FixtureConnection` in `fixtures/connections.ts`, because `ConnectionData` has no `databases` field. The world serves the profiles through `profileRoutesOf(connections)` (`fixtures/connections.ts`): the two routes `providerProfiles.list` and `providerProfiles.get`, which are all `profilesQuery` reads. `connectionsServedBy` gives the catalog routes the connections behind that answer. So a scene that overrides the tree shows the same rows in every read. A scene that sets a route itself, as `Sidebar/List States` does, replaces that default.

**A read that answers nothing is not neutral.** `connectionTree.getDbSchemas` returning `[]`
leaves "IntelliSense loading…" pinned to the editor forever. When a story shows an empty screen,
first check that `fixtures/index.ts` answers the read behind it.

## Steps go through the app's own seams

`command('sidebar.toggle')` goes through `KeybindingProvider.executeCommand`, the same dispatcher
the real shortcut reaches. `modal('create-index', {…})` goes through `useModals().openModal`, the
same call the sidebar's context menu makes, resolved through the same registry, with props the
same `ModalPropsMap` checks. `drawer('theme-editor')` is the context every real trigger uses.

None of these is a test hook — they are production paths called from a story. That is what makes
a scene a variation of the real interface rather than a reconstruction of one, and it is why a
scene BREAKS when the real path breaks. `rightClick`, `typeInEditor` and `suggest` exist for the
states with no programmatic seam; they drive the real DOM and the real Monaco instance.

**`typeKeys` is for a list that a keystroke opens.** `typeInEditor` types with the source `scene`,
and Monaco fires a trigger character (`.`, `$`, a quote) only for `keyboard` typing, so typing
`$customer.` puts the text in and opens nothing. `suggest()` after it does not help in a stage
editor. That call is an explicit invoke, and the stage provider's boundary rule answers an invoke after
a `.` with nothing, so the list reads "No suggestions". `Marketing/Pipeline Joined Fields` also
waits 1.5 seconds before it types, because the per-stage fields come from a module the builder
imports lazily.

**A hover-only control cannot be photographed by hovering.** `hover` dispatches mouse events, and
a dispatched event sets no CSS `:hover`, so a control drawn with `group-hover:opacity-100` stays
invisible in every still. The connection tree's refresh button is also shown on the keyboard
cursor's row (`data-keyboard-focused`). So `Sidebar/Row Refresh` uses `press` to walk the cursor
there. `press` dispatches a bubbling `keydown` on an element. A new hover-only control should have
a second trigger like that, or it has no story.

**A scene's click draws the keyboard focus ring.** `click` calls `element.click()`, which is not a
pointer event, so the browser treats the focus that follows as keyboard focus. A control that
moves the focus on open shows `:focus-visible` in the still, and a real mouse click shows none.
The export menu's first row is the example (`Query Tab/Export Menu`). To see the mouse
case, send `Input.dispatchMouseEvent` over `scripts/lib/browser/cdp.ts` and read `:focus-visible` back.

**A scene's click on a disabled control fails the scene.** `click` waits up to ten seconds for a
`:disabled` target to be enabled, and then throws (`.storybook/sceneClick.ts`). A click on a
disabled button does nothing, so without the wait a script that missed an earlier state draws the
wrong state under the scene's name. The browser stub of `@tauri-apps/api/core` answers
`dialog_open`, `dialog_save` and `dialog_directory` (`.storybook/mocks/tauri-core.ts`), so a scene
can get past a folder pick.

## `bun run shot`

```sh
bun run shot --list                                  # what is in the index
bun run shot 'Workspace/Default'                     # one story
bun run shot 'Query Tab/*' 'Modals/Create*'          # globs over title/name
bun run shot --all --theme monghoul-light            # everything, in another palette
bun run shot 'Marketing/*' --width 1680 --scale 2    # the website's shots
```

It drives a headless Chromium over the DevTools protocol (`scripts/lib/browser/cdp.ts`), finds the
browser itself and needs nothing installed. Edge ships with Windows. Chrome and Chromium are looked
for on all three platforms. `MONGHOUL_BROWSER` overrides the search.

Several runs can share one machine, from this clone or another, so each run keeps to its own
browser and Storybook (`scripts/lib/browser/storybookHarness.ts`):

- **The browser** is the run's own. It picks its debug port, and its profile folder is a new
  `monghoul-shot-<pid>-<random>` in the temp folder. The run reads the port from the
  `DevToolsActivePort` file the browser writes there, so it attaches to no browser it did not
  start. The folder goes at the end, after a failure too, and after a Ctrl+C.
- **Storybook on port 6006** is used only when it serves this checkout. The run writes a file with
  a random text under `out/` and asks the server for it: only this checkout's Vite dev server
  answers with the text. Another clone's server or a static build answers 404, and the run then
  starts its own Storybook on a free port and stops it on the way out.
- **`--url`** names a Storybook the run uses as it is, with no check. When nothing answers there,
  the run starts one on that port.

**Bump the version before you capture anything you will publish.** The footer prints
`__APP_VERSION__`, which `vite.config.ts` defines from `package.json`, and `package.json` carries
the last shipped version until `bun run bump` runs. So an asset taken mid-cycle stamps the previous
release in the status bar. Both capture scripts warn when the two numbers disagree, and print `bun
run bump <working version>`.

`bun run readme:shots` (`scripts/storybook/readme-shots.ts`) takes the README's pictures in `assets/` and
needs no bump. It starts a Storybook of its own with `MONGHOUL_STAMP_VERSION` set to line 1 of
`WORKING_VERSION.txt`, and `.storybook/main.ts` defines `__APP_VERSION__` from that variable. It
never reuses a running Storybook, because that one may be another clone's or stamp another
version. It fails a picture whose status bar shows a different version. The `Readme` stories
compose the hero from other scenes' tabs (`fixtures/workspacesReadme.ts`), and
`mixedProfileRoutes` (`fixtures/connections.ts`) serves the MongoDB connections and one profile of
each other engine without losing the MongoDB catalog.

**Console errors are collected per story and printed with the result.** A story that painted but
logged is not a story that passed. The collector catches what a picture does not, such as a
`<button>` nested inside a `<button>`.

`Query Tab/ChartOfDecimalField` pins a chart over a `Decimal128` column, which plots nothing when
BSON numbers are not converted. Fixtures spell BSON the way the wire does, so a story can show such
a defect.

A shot finds that something looks wrong. Read the source before you name the cause:
[a-screenshot-shows-what-not-why](../pitfalls/a-screenshot-shows-what-not-why.md).

### What a shot waits for

| Gate | Why it is not the obvious thing |
|---|---|
| `sb-show-main` on `<body>` | waiting for `#storybook-root` to have children opens on Storybook's own preparing-story spinner — the shot is a white page with a spinner in the middle |
| `window.__SCENE_READY__` | lowered at MODULE scope in `scene.tsx`, not in a component. Storybook stamps `sb-show-main` when it hands the story to React, not when React commits, so a flag lowered in a `useState` initialiser can still be `undefined` when the gate is read — and `undefined !== false` means "no scene here, go ahead" |
| the editor's IntelliSense badge | the scene is TOLD whether to expect an editor (`expectEditor`, derived from the workspace fixture). Polling "has the badge gone?" returns true on the first tick every time, because the editor mounts lazily and nothing is drawn yet |
| `about:blank` between stories | stories share an origin and therefore its storage — see below |
| no `.loader-container` in the root | every tab view is a `React.lazy` import, so the panel is a spinner until its chunk arrives. All the gates above pass while the tab body is still empty, and a heavy view such as the cluster monitor would then show a loader in an empty panel. This gate is SOFT: a loading-state story is a legitimate thing to photograph, so it waits five seconds and goes ahead |

## Isolation between stories

**Each story gets an in-memory `kv`.** The real one is `localStorage`, shared by every story in
the browser, and the sidebar persists its filter box through it. A story that types `ord` would
leave every later story with a filtered tree. `decorators.tsx` passes
`createAppRoot({ kv: memoryKv() })`.

**Each story gets a fresh root**, keyed by story id, built AFTER its world is installed —
`createAppRoot()` subscribes the shell queries the moment it is constructed. A capture run also has a browser
profile of its own, and [a reused one blames Storybook](../pitfalls/a-stale-capture-profile-blames-storybook.md).

## The health probe and the banner

`decorators.tsx` mounts `ServerHealthBanner` above the story, as `main.tsx` mounts it above the
route view. The probe is a raw `fetch`, not a tRPC route, so its seam is not a world route. A scene
sets `health` (`scene({ health: SERVER_DOWN })`, a `HealthFixture` from `fixtures/health.ts`), and
the decorator turns it into the `health` and `platform` deps of the story's root. The default is
`HEALTHY`, so no other scene shows the banner. `platform.reload` does nothing in every story, so a
press on Restart App keeps the page.

The real loop needs 20 s to turn dead. `HealthService.cadence` holds the three waits, and the real
service sets none. `SERVER_DOWN` sets 50 ms waits, so the banner is dead about 150 ms after the
mount. `Workspace/Server Down` and `Workspace/Server Restarting` use it. The banner sits in the same box as in
`main.tsx`. `index.html`'s `#root` is a full-size flex column, so the banner takes its own height and
the route view takes the rest (`flex: 1; min-height: 0`). A whole-app scene (`layout: 'fullscreen'`)
gets that column from the decorator. A component story keeps its bare layout. The decorator still
lacks what `main.tsx` mounts around the route: `RootBoundary` and `BootLoaderHandoff`.

The `waitFor(selector)` step waits up to 10 s for something on the page. Use it for a state that
arrives on a timer the app owns. `Workspace/Tip Shown` waits for the tip bar, which shows 2 s after
the app asks for it. The zoom hint asks on mount, before the tips setting has loaded. The
provider keeps that ask until the setting and the dismissed list are known, and then shows the tip
or drops it by the setting. The first-connection tip asks when the connection list
arrives, so that scene has one connection.

## What Storybook will not let a story do

- **A story cannot set a global.** `parameters.globals` is rejected with "Global args/argTypes can
  only be set globally", quietly. The theme therefore travels as `parameters.themeId`, and
  `theme-toolbar.tsx` resolves toolbar pick → story parameter → default, which makes the picker
  an override rather than a constant.
- **Two decorators cannot share a context in either order you like.** `decorators[0]` is applied
  closest to the story, so a provider decorator listed first ends up inside its consumer, and the
  consumer reads the context default. The theme provider and its consumer are one component.

## What the vitest suite does and does not prove

`tests/rules/renderer/storiesRender.client.test.tsx` renders scenes through `composeStories`
with the preview's own decorators, and asserts that each reaches its data. It cannot prove
appearance, and **it cannot prove Storybook's wiring**: it installs the mock transport with
`vi.mock`, not through `main.ts`. A broken alias can leave every app-level story on Storybook's
error panel while this suite stays green. Look at a picture.

Check a change to the wiring on a cold Storybook. A running dev server can answer correctly only
because editing the config re-transformed the module, which shows as a `?t=` cache-buster. A plugin
in `main.ts` redirects the `@renderer/platform/client` file to the mock transport, so alias order
cannot undo it.

**A query tab's result edits only with its run's source.** A document write goes to the profile
and database a run stored with its result (`result.source`), so a fixture result
with no source refuses every edit with "Run the query again to edit". `queryTab()` adds a source
for a result that names its collection. Without it, a double-click in `Marketing/Inline Edit` opens
that toast instead of the editor, and a pixel baseline can be accepted over the toast.

## Adding a story

1. Is there a workspace in `fixtures/workspaces.ts` that already shows what you need? Use it. When
   many stories show the same workspace, a difference between two screenshots means something.
2. `scene({ workspace, world, steps })`. Keep the story to the few lines that are its subject.
   For a detached window, add `detachedTabId` and give the workspace the tab's window row with
   `detachedWorkspace(tab)`. The scene then builds the detached root and draws `DetachedWindow`,
   as `main.tsx` does for `#/detached/{tabId}`.
3. Shoot it and look at it. If something is empty, check `fixtures/index.ts` for the read behind
   it before assuming the component is wrong.

States the world does not give by its reads alone:

- **A settled run in the footer.** The footer shows a run that ended only when it watched the run
  while it ran, so a listed settled run is dropped. `settledOperationPushes` (`fixtures/activity.ts`)
  pushes each run started, then settled, on `system.onTaskEvent`. `Workspace/Footer Verdicts` uses it.
- **A result with no source stamp.** `queryTab()` stamps a source on a result that names its
  collection. A fixture that sets `source: undefined` keeps none, as a result stored before 2.0
  (`Workflows/Result Bulk Menu Stale`).
- **A SQL grid's saved view state.** Pins, order and widths hold only for the columns they were saved
  with, so a fixture sets `columnSignature` with `columnSignatureKey` (`Tab Views/Postgresql Draft
  Pinned`).

### Looking at it means cropping it

A shot is 3200×2000. Read at a size that fits on screen it is downscaled about 2.5 times, and **a
1px border artifact does not survive that**. It averages into the surrounding fill and reads as a
slightly different edge, so a doubled border at the seam of a segmented group goes unseen.

So after changing a *control*, crop the control at native resolution and look at that:

```
bun -e "require('sharp')('out/shots/drawers--theme-editor.png')
  .extract({left:2490,top:265,width:660,height:70})
  .resize({width:1980,kernel:'nearest'}).toFile('out/crops/zoom.png')"
```

`kernel:'nearest'` matters — a smooth upscale invents the gradient you are looking for. `sharp`
is already a dependency, so there is nothing to install.

The same reasoning applies to *which* scenes you shoot. A control whose selected state is a
tinted wash has its hardest case on a light ground, where the wash and its neighbour are both
near-white. If the drawer or modal has only a dark scene, that case is untested by construction.
`Drawers/Theme Editor Light` pins `themeId: 'paper'` for that reason.
