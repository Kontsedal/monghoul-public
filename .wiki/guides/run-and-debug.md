---
title: Run and debug the app: folders, logs, the dev store and the web inspector
type: guide
covers:
  - src/sidecar/platform/logger.ts @dee132a5104e
  - src/sidecar/platform/paths.ts @b2647bdfae1a
  - src/renderer/utils/logger.ts @f4207974e703
  - src/renderer/components/menu/menuKey.ts @b851e575dcfe
  - src-tauri/src/lib.rs @609f6ddcc735
  - src-tauri/src/sidecar.rs @b9e2cd6ac3d0
  - scripts/dev/ensure-sidecar.ts @ee8aaf5c8c09
edges:
  - {type: uses, target: ../modules/tauri-shell.md}
  - {type: uses, target: ../modules/main-utils.md}
  - {type: related, target: ../pitfalls/tauri-dev-does-not-restart-the-sidecar.md}
  - {type: related, target: symptoms.md}
last_verified: 2026-12-23
confidence: high
---

# Run and debug the app

This page says how to run the app from a clone, where a development build and an installed app keep
their data and logs, and how to look inside both.

The trap: `LOG_LEVEL=debug` alone adds nothing to any log. See
[Get more detail](#get-more-detail).

## Install and run

1. Install Bun, Rust, Node.js LTS and the Tauri prerequisites of your system.
   [`docs/building-from-source.md`](../../docs/building-from-source.md) has the versions and the
   steps for Windows, macOS and Linux.
2. Run `bun install --frozen-lockfile`.
3. Run `bun run dev`. Its first run builds the sidecar binary and compiles the Rust shell.

No database server and no `.env` file is needed. [`docs/first-run.md`](../../docs/first-run.md)
goes on from here with a SQLite demo file, one query and one test. The demo servers of the other
engines are on [demo-queries](demo-queries.md).

The first run builds the binary because the Rust build copies it, although a development run never
starts it. Without the file the Rust build stops with
``resource path `binaries/server-<target triple>` doesn't exist``. `scripts/dev/ensure-sidecar.ts`
builds it when it is missing.

## What a change restarts

| You change | What happens in a running `bun run dev` |
|---|---|
| `src/renderer/` | Vite reloads it at once. |
| `src/sidecar/` | Nothing. Stop `bun run dev` and start it again. |
| `src/shared/` | The renderer gets it at once, and the sidecar only after a restart. |
| `src-tauri/` | The Tauri CLI builds the shell again and restarts the app, so the sidecar restarts too. |

A half-restarted app looks like a bug in new code. See
[tauri-dev-does-not-restart-the-sidecar](../pitfalls/tauri-dev-does-not-restart-the-sidecar.md).

## Where the store is

The shell gives the sidecar its data folder in `MONGHOUL_DATA_DIR`. A development build adds `-dev`
to the name, so it never opens the store of the installed app.

| System | Installed app | Development build |
|---|---|---|
| Windows | `%APPDATA%\com.monghoul.app` | `%APPDATA%\com.monghoul.app-dev` |
| macOS | `~/Library/Application Support/com.monghoul.app` | `~/Library/Application Support/com.monghoul.app-dev` |
| Linux | `~/.local/share/com.monghoul.app` | `~/.local/share/com.monghoul.app-dev` |

On Linux, `$XDG_DATA_HOME` replaces `~/.local/share` when it is set. The Microsoft Store package uses
`%LOCALAPPDATA%\Packages\<family name>\LocalState` for its store and its logs.

| In the folder | What it is |
|---|---|
| `monghoul-v2.db`, with `-wal` and `-shm` while the app runs | The store. |
| `monghoul.db` | The store of version 1.x, kept as a backup. |
| `backups/` | The copies made before a migration. |
| `.secret-key-dev` | The key of the saved passwords. Only a development build has it. |
| `logs/` | `app.log`, on Windows only. |

## Where the logs are

There are two logs, in two folders:

| | `app.log` | `sidecar.log` |
|---|---|---|
| Written by | the sidecar, `src/sidecar/platform/logger.ts` | the shell, `tauri_plugin_log` in `src-tauri/src/lib.rs` |
| Windows | `logs\` in the data folder | `%LOCALAPPDATA%\com.monghoul.app\logs` |
| macOS | `~/Library/Logs/monghoul` | `~/Library/Logs/com.monghoul.app` |
| Linux | `~/.local/state/monghoul/logs` | `~/.local/share/com.monghoul.app/logs` |
| Holds | the sidecar's lines from `info` up, one JSON object a line, and the lines the renderer sends | the shell's own lines, and a short form of each sidecar line |
| Size | 10 MB, then it becomes `app.log.1` and a new file starts (`platform/logFile.ts`) | starts again at 40 KB, and the old lines are lost |

- **Development and installed runs share a log.** Both write one `sidecar.log`. On macOS and Linux
  both write one `app.log` too, because only the data folder gets `-dev`. The `App data path` line
  near each start says which build wrote what follows.
- **The renderer's lines are in `app.log`.** An installed app sends `warn` and `error`. A development
  build sends every level, and the sidecar then drops `debug`.
- **When the sidecar does not start, read `sidecar.log`.** It holds the output of a sidecar that ended
  before it could open `app.log`.
- `bun run dev` also prints the lines of `sidecar.log` in its terminal.
- On Linux, `$XDG_STATE_HOME` and `$XDG_DATA_HOME` move the two folders.

Operation Logs in the app is something else: the history of queries and connections, kept in the
store. See [operation-logs](../modules/operation-logs.md).

### Get more detail

`LOG_LEVEL` sets the lowest level the logger takes, but each output has a level of its own:

| Start | The file | The terminal |
|---|---|---|
| `bun run dev`, or an installed app | `app.log`, from `info` | from `info`, as JSON |
| the same with `LOG_LEVEL=debug` | no change: the outputs stop at `info` | no change |
| `NODE_ENV=development bun run dev` | `app.<number>.log` beside `app.log`, from `info` | from `debug`, in colour |
| any of these with `LOG_LEVEL=warn` | from `warn` | from `warn` |
| any of these with `LOG_LEVEL=silent` | no lines | no lines |

So set `NODE_ENV=development` to see `debug` lines, and read them in the terminal. In PowerShell,
run `$env:NODE_ENV = 'development'` first. An installed app cannot show `debug` lines.

The test scripts and CI set `LOG_LEVEL=silent`. A check that reads a log line must set its own
level: see [ci-differs-from-the-local-check-run](../pitfalls/ci-differs-from-the-local-check-run.md).

## Reset the development store

1. Stop `bun run dev`.
2. Delete the folder that ends in `-dev`. Delete all of it: with `monghoul.db` left in place, the
   next start copies that file into a new store.
3. Run `bun run dev`. The sidecar builds a fresh store.

Check the name before you delete. The folder without `-dev` holds the user's real connections and
queries.

## Open the web inspector

A development build has the inspector. An installed app does not, because the `devtools` feature of
Tauri is off.

- Press Ctrl+Shift+I on Windows and Linux, or Cmd+Option+I on macOS.
- Or right-click in a text field and choose Inspect. Elsewhere the app replaces the system's menu
  (`installMenuKey`).

The inspector shows the renderer only. Read the sidecar's side in the terminal.

## Read a store without harm

Never open the live store with another tool: it can hold a lock that the app waits for, and a write
goes past the app. Read a copy:

1. Quit the app, so the store is whole and no write is under way.
2. Copy `monghoul-v2.db` to a folder of its own, with `monghoul-v2.db-wal` when that file exists. The
   newest writes can be in it.
3. Open the copy read-only:

   ```sh
   bun -e "const { Database } = require('bun:sqlite'); const db = new Database('monghoul-v2.db', { readonly: true }); console.log(db.query('SELECT name FROM sqlite_schema').all())"
   ```

To run the sidecar on a copy, with its migrations, start it alone from the clone:
`MONGHOUL_DATA_DIR=<folder of the copy> bun run src/sidecar/index.ts`. `bun run dev` cannot do this,
because the shell sets that variable itself.

Saved passwords in a copy stay encrypted. Host names, query text and stored results do not, so do
not share a copy.

## Related

- [symptoms](symptoms.md): from a message to its page.
- [storage](../modules/storage.md#how-the-store-starts): what the sidecar does with the files it finds.
- [tauri-shell](../modules/tauri-shell.md): how the shell starts the sidecar and writes its log.
- [testing-packaged](testing-packaged.md): how to test the compiled sidecar.
