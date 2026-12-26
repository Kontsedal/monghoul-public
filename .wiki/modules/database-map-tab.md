---
title: Database Map, the tab
type: module
covers:
  - src/renderer/features/databaseMap/
  - src/renderer/features/databaseMap/databaseMap.controller.ts @cbde8a4f0637
  - src/renderer/features/databaseMap/databaseMap.actions.ts @6a294315fb87
  - src/renderer/features/databaseMap/canvas/databaseMap.canvas.ts @313a98d4a134
  - src/renderer/features/databaseMap/scan/databaseMap.scanRun.ts @05f67b2652b9
  - src/renderer/features/databaseMap/databaseMap.decisions.ts @4d3dcba9d156
  - src/renderer/features/databaseMap/findings/databaseMap.lookups.ts @448fef5f95b9
  - src/renderer/features/databaseMap/findings/databaseMap.findings.ts @0957d4d875fc
  - src/renderer/features/databaseMap/canvas/databaseMap.exports.ts @1cf5d4a2205d
  - src/renderer/features/databaseMap/mapModel.ts @ccc966476c9f
  - src/renderer/features/databaseMap/canvas/mapLayout.ts @2360da1e4dca
  - src/renderer/features/databaseMap/canvas/mapSvg.ts @c33d0d4ee666
  - src/renderer/features/databaseMap/canvas/mapExports.ts @0f17fa311af9
  - src/renderer/features/databaseMap/scan/scanSettings.ts @297eee73111d
  - src/renderer/features/databaseMap/canvas/mapCanvas.tsx @a32d5404cf7f
  - src/renderer/features/databaseMap/canvas/mapWorkspace.tsx @4d1abe3a61e3
  - src/renderer/features/databaseMap/scan/scanProgress.tsx @623e03aeb7b1
  - src/renderer/features/databaseMap/scan/scanSettingsMenu.tsx @986a54211e0d
  - src/renderer/features/modals/database/exportMapImageModal/
  - src/renderer/features/modals/database/deleteMapModal/index.tsx @5cd55ba71aea
  - src/renderer/features/tips/scanOffer.ts @9404b5581319
  - src/sidecar/databaseMap/scan/scanOffer.ts @18bd73b804e6
  - src/sidecar/workspace/tabs/databaseMapTab.ts @1243c45c9109
  - src/renderer/features/sidebar/providerTrees/mongodb/sidebar.mongoNavigation.ts @f42e9e1b14f2
  - src/renderer/features/footer/components/currentOperations/currentOperations.controller.ts @ac190c080374
  - src/renderer/workspace/tabPanel/useTabPanelController.tsx @65e36facf59e
  - .storybook/fixtures/databaseMap.ts @d470dbf99c02
  - .storybook/fixtures/databaseMapLarge.ts @cfa0a1bed137
edges:
  - {type: uses, target: database-map.md}
  - {type: uses, target: database-map-scan.md}
  - {type: related, target: ../pitfalls/tab-check-constraint-rebuild.md}
  - {type: tested-by, target: ../../src/renderer/features/databaseMap/__tests__/databaseMap.controller.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/databaseMap/canvas/__tests__/mapLayout.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/databaseMap/__tests__/mapModel.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/databaseMap/canvas/__tests__/mapExports.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/databaseMap/scan/__tests__/scanSettings.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/tips/__tests__/scanOffer.client.test.ts}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/scan/__tests__/scanOffer.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Database Map: the tab

Read this page before you change the `database-map` tab. It covers the canvas and its layout, the colours, the scan's
progress, the scan settings, the exports, the Delete Map dialog, and the offer to scan a MongoDB
database. What changes for a SQL map is on [database-map-sql](database-map-sql.md).

The trap: the canvas decides nothing. Positions and lines come from pure functions that the image
export and the tests also call, and what is lit comes from one that the tests call. So logic placed in a React Flow callback makes the
export and the canvas disagree.

## Where the code is

| File | What it holds |
|---|---|
| `features/databaseMap/databaseMap.controller.ts` | The controller: the tab and map reads, the phase, the registered actions, and the parts below on its `ctx`. |
| `features/databaseMap/canvas/databaseMap.canvas.ts` | What the canvas draws and where it looks: the view, the selection, the focus, `locate`, `viewport`, the boxes and the layout. |
| `features/databaseMap/scan/databaseMap.scanRun.ts` | The scan options, seeded once from the last scan, and the start and stop of a scan. |
| `features/databaseMap/databaseMap.decisions.ts` | Confirm, Dismiss with its Undo, Clear, Remove and Add. |
| `features/databaseMap/findings/databaseMap.lookups.ts` | A relationship or a collection as code: the `$lookup` copied or opened, a collection's query. |
| `features/databaseMap/findings/databaseMap.findings.ts` | The Findings list, its filters, the baseline scan and each finding's action. |
| `features/databaseMap/canvas/databaseMap.exports.ts` | The text exports, the Mermaid copy, the image and Delete Map dialogs. |
| `features/databaseMap/databaseMap.actions.ts` | The registered actions: Scan, Resume, Stop, Delete Map and the five exports. |
| `features/databaseMap/mapModel.ts` | Which relationships show, each box's rows, the rail, the field marks. |
| `features/databaseMap/canvas/mapLayout.ts` | `layoutMap`, loaded on demand. |
| `features/databaseMap/canvas/mapGeometry.ts` | `MAP_GEOMETRY`, `boxHeight` and `edgePath`. |
| `features/databaseMap/canvas/mapSvg.ts` | The standalone SVG of the map. |
| `features/databaseMap/canvas/mapExports.ts` | The Mermaid, Markdown and references exports. |
| `features/databaseMap/canvas/mapCanvas.tsx` | The React Flow canvas, with `mapNode.tsx` and `mapEdge.tsx`. |
| `features/databaseMap/scan/scanProgress.tsx` | The band, the rail's state, the board. |
| `features/modals/database/exportMapImageModal/` | Export image: the choices, the preview, the save. |
| `src/renderer/features/tips/scanOffer.ts` | The offer's tip in the window. |
| `src/sidecar/databaseMap/scan/scanOffer.ts` | `createScanOffers`: whether to offer. |

The renderer paths in the table are under `src/renderer/`.

## The views

- The views are the map canvas, the rail, the inspector, the first-run screen, Collections,
  Findings and the narrow list.
- The scan button, the Delete map button and the Export menu dispatch the registered actions
  (`mongodb.databaseMap.*`) through the controller's `runAction`.

## The canvas

- The canvas is React Flow. `mapCanvas.tsx` is `lazy()` from `mapWorkspace.tsx`, so React Flow
  loads when a map is first on screen and not at boot.
- `vite.config.ts` gives React Flow its own `graph-vendor` chunk, so it stays out of the boot bundle.
- Positions come from `layoutMap()`, lines from `edgePath()`, and what is lit from
  `mapHighlight()`.
- React Flow's own selection, dragging and connecting are off.
- A click selects and does not narrow the map. `setFocus` is the one way to narrow it.
- A locate is a numbered request (`locate`) that the canvas answers with `fitView`.
- The camera fits the map until the user moves it. The controller keeps the camera (`viewport`),
  because a switch to Collections unmounts the canvas.
- Dismiss, its Undo and Remove move the selection, and Dismiss offers the Undo, before the save
  answers. A failed save shows a toast and withdraws the Undo it offered, or offers back the one it
  used. It puts the selection back while the user has not moved it (`moveSelection`).

## The layout

- `mapLayout.ts` finds the groups of connected collections with a union-find and lays out each
  group on its own. One layering for the whole database would stack every root into one very tall
  column.
- It wraps a layer taller than `COLUMN_CAP` (1320), and packs the groups into rows at the width
  closest to 1.6 to 1.

## Colours

- Lines are grey. A solid line is Verified or Confirmed, and a dashed one is Likely or Possible.
  The primary colour marks only the selection.
- React Flow sets `color-scheme: light dark`, which follows the system. `mapCanvas.css` puts the
  theme's scheme and background back, through `--xy-background-color`: the dot layer paints an
  opaque background over the canvas, so a `background` on `.react-flow` alone is hidden.
- Type names use the schema view's type colours. A field with a finding carries a triangle, a
  shape as well as a colour.

## The scan's progress

- `scanProgress.tsx` draws the band under the toolbar in each view, the rail's state of each
  collection (`collectionState`), and the board in the map's middle while no box is drawn.
- Do not show the progress in the inspector alone: a selection replaces what the inspector shows.
- A footer row whose operation names an open tab is a button that activates the tab
  (`OperationRow.tabId`).

## The scan options

- The controller sets `scanOptions` one time, from `map.scan.options` of the first answer. It does
  not write over a value that the user changed first.
- Scan and Resume are off until then (`scanOptionsSeeded`, the actions' `optionsReady`), so a
  first click cannot send `DEFAULT_SCAN_OPTIONS`. A disabled Scan or Resume says why in its
  `title` (`SCAN_NOT_READY_REASON`).
- A failed map read is not a dead end. `scanOptionsReady` is then true, so Scan sends the
  defaults. The error box has Retry (`retryMap`), and the seed stays open for a later answer.
- A Resume stores its options on the scan row. A one-collection scan does not, because its retry
  sample is not the database's setting.
- A new one-collection row takes the last row's options, and a running scan shows its row's
  options (`liveScan`).
- After the first scan, `ScanSettingsMenu` beside Scan states the time limit and the sample size,
  for example "2 min, 100 documents", and changes them (`scanSettings.ts`).
- Its words drop first as the toolbar narrows (`showSettingsText`). They start with "Next:" while
  a scan runs. The button, the menu and the tooltip use one unit word.
- Its menu has the check against the data (`verify`, on by default). A new tab takes the last scan's
  options, so an off choice stays off in each new tab. The text says "no data check" while it is off.

## Exports

- The five exports are Image, Export Mermaid, Copy Mermaid, Markdown and References.
- The image is a standalone SVG that `mapSvg.ts` draws from the tab's own boxes and geometry, as
  the canvas draws them. Its colours come from a theme config (`themeToCSSVariables`) and are not
  read off the page, so any theme exports.
- A PNG is that SVG on a canvas. The dialog's view owns the canvas, so the controller takes the
  rasterizer as an argument.
- The save takes a grant from `saveFileGrant`.
- The text exports carry each field. Mermaid allows only word characters in a type and a name,
  so `mapExports.ts` makes them safe.

## Delete Map

- Delete map opens the registered `delete-map` modal, from the inspector's Last scan. The modal
  asks whether to keep the decisions. The model's rules are on [database-map](database-map.md).
- Kept references still show on the map, so the tab opens on the map. When no scan
  row and no reference is left, a MongoDB map shows the first-run screen again. A SQL map reads the
  catalog again.

## The offer to scan

A MongoDB database that the user opens in the sidebar is offered a scan one time. The sidecar
decides and the window shows the tip.

- `databaseMap.offer` answers true for a MongoDB database that is not `admin`, `config` or
  `local`, with no scan row, no relationship, no running scan, no Not now, and the offers on.
  Another engine and a gone profile answer false.
- A true answer names the connection for the tip's words, because one database name can be on
  two connections.
- The flags live in the key-value store as the map's own keys:
  `databaseMap.offerDeclined:<connection>:<db>` and `databaseMap.offersOff`. Delete Map also
  declines.
- The tree's MongoDB member asks when a database row's listing member is built, in
  `sidebar.mongoNavigation.ts`. It asks at most one time a database in a session
  (`offerMapScan`).
- A list that is open when the member is built came back from the last session, and it asks
  nothing until the user closes it and opens it again.
- The tip is an `ActionTip`. The Tips switch, the 2-second delay and one tip at a time apply. The
  dismissed tips do not. A tip that could not show is asked again on the next open.
- Scan asks `databaseMap.offer` again, so a stale tip starts nothing. It then opens the map with
  `background: true`, so the tab joins its panel and takes no focus, and starts a scan with
  `DEFAULT_SCAN_OPTIONS` and that `tabId`.
- Not now and the close button call `declineOffer`. The tip's own timeout keeps nothing.
- The App Menu's Offer to scan databases switch sits beside Tips. MongoDB's first-run screen says
  the offer's line under its title.

## How to change the common things

- **Add an action to the toolbar.** Register it in `databaseMap.actions.ts` and dispatch it
  through `runAction`. Do not call the route from the view.
- **Change what the canvas draws.** Change `mapNode.tsx` or `mapEdge.tsx`, and the same part of
  `mapSvg.ts`, so the image export stays the same as the canvas.
- **Change the layout.** Edit `mapLayout.ts` and run `mapLayout.client.test.ts`. Then look at the
  `Database Map/*` stories with `bun run shot` and run `bun run layout:check`.
- **Change the offer's rule.** Edit `createScanOffers`, and add a case to
  `src/sidecar/databaseMap/scan/__tests__/scanOffer.unit.test.ts`.

## Related

- [database-map](database-map.md): the shared rules and Delete Map
- [database-map-scan](database-map-scan.md): the scan that the band shows
- [database-map-references](database-map-references.md): the links that the map makes in results
- [tab-check-constraint-rebuild](../pitfalls/tab-check-constraint-rebuild.md): a new tab type and
  the tabs table
