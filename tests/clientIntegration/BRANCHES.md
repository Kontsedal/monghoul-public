# The branch inventory

The target is a **branch-complete** integration suite: every logic branch the controllers hold,
not a handful of scenarios. This file is the checklist: what
has to be reached, and **how each thing is driven** from a headless root.

Two halves, on purpose:

- **the measured half** (bottom, generated) — per-feature branch counts from the suite's own
  coverage run. Refresh with `bun run test:client:integration:coverage` then
  `bun run test:client:integration:inventory`. Never hand-edit inside the generated markers.
- **the drive half** (below) — which mechanism reaches a feature's branches, and which of its
  branches nothing can reach yet. This is what a person maintains.

The per-branch detail is deliberately not committed — thousands of lines that move on every
commit. Ask for the feature you are working on:

```bash
bun run scripts/dev/branch-inventory.ts --feature sidebar --decisions-only
```

## Counting

v8 calls every `??`, `||`, `&&` and default parameter a branch, so the headline number is mostly
defaulting noise. The inventory therefore reports **decision branches** (`if`, `switch`,
ternary — 1651 of them) as the primary figure, with the all-in count beside it. The floors in
`vitest.integration.config.ts` count every branch.

The measured scope is the tree `createAppRoot()` builds: the shell's controllers, `data/`,
`workspace/` and `platform/`. The features and the result viewer are the client suite's to
measure. The rows below still say how this suite drives them.

## The drive mechanisms

| Code | Mechanism | How | Proven by |
|---|---|---|---|
| **S** | real sidecar state | arrange over tRPC / the Mongo driver, then observe the tree | `goldenPath.client.integration.test.ts` (whole file), `arrange.ts` |
| **C** | fake capability | flip a `fakeDeps` control: `dialog.nextSaveFile = null`, `clipboard.failWith`, `confirm.answer = false`, `updater.nextUpdate`, `health.alive`, `kv`, `editorBuffer`, `searchWorker.searchIndex`, `platform.isMac` | `goldenPath.client.integration.test.ts` step 9 |
| **T** | tree-local | construct the controller through its parent and drive commands — no sidecar arrangement, no fake | `driveMechanisms.client.integration.test.ts` (the chart view) |
| **P** | published UI state | model the React provider: `fakeDeps.modals` for the modal stack, `installPublishedServices()` for the other four | `driveMechanisms.client.integration.test.ts` (a modal, opened and disposed), `publishedServices.client.integration.test.ts` (the debloater and the drawer, mutation-verified) |
| **E** | server error, real condition | create the condition: an unknown connection id, an unparseable query, a dropped collection | `driveMechanisms.client.integration.test.ts` (both E cases) |
| **F** | a seam on the client | `harness.faults.failNext(path)` for a rejection with no real trigger, `answerNext(path, value)` for a value no server will produce, `holdNext(path)` for a LOADING window over a warm cache (the call parks before the wire; `release()` sends the real request, `fail()` rejects it — the only honest way to pin an `isLoading` arm that is otherwise a sub-20ms race) | `faultSeams.client.integration.test.ts` (the reject and the hold seams) |
| **M** | the sidecar's **MCP server** | `connectMcp(harness)` — the real MCP SDK client over real HTTP, for the twelve push events no tRPC procedure emits, and for the approval loop, where the client is genuinely BLOCKED until the tree answers (`connectMcp(harness, { toolPolicy })` sets the gating the case wants, and `callRaw` keeps an `isError` answer as data rather than throwing) | `mcpPush.client.integration.test.ts` (13 cases), `mcpApprovals.client.integration.test.ts` (5 cases) |
| **X** | out of reach here | a bridge-installed pushed command or pushed input; the view/bridge tests are its gate | `goldenPath.client.integration.test.ts` step 7's closing note |

### P — the state React publishes, and how to move it headlessly

The tree reads five pieces of UI state from module signals a React component publishes. Nothing
publishes headlessly, so each sits at its default and **every branch on the non-default side is
unreachable until a test moves it** — which is why P is a mechanism and not a footnote. Four of
them are also **mixed**: their commands are registered by the same provider, so unregistered they
*drop with a warning* and a controller command that writes one appears to work while changing
nothing.

| State | Published by | How a test moves it |
|---|---|---|
| open modal (stack top) | `ModalProvider` → `publishTopModal` | `fakeDeps.modals` models the stack (push / close / closeAll, top republished); open with `modalCatalog.ts`'s `openModal()` |
| feature visibility (the debloater) | `serviceBridge.tsx` → `publishFeatureVisibility` | `installPublishedServices()` → `features.hide(id)` / `.set(map)`, or a controller's own `setFeatureVisible` |
| open drawers | `serviceBridge.tsx` → `publishOpenDrawers` | → `drawer.setOpen([...])`, or a controller's own `deps.drawer.open/close` |
| keybinding overrides | `serviceBridge.tsx` → `publishKeybindingOverrides` | → `keybindings.setOverrides(...)`; `findConflicts` answers `keybindings.conflicts` |
| current theme / list / loading | `serviceBridge.tsx` → three publishers | → `theme.setCurrent/setList/setLoading`; `setActiveTheme` / `refreshThemes` / `previewTheme` are recorded |

`installPublishedServices()` supplies the missing command halves and leaves the READS real: the
services keep their own accessors over the same published signals, so `DrawerService.isOpen`'s
load-bearing `Object.is` dedupe still behaves as it does in the app. A controller's write therefore
travels the app's own path — `appMenuDrawer.setFeatureVisible(...)` changes what
`resultViewer.showResultHeader` sees, in another subtree, and drops the export-dropdown *member*.

**The fifth command half is the modal service itself, and it is a different object.**
`deps.modals` covers every controller, but the shared write MODULES have no `ctx` and call the
module-level `modalService` directly: `data/writes/favorites.ts` opens `pick-connection` that
way. Headless that singleton is unregistered, so those opens drop with a warning and the branch
behind them reads as a modal that never opened.
`harness.fakes.installModalService()` points it at the SAME modelled stack `deps.modals` uses —
which is what production has, one `ModalProvider` behind both paths — and hands back a disposer.
Opt-in and module-global for the same reason as below.

It is **opt-in** (a test file installs it in `beforeAll`, disposes in `afterAll`) because these are
module-global registrations: folding them into `createFakeDeps()` would silently change the
semantics of the 31 unit files that build a root. The keybinding conflict rule and the theme writes are **recorded, not
reimplemented**: their logic lives in the providers, and it is the value half that gates branches.

### F — the seams, and when to reach for one

They are last resorts: **if a real condition creates the branch, use
it** (that is E, and it also tests the sidecar's half).

- **a procedure that rejects** — `harness.faults.failNext('tab.execute', err)` /
  `failAlways(path, err)` / `clear()`. A link ahead of the batch link on the otherwise-real client,
  so an injected fault never reaches the wire while every other call still goes over real HTTP with
  the real transformer. The standing case for it: `tab.execute` REJECTING is a different event from
  a query coming back with `result.error` (what an unparseable query gives), so the toolbar's
  `Failed to execute query` toast has no cheap real condition at all.
  `harness.faults.observed` runs the other way — it proves a guard returned *before* the wire.
- **a value no server will produce** — `harness.faults.answerNext(path, value)` /
  `answerAlways(path, value)`, the same link resolving instead of erroring. **The last resort of
  last resorts, and it needs a reason written in the case**: a substituted response is not the
  sidecar's, so that call stops testing the contract, which is this layer's whole purpose. It is for
  branches on values a healthy server will not report on demand — the cluster monitor's health
  thresholds (cache >90%, connections >80%, replica lag >30s, lock queue >5) and its
  `wiredTiger === null` path are the standing examples. Anything a fixture can arrange belongs in
  the fixture.
## Traps that cost time (read before writing a case)

1. **A wire-level arrangement is not a user action.** `addConnection` / `syncDatabases` /
   `syncCollections` / `setCode` broadcast nothing — the app's writer refreshes its own window
   (`connectionModal.controller.ts:478`). Arranging over tRPC needs `app.refetchConnections()`,
   or for code an awaited write (`arrange.ts` → `typeQueryCode`).
2. **The sidecar runs the PERSISTED code.** `onExecute` sends only the tab id, so seeding
   `deps.editorBuffer` alone silently re-runs the previous query.
3. **`db.events` does not exist.** The evaluator addresses a collection as
   `db.collection('events')`; the shorthand fails with `undefined is not an object`, which reads
   like a broken fixture.
4. **Row 0 is not fixture order** — the seeded default query sorts `{ _id: -1 }`.
5. **A collection member whose construction throws is skipped** (routed to `onError`), so a
   controller missing a dep presents as a member that silently is not there.
6. **The published modal stack is a module signal.** One process, several live roots → every root
   builds a modal member. Dispose roots; `fakes.reset()` publishes `null`.
7. **`installPublishedServices()` is module-global too** — install in `beforeAll`, `dispose()` in
   `afterAll`, and reset what you published between cases (`features.set({})`,
   `drawer.setOpen([])`); a leak between cases looks like the default state, which is exactly what
   the default already is.
8. **There are FIVE non-chart result views** (`tree`, `table`, `advanced_explain`, `raw`, `visual` —
   `featureRegistry.ts:86-91`). Hiding three and expecting the last-view guard to fire reads as a
   broken guard.
9. *(Retired: the condition it described is gone. The number stays, so the references to the
   later traps still hold.)*
10. **A logic helper only VIEWS call is unreachable from this layer**, whatever its coverage
    number says: `clusterMonitor.helpers.ts`'s `formatBytes` / `formatUptime` / `formatCompact` /
    `formatNumber` (22 decision paths) have no controller caller, and `explainView/helpers.ts`
    adds 32 more (`getStageColor`, `efficiencyColor`, `extractSubPipelines`,
    `summarizeRejectedPlan`), and `sidebar.helpers.tsx` another 18 (`isPreviewableNode`, which
    only the view's hover handler calls, plus `FolderLabelEditor`'s keyboard and commit
    handlers, which are a React component's). They are the unit and view tests' subject, and a
    CI threshold at 100% would be unmeetable because of them.
11. **A view child dies when the result type changes.** `views` is keyed by view type off
    `currentView`, so running a query between two explains (a documents result, then an explain
    result) disposes the explain member and builds a new one. Anything about state SURVIVING a
    new payload has to re-explain in place — a fresh member proves nothing.
12. **`connectionTree.getIndexes` answers from the sidecar's SYNCED rows**, not from Mongo: a
    collection nobody synced reports `[]`. Create an index a case needs visible through the app's
    `createIndex` procedure (which syncs) BEFORE the controller subscribes — nothing invalidates
    that query afterwards.
13. **MongoDB normalizes a query before the plan reports it**, so a filter-shape branch is driven
    by what the SERVER says, not by MQL: `$ne` and a field-level `$not` both arrive as
    `{f: {$not: {$eq: v}}}`, `{meta: {tier: 'x'}}` becomes `{meta: {$eq: {…}}}`, and a predicate
    the chosen index already serves is in the index BOUNDS with no `filter` at all.
14. **The logic files need no DOM for the chart previews.** `chartView`'s `getChartTheme()` takes the
    palette from `deps.theme.current()`, and the chart editor's `chart` computed reads it, so
    `chartView.client.integration.test.ts` moves the real theme (`chartTheme.ts`) and runs under the `node` runner.
15. **A wire-level write reaches no client cache at all** when its procedure does not
    broadcast: `favoriteQueries.add` is silent, so a fixture built over tRPC leaves the tree
    showing an empty list. Arrange through the app's own refresh —
    `favoriteQueriesQuery.invalidate()` — the way `arrange.ts` uses `app.refetchConnections()`.
    (`providerCatalog.pin` and `unpin` do broadcast `pinnedCollections:*`, so a wire-level pin
    reaches the tree on its own.)
16. **Two fire-and-forget writes to the same rows race.** `moveNodeWrite` returns immediately and
    the procedure's reorder is a LOOP of updates, so a second drop computed from a client that
    has not caught up interleaves and leaves two rows sharing a `sortOrder`. A test must
    therefore wait for the **exact** resulting order, never for a comparison that the state
    before the write already satisfies — that is what makes the second drop's assertion honest.
17. **A menu handler that closes the menu invalidates the item list.** `menuSections` is a
    computed over `activeMenu`, so after one click there is nothing left to click: take the
    `onClick` closure ONCE to drive a double click, which is also what the `Menu` component
    hands the second event.
18. **`loadingKeys` is not on the sidebar's api.** A loading key is observable only where it
    matters — the row's icon becomes the spinner — so assert `treeNodes`, not a signal that
    is not exported.
19. **An optimistic patch is observable BEFORE its `await`, not after.** The result viewer's
    edit and delete flows patch the cache synchronously and then wait on the wire — and the
    round trip ends with an invalidation that refetches the record, whose stored result still
    holds the old value. So a case about the optimistic half calls the handler without
    awaiting it, asserts, and awaits afterwards.
20. **`result.collectionName` counts what the SANDBOX asked for**, not what the query names:
    the sidecar tracks `db.collection(…)` calls and answers `undefined` for zero or several
    (`script/dbProxy/dbProxy.ts:154-159`). A `$lookup` therefore still has one collection — the
    "no single collection" branches need two `db.collection(…)` calls in one script, which the
    executor allows as long as the code has a top-level `return`.
21. **The sidecar serializes with RELAXED extended JSON**, and `bsonValues.client.integration.test.ts`'s first case
    measures exactly what that means. What survives as a tagged leaf: `$oid`, `$date` (an ISO
    string, or `{$numberLong}` for a date outside [1970, 9999]), `$numberDecimal`,
    `$numberDouble` (**only** for NaN / Infinity), `$binary` (a UUID included, as subType 04),
    `$regularExpression`, `$timestamp`, `$minKey`, `$maxKey`, `$code`. What does not: an Int32,
    a Double and a Long are plain numbers (the Long already lossy), a `BSONSymbol` is a plain
    string, and a DBRef and a code-with-scope are ordinary two-key objects. So every branch on
    `{$numberLong}`, `{$numberInt}`, `{$symbol}`, `{$ref}`, `{$undefined}`, `{$uuid}` or the
    legacy `{$regex}` is unreachable through a real result (the same lossiness reaches
    the generated delete filter).
22. **Two executions in a row race, and the result type does not tell them apart.** Waiting for
    `resultType === X` returns immediately when the PREVIOUS result had the same type, so the
    assertions then run against the old documents. `tab:execute-complete` carries the whole tab,
    so the record's own `code` is what says which execution a result belongs to — wait on that
    (plus `result.executing === false`). Same class: a fire-and-forget invalidation means a flag
    going down is NOT the data arriving, so wait on the data (`queryTab.client.integration.test.ts` does both).
23. **Typing code does not move the RECORD.** `tab.setCode` writes the row and broadcasts
    nothing (trap 1), so `hasCode`, the explain guard and the favourite save keep reading the
    PREVIOUS query — and a case that clears the code then restores it sees only the half a
    stray push happened to refresh. Type, then refresh through the app's own handle:
    `tabGetQuery.invalidate(tabId)` (`queryToolbar.client.integration.test.ts` → `setCode`), the same move
    `arrange.ts` makes with `refetchConnections()`.
24. **A module-level UI service is not `deps`.** A shared write module (no `ctx`) reaches
    `toastService` / `modalService` / `tipsService` directly, and headless those singletons are
    unregistered: the call drops with a warning and the branch looks dead. `deps.toast` is not
    the same object — `harness.fakes.installModalService()` is what closes the modal half (P
    above); a `tips.show` is still only observable as the warning.
25. **An operation log is written by `executeGenerated`, not `executePreview`.** Both run the
    same sandbox; only the generated path logs (`executionService.ts:443` vs `:350`), so a logs
    fixture built on previews is an empty modal. A tab execution logs a `query` row, and
    `createCollection` / `deleteCollection` log `create` / `delete` — that is the whole cheap
    row-generation kit.
26. **`every()` on an empty list is `true`.** A `waitFor` on "every row matches the filter"
    passes the instant a re-keyed subscription reads `[]` — before the filter has applied — and
    then the assertions run against nothing. Put the length in the predicate (same family as
    trap 16).
27. **A query's "nothing fetched yet" arm exists once per ROOT, and every file here has one
    root — so in practice, once per file.** The cache is NOT module-global: the `Query` value is
    module-level and holds a *set* of clients, but each `createRoot` binds its own entry map, so a
    second root over the same sidecar starts cold and fetches for itself. Measured — two roots, one query, **two**
    fetcher calls, and root B's `data` is `undefined` synchronously after construction.
    What makes the cache look global is `peek()`, which iterates every client and returns the
    first holding data (`olas-core/src/query/define.ts`): a *test* peeking after root A has
    loaded sees root A's value, while root B's own subscription is still cold. So the escape
    hatch for a cold-arm assertion is **a second root**, not a cleverer hold
    (`userManagement.client.integration.test.ts`'s two loading terms use it). The App Menu's
    `isDateDisplayFormat(stored)` fallback is only reachable in the statement right after
    `createAppRoot()` — `shell.client.integration.test.ts` captures it synchronously in `beforeAll`, before the
    first `await`; the MCP modal's "settings have not arrived" guards likewise belong to the
    FIRST case of their file. Same family as the `(root)` group's "no honest way to hold a
    push". **The corollary bites `answerAlways` too**: a substituted response only reaches a
    warm entry if something asks again, so arm the fault *and* invalidate
    (`mcpAndUserModals.client.integration.test.ts` → `userCapabilityQuery.invalidate(connectionId)`).
28. **A long task does not vanish when it finishes.** `runBackgroundOperation` evicts it
    **10s** later and a cancel keeps it **5s** more (`backgroundOperation.ts:5`,
    `operationsModel.ts:64`), so the Footer's poll reliably sees a task even if the export
    beat it — and the auto-collapse effect is reachable by waiting for the eviction rather
    than by racing the work. The other half of that: `cancelTask` REFUSES a settled row
    (`stopped: false`, no toast — `operationsModel.ts:54`), so a cancel the test means to
    land has to be issued while the task runs; the registration happens synchronously inside
    the start mutation, so cancelling right after `mutate` resolves is deterministic
    (`shell.client.integration.test.ts`'s footer case). The stop function is real: cancel terminates the
    worker (`createWorker`'s `onSpawn` hands the kill switch to `setStopFn`), an export's
    partial file is removed, and the termination is not re-reported as a failure
    (`markAsFailed` leaves a cancelled task cancelled) — the footer case pins all three.
29. **The theme layer needs a real DOM, and fails by recursing.** `applyThemeToDocument` →
    `resolveThemeColors` → `isDarkColor` → `colorToRgba` converts colours by writing to a
    detached element and reading `getComputedStyle` back, so a `documentElement.style`
    stand-in is not enough — `createElement`, `body.appendChild` and `window.getComputedStyle`
    are all on the path (`themeEditorPanel.client.integration.test.ts` supplies them plus a hex parser). And when
    it does throw, its fallback re-enters itself with the default theme, which throws the same
    way: it recurses until the stack gives out and the write is silently lost.
30. **`waitFor` takes a SYNCHRONOUS predicate.** An `async` one returns a Promise, which is
    always truthy, so the wait passes on the first tick and the assertions run against the
    pre-write state. Reading a row back over the wire needs the other one:
    **`waitForServer(check, { label })`**, exported from `harness.ts` beside `waitFor`.
31. **`faults.observed` is the FILE's log, and `faults.clear()` does not empty it.** A case
    that counts wire calls has to take a baseline first — otherwise the second case that
    changes a password reads the first one's call as its own. (Every "expected 2 to be 1" in
    this suite so far has been this.)
32. **A client-side guard does not stop the WRITE.** `moveTabToPanel` / `splitAndMoveTab` bail
    out of the optimistic PATCH when the panel is unknown and still send the call — and the
    sidecar's own versions are not transactional, so a move to a panel that does not exist
    leaves `activePanelId` dangling and a split from one orphans a panel while deleting the
    one the layout still points at. The workspace is then wedged: every new tab fails with a
    FOREIGN KEY error. A case about the client guard must therefore arm
    `failNext` on the way out — the write is not part of what it is testing.
33. **A shared write's toasts are as invisible as its modals.** `harness.fakes.installModalService()`
    has a twin, `installToastService()`: without it every `Failed to …` in `data/writes/*`
    drops with a warning and the failure arms read as branches that do nothing.
34. **`data` is a PUSHED input on all three result views.** The table, the tree and the chart
    are seeded with the result at construction and kept live by their bridges (`setData`), so a
    member that outlives a new query still holds the PREVIOUS documents — its columns, rows,
    search and field list all describe a result that is no longer on screen. A file that runs
    more than one query has to push it (`bsonValues.client.integration.test.ts` → `openView`), or get a fresh
    member: leaving the view and coming back disposes and rebuilds it from the current result,
    which is what `chartValues.client.integration.test.ts` → `chartFor` does, because the chart's classification
    is a computed over `data` and there is no honest way to half-update it. Same family as trap
    1: headless, nothing pushes.
35. **A page change clears the table's search unless it is a search NAVIGATION.** The
    page/sort transition calls `clearSearch()` — that is what stops a stale term dimming the
    page a user just turned to — and the exception is a one-shot flag the bridge pushes
    immediately before `setCurrentPage` (`tableView.bridge.ts:169`). A case that pages to a
    match has to push it too: `setSearchNavPending(true)` and then `setCurrentPage(n)`.
36. **A generated statement is FORMATTED before it reaches the tab.** `documentCodegen` writes
    double quotes and quoted keys; what lands in the row is Prettier's version of it — single
    quotes, identifier keys unquoted, objects broken across lines. Assert the formatted
    spelling (`'odd key': 'quoted'`, `_id: ObjectId(`), not the generator's.
37. **The driver replaces a null `_id`.** `insertMany`/`insertOne` mint a fresh ObjectId when
    `doc._id == null` (loose equality, `maybeAddIdToDocuments`), so a null-`_id` fixture is not
    a null-`_id` document. An aggregation that projects one (`$project: { _id: { $literal:
    null } }`) is the way to reach the branches behind it.
38. **A background tab's member is SUSPENDED, and the once-shown latch does not wake it.** The
    collection's parking driver suspends every member that is not its panel's active tab
    (`tabCollection.ts:169-175`), and a suspended member is woken by no cascade — so
    `setActive(true)` opens `enabled` and still fetches nothing. Activating the tab is what
    resumes it, and the resume re-acquires *because* the latch is a signal that survived the
    suspend. Driving the push without the activation reads as a broken gate
    (`tabRecord.client.integration.test.ts`). Its other half is a finding: the release ABORTS an in-flight
    `tab.get`, and that abort is logged as an uncaught controller error.
39. **`uiState.get` answers the LAYOUT fields only** — width, visibility, expanded items,
    collapsed sections, window bounds (`uiStateRepository.ts:73-81`). Every preference
    (telemetry, tips, auto-update, auto-schema, sample size, date format, default view, feature
    visibility, keybindings) has its own getter, so a read-back through `uiState.get` silently
    answers `undefined` for all of them and a `waitForServer` on it never holds.
40. *(Retired: the condition it described is gone. The number stays, so the references to the
    later traps still hold.)*
41. **A cancel is checked after the write, not before it.** The connection modal's token is
    consulted *after* `addConnection` / `editConnection` resolves, so a submit cancelled
    mid-save still saves — the flag only decides whether the toast, the tree refresh and the
    close happen. A case about cancelling therefore asserts what the SERVER holds, not what the
    modal shows. The one place the cancel really does prevent the write is add mode, where the
    pre-flight test is what gets abandoned.
42. **A projection in mongosh spelling is silently ignored.** The sandbox is the DRIVER: a
    collection's `find` takes `(filter, options)`, and `dbProxy` even treats argument 1 as the
    options bag it merges the abort signal into (`script/dbProxy/dbProxy.ts:8`) — so
    `find({}, { a: 1, _id: 0 })` comes back with every field, and a fixture built on it silently
    describes the wrong result. Express a projection as an aggregation `$project`, which
    is what `chartValues.client.integration.test.ts` does to take fields AWAY from a result.
43. **A fixture field name is an INPUT to the chart's classifier.** It matches
    `/(date|time|created|updated|timestamp|at)$/i` against the path and calls a match a date
    whether or not the value parses, so a field named `format`, `chat` or `seat` is a Date field
    with no range. A fixture that wants a plain text field must not end its name in
    `at` — and one that wants the finding is one line.
44. **A green case can be RIDING a bug it never asserts.** A surviving member's live inputs
    arrive from its BRIDGE, so a headless case that outlives a result change must play the push
    (`chart.setData(...)`, `chartView.bridge.ts:64`) the same way it already plays pushed
    commands. When a fix breaks a case that never asserted the fixed behavior, suspect the case
    was standing on the bug.
45. **A second root opening a tab PARKS the first root's member.** Cousin of trap 38: the
    shared sidecar workspace has one active slot per panel, a second root's open takes it, and
    the first root's parking driver then SUSPENDS its member — effects torn down, auto-analysis
    silently stopped — while the member keeps its record and answers every direct command, so
    it looks healthy. `tab.activate` is the resume; `queryTab.client.integration.test.ts`'s `focusTab()` helper
    exists for exactly this.
46. **One wire read after a fire-and-forget write races the write.** Cousin of trap 16 with a
    single write. `clusterMonitor`'s `handlePollIntervalChange` does not await
    `tab.setPollInterval`, so a `tab.get` sent on the next line can reach the sidecar first. It
    saw the old 60000 in one run of three, on that file alone. Poll the read with
    `waitForServer` until it shows the value the write sends.

## The checklist

Mechanisms per feature, in codebase order. The counts live in the generated table; this table
says *how*, and what is known to be unreachable.

### Cross-cutting

| Feature | Drive | Notes |
|---|---|---|
| `(root)`, `data/serverPush` | S · P · C · **M** — **60%** | `serverPush.controller`'s 35 event cases are the biggest single group. The tRPC-emitted ones ride along with every other sweep; the **twelve that only MCP emits** are `mcpPush.client.integration.test.ts`'s subject (the three navigations, expand / collapse, show / hide / toggle, `window:set-bounds` → `deps.platform`, the folder / favourite / pinned / theme / log invalidations, and `mcp:activity` → the Footer's unread dot). What is left is unreachable from a client: the three `connectionTree:*-invalidate` events **no sidecar code emits at all**, and the defensive "this cache has no such row" guards — the module-level query caches are shared by every root in a process, so there is no honest way to hold a push for a tab this client never saw. |
| `data/queries/*` | S | Thin by design (6 decisions across 17 files). |
| `data/writes/*` | S · P · F — **swept, 93%** | `writes.client.integration.test.ts` (17 cases). **This file plays the React callers**, deliberately and in the open: these are not controller methods but plain functions taking the tRPC client as their first argument, and their call sites are `workspace/tabPanel/useTabActions.tsx`, `workspace/layout/useWorkspaceLayoutController.ts`, `useAppController.tsx` and `hooks/useGlobalCommands.ts` — so the file hands over `harness.trpc` and asserts through the tree (`root.shell`, the toasts, the modal stack). `shellPatches.ts` is the subject: close / activate / reorder / rename / move / split, each patch read **before** its await (trap 19) and then confirmed against the sidecar's own shell — including a nested three-panel layout, the panel a move empties, the split that replaces a panel outright, and the active-tab and active-panel rules. Both module-level singletons are installed (trap 24: `installModalService()` for the modals, `installToastService()` for the error toasts every one of these writes raises). What is left is **detached windows**: four `w.type === 'main' ? … : w` arms need a second window in the shell and `detachTab`'s success needs a Tauri webview host, neither of which this runner has. |
| `platform/services/*` | X | The "called before its React bridge mounted" paths belong to the unit layer — headless they are exactly what the fakes replace. |
| `features/modals/dataTransfer/forms`, `features/tips`, `workspace/modals/*` | — | No branches. |

### Sidebar and shell

| Feature | Drive | Notes |
|---|---|---|
| `features/sidebar` | S · C · P · E · F — **swept, 92%** | `sidebar.client.integration.test.ts` (52 cases): the projection (every icon shape, the write-protection scopes, the broken link of a connection with no pooled client, both filter modes, search with its highlight / match count / auto-expand and restore), folders end to end, the three expand arms with their refresh-button spinners and their sync-or-skip decision, the expansion persist AND its dispose flush, the six bus listeners plus `refreshFocusedCollection`'s three fallbacks, a menu for all seven row kinds with every action driven for real, the six confirms in both answers, drag copy + reorder, favourites, pinned, sections, the hover cards, and the empty-state member. A pin that fails is F. What is left is view-only: `isPreviewableNode`, `FolderLabelEditor`'s internals, and a handful of guards no row can reach. |
| `features/sidebar/components/noConnections` | S · F — **swept** | `sidebar.client.integration.test.ts`, the empty-state describe (3 cases). The five `local ?? server ?? default` pairs need three separate arrangements, because that is the only way to tell the arms apart: **default** by failing all five reads (`failAlways`, deterministic where "look before the fetch resolves" is a race — trap 27), **server** by arranging the rows and asking for them (trap 1), and **local** by moving the row back UNDERNEATH the override and refetching, which is what "override-over-seed" means. Plus the pushed `onAddConnection` in both halves — unpushed it is a silent no-op. |
| `features/commandPalette` | S · T — **swept, 92%** | `commandPalette.client.integration.test.ts` (16 cases): the recents list and its three passes, a title / breadcrumb / code match with the snippet windower's arms, the fifty-result cap over sixty collections, the pills (toggle, cycle both ways, the trailing-space rule), `select` through the two pushed commands, and `open()` re-reading the two queries that have no invalidator. It also covers (24 cases) the cached SQL objects: four overloads and two schemas as their own rows with only local reads while the user types, moves and previews; Browse's fresh mark and the SELECT draft's none, with no run; View details of a routine and a sequence; Retry and one and two stale cursors; a restart of an isolated sidecar that keeps the rows and coverage and refuses the old cursor; and the SQLite, ClickHouse and Redis rows. The engine cases skip when their fixture is down. Called "pure T", and the scoring is — but the five lists it searches are five real subscriptions, so an item exists only because the sidecar holds the row behind it. |
| `features/footer`, `features/footer/components/*` | S · P — **swept: footer 100% of its short-circuits, `currentOperations` 100%, `themeSelector` 60%, `appInfo` 50%** | `shell.client.integration.test.ts`: the six debloater items with the divider (it keys off the MIDDLE group), the MCP pill's conservative default and the unread dot's clear, the version pill's drawer open, and `currentOperations` (the persisted feature id `'footer.taskProgress'` is unchanged) end to end on a **real export** — `onCancel` lands while the operation genuinely runs (issued right after the start mutation, which registers synchronously; the registry answers with its broadcast "… cancelled" toast), a second cancel of the settled row is refused without a toast, the lingering `cancelled` row keeps `runningCount` at zero (the running-only count), and the eviction five seconds later is what fires the auto-collapse. `themeSelector` is P for the three published theme signals plus a rejected `setActiveTheme` (the menu stays open, logged not toasted); its custom-swatch walk needs a custom theme — see `themeEditorPanel.client.integration.test.ts`. What is left is view-only: the four hover handlers the bridge owns (trap 10) and `__APP_VERSION__`'s defined arm, which only a built bundle has. |
| `features/appMenuDrawer` | C · S · P · F — **swept, 96%** | `shell.client.integration.test.ts`: all six preferences arranged on the sidecar, read through the subscription, flipped optimistically and read back off the row; the date format's three channels (the local override, the module store `formatDateAbsolute` reads, and the row) with **both** arms of its union re-check — the fallback one via trap 27; the update check in all five statuses with the label and colour each carries, the 4s transient reset, an install and its no-op twin, and both throwing paths. `canHideFeature` is `publishedServices.client.integration.test.ts`'s. |
| `features/aiActivity` | **M** · S · E — the approval loop end to end | `mcpApprovals.client.integration.test.ts` (5 cases) on a sidecar whose hold window and TTL are shrunk through the **environment** (`createIntegrationHarness({ env })` → `MONGHOUL_MCP_HOLD_MS` / `MONGHOUL_MCP_APPROVAL_TTL_MS`, which the broker reads at call time), with `destructive: 'ask'` stored through the app's own `mcp.updateSettings`. A real gated tool call is held as a PROMISE while the tree is polled for the approval, decided on the controller, and only then awaited — awaiting first deadlocks the case against its own hold window. Covers: approve → the blocked call answers with the tool's real result; reject → the client gets an `isError` "do not retry" (E, a real server outcome, not a seam); both decisions land in the audit trail with their risk class; and the `execute_query` review flow — a `query`-kind approval carrying the `tabId` the banner selects on, approved through `providerApprovals.approveAndExecute`, which claims the review and runs it in the user sandbox, with `tab:execute-complete` observed on the bus and the write confirmed in Mongo. What is left to the unit layer: the countdown's arming, the optimistic overlay's rollback, and every pixel of the three surfaces. |
| `features/serverHealthBanner` | C — **swept, 100%** | `shell.client.integration.test.ts`: its own root with a `ping` the file controls, on fake timers (`shouldAdvanceTime`), so the 10s bootstrap and the 30s/5s cadences are four probes rather than a minute of wall clock. Three failures raise the banner, one live answer clears it and restores the 30s rhythm, and a probe **held open across `dispose()`** proves the `cancelled` flag: it neither counts its failure nor schedules a successor. |
| `features/themeEditor` | S · P · C · E — **swept, 100%** | `themeEditorPanel.client.integration.test.ts` (16 cases): the reset-on-open effect and the previous-value guard that keeps a preview from wiping the draft, the deactivate revert, all three save arms with the `(Custom)` suffix rule both ways, duplicate, both deletes, revert, back, close in all three confirm shapes, and import / export against real files. Two real refusals (E): a create on a built-in id and a read of a file that is not there. Needs the DOM stand-ins of trap 29 — and `window.confirm`, which this controller calls directly. |

### Query tab

| Feature | Drive | Notes |
|---|---|---|
| `features/mongodbQuery` | S · C · E — **swept twice, 72%** | Two files. `queryTab.client.integration.test.ts` (17 cases — the second sweep added `autoRun()` and its swallowed rejection, `onSwitchToEditor()` with the format and the double mode write, the per-connection auto-schema and sample-size overrides through the real drawer toggle, `onCollectionsDetected`'s dedupe, the no-editor-panel layout arm and the nothing-to-flush dispose, `distinct('_id')`'s bare-`$oid` array, and the fourth write acknowledgement; what remains is mostly the view-only halves of `hooks/` and `utils/`, trap 10): the schema analyser end to end (a real `analyzeSchema` whose invalidation clears the banner, an empty collection remembered rather than retried, a second collection picked up from the code, the manual generate skipping what it knows is empty), the editor mode round trip with its buffer and the builder member, the code re-seed, result fullscreen, the debounced split-size save AND its dispose flush, and the result-type matrix with the views and gauges each shape allows. The banner's three-second delay needs a slow analysis, and `now` is not a faked capability. **`bsonValues.client.integration.test.ts` (23 cases) is the `utils/` half** — see the row below. |
| `results/values` | S · C · E — **swept** | `bsonValues.client.integration.test.ts`: one collection with a field of every BSON type the driver can store, driven through the table, the tree, the document actions and the inline editor. The first case MEASURES what relaxed EJSON does to each type (trap 21), because that list is exactly what these utilities can be shown. Then: a search per tagged leaf, so each arm of `getRawValue`'s switch is named by the column it lit up; the tree's recursion into arrays and nested objects; `findPageWithMatch` in both directions, wrapping and empty — once against a real index (the app's own `buildSearchIndex`, through a search worker this file controls) and once against the `deepMatchesSearch` fallback a worker that never answers leaves in place; every constructor `documentCodegen` writes, **executed** as a generated `insertOne` and read back with the driver so each type is what it named; the filter shapes an `_id` and a value produce; and the editor's nine types saved into MongoDB and checked with `$type`. **Two things it pins rather than fixes**: `Decimal128(…)` and `Long(…)` are shell-compat aliases that return plain numbers (`sidecar/query/sandboxGlobals.ts`, its own unit test), so both a generated statement and a retyped edit store a double. What is left is unreachable: the lossy half of trap 21, `getTypeName` / `hasValidObjectId` / `computeColumnLeft` / `scrollColumnIntoView` (view-only, trap 10), and the private guards in `resultTypes` whose every caller pre-checks. |
| `features/mongodbQuery/queryToolbar` | S · C · P · E · F — **swept, 82%** | `queryToolbar.client.integration.test.ts` (22 cases): both target dropdowns (the db filter in both modes, the same-database rule across a connection change, the optimistic patch and the server's copy), the read preference, the write-protection confirm in both answers with a real bypassed insert, the stop button's three states, the execution bus with its id guard, Explain end to end (a real plan, an error result, a rejection), the four favourites flows, the width and debloater gates with the date-helper member's lifetime, and the date helper itself (output for four shapes, timezones, presets, the copy tick and its dispose). **Three things a reader needs:** `tab.setCode` broadcasts nothing, so a branch on the RECORD's code needs `tabGetQuery.invalidate(tabId)` after typing (the file's `setCode`); the write-protection gate reads the editor BUFFER while the execution runs the persisted code; and a modal the favourites writes open goes through the MODULE-level `modalService`, not `deps.modals` (see below). What is left is unreachable from here: the two optimistic patches' non-query arm, `databaseOptions`' missing-connection guard (there is no blank query tab, and deleting a connection deletes its tabs), the date helper's year-jump arms (a module signal only `ThemedYearsDropdown` writes) and its `range === undefined` arms, which nothing can produce. |
| `features/mongodbQuery/aggregationBuilder` | S · C · T · E — **swept twice, 93%** | `aggregationBuilder.client.integration.test.ts` (33 cases). The first pass: stage add/edit/duplicate/move/remove, the five bulk ops, undo/redo, codegen + clipboard copy, the pipeline search, the destructive-stage flag, a template, three `seed()` arms and a real `runToStage` preview. The second took the three things it left: **the schema derivations**, off a real analysis rather than the `setDbSchemas([])` the first pass pushed — an index created through the app's own `createIndex`, an `analyzeSchema` with the enum pass on, and the rows read back through `getDbSchemas` (which is where the bridge's prop comes from), so `fieldPaths` walks into `meta.tier.name`, `enumValues` answers at depth and `indexedFields` is the real index list; **the parser**, `parsePipelineCode` driven arm by arm with code a user really produces (a `$in` array, a `]` inside a string, a Windows path, `aggregate()` with no array, an unbalanced bracket mid-typing, a trailing comma, an array member that is not a stage) including the three shapes only unformattable code reaches, since Prettier normalises the rest; and **write protection**, where `$out` on a protected connection asks first — a preview of an EARLIER stage does not ask, a refusal never reaches the wire, and an acceptance really writes the collection. Plus the preview's own arms (a disabled stage skipped, the 20-document sample cap and the pipeline that already ends in a `$limit`, a server refusal kept on its own row), the seed's remaining fallbacks, the edits that change nothing (undo with no history, a stale stage id, a drag released outside the list) and the 1500ms auto-preview timer — armed, replaced, skipped when its stage is disabled, and cleared when the member dies. **Three traps:** the builder persists its pipeline on the tab record, so a re-opened member is not a clean slate; `seed()` is a one-shot latch per member, so a test must cycle the editor mode OUT and back to re-seed; and a member with NOTHING pushed to it yet is the only place the "no connection" and "no schema" arms are reachable (`takeFreshBuilder`). **The finding is a fixed bug**: the seed's own state change fired the debounced code-sync, which wrote the builder's reading of the code back over the tab — an empty pipeline for a `find()`, persisted, so opening the builder destroyed the query. What is left is 8 paths: the `explain` option of `generatePipelineCode`, which **has no caller at all**, `meetsMinVersion` (view-only, trap 10), and four guards no real value can produce. |
| `results` | S · C · P · E · F — **swept twice, 89%** | `resultViewer.client.integration.test.ts` (33 cases — the second sweep added both Load More settle arms, the soft-refused write's rollback with its `\|\| 'Update failed'` fallback, array-index edit paths, every validator refusal proven off the wire, the empty-conversion arms, the edit type of every real leaf, the result-changed-under-an-open-editor guards, an `_id` no filter can be built from, and the delete's soft failure with its restore arms; `documentSelection.ts` went 0% → 100% through both views' `.selection`): the hub's derivations (counts, pagination, the view-reset effect's three arms, the app-wide default view, fullscreen escape, the preview drawer's debounce, load-more with and without a limit), the inline-edit machine end to end (every type conversion, a nested path, an array element, the write-protection confirm in both answers, a rejected write's rollback, the schema's enum values) and the twelve document actions — each generated statement asserted on the tab it opens, which is what carries `queryTab/utils/documentCodegen`. **The two bridge commands are played here** (`applyResultPatch` = `tabGetQuery.write`, `confirmDelete` = React's `useConfirm`); without them the optimistic patch and the whole delete flow are unreachable. A result with **no single collection** is two `db.collection(…)` calls in one query, not a `$lookup` — the sidecar counts what the SANDBOX asked for. |
| `results/components` | C · S · P · E — **swept, 91%** | The export dropdown: its four gates and the three tooltip arms, a real CSV and a real Excel file written through the sidecar, and `onExportAll` — the mutation confirm, the cancelled dialog, and the `export-query-progress` modal it opens by registry id (P). |
| `results/views/tableView` | T · C · S — **swept twice, 70%** | `documentViews.client.integration.test.ts` (21 cases — the second sweep added the updater-function arm of every setter, the null-comparator arms asserted directly, the never-persisted-config construction seeds vs a real persisted rebuild, pinning `_id` itself, a single-document and a scalar result reaching the table, debounce-vs-instant search clearing, the cross-page match walk without a pushed page count, string-`_id` delete filters and `serializeDocumentForCode`'s arms; what remains is the view-only helper quartet, trap 10): columns / widths / row entries / the display↔original index maps, the three-state sort with nulls last, pinning with its offsets, cell expansion and its measured height, pagination, search, and the column widths + order round-tripped to the tab row. **Search uses the app's own index**: `fakes.searchIndex = buildSearchIndex(docs)` over the same documents, so the matching is production's and only the thread is not. Three things a reader gets wrong: columns are ALPHABETICAL after `_id`, the pinned block keeps the TABLE's order rather than the pin order, and `setSearchTerm('')` only cancels a PENDING debounce — clearing a committed term takes `setSearchInput('')`. |
| `results/views/treeView` | T · C · S — **swept twice, 96%** | `documentViews.client.integration.test.ts` (9 cases): flattening, expand / collapse (a collapse takes its children with it), expand-all / collapse-all, search with the flushed debounce and its highlighted field rows, the sticky-header `kv` preference, the debounced key-column width persisted to the row, and `getSelectedDocs` — the second sweep added the descendant collapse sweep, the cross-page tree-match walk (wrap, exhausted, absent page count, term kept on a search-nav landing and dropped on a user one), the tree's own selection, and a real `findOne` driven as a single-object tree (which found the Expand All and search-highlight bugs, both fixed). The 3 arms left are handed-a-primitive defences the result shapes cannot reach. |
| `results/views/chartView` (+ `/components`) | T · S — **swept twice, 87% / 98%; the editor since 2.3.0** | **Two files.** `chartView.client.integration.test.ts` is the chart editor and the OPTION: the first suggestion drawn at once and saved by nothing, the strip to a saved config (the type, the X and its interval, the values and the row count, the split and the stack, More options to the exact saved config), the draft re-opened over a saved chart, an incomplete draft that saves nothing, an external config that closes the editor, a chart for every chart type, and then the builder arm by arm through the editor's `chart` — the horizontal bar's own grid / label / slider rules, a pie with its legend off, a stacked line's fainter fill, labels inside a stack, the four margin combinations a second axis and a small panel make, a trend line fitted to a NUMERIC axis (and dropped on a single point), the formatters ECharts calls back into, and the five aggregations plus the two a null field produces (skipped on the axis, `(null)` as a series). Plus the seeds: a chart rebuilt from the tab record when the view comes back to it (the only path where the config exists BEFORE the controller), a config written before `yAxisFields` existed, and a config with a preset id, which the editor no longer writes. **`chartValues.client.integration.test.ts` is the value layer**: the result profile and `helpers.ts`'s date pipeline over documents whose shapes only a real serializer produces — an ObjectId as `{$oid}`, a 1969 date as `{$date: {$numberLong}}`, a nested path whose parent is null — then the interval the editor gives a date X over six real spans (one `bucket` filter per span), every interval's own key spelling, and a field that is text in one result and a date in the next. The draft rules and the 2.3.0 kinds are unit cases (`chartDraft.client.test.ts`, `chartEditor.controller.client.test.ts`). **What is left is unreachable rather than unwritten**: the `switch (chartType)` default, a trend line's zero-denominator and null-y guards (labels are unique and an aggregate is never NaN), the single-object `dataArray` arm (the chart view is not offered for a single-document result), `getYFields` (view-only — trap 10), and **a dozen paths behind one cause**: `getValueAtPath` already unwraps, so every `{$date}` / `instanceof Date` re-check downstream of it is dead. |
| `results/views/explainView` | S · T · P · E · F — **swept twice, 78% (controller 100%)** | `explainView.client.integration.test.ts` (29 cases — the second sweep drove the ESR key builder over what the index BOUNDS report, `$nor` recursion, the `_id`-only useless key map via a `$natural` hint, queryPlanner-verbosity aggregation metrics hiding, the sort-over-1000-grouped-rows insight through a `$range` fan-out, IDHACK's nameless index, and the profile's message-less failure): every payload is a real `.explain()` off the toolbar's own `onExplain`, with the query chosen to make MongoDB produce the plan the branch needs — collection scan, blocking sort, index scan (Optimal / Indexed), a branching `$or` over two indexes, aggregation with and without a `$cursor`, a `$lookup` target with and without a covering index, and two candidate plans for the profile's real `allPlansExecution` run. `create-index` opens for real (P); the profile's three failure arms are the guard, an error result (E) and one injected rejection (F). **What is left is mostly out of reach from here:** 32 of the 63 remaining paths are in helpers only VIEWS call (`getStageColor`, `efficiencyColor`, `extractSubPipelines`, `summarizeRejectedPlan`), and most of the rest are the aggregation insights that read per-stage metrics the parser never sees (a defect) plus filter shapes a normalized plan never reports. |

### Tab views

| Feature | Drive | Notes |
|---|---|---|
| `features/clusterMonitor` (+ `slowQueries`) | S · C · E · F — **swept twice, 57%** | `clusterMonitor.client.integration.test.ts` (19 cases): real `monitoring.*` for status / ops / profiler level / `system.profile` rows, `dialog` for both exports and the cancel, arm-then-confirm kill, `failAlways` for the error panel, `answerNext` for rate maths and every health severity — the second sweep added the missing severity bands (connection and lag tiers, the single-member replica arm, a status with no sections at all), the ring buffer's stale-replay refusal, `computeRate`'s first-sample guard, the profiler-side filter/sort/history and its computeds, both Retry commands, and `isForbiddenError` (was 0%) in the shapes the sidecar really produces. What is left is almost entirely **view-only formatters** (`slowQueriesFormat.ts`, `clusterMonitor.helpers.ts`'s format/spark family — trap 10). |
| `workspace/tabs/tabRecordController` | S · E — **swept** | `tabRecord.client.integration.test.ts` (3 cases): the transitional shim `markdown` and `json-viewer` tabs still use, and the only file in the suite that constructs one. Both arms of the once-shown latch and the seed with a real `false` in it — which needs **two roots**, since `initialActive` is peeked off the shell at construction and a tab this root created is a tab it created active. Trap 38 is the lesson; the error arm is a `failAlways('tab.get')` on its own sidecar. |
| `features/userManagement` | S · C · P · F — **swept three times; `capability.ts` 15/15, zero decision branches left** | Two files now. `userManagementAuth.client.integration.test.ts` (8 cases) drives the modes only an AUTH server can report, against `mongodb-scram` with a scoped user created at test time: `self-only` (the banner, `connectedUser`, the self row as the whole list with `listUsers` never sent, the `selfUserSub.refetch()` arm), `full` (the one mode with `banner: null`), and `atlas-readonly` (a fake `*.mongodb.net` URI — the keyless probe returns without a socket). Only `atlas-managed` remains, honestly unreachable (needs live Atlas API keys). `userManagement.client.integration.test.ts` (12 cases — the second sweep added the roles-view error surfaced on the roles view alone, a refresh rejecting in all three directions, and a second-root member whose record read FAILS — which found the empty-table-instead-of-error and silent-Refresh bugs, both fixed; the third added the roles-read loading window via `holdNext`, which must run BEFORE anything warms the roles entry — the case guards its own coldness): the tab and every `users.*` write, then the capability in **`auth-disabled`** mode (what a local no-auth server reports), the user list with all three search fields, the five registry opens, both destructive confirms in both answers — including the **sole-user-administrator** warning and the `confirmLastUserAdmin` flag it puts on the write — the roles view's own gate (nothing fetched until it is asked for), a real custom role dropped from Mongo, and the error banner (F, a `listUsers` that rejects). **Users and roles live in `admin.system.users`, which `dropDatabase()` does not touch**, so every name carries a run suffix and the list assertions are `contains`. What is left is the `self-only` / `full` / `atlas-managed` capability modes, which need a server with auth. |

### Modals — all P, plus what each one does

Every modal opens with `openModal()` from `modalCatalog.ts`, which goes through
`deps.modals.openRegistry` exactly as a controller command does.

| Feature | Drive | Notes |
|---|---|---|
| `features/modals/system/connectionModal` | P · T · S · E · C · F — **swept twice** | `connectionModal.client.integration.test.ts` (25 cases). The first pass: the form's defaults and both validation shapes, `applyParsedUri` + `buildUriFromForm` round-tripped through the parser, the SRV arm, the section gauges, the write-protection lists, all three file pickers and their cancel (C), a real test-connection success and a real failure (S/E), and a submit that tests-then-saves a row the sidebar then sees. **The form opens in URI mode with a seeded localhost URI** — there is no empty-form state, so every validation case clears something first. The second pass took the conversion layer arm by arm — all six auth mechanisms, the authSource default in both directions, the replica-set and read-preference arms, TLS in all four spellings, percent-encoding both ways, every rejected string, and the params the form has no field for surviving a round trip — and then the whole **edit** half, which is where the branches were: an edit does NOT test first, every field read back off the row, and then every switch turned off again, which is the case that found the schema-override bug. F is a refused save, the one condition that reaches `submit`'s catch, and it fixes the ordering of two overlapping test attempts so the superseded one can be shown not to release the gauge. A describe with its own harness carries the enterprise-auth payload — every method's own fields stored and read back, and only its own. **Findings: the enterprise credentials are discarded when the form is turned back into a URI**, and **a per-connection schema override could not be cleared** (fixed — `pitfalls/drizzle-set-omits-undefined.md`). What is left is six paths, all unreachable rather than unwritten: three `err instanceof Error` else-arms (a tRPC rejection is always an `Error`), two abort checks that sit in the same synchronous run as one that already returned, and two edit-mode seeds for a row with no `uri` / no `filteredDatabases`, neither of which the model can produce. |
| `features/modals/system/logsModal` | P · S · C · F — **swept, 91%** | `logsModal.client.integration.test.ts` (20 cases): **every row is an operation the test performed** — a query execution logs a `query` row (success or error), `tab.executeGenerated` an `other` row, `createCollection` / `deleteCollection` a `create` / `delete`. Then the six subscriptions, all seven filters (type / status / connection / collection / four time ranges / the debounced search / an unknown range), pagination over 55 real rows with the page reset from both a handler and the debounce effect, the keyboard arithmetic at both edges, multi-select with its suspended detail subscription, diff mode's three pair arms, the settings writes with their invalidations (plus the silent-failure arm, F), both exports read back off disk with their cancel / empty / failure arms, copy, open-as-tab, delete, bulk delete and clear — each destructive one in both confirm answers. **Two things a reader gets wrong:** `executePreview` writes NO log (only `executeGenerated` does), and the auto-select effect re-selects the first row the instant anything clears the selection, so `clearSelection` reads as "jump to row 1" outside multi-select mode. What is left is `getStatusColor`'s switch (view-only) and the three `if (list)` arms that need an unresolved query. |
| `features/modals/system/mcpModal` | S · C · F — **swept, 100%** | `mcpAndUserModals.client.integration.test.ts`: the snippets are built off the sidecar's own url and token (and follow a regenerated one), the copy tick replaces its own timer and is cleared on dispose, the port is validated in both directions, and the enable toggle writes both ways. The five "settings have not arrived" guards are only reachable in the file's FIRST case (trap 27), which issues all five writes together and awaits them afterwards so nothing yields to the fetch in between. The **access scope** is the one optimistic write here: restrict-with-no-picks, a single database, the whole connection, the expand toggle both ways, and — the case that needs F to be a mutation test — two ticks inside one round trip, where the earlier write's refetch is held on an answer that predates the later click, so the identity check in `writeScope`'s `finally` is what keeps the picker honest. |
| `features/modals/system/hotkeysModal` | P · C — **swept, 100%** | `systemModals.client.integration.test.ts`: the search over titles, descriptions and the **formatted** chords (`platform.isMac` decides what a query finds), and the record → capture → commit → reset cycle through the registered commands, including a commit with nothing captured and a reset of a row that is not the one being recorded. `findConflicts` answers what the file configured; the rule itself lives in the provider. |
| `features/modals/system/reportIssueModal` | P · C — **swept, 100%** | `systemModals.client.integration.test.ts`: the collect failure and its toast, a real bundle with the trimmed description, the un-awaited download and clipboard write, and the two dispose guards — the modal is closed inside both reset windows and the flags stay put, which is what proves the timers were cleared rather than fired. `deps.diagnostics` is handed in per-file: its real implementation needs `navigator`, `window.open` and a Tauri dialog. |
| `features/modals/system/renamePanelModal` | P · S — **swept, 100%** | `systemModals.client.integration.test.ts`: the blank-name guard (which `submit` re-tests, because Enter can submit past the button), the 100-character gauge, and a real `panel.rename` read back off `workspace.getShell` — `panels` is a RECORD keyed by id, not a list. |
| `features/modals/dataTransfer/export*Modal` | P · C · S · F — **swept, 95%** | `dataTransferModals.client.integration.test.ts` + `dataTransferRoundTrips.client.integration.test.ts`: the compression checkbox rewriting the path, the destination switch clearing it, every dialog file type and its cancel, a real JSON export read back off disk with its filter and limit applied, a real CSV with its delimiter, the start-then-validate quirk, the collection-copy form a `prefillTarget` opens and its copy — then in the second file: Excel out, the Mongo-to-Mongo copy, the database export to a directory and the duplicate. The database modal's selection is EXCLUSIONS, so `allSelected` decides whether the write names collections at all. |
| `features/modals/dataTransfer/import*Modal` | P · C · S — **swept, 94% / 58% / 46%** | Same two files: format detection from the chosen file (including the `.tsv` delimiter and the never-overwrite-a-typed-name rule), both guards, a real JSON and a real CSV import read back out of Mongo, the fixed-collection variant, and the database importer's directory scan — a real query keyed on directory AND format, so a format switch re-scans. Excel and database imports are in the second file. |
| `features/modals/dataTransfer/generateDataModal` | P · S · C · F — **swept, 93%** | `generateDataModal.client.integration.test.ts` (11 cases): the seed comes from a real `analyzeSchema` over documents shaped to make the sampler report every type the tree understands (nested object, array of objects, plain array, number, boolean, date, ObjectId, an enum-valued string), the preview is the sidecar's own faker output through an 800ms debounce, and the run is a real `generateDataV2` whose seven documents come back out of Mongo with the driver — after which the finished task **closes the modal itself**. Plus both validation guards, the three `addField` targets (top level / object child / array element), updates at every depth, deletes including **the whole tree** (the override-over-seed model's point: in React this re-seeded, the resurrection bug), and the expand toggle. F for a preview that rejects and for a `generateDataV2` that does. What is left is unreachable: the `!field.name` guard (the sampler never reports one), two chain-else arms a 7-member union cannot take, and the two identity guards in `updateFieldsRecursive` that `.map()` makes permanently true. |
| `features/modals/dataTransfer/export*Modal` | P · C · S · F | `dialog` (C) + the export procs (S) + a rejected procedure (F). |
| `features/modals/dataTransfer/import*Modal` | P · C · S | `dialog` picks a real file the test wrote (C), then the import procs (S). |
| `features/modals/dataTransfer/exportQueryProgressModal` | P · S · E — **swept** | `dataTransferModals.client.integration.test.ts` (3 cases). The one modal here whose job is started by **React**, not by its own construction — `index.tsx` calls `startExport()` behind a `startedRef`, because a construction-time start would enqueue the export twice under StrictMode — so it sat at 0% while `resultViewer.client.integration.test.ts` had already proven the open. Each case therefore calls `startExport()` itself: a real streaming export read back off disk, the options half of `props.options ?? {}` proven by the FORMAT of the file (ndjson), and an enqueue the sidecar refuses (E — a progress modal for a tab that is not a query tab), which toasts, resets and closes rather than leaving a stuck bar. |
| `features/modals/collection/createIndexModal` | P · S · E — **swept, 94%** | `collectionModals.client.integration.test.ts`: the field rows (add / remove with its last-row guard / rename / order toggle / move up and down with both no-op ends), the two previews and the invalid-JSON partial filter the preview swallows and the submit rejects, the three refusals, a real compound unique partial index verified with the driver, the prefilled `initialKeys` (including a descending one), and a real duplicate-index rejection (E). The autocomplete comes off `getDbSchemas`, so the file analyses the collection through the schema modal first. |
| `features/modals/collection/schemaModal` | P · S · C · F · E — **swept** | `collectionModals.client.integration.test.ts`, two cases. The first drives a real analysis end to end (the sample size, the progress seed, the stored fields, the enum config's second pass, the copy, and an edit that round-trips); the second takes the cancel path, which turned out **not** to need an analysis slow enough to interrupt — `task.start()` is synchronous, so the operation id exists the instant `handleAnalyze()` is called and the cancel goes out in the same turn. Then the `isCancellation` guard in both directions (F for the silent arm: the input is the server's MESSAGE), a save that rejects while the edit stays on screen, and a modal aimed at a collection the tree does not have — nothing stored, so the copy is a no-op, and the analysis is a real `requireConnection` refusal (E). |
| `features/modals/collection/validationRulesModal` | P · S · C — **swept, 90%** | Real `collMod` writes read back through `listCollections`: the template, the debounced JSON error and its clearing, level and action, a save (which CLOSES the modal — the remove does not), and the removal in both confirm answers. Pinned finding: saving with the textarea cleared does NOT clear the validator. |
| `features/modals/collection/createCollectionModal`, `renameCollectionModal` | P · S — **swept, 100%** | Both guards each (empty / illegal / unchanged) and a real create and rename verified with the driver, plus the created collection appearing in the sidebar's tree with nothing refetched by hand. |
| `features/modals/database/createDatabaseModal` | P · S · E | **Proven** — the validation rejects, a real database created, a real rejection, and the self-close that disposes the member. |
| `features/modals/database/renameDatabaseModal` | P · S — **swept, 100%** | Both guards and a real rename — which is a COPY, so the case drops a leftover target first. |
| `features/modals/query/snippetsModal` | P · S · C — **swept, 100%** | `systemModals.client.integration.test.ts`: selection with its display-only formatting (and the race where the user types under it), the 800ms autosave with both parked halves, add / set-default / reorder (including both no-op arms) / remove, and restore-defaults in both confirm answers. The formatter is **production's** — Prettier is isomorphic, so the code really is reformatted before it is stored. **Finding pinned here: the default snippet cannot be removed and the refusal is silent** — the sidecar throws, and every write in this controller swallows its error by design. |
| `features/modals/query/renameFavoriteQueryModal` | P · S · F — **swept, 100%** | `systemModals.client.integration.test.ts` (2 cases): the seeded current name (which is not a rename), the three refusals — whitespace, the current name **with padding round it**, and 201 characters — none of which reaches the wire, the 200-character boundary being `>` rather than `>=`, and a real rename whose trimmed name is what is sent, echoed and stored. The assertion that matters is the SIDEBAR's own section: `favoriteQueries.update` broadcasts nothing, so the controller's own invalidate-and-refresh is the only thing that makes the new name visible (the other windows never learn). F for the refusal: the procedure is a bare `UPDATE`. |
| `features/modals/users/userModal`, `roleModal` | S · P · F — **swept, 100% each** | `mcpAndUserModals.client.integration.test.ts`: the user editor's three modes with the gate each one applies (including `$external`, which needs no password), the generated password and the special-character warning, the role diff, and the write ORDER an edit produces — roles, then the profile if Atlas, then the password if one was typed. The role editor's privilege rows (every helper driven against two rows so the "not this row" arm is real), the one-shot `firstValue()` seed, and both submit halves. **The Atlas arms are F with a reason**: the capability is one only an Atlas cluster with API credentials reports, so its ANSWER is substituted — and the entry has to be invalidated for the substitution to be asked for at all (trap 27). |
| `features/modals/atlas/atlasApiKeysModal` | S · F — **swept** | `atlasApiKeysModal.client.integration.test.ts` (7 cases), and the one file in the suite that is mostly F **with the reason stated per case**: of the four procedures the modal calls only two can answer honestly — `getConfigState` reads the sidecar's own credential store and `deleteCredentials` clears it, so `disconnect()` is a real round trip, while `saveCredentials` and `discoverProject` build an `AtlasApiClient` and talk to cloud.mongodb.com with a real key pair against a real project whose IP list has to contain the caller. That is not arrangeable, so those two are `answerNext` / `failNext`: the detect's three arms, the save's cluster-name ternary both ways, both refusals (each leaving the modal OPEN), and the one-shot prefill in all three of its arms — which needs the entry invalidated first (trap 27). What is left is the prefill's `.catch`, which nothing drives now, and the `disposed` arm: it needs the modal closed inside the window before `firstValue()` resolves, which is a race rather than a state. **Finding pinned here: `disconnect()` asks nothing first**, though the private key it removes is write-only and unrecoverable. |

## Where to work next

Pick a feature by its REACHABLE branches, not by the raw count in the generated table. Many of a
feature's branches sit in view-only helpers that no controller calls (trap 10), so read its row
and count what a controller can reach first. Every drive mechanism above has a working driver, so
nothing is blocked on infrastructure. What is left are second passes over features already swept
once, and each row says what it left behind: `tableView` (the value half, `getSortValue`, is
controller-called; `getCellDisplayText`, `estimateExpandedHeight` and `computePopoverPosition`
belong to the view), `clusterMonitor` and `explainView` (half of its paths are view-only helpers).
The remaining `queryTab` paths are `hooks/documentEdit.ts`'s formatters (`formatValueForInput`
and `getPlaceholder`, which only `editInputs.tsx` calls), the schema-banner timing the analyser is
too fast to show, and the lossy half of trap 21.

Patterns worth copying:

- *Set everything, read it back, unset everything, read it back.* For a form with an edit half,
  this finds the field that is saved but never cleared.
- *Drive a classifier with a fixture designed to be misread*: an ObjectId, a pre-1970 date, a null
  parent, an ISO-shaped string that is not a date, a name that lies.
- *Make the RESULT the variable, not the form.* Six `bucket` filters over one collection let a
  single case walk every arm of a threshold ladder that reads its input from the data
  (`intervalFor`).
- *A seed is a state change like any other*, so a debounced sync fires on it. Check that opening a
  view does not write its own reading of the code back over the tab.

<!-- BEGIN GENERATED: bun run test:client:integration:inventory -->

_Measured 2026-12-21 from `coverage/clientIntegration/coverage-final.json`._

**864/1651 decision branches (52.3%)**, 1304/2324 counting short-circuits (56.1%), over 128 logic files in `src/renderer/`.

| Feature (dir under `src/renderer/`) | Files | Decisions | % | All branches | % |
|---|---|---|---|---|---|
| `workspace/providers` | 34 | 337/775 | 43.5% | 558/1123 | 49.7% |
| `platform/*` | 21 | 89/210 | 42.4% | 116/270 | 43.0% |
| `workspace/*` | 25 | 75/160 | 46.9% | 119/235 | 50.6% |
| `data/*` | 41 | 198/278 | 71.2% | 315/423 | 74.5% |
| `data/serverPush` | 4 | 149/188 | 79.3% | 179/225 | 79.6% |
| `(root)` | 3 | 16/40 | 40.0% | 17/48 | 35.4% |
| `TOTAL` | 128 | 864/1651 | 52.3% | 1304/2324 | 56.1% |

<!-- END GENERATED -->
