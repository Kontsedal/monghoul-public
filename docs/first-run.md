# First run: from a clone to a test that catches a change

This page takes a new contributor from a clone to a working app, a query with a known answer, a
passing test and a test that catches a change. It needs no Docker and no database server: the
database is a SQLite file that a script writes.

**What this page's evidence is.** On 2026-12-20, every command on this page that opens no window
was run on a fresh clone with no `node_modules`, at commit `233edb547`. The machine was a Windows
11 desktop with an 8-core AMD Ryzen 7 9800X3D and 62 GB of memory, with Bun 1.5.0 and Node.js
26.8.1. The times below come from that run. Bun's package cache on that machine was not empty, so
an install on a new machine can take longer. Nobody has walked steps 3 and 4 in the app's window
for this page yet. Beside each window step is the automated check that covers it, or "not checked
by a test". The window steps are walked by hand at the release rehearsal, and this paragraph
changes then ([`RELEASING.md`](../RELEASING.md#after-the-rehearsal)).

## 1. Install

You need Bun 1.5.0, Rust 1.94.1 through rustup, Node.js LTS and the Tauri prerequisites for your
system. [`building-from-source.md`](building-from-source.md) lists them for each platform.

```bash
git clone https://github.com/Kontsedal/monghoul-public.git
cd monghoul-public
bun install --frozen-lockfile
```

Run here. The clone took 9 seconds. The install exited 0 after 108 seconds and printed
"654 packages installed".

## 2. Write the demo database

```bash
bun run demo:sqlite
```

Run here, in 2 seconds. The output:

```text
$ bun run scripts/lib/demoSeeds/sqliteDemo.ts
✅ The SQLite demo file has 10 tables.
SQLite: <your clone>/demo-data/shop.sqlite
  New connection, SQLite, Open file, then this file.
```

The script writes `demo-data/shop.sqlite` from `docker/sqlite-demo/seed.sql`, a small shop with
200 customers and 1,500 orders. Git ignores the `demo-data/` folder.

## 3. Start the app and open the file

```bash
bun run dev
```

`bun run dev` runs `scripts/dev/ensure-sidecar.ts`, then `tauri dev`. The first builds the sidecar
binary when it is missing: `bun run build:server` took 8 seconds here, and `ensure-sidecar.ts`
then found the binary and returned in 1 second. `tauri dev` compiles the Rust shell on its first
run and opens the window. It was not run here, so its time is not known. Then:

1. Press Ctrl+N, or Cmd+N on macOS, to open Create Connection. Checked in part: the case
   "connection.new opens the add-connection modal" in
   `src/renderer/hooks/__tests__/useGlobalCommands.client.test.ts` fires the command, and the key is
   `mod+KeyN` in `src/renderer/keybindings/commands.ts`. No test presses the key in a window.
2. Choose SQLite as the Database type. On the General tab, click **Open file…** and pick
   `demo-data/shop.sqlite`. Checked by "Open file keeps the path and the grant; Save sends the
   grant, never the path" in
   `src/renderer/features/modals/system/connectionModal/sqlite/__tests__/sqliteForm.controller.client.test.ts`,
   with a fake file dialog.
3. Click **Test Connection**. It says "Opened: SQLite" with the version and the file's size.
   Checked by "Test names the version and size; a new file says the save makes it; an edit makes
   it stale" in the same file, with a fake sidecar answer.
4. Click **Create Connection**. The sidebar lists the file's tables and views, with no database
   level. The sidecar's part is checked by `tests/integration/providers/sqlite/sqliteDemo.integration.test.ts`,
   which opens this demo file through a file grant and needs no Docker: run here, 1 pass in 0.9
   seconds. `bun run csp:check` shows the tree with the demo file's table in a browser. The
   dialog's Create button and the tree's shape are not checked by a test.

[The SQLite features](features/sqlite.md), section 22, describe each of these.

## 4. Run one query

Double-click the `orders` table: a SQL draft opens with `SELECT * FROM "orders" LIMIT 100` and
runs, so the grid shows the first 100 rows. Replace the text with this query and press
Ctrl+Enter, or Cmd+Enter:

```sql
SELECT count(*) AS orders FROM orders;
```

The result is one row with one column, `orders`, and the value **1500**.

- The draft's text comes from `sqliteBrowseSql` in `src/shared/providers/sqlite/sqliteQuote.ts`.
  No test pins that text.
- `bun run csp:check` double-clicks a demo table, waits for the result grid, then presses
  Control+Enter in the SQL editor and waits for the run's answer. It runs headless Chromium
  against a sidecar from source, not the app's window. CI runs it in the `browser-journey` job,
  which only warns. It was not run for this page.
- The value: the same query on the file, through `bun:sqlite` outside the app, gave `1500` here,
  and `customers` gave `200`. `sqliteDemo.integration.test.ts` asserts that the sidecar's schema analysis of
  `orders` counts 1,500 rows.

## 5. Run a fast test

```bash
bun run test:client -- preferenceCopy
```

Run here. It runs one Vitest file, and the command took 4 seconds:

```text
 Test Files  1 passed (1)
      Tests  3 passed (3)
```

## 6. Make a change and watch the test catch it

The label of each setting lives once, in `src/renderer/workspace/settings/preferenceCopy.ts`,
and `src/renderer/workspace/settings/__tests__/preferenceCopy.client.test.ts` pins it on purpose. Change the
label `'Show contextual tips'` to `'Show tips'`, then run the same command again.

Run here, in 4 seconds. The test fails and names the change:

```text
 FAIL  src/renderer/workspace/settings/__tests__/preferenceCopy.client.test.ts > PREFERENCE_COPY > names each setting exactly once, in full
AssertionError: expected 'Show tips' to be 'Show contextual tips' // Object.is equality
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
```

Put the label back, and the test passes again: run here, in 4 seconds. A real rename changes the
test in the same commit: [`CONTRIBUTING.md`](../CONTRIBUTING.md#a-small-change-start-to-finish)
traces that change to the end.

## The other checks, run on the same clone

Each exited 0.

| Command | Time | Result |
|---|---|---|
| `bun run typecheck` | 26 s | the four TypeScript projects |
| `bun run check:ci` | 5 s | Biome checked 4,952 files |
| `bun test scripts/dev/__tests__/ensureSidecar.unit.test.ts` | 0.4 s | 6 pass, one server unit test file |
| `bun run test:client -- preferenceCopy appMenuDrawer noConnections` | 8 s | 9 files, 127 tests |

The Rust shell was not compiled for this page, and no Docker-backed suite was run.

## What next

- [`CONTRIBUTING.md`](../CONTRIBUTING.md) says what a pull request needs.
- [`AGENTS.md`](../AGENTS.md#check-a-change) says which checks each kind of change needs.
- [`docs/testing-with-fixtures.md`](testing-with-fixtures.md) starts the database servers that the
  integration suites need.
