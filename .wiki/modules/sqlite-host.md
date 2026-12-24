---
title: SQLite host (the host process, its protocol, values, the profile and the connection form)
type: module
covers:
  - src/sidecar/providers/sqlite/host/sqliteHostMain.ts @232512e8aa23
  - src/sidecar/providers/sqlite/host/sqliteHostProcess.ts @be42e27f53fc
  - src/sidecar/providers/sqlite/host/sqliteHostProtocol.ts @de17564340d7
  - src/sidecar/providers/sqlite/host/sqliteValues.ts @9d4046baf913
  - src/sidecar/providers/sqlite/host/sqliteContexts.ts @8acc124a1445
  - src/sidecar/providers/sqlite/sqliteProfileFile.ts @b3e761171d07
  - src/sidecar/providers/sqlite/host/sqliteTest.ts @9be2b8f58423
  - src/sidecar/providers/sqlite/sqliteConfigSchema.ts @21d8ec36a5f6
  - src/sidecar/providers/sqlite/sqliteProfilesRepository.ts @1eb5253c7597
  - src/shared/providers/sqlite/sqliteConfig.ts @8472b3f24620
  - src/shared/providers/sqlite/sqliteProfile.ts @fd5d2695284c
  - src/shared/providers/sqlite/sqliteLimits.ts @703f68956dfe
  - src/renderer/features/modals/system/connectionModal/sqlite/sqliteForm.controller.ts @435771ba058d
  - src/renderer/features/modals/system/connectionModal/sqlite/sqliteForm.draft.ts @2811308e7e4d
  - src/renderer/features/modals/system/connectionModal/sqlite/sqliteForm.view.tsx @522a9fe2c72e
edges:
  - {type: uses, target: sqlite.md}
  - {type: related, target: sqlite-queries.md}
  - {type: related, target: sqlite-catalog.md}
  - {type: related, target: providers.md}
  - {type: related, target: clickhouse.md}
  - {type: tested-by, target: ../../src/sidecar/providers/sqlite/host/__tests__/sqliteValues.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/sqlite/host/__tests__/sqliteHostProtocolSkip.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/sqliteGate.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/sqliteProfileWrites.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/sqliteContexts.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/sqliteOpenLog.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/sqliteTestLog.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/modals/system/connectionModal/sqlite/__tests__/sqliteForm.controller.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# SQLite host

This page covers the part that opens a SQLite file. It covers the host process and its protocol, the
value cells, the saved profile and its file, the pool of host processes, and the connection form.
The statements that run on a host are on [sqlite-queries](sqlite-queries.md).

The trap: `bun:sqlite` has no interrupt. The only way to stop a statement is to kill its host
process, so no code may run SQLite in the sidecar's own process or in a worker.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/sqlite/host/sqliteHostMain.ts` | The host process: one `bun:sqlite` connection and the handler of each request. |
| `src/sidecar/providers/sqlite/host/sqliteHostProcess.ts` | `SqliteHostProcess`, `SqliteHostFailure`, `SqliteHostEnded` and `sqliteHostCommand`. |
| `src/sidecar/providers/sqlite/host/sqliteHostProtocol.ts` | The Zod schemas of the requests and the answers, and the answer types. |
| `src/sidecar/providers/sqlite/host/sqliteValues.ts` | `sqliteCell` and `SQLITE_VALUE_LIMIT_BYTES`. |
| `src/sidecar/providers/sqlite/host/sqliteContexts.ts` | `SqliteContexts`: the host pool of each profile generation. |
| `src/sidecar/providers/sqlite/sqliteProfileFile.ts` | The grant of a save or a test, and `sqliteSave`. |
| `src/sidecar/providers/sqlite/host/sqliteTest.ts` | `testSqlite`, `openSqliteFile` and `sqliteOpenError`. |
| `src/sidecar/providers/sqlite/sqliteConfigSchema.ts` | The strict schema of the stored config and of the renderer's config. |
| `src/shared/providers/sqlite/sqliteLimits.ts` | The timeout range, the host count, the idle time and the file extensions. |
| `features/modals/system/connectionModal/sqlite/` | `sqliteFormController` and the draft's pure functions. |

The renderer paths in the table are under `src/renderer/`.

## Why a host is a process

- `bun:sqlite` is synchronous and has no interrupt.
- `Worker.terminate()` does not stop a statement that runs. A long INSERT goes on to its
  COMMIT after the terminate.
- A killed child process stops at once. SQLite's journal rolls the unfinished transaction back at
  the next open.
- `SqliteHostProcess.start` runs the sidecar's own binary with `MONGHOUL_SQLITE_HOST=1` and an IPC
  channel. `kill` sends `SIGKILL`.
- `src/sidecar/index.ts` checks that switch first and imports `sqliteHostMain.ts` alone, so a host
  loads no app code.
- In development the entry is a `.ts` file, so `sqliteHostCommand` answers Bun with the source
  entry. For the compiled binary it answers the binary alone.
- A host starts and opens a file in about 130 ms, and a kill stops a write in about 10 ms
  (`scripts/harness/sqlite/harness.ts` measures both).
- The host watches no deadline. The sidecar kills it at Stop and at the deadline.
- The host closes its file and exits when the sidecar's end of the channel closes.

## The protocol

- A request has an ID. The host answers each ID one time with a value, or with an error's code
  and text. Both sides check the shape with Zod, and each request schema is strict.
- `SqliteHostProcess.request` sends one request at a time. A second request waits for the first
  to settle.
- A refusal throws `SqliteHostFailure` with the code, such as `SQLITE_BUSY` after the busy timeout
  or `SQLITE_READONLY` for a write to a read-only file.
- When the process ends, each waiting request throws `SqliteHostEnded`. Its `killed` is true when
  the sidecar killed the host, and false for a crash.
- A request with an unknown shape answers `BAD_REQUEST`. An error with no code of its own answers
  `SQLITE_HOST_ERROR`.

| Request | What the host does |
|---|---|
| `open` | Opens the file `read-only`, `read-write` or as a new file, and answers the version, the page size, the journal mode and the file size. |
| `classify` | Prepares `EXPLAIN <sql>` in a statement that it finalizes, and answers the statement's class. |
| `query` | Runs a read and answers its columns, at most `cap` rows, and `more`. |
| `endRead` | Ends the transaction of a read that had `holdRead`. |
| `run` | Runs a write and answers the changes and the last inserted rowid. |
| `openCursor`, `nextRows`, `closeCursor` | An export's read of a whole statement in batches, with values that are not cut. |
| `tableFacts`, `rowHashes`, `applyBatch` | The grid's edit capture and its batch. |
| `importRows` | One batch of Import into Table. |

- The cursor requests and `importRows` are on [sqlite-data-tools](sqlite-data-tools.md). `run`
  with RETURNING, `holdRead` and the grid requests are on [sqlite-writes](sqlite-writes.md).

## What open does

- `create` refuses a path that exists with `FILE_EXISTS`. The other modes refuse a path that does
  not exist with `FILE_MISSING`.
- The host sets `busy_timeout` to the request's `busyTimeoutMs`, which is 600,000 at most.
- The host reads `sqlite_schema` one time at the open. A file that is not a database fails there
  with `SQLITE_NOTADB`, because SQLite reports it at the first read and not at the open.
- The host turns `foreign_keys` on for a file that it did not open `read-only`.
- A host holds one file. A second `open` answers `HOST_OPEN`, and a request before the open
  answers `HOST_CLOSED`.

## What query does

- `skip` steps past the first rows of a later window. The host builds no cell for them and does
  not rewrite the text.
- The host stops at `cap` rows and sets `more` when a row is left.
- With `budgetBytes`, the host counts the UTF-8 JSON of each row. It stops before the row that
  passes the budget and answers `byteLimited`. This way a read of large values does not send them
  all over the IPC channel. `more` is then false.
- `bun:sqlite` gives a row as an object keyed by column name, so two columns of one name share a
  key. The host wraps such a read in `SELECT * FROM (...)`, where SQLite names them `a` and `a:1`.
  The answer keeps the statement's own names.
- The host wraps only a statement whose first keyword is SELECT, WITH or VALUES. `firstKeyword`
  reads past spaces and comments.
- The closing bracket of the wrap is on its own line, because a `--` comment at the end of the
  statement would take it.
- Another statement with two columns of one name, a PRAGMA or a RETURNING, reads its rows as
  arrays with `values()`. That call reads every row before the cap applies.
- The declared types are known after the statement has stepped. A statement with no row has none.
- The host finalizes the statement on each path, also when a step throws.

## Values

- The connection opens with `safeIntegers`, so an INTEGER reads as a `bigint` and keeps 64 bits.
- `sqliteCell` gives each value its storage class and its exact text. The column's declared type
  is only a hint, because a SQLite column can hold a value of any class.
- A REAL is the shortest decimal that reads back to the same double. A NaN is a `null` cell.
- A BLOB is lower-case hex with the byte count of the whole value.
- A TEXT or a BLOB over 1 MiB (`SQLITE_VALUE_LIMIT_BYTES`) keeps its prefix and has `cut`. A cut
  TEXT ends on a UTF-8 character boundary, and its `bytes` is the UTF-8 length of the whole value.
- `nextRows` passes no limit to `sqliteCell`, so an export gets whole values.

## The profile and its file

- The registry has `SQLITE_PROVIDER` in every build.
- The provider's features are `catalog`, `databaseMap`, `transfer` and `schema`.
- `SqliteProfilesRepository` stores a profile with the shared SQL codec. The config is
  `{ version, path, queryTimeoutMs, resultCap, accessMode, autoRunOnOpen?, stageEdits? }`.
- The stored path is absolute, has no NUL character and has 4,096 characters at most. The query
  timeout is 1 to 600 seconds, with a default of 30 seconds.
- A file has no secret. The row's `auth_config` is `{ savePassword: false }` and its `ssh_config`
  is NULL. The view says `none` for both secrets, and `credentialsRequired` is false.
- The shared write rules read a network field only after `isFileConfig` says that the config is
  not a file's. Add that check before a new read of `host`, `tls` or `ssh` in shared SQL code.
- The renderer never sends a path. `create`, `update` and `testSqlite` take a
  `SqliteProfileRequest`: the config with no path, and `file`, a dialog grant with its intent.
- A restart drops each grant. The stored path is then the profile's own, and only a new grant
  changes it.

| Request | What the route does |
|---|---|
| `open` grant | Redeems it as `read`, opens the file in the profile's access mode to check that it is a database, and stores the path. |
| `create` grant | Redeems it as `write` and makes an empty database. It refuses a path that exists. |
| `file: null` on `update` | Keeps the saved path. |
| `file: null` on `create` | Refuses with `SQLITE_FILE_REQUIRED`. |

- A new file gets its 4 KiB header page from `PRAGMA user_version = 0`. SQLite writes the header
  at the first write, so without it another program cannot open the file as a database.
- The profile service checks the name and the revision before `sqliteSave.prepare`. Therefore a
  refused save spends no grant and makes no file. `undo` removes a new file after a failed write of
  the row.
- `testSqlite` opens the chosen or the saved file read-only. It answers SQLite's version, the page
  size, the journal mode, the file size and the time of the open.
- A `create` grant is single use. Therefore a Test leaves it for the save and answers `{ newFile:
  true }`.
- The network engines' `test` route refuses a SQLite request with `SQLITE_TEST_ROUTE`, so each
  route's answer keeps one type.
- `sqliteOpenError` gives a refused open the user's words from `OPEN_WORDS`. The cases are a missing
  file, a file that exists, a file that is not a database, a lock, no permission and a read-only
  file.
- Test and New file each run one host process and answer after the process has ended. A kill only
  starts the end. On Windows, a move or a delete of the file fails with `EBUSY` while the process
  still holds it.

## When another program locks the file

SQLite lets one connection write at a time, and another program can hold the lock on the file.

- **The wait.** Each statement waits for the lock as long as the profile's Query timeout, 30 seconds
  by default. The host sets it as `busy_timeout` at the open. The check of a file at a save waits one
  second only.
- **At a Test or a connect** the user reads "Another program holds a lock on the file. Close it
  there, then try again." (`OPEN_WORDS` in `sqliteTest.ts`).
- **At a run** the user reads SQLite's own text, "database is locked", with the code `SQLITE_BUSY`.
  Such a write is rolled back and changed nothing.
- **The time limit can come first.** The run's time limit has the length of the wait and starts
  before it. A read then says that it passed its time limit. A write ends as
  [Unknown outcome](query-run-coordinator.md#when-a-run-ends-as-unknown-outcome), because the app
  killed the host before SQLite answered.
- **The fix for the user.** End the other program's transaction or close the file there. A longer
  Query timeout is also a longer wait.
- **When Monghoul holds the lock** and the other program gets the error, look for a statement that
  the host did not finalize. A host uses `once` and not `db.query`, because the cache of `db.query`
  keeps the file's read lock. See [sqlite-writes](sqlite-writes.md#grid-edits-the-review-and-the-apply).

## The host pool

- `SqliteContexts` holds the host processes of each profile generation. A generation is one
  profile between two edits of its client key.
- The client key is the file's path, the access mode and the time limit (`sqliteClientKeyOf`).
- `lease(target, signal)` takes a permit, then the newest idle host or a new one. A new host opens
  the file in the profile's access mode, with the time limit as `busy_timeout`.
- At most four hosts of a profile are in use (`SQLITE_PROFILE_HOSTS`). The next caller waits in a
  first-in-first-out queue, and `admissionWaitOf` makes its tab say that it waits for a slot. A
  waiter whose signal aborts leaves the queue.
- `release()` gives the host back to the idle list. `release(true)` kills it, which is how Stop
  and the deadline end a statement. A release also kills a host that ended or whose generation
  closes. A second `release` does nothing.
- The lease's `signal` joins the caller's signal with the generation's end.
- The pool drops a host that ended while idle at the next lease.
- A refused open kills the new host, gives the permit back and throws the user's words.
- An edit or a delete during a host's start kills that host in the lease. The host is in neither
  list then, so nothing else can end it.
- A generation with no permit taken for 60 seconds ends (`SQLITE_HOST_IDLE_MS`). The pool kills
  its idle hosts, and `onStatus` reports the root offline.
- The first host of a generation that is not online writes one `connection` log row. Its facts
  list the file's path as a secret, so the row hides it.
- An edit raises the profile's floor and closes the generation older than the new revision
  (`closeSqlite` in `src/sidecar/providers/profile/profileResources.ts`). The pool refuses a caller with an
  older revision by `StaleProfileRevisionError`. A caller in the old generation ends its work, and
  the pool kills each host when it comes back.
- A waiter of an edited generation wakes, sees the closed generation and starts again on the
  current one.
- A disconnect, a delete and the shutdown cancel the generation. The pool kills each host at once
  and rejects each waiter with `CONNECTION_CANCELLED`. `closeAll` waits for each host to end.
- `ProviderProfilesService.sqliteTarget(id)` reads a saved profile's target.

## The connection form

- The connection modal's shell lists SQLite when the build registers it (`isDatabaseType`). It
  holds `sqliteFormController` while its Database type is SQLite.
- The form is SQLite's own, because a file has no host, user, password, TLS or SSH. It uses the
  shared name row, tabs, alerts and footer.
- **General** has the section "Database file" with the chosen file's path, Open file and New
  file. Open file calls `openFileGrant('sqlite')`, and New file calls `saveFileGrant('sqlite',
  name)`. On the Mac App Store build, the form then asks the user to allow the file's folder
  (`folderAccess`), because SQLite writes its `-journal` and `-wal` files there.
- The draft keeps the path and the grant. `sqliteRequestOf` sends the grant only. An edit starts
  with the saved file and sends `file: null` until the user chooses another file.
- **Advanced** has "Access and limits": Access mode, Query timeout in seconds, Result cap (rows),
  Save query results and Auto-run on open. It also has Write Protection, with the Stage edits choice. The query timeout is
  also the busy timeout.
- **Test** calls `testSqlite`. Its answer names the SQLite version and the file size, or says that
  the save makes a new file. Cancel stops the server's operation.
- A Test's answer belongs to the draft's fingerprint: the file's path, its intent, the access mode
  and the timeout (`sqliteFingerprintOf`). An edit of one of them shows `idle` again.
- **Save** names a connection with an empty name after the file's base name (`sqliteNameOf`).
- A change of the name or the color alone is a display save, which keeps the revision
  (`sqliteDisplayOnly`).
- A save that another window overtook offers Reload, which keeps the fields the user edited.
- The dialog service has a `sqlite` file type: `.db`, `.sqlite`, `.sqlite3` and `.db3`, and All
  Files, because a SQLite database often has another extension.

## How to change the common things

- **Add a host request.** Add its schema to `sqliteHostRequestSchema` and its answer type to
  `sqliteHostProtocol.ts`. Add its case to `handle` in `sqliteHostMain.ts`. Keep the answer plain
  data, because it crosses the IPC channel as JSON.
- **Add a config field.** Add it to `SqliteConfig`, to `settings` in `sqliteConfigSchema.ts` and
  to the form's draft. When the field changes how a host opens the file, add it to
  `sqliteClientKeyOf` and to `sqliteFingerprintOf` too.
- **Change the pool's bounds.** Edit `SQLITE_PROFILE_HOSTS` or `SQLITE_HOST_IDLE_MS`. The tests
  pass `hostsPerProfile` and `idleMs` to `SqliteContexts` and do not read the constants.
- **Add the words of a refused open.** Add the code to `OPEN_WORDS` in `sqliteTest.ts`. An
  extended code such as `SQLITE_BUSY_SNAPSHOT` falls back to its first two words.
- **Add a file extension.** Add it to `SQLITE_FILE_EXTENSIONS`. Both dialogs read that list.

## Related

- [sqlite](sqlite.md): the map of the SQLite pages
- [sqlite-queries](sqlite-queries.md): the statements, the plan and the reads
- [sqlite-catalog](sqlite-catalog.md): the catalog reads, which lease a host from the pool
- [sqlite-writes](sqlite-writes.md): the writes and the grid edits that run on a host
- [sqlite-data-tools](sqlite-data-tools.md): export, import and the other tools
- [providers](providers.md): the registry, the profile service and the shared codecs
- [clickhouse](clickhouse.md): `ClickhouseContexts`, the pool this one follows
