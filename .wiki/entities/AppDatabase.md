---
title: AppDatabase
type: entity
covers:
  - src/sidecar/platform/storage/database.ts @21eddbe543ab
  - src/sidecar/platform/storage/reclaimDiskSpace.ts @4bd87073ac26
  - src/sidecar/platform/storage/storeUpgrade.ts @c3c4b0dd202e
  - src/sidecar/platform/storage/storeBackup.ts @645620028e93
  - src/sidecar/platform/storage/defaultWorkspace.ts @df93cbfbebcf
  - src/sidecar/platform/storage/storeStartup.ts @1eea040facd2
  - src/sidecar/platform/hostLines.ts @32fc4ccbaade
  - src/sidecar/platform/storage/storeInspection.ts @e8a9702c046e
edges:
  - {type: uses, target: ../modules/storage.md}
  - {type: documented-in, target: ../guides/db-guide.md}
  - {type: tested-by, target: ../../src/sidecar/platform/storage/__tests__/storageHygiene.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/platform/storage/__tests__/reclaimDiskSpace.unit.test.ts}
  - {type: tested-by, target: ../../tests/rules/upgradeMatrix.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# `AppDatabase`

`AppDatabase` opens the SQLite file in which Monghoul keeps its own data, and holds the one
connection to it. It is built on the first use and closed at shutdown. Read this page before you add
a step to the opening of the store. The trap: every step here runs before the window can show
anything, and a step that throws stops the app from starting.

## Shape

```ts
class AppDatabase {
  private static instance: AppDatabase | null;
  private sqlite: Database;       // bun:sqlite handle
  private db: DrizzleDB;          // drizzle(sqlite, { schema })

  static getInstance(): AppDatabase;
  getDb(): DrizzleDB;             // Drizzle — used by repositories
  getSqlite(): Database;          // raw — used for ad-hoc DDL
  close(): void;                  // resets `instance` to null
}
```

## DB file

`${appPaths.userData}/monghoul-v2.db` (`plan.dbPath` from `prepareStore`). The folder on each system is on
[run-and-debug](../guides/run-and-debug.md#where-the-store-is). The versions 1.x stored
their data in `monghoul.db`, which the app keeps unchanged as a backup. A schema change is the head
DDL in `schemaSql.ts` plus a new stage at the end of `STAGES` (`migrationStages.ts`). The first two
stages are `v1-baseline` and `m01-connections-identity` (see
[modules/providers](../modules/providers.md)).

- `appPaths.userData` (`src/sidecar/platform/paths.ts`) is platform-specific: macOS `~/Library/Application Support/monghoul`, Windows `%APPDATA%/monghoul`, Linux `$XDG_CONFIG_HOME/monghoul` (falls back to `~/.config/monghoul`). `MONGHOUL_DATA_DIR` env var (set by Tauri) overrides.
- Directory is created with `recursive: true` if missing.

## PRAGMAs

Set unconditionally in the constructor:

| PRAGMA | Value | Why |
|---|---|---|
| `journal_mode` | `WAL` | Concurrent reads while a write is in flight; better crash recovery |
| `foreign_keys` | `ON` | SQLite ships with FKs off by default — turn them on so referential integrity is enforced |
| `busy_timeout` | `5000` | Wait 5s instead of failing immediately when a lock is held (e.g. by a worker write) |
| `journal_size_limit` | `16 MB` | At the default of -1 a checkpoint resets the WAL *in place* and never shortens the file, so the largest transaction the app has ever run sets the WAL's size permanently |

## Constructor sequence

1. Resolve `userDataPath`, mkdir if needed.
2. Call `prepareStore` (`storeStartup.ts`). It chooses the store. It inspects a v1 `monghoul.db`
   (`storeInspection.ts`) and copies it into `monghoul-v2.db` through a checked temporary file
   without writing `monghoul.db`. Or it builds a fresh store with the head schema, the default
   workspace and every ledger row in one transaction. A `monghoul-v2.db` that served the app before
   is opened as it is. One that never did is replaced by a new copy when `monghoul.db` is beside it.
   A store this binary cannot upgrade stops here with a `StoreStartupError`, before any write. That
   includes a v1 file that already holds a column or a table only v2 creates
   (`STORE_SHAPE_CONFLICT`), which would fail a stage after the earlier stages. A fresh install that
   fails rolls back and stops with `STORE_FRESH_FAILED`.
3. Open `Database(plan.dbPath)`.
4. Set the PRAGMAs above.
5. Wrap with Drizzle.
6. Call `upgradeStore` (`storeUpgrade.ts`). When a stage is pending and `monghoul.db` is not the
   run's backup, `prepareBackup` (`storeBackup.ts`) writes a backup. It reuses the newest one
   instead when that backup has the same ledger head and served marker as the store. For a store
   with no served marker, `matches` returns false, so the run writes a new backup. This covers a
   v2 file with no ledger and no `monghoul.db` beside it, which the stages change in place. Then `runStages` applies each pending stage in one
   transaction with its ledger row, and `pruneBackups` keeps the three newest upgrade backups and
   the run's own. A backup that cannot be written stops startup with `STORE_BACKUP_FAILED`, and a
   stage that fails stops it with `STORE_STAGE_FAILED`.
7. Call `ensureDefaultWorkspace` (`defaultWorkspace.ts`). It writes the workspace row and its first
   panel in one transaction when the store has no workspace row.
8. Call `reclaimDiskSpace(sqlite, dbPath, reportStoreMigrating)`, the storage-hygiene pass
   (below). AFTER the stages, because a `DROP COLUMN` frees pages of its own.

**Each slow step reports itself first.** The constructor passes
`reportStoreMigrating` from `platform/hostLines.ts` to `prepareStore` and `upgradeStore` as
`onProgress`. The callback writes a `STORE_MIGRATING` line on stdout, synchronously, before the copy
of `monghoul.db`, before a new backup and before each pending stage. A reused backup writes no
line. `reclaimDiskSpace` writes one before its `VACUUM`. These steps block the process, so the line
must go out before the step starts. The renderer then waits up to 10 minutes instead of 20 seconds.
See [flows/renderer-sidecar-handshake](../flows/renderer-sidecar-handshake.md).

The constructor also chmods the database file and its `-wal` / `-shm` siblings to `0600` on POSIX,
right after the WAL pragma so the siblings exist. The WAL holds committed pages that have not been
checkpointed, so a secret written in this run is readable out of it. Its mode matters as much as the
database file's.

**The secrets sweep is NOT here.** `platform/storage/secretsMigration.ts` runs from
`openSecrets()` in `app.ts`, after this constructor and before `MCPSettingsManager.init()`. It
needs the device id, which is a row this database has to exist to hold, and it must not run inside
a constructor that cannot await. See
[password-storage](../modules/password-storage.md#the-sweep-at-start).

## `reclaimDiskSpace` — the startup hygiene pass

It is a function in its own module, `platform/storage/reclaimDiskSpace.ts`,
and not a method of `AppDatabase`. The tests can then run it in-process. The module also holds
`WAL_SIZE_LIMIT_BYTES`, which the constructor reads for `journal_size_limit`. The function takes
the open `sqlite`, the store path and an optional `onProgress`, and calls `onProgress` with the
phase `vacuum` before its `VACUUM`.

It frees space in two independent ways. Each one runs only past a limit, and a failure of either
never stops the start, because a database that cannot be tidied still works.

**The WAL.** If the store's `-wal` file is larger than the 16 MB limit on disk, one
`PRAGMA wal_checkpoint(TRUNCATE)` brings it back down. `journal_size_limit` bounds every *future*
checkpoint; an already-oversized log left by an unclean shutdown needs this one truncating pass.

**The database file.** `VACUUM`, but only when the freelist is both **≥ 64 MB** and **≥ 50% of
`page_count`**. SQLite never returns free pages to the filesystem on its own. `auto_vacuum` is 0 and
cannot be turned on for an existing file without a full VACUUM anyway. So a workload that deletes a
lot grows the file monotonically. Examples are operation logs rolling past the retention limit and
tab results replaced on every run.

Both conditions are required on purpose. The ratio alone fires on a tiny database that happens to be
mostly free; the absolute size alone fires on a large database that is legitimately large. Together
they skip every ordinary file, because VACUUM rewrites the whole database and delays the start.

Startup is the only safe moment: no open statements, no transaction, and no second writer, because
the sidecar is the only process that opens this file.

Pinned by `src/sidecar/platform/storage/__tests__/storageHygiene.unit.test.ts`, which runs the pass
through the real `AppDatabase`. One of its cases checks that an ordinary database comes out
untouched. `src/sidecar/platform/storage/__tests__/reclaimDiskSpace.unit.test.ts` runs the function
in-process and checks that the `vacuum` line comes while the free pages are still in the file.

## Singleton lifecycle

- `getInstance()` constructs on first call; subsequent calls return the same instance.
- `close()` calls `sqlite.close()` **and** sets `instance = null`. After close, the next `getInstance()` will construct a fresh one. Useful for tests; in production, `close()` happens once, as the last step of the shutdown's `DisposalStack` (`disposals` in `app.ts`).

## What it does not do

- Workspace + tab + panel logic — that's in `WorkspaceModel` / `WorkspaceRepository`.
- Per-table CRUD. That is in the repository of each feature folder (`src/sidecar/<feature>/<name>Repository.ts`). `src/sidecar/platform/storage/repositories/` holds only `kvRepository.ts`.
- Schema definitions. Those are in `src/sidecar/platform/storage/schema.ts` (Drizzle) and the head DDL, `src/sidecar/platform/storage/schemaSql.ts → createTables()`, and the stages bring an existing store there. All of them must agree. See [db-guide](../guides/db-guide.md).

## Related

- [modules/storage](../modules/storage.md) — the layer this entity sits at the bottom of.
- [decisions/sqlite-no-migration-framework](../decisions/sqlite-no-migration-framework.md).
