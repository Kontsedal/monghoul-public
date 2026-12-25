---
title: Demo videos: the scenes and what each shows
type: guide
covers:
  - scripts/lib/video/scenes/
  - scripts/lib/video/engines.ts @e1bdbabb2090
  - scripts/lib/video/mcpDriver.ts @6f98e9c114a9
edges:
  - {type: part-of, target: demo-videos.md}
last_verified: 2026-12-25
confidence: high
---

# Demo videos: the scenes and what each shows

Use this page to find a scene and what it claims, and to write a scene on PostgreSQL, ClickHouse, Redis
or SQLite. The map of the video pages is [demo-videos](demo-videos.md).

## The scenes

| id | server | what it shows |
|---|---|---|
| `first-connection` | demo | A fresh install to a first result: a connection added and tested, then a query |
| `hero` | demo | A collection opens into a populated table; a query written with field AND enum completions the app learned from the documents; format-on-save; a value corrected in the cell |
| `aggregation-chart` | demo | The splitter pulled DOWN to make room, `$match`, `$lookup`, `$unwind`, `$group` added one at a time and each answered by its own **Run to here**, then the splitter pulled back and the result read as a bar chart (FEATURES.md §4, §6) |
| `explain-to-index` | demo | A read marked COLLSCAN, with its docs examined against its docs returned; the index the plan names built from the plan itself; then the same read marked IXSCAN with the index's name (FEATURES.md §5.5, §9.4) |
| `mcp-approval` | demo | An assistant attaches and asks to run three queries. Each lands in a tab and a person approves it. Then the assistant reads the results, charts them, writes a report from the numbers and splits the workspace, and **none of that asks**, because only the database tier is set to `ask` (FEATURES.md §16) |
| `database-map` | demo | The Database Map opened from a database's menu and scanned from its first-run screen; the one reference the scan could only call Likely (`inventory_logs.source`, a name that points at no collection) confirmed; the Findings view followed into Create Index for `reviews.customerId`; a second scan without that finding. `cleanup` drops the index again (FEATURES.md §9.6) |
| `schema-index` | demo | Schema analysis over real documents — types, presence, enum values — then an index built from what it showed (FEATURES.md §9) |
| `generate-data` | demo | The generator seeded from the collection's own schema, one field given another Faker generator with the document preview rewriting itself, then 500 documents written (FEATURES.md §9.3) |
| `cluster-monitor` | replica | A live replica set at a one-second sample interval, with a load generator of the scene's own making the graphs move (FEATURES.md §12) |
| `write-protection` | demo | A `deleteMany` stopped by the confirmation and cancelled, then the same delete with the method name as a string — which the text scan cannot see — refused at the driver (FEATURES.md §1.4) |
| `workspace-layout` | demo | Three tabs in one panel, one carried to the window's edge so the workspace splits where it was pointed, the rest reordered by dragging, and a favourite dragged into a folder of the sidebar (FEATURES.md §7, §2.4) |
| `inline-edit-types` | demo | A cell opened in the table shows a TYPE beside its value: a null switched to String and typed into, a status field offering the six values the schema analysis found, and a date opening a calendar with a timezone, a time and presets (FEATURES.md §5.6) |
| `command-palette` | demo | Ctrl+K over two connections and open tabs: many results narrow to a handful in the groups Open Tabs, Objects and Locations, a category pill filters, the command prefix reaches the keymap, and Enter lands in a tab (FEATURES.md §2.5) |
| `themes-custom` | demo | Built-in themes taken one after another over one workspace, then a theme grown from a brand colour, a tonal style and a background, one token refined, named and saved beside the built-ins (FEATURES.md §13.1) |
| `showcase-explore` | demo | **Film segment 1**, on the `shop` database. A worked-in workspace; a collection's hover card answering what is in it before anything is opened; the collection opened straight into a result; a query written with the field AND enum completions the app learned from the documents; then the first row's `customerId` link opening the customer in a peek, its `referral` opened and its `customerId` opening the customer who referred them in a second peek; a wrong total corrected in the cell; the same row's `status` cell cleared to show the six values the schema analysis found, and set to one of them; the grid wheeled sideways to the same row's `updatedAt`, set from the date picker's `Now` preset and saved; the tree, into `items[0].product`, whose `_id` opens the product and its `categoryId` the category; the Database Map, in All fields, with `orders` selected; then the cluster monitor opened FULL WIDTH (FEATURES.md §2, §3, §5.3, §9.6, §12) |
| `postgresql-grid-edit` | postgresql | `scratch.tickets` opened from a writer's tree; a title and two priorities changed in the grid; Review Changes as a diff table, one change discarded there, the other two applied in one transaction (FEATURES.md §21) |
| `clickhouse-browse-query` | clickhouse | The first minutes on a server: `demo.events` opened from the tree, a count by day and kind typed over the app's own SELECT and run, then Filter by This Value on a `kind` cell, which adds a WHERE with a `{kind:String}` parameter. It only reads (FEATURES.md §21) |
| `clickhouse-explain` | clickhouse | A count over `demo.events` explained with a filter on `user_id`, the second column of the sorting key: 368 of 371 granules. Then one line changed to a day of `event_time`: 1 of 11 parts, 3 granules (FEATURES.md §21) |
| `sqlite-browse-edit` | sqlite | A new copy of the demo shop as a connection; `products` opened from the tree, a price and a name changed, and Apply from the draft strip, which reads the rows back from the file (FEATURES.md §22) |
| `redis-key-edit` | redis | Browse keys on `db0`, the pattern `user:7*` scanned and shown as a list, the hash `user:7` opened, its `plan` changed in the grid, and the draft applied (FEATURES.md §23) |
| `showcase-work` | demo | **Film segment 2**, on `shop`. Ctrl+K into a new tab, then a pipeline of `$match`, `$group` and `$sort` typed in the CODE EDITOR rather than the builder: a nested path disclosed inside `$group`, and `$sort` offering `revenue` — a field that did not exist until the line above invented it. Format-on-save, run, the answer as a chart. Then the monitor carried to the edge so the workspace splits and the monitor reflows from full width into half, the query saved as a favourite, the tab renamed — which renames the favourite with it — and filed into the folder tree. Ends with built-in themes, then a theme grown from one typed brand colour (orange), whose `primary` and `background` swatches are hovered so each pulses where the app uses it, and whose background (charcoal) and accent (lime) are then typed in the editor; then the saturation slider and the editor's font and size (FEATURES.md §3.2, §6, §7, §2.4, §13.1) |
| `hero-film-one-bug` | demo, postgresql, redis, clickhouse | One order that was paid and still says pending. A person finds it in MongoDB. An assistant asks to read the payment in PostgreSQL, the job in Redis and the job's history in ClickHouse, checks that all 38 failed orders were paid, and asks to write the fix to a write-protected database (FEATURES.md §1.4, §16) |

`captureScale: 2` is on every `hero-film-*` scene, because the film moves the camera inside the take.
For `hero-film-one-bug`,
`oneBugWorld.ts` plants its data: a `billing` schema, an `ops` database, 38 Redis job keys, and new
times and statuses on the 50 newest orders of `shop`. `cleanup` takes all of it away. The original
orders wait in the system's temp folder, so a take that was killed is put right by the next one, from
any checkout.

The other `hero-film-*` scenes (`scenes/hero/`) are the takes of the home film of `monghoul.com`. Most record a scene above again, at 1600×900 and with no captions.

`mcp-approval` connects the actual MCP SDK to the sidecar's own server over HTTP
(`scripts/lib/video/mcpDriver.ts`) and fires the tool call WITHOUT awaiting it. So the request is
hanging on a human while the camera runs. **Its second half is the same claim from the
other side:** the permission tier is derived from what a call can COST. So `query_execute` reaches a
server and is gated. `chart_set`, `tab_open_markdown` and `panel_split` change
things a person can put back, and they are not gated. What the driver needs to know:

- A non-essential CATEGORY has to be opted into with `enable_tools` first. This is a different axis
  from the tier: category is context cost, tier is risk.
- `ask` rejects when a tool answers with an error, so a scene cannot film a step that the app refused.
- An approved `query_execute` answers `review-required` and not the rows. So the assistant asks
  `result_get` by operation ID until the rows are there.
- `chart_set` only stores the config. `resultViewer.viewSelection.ts` switches to the Chart view by
  itself when one arrives without the result changing.

Note the split in that driver. `enableMcp` runs in `arrange` because switching the server on is
setup. `attachAssistant` runs in `act` because connecting raises a toast. A toast raised before the
browser context exists is a toast that no viewer sees. Its window is wider than most, because the query and the decision have to be
legible side by side.

## Scenes on the other engines

A scene names its `server`: `demo` or `replica` for MongoDB, or `postgresql`, `clickhouse`,
`redis` or `sqlite`. `stage.ts` starts only the
two MongoDB servers itself. For the three demo servers it checks the port and stops with
`bun run demo:up` when nothing answers, because the Redis container starts empty and is seeded
after its health check. SQLite needs no server.

`engines.ts` holds the arrange half. `connectPostgresqlDemo`, `connectClickhouseDemo` and
`connectRedisDemo` create the profile through `providerProfiles.create` with the demo logins. They
connect it through `providerProfiles.connect`. `sqliteDemoFile` writes a new copy of the demo
shop into a temp folder for each take. `connectSqliteFile` gives it to the sidecar through a
dialog grant, so a take never edits `demo-data/shop.sqlite`. Traps:

- **The engine scenes add the MongoDB demo connection, collapsed, with `addMongoNeighbour`.** The
  sidebar lists every engine's summaries (`hasListedProfile` in
  `data/queries/connections/providerProfiles.ts`), so a new scene does not need the neighbour.
- **A SQL tree row is a hash, not an `encodeTreeId` id.** Import the engine's own navigation
  helper (`postgresqlRevealPath`, `clickhouseRevealPath`, `sqliteResourceRowId`,
  `redisEntryRowId`) and compute it. The root `connection:<id>` is saved with
  `uiState.updateExpandedTreeItems`. The database and schema rows are saved under the connection
  with `uiState.setProviderNavigation`, which is what the sidebar does.
- **A provider grid cell is `cell <column>, row <n>`**, 1-based, from `providerGridRow.tsx`. It is
  not `.tv-cell[data-column]`, which is the MongoDB grid's.
- **Redis's Browse keys row opens on a double-click.** A single click selects it.
- **A scene that applies a write reads the cell first.** The PostgreSQL and Redis scenes change
  the demo servers, so a second take opens on the first take's values. They type a value the cell
  does not hold, and every write stays on camera. `bun run demo:up` brings back the seed's rows.

`expectEditor` reads `query-editor` or `sql-editor`, so it checks a SQL tab too.
