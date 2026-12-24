# Engineering decisions

Four decisions that shaped Monghoul. Each has the problem, the options, the fact that decided it,
what it still costs, where to read the code, and how it went: what came first, what showed it was
not enough, and the measurement with the command that reproduces it today. The last section,
[Proposals that were turned down](#proposals-that-were-turned-down), lists changes that were
weighed and not made.

The evidence is the tests, scripts, wiki pages and release notes that ship with the code, not
commit hashes, so each claim can be checked in any copy of the repository. "Re-run here" means
the command was run on a Windows 11 desktop with an 8-core AMD Ryzen 7 9800X3D and 62 GB of
memory, with Bun 1.5.0, on the date given. "Not re-run here" means the command needs a Docker
fixture, and the number comes from the named source.

## Write protection judges the bytes that are sent

**The problem.** A connection can be write-protected, and a MongoDB query is a JavaScript program.
A scan of the query text misses `db.orders['deleteMany']({})`, a method name built at run time,
and a raw `db.command({ drop: 'orders' })`. So the guard moved to the driver proxy, which sees each
real call. Then a second gap showed up. The guard read a command document, and the BSON serializer
read the same live value again when the driver sent it. An accessor, a `Proxy`, a `toBSON`
function or getter, a `Map`, an array index getter or a push onto `cursor.pipeline` could answer a
read to the guard and a write to the serializer. Each of these wrote through the guard on the
MongoDB 7.0.50 test fixture.

**The options.**

- Scan the query text with regular expressions. This is what most tools build first, and it is a
  warning, not a boundary.
- Guard the live arguments at the driver proxy, and refuse each shape known to answer twice.
- Serialize each command and pipeline once, let the guard judge that copy, and send the same copy.

**The decision and why.** The copy. A list of refused shapes holds only the shapes someone thought
of, and the next getter in a nested key passes it. The copy closes the whole class: every getter,
trap and `toBSON` runs once, and the guard and the server see the same bytes. The text scan stays,
because a confirm dialog before the run is worth more than an error after it. Under protection,
`db.command` admits only commands known to be reads, because no list of destructive commands is
complete.

**What it cost.** One BSON round trip of each command and pipeline. Methods whose name decides,
such as `insertMany`, are not copied, so their cost does not change. A document's field order can
change where the serializer writes a `DBRef`. The guard sees only code that stays inside the
script context. A script runs in a worker that holds no driver, so whatever it reaches through a
host function, it sends nothing past the guard
([security model](security-model.md#the-mongodb-script-context)).

**How it went.**

- Until 1.9.2 the check was the text scan alone. The 1.9.2 release notes
  (`release-logs/1.9.2.md`, "Write protection is enforced at the database driver") name what got
  through: bracket notation, an alias, a variable method name and a raw `db.command`.
- The driver guard of 1.9.2 judged the live arguments, which is the second-read gap above. The
  3.0.0 notes (`release-logs/3.0.0.md`, "Write protection judges what is sent") record the copy.
- The cases are tests. `src/sidecar/providers/mongodb/script/dbProxy/__tests__/writeGuardSecondRead.unit.test.ts` holds nine shapes, and
  `src/sidecar/providers/mongodb/script/dbProxy/__tests__/sentForm.unit.test.ts` shows that the copy serializes to the same bytes. Re-run
  here on 2026-12-20:
  `bun test src/sidecar/providers/mongodb/script/dbProxy/__tests__/writeGuardSecondRead.unit.test.ts src/sidecar/providers/mongodb/script/dbProxy/__tests__/sentForm.unit.test.ts`
  gave 26 pass, 0 fail.
- The probes against a real server are the cases "judges what the driver sends, not a value that
  answers differently on a second read" and "sends no write that a toBSON function makes of a
  command or a stage" in `tests/integration/routers/query/queryExecution.integration.test.ts`. Not re-run here: they
  need `bun run test:docker:up`.
- The cost. [write-protection](../.wiki/modules/write-protection.md) records 60 to 130 ms for
  50,000 small documents. Re-run here on 2026-12-20, two runs of seven copies of an `insert`
  command with 50,000 documents of two fields took 35 to 84 ms, with medians of 56 and 53 ms. The
  first copies of each run were the slowest. An earlier run on the same machine gave 112 to 250 ms,
  so the number moves with the load on the machine:

  ```bash
  bun -e "import { sentForm } from './src/sidecar/providers/mongodb/script/dbProxy/sentForm.ts'; const docs = Array.from({ length: 50000 }, (_, i) => ({ _id: i, n: i })); const out = []; for (let r = 0; r < 7; r++) { const t = performance.now(); sentForm({ insert: 'items', documents: docs }, {} as never); out.push(Math.round(performance.now() - t)); } console.log(out.join(' ') + ' ms');"
  ```

**Where to look.** `src/sidecar/providers/mongodb/script/dbProxy/sentForm.ts`, `writeGuard.ts`, `dbProxy.ts` and
`dbProxyCollection.ts`.

## Schema changes go through an append-only ledger with frozen ids

**The problem.** Each user's data is a local SQLite file that the project never sees. Version 1
changed its schema with `ALTER TABLE` statements in `try` and `catch`, run on every launch.
Version 2 moved to a new store file. It had to take any 1.x store forward, keep a way back, and
stop safely on a store it cannot handle.

**The options.**

- A migration framework, such as drizzle-kit's generated migrations.
- Idempotent `ALTER TABLE` statements at every start, as version 1 did.
- A small runner of the project's own: a list of frozen stages, and a ledger table that records
  which stages a store has run.

**The decision and why.** The ledger. Each stage runs in one transaction together with its ledger
row, so a stage that stops halfway leaves nothing behind and runs again at the next start. A
stage that has shipped never changes, and an id is never used again, because a store that ran a
stage must stop on a binary that lacks it. A backup comes before the first pending stage, and the
1.x file is never written. Much of the schema is JSON in columns, so many changes are changes of
shape that a schema-diff framework would not see.

**What it cost.** Each schema change is two edits that must agree: the head DDL that a fresh
install creates, and a new stage. 23 stages are frozen for good, and a wrong one is fixed only by
another stage. The proof is slow: the upgrade tests below take minutes, not seconds.

**How it went.**

- Version 1 ran `migrateSchema()` at every launch, with each `ALTER TABLE` in a `try` and
  `catch`. [sqlite-no-migration-framework](../.wiki/decisions/sqlite-no-migration-framework.md) describes
  that runner and the one that replaced it.
- 2.0.0 shipped the ledger with the new store file. Its notes (`release-logs/2.0.0.md`, "Startup
  explains a data upgrade and any stop") record what a user sees: the start screen says when the
  data upgrades, and a stop shows the reason, the data folder, the backup and how to restore it.
- `tests/rules/upgradeMatrix.unit.test.ts` takes each of 22 store fixtures, from 1.4.0
  to 1.14.1, through every stage. It checks that every row and relation survives, that a second
  start writes nothing, and that a store that 2.0 upgraded reaches the same head.
  `migrationLedger.unit.test.ts` holds a frozen copy of the ids, and `freshSchema.unit.test.ts` checks that
  an upgraded store equals a fresh one. Re-run here:

  ```bash
  LOG_LEVEL=silent bun test tests/rules/upgradeMatrix.unit.test.ts src/sidecar/platform/storage/__tests__/migrationLedger.unit.test.ts src/sidecar/platform/storage/__tests__/freshSchema.unit.test.ts
  ```

  It gave 1,173 pass and 0 fail across the three files, in 287 seconds, on 2026-12-19. It was
  not re-run on 2026-12-20, when the other numbers on this page were.

**Where to look.** `src/sidecar/platform/storage/migrationStages.ts`, `migrationLedger.ts` and
`storeUpgrade.ts`.

## The boot path is a budget that fails the build

**The problem.** In August 2026 the renderer parsed and ran about 9.2 MB of JavaScript before it
drew its first frame. About 4.8 MB of that was Monaco and ECharts, and the app shell draws with
neither. The sidecar spent about 88% of its start on modules that almost nothing calls at start:
the MongoDB driver, ssh2, exceljs, faker and the MCP SDK. Typecheck, lint and the tests could not
see any of it, because every cause was a stray import in the module graph.

**The options.**

- One pass of fixes, and trust review to keep the result.
- A size ceiling on each chunk. One existed, and it was removed because it guarded a limit this
  toolchain does not have.
- A budget over the chunk graph, checked on every build.

**The decision and why.** The budget. Review cannot see the chunk graph, so a gate has to.
`scripts/checks/boot-budget.ts` caps the code the entry chunk imports at 400 KB, everything loaded before
the first frame at 2660 KB, and the path that opens a query tab at 600 KB. It names the chunks
that must never load at start, Monaco among them. On a breach it prints the chain of imports that
pulled the chunk in, because "Monaco is on the boot path" is not enough to act on.

**What it cost.** CI builds the renderer on every pull request. The editor loads on first use, so
the first query tab waits for it. Splitting Monaco by size once broke the editor with all checks
green, so the script also refuses a cycle between chunks.

**How it went.**

- The work took the code the entry chunk imports from 6741 KB to 194 KB, everything before the
  first frame from about 9214 KB to 2116 KB, and the sidecar's ready time from 307 ms to 256 ms.
  [boot-critical-path](../.wiki/decisions/boot-critical-path.md) has the budget and the rules that
  hold it. The 1.9.0 notes (`release-logs/1.9.0.md`) record it for users: "A tab's
  results appear as soon as the tab does".
- The gate is its own test, and CI runs it on every pull request. Re-run here:

  ```bash
  bun run build:renderer && bun run scripts/checks/boot-budget.ts
  ```

  Re-run here on 2026-12-20, the build took 6.8 seconds. The entry closure is 232 KB of 400, the
  boot union 2632 KB of 2660, and the tab-open path 420 KB of 600. The boot union is within 28 KB
  of its budget, so the next module on the start path will meet the gate.

**Where to look.** `scripts/checks/boot-budget.ts`, `vite.config.ts`, and `src/sidecar/mcp/transport/mcpHttpHost.ts`,
which loads the MCP SDK only when MCP is on.

## A committed write whose reply was lost

**The problem.** A write to PostgreSQL commits on the server, and then the network loses the reply
to `COMMIT`. The app cannot tell this from a write that never arrived. An error with a Retry
button would let the user run the write a second time, and an `INSERT` would add its rows twice.
Redis and ClickHouse have the same gap, and neither can roll a write back.

**The options.**

- Report the lost reply as an error, and offer Retry, as for any other failure.
- Retry by itself, once, on a lost connection.
- Report the outcome as unknown, keep a record of the write that says how far it got, and never
  send the same write again.

**The decision and why.** Unknown, with a record. A proxy in the tests drops the reply after the
server has the `COMMIT`, and an independent connection then finds the row committed. So a lost
reply can mean a done write, and a resend could repeat it. Each write has a receipt that moves
through `executing`, `commit-pending` and its outcome, and the receipt is written before each
step that leaves the app. In `src/sidecar/providers/postgresql/writes/postgresqlWrites.ts` the final
recheck of the profile, the `commit-pending` write and the `COMMIT` have no `await` between them,
so nothing can change between the check and the send. A lost reply settles as `unknown`, with
`retryable: false` and no payload. The same operation id answers from its receipt and sends
nothing. After a restart, a receipt left at `commit-pending` settles as unknown. One left at
`executing` settles as rolled back when the write ran in a transaction, because its `COMMIT` never
went out, and as unknown when it did not.

```mermaid
sequenceDiagram
  participant Receipt as Receipt<br/>(local store)
  participant App as Monghoul
  participant PG as PostgreSQL
  App->>Receipt: executing
  App->>PG: BEGIN and the write
  PG-->>App: rows changed
  App->>Receipt: commit-pending
  App->>PG: COMMIT
  Note over PG: The write is committed
  PG--xApp: the reply is lost
  App->>Receipt: unknown
  Note over App: The app says the outcome is unknown<br/>and never sends the write again
```

**What it cost.** The user must read the data to learn what happened, and the app says so. A
`COMMIT` that the server refused but whose reply was lost also reads as unknown. Every write pays
for the receipt writes. The proof needs a database server, so it lives in the integration suites,
not the unit tests.

**How it went.**

- PostgreSQL: `tests/integration/providers/postgresql/writes/postgresqlWrites.integration.test.ts`, "a lost COMMIT
  reply is unknown; the observer proves the commit; nothing retries". The proxy is
  `scripts/lib/fixtures/commitDropProxy.ts`, which closes the client's socket at the first byte of the
  reply. Nearby cases show that a stop after `COMMIT` went out sends no cancel, and that a receipt
  that cannot be written before `COMMIT` stops the write.
- Redis: `redisWriteSafety.integration.test.ts` in `tests/integration/providers/redis/`, "a lost console
  reply is unknown, ran once, and is never sent again". It also checks a restart while a write
  waits, and a write that another client made after the check, which makes `EXEC` answer null.
  An inspector edit runs `WATCH` before its reads, so that late write is a conflict
  (`src/sidecar/providers/redis/inspector/redisApplyCheck.ts`).
- ClickHouse: `clickhouseWriteAcceptance.integration.test.ts` in `tests/integration/providers/clickhouse/`,
  "a write whose answer the proxy loses is unknown, and the server has it". ClickHouse has no
  transaction, so the send is the point of no return. An `INSERT` carries its operation id as the
  server's deduplication token (`writeSettings` in `src/sidecar/providers/clickhouse/writes/clickhouseWrites.ts`).
- Not re-run here: the three suites need their fixtures, as
  [testing-with-fixtures](testing-with-fixtures.md) says. Run `bun run test:postgres:up`, then
  `bun run test:postgres`, and the same pair for `clickhouse` and `redis`.

**Where to look.** `postgresqlWrites.ts`, the receipts in `src/sidecar/providers/writes/providerWriteReceiptsModel.ts`,
and [postgresql-writes-executor](../.wiki/modules/postgresql-writes-executor.md).

## More decisions

- **Every engine runs a query through one contract**, `QueryExecutor` in
  `src/sidecar/providers/run/queryRunTypes.ts`, and keeps its own answer to the hard part. SQLite's
  own bytecode says whether a statement writes, and a ClickHouse write has no transaction, so its
  send is the point of no return ([providers](../.wiki/modules/providers.md)).
- **Each MongoDB script runs in a worker thread**, so Stop ends it even in a loop that never yields.
  The worker holds no driver: every database call crosses a port to the sidecar, which runs it
  through the write guard ([security model](security-model.md#the-mongodb-script-context)).
- **The secrets key lives in the OS credential store**, and a password comes out of the
  connection string before it is stored
  ([secrets-key-in-os-keychain](../.wiki/decisions/secrets-key-in-os-keychain.md)).
- **A grid edit of a SQL result checks each row's version**, so an edit never writes over a change
  that another session made after the read
  ([postgresql-edits-server](../.wiki/modules/postgresql-edits-server.md)).
- **A Redis edit is a check-and-set under `WATCH`**
  ([redis-inspector-edits](../.wiki/modules/redis-inspector-edits.md)).
- **An approved AI assistant call checks its scope and write protection again when it runs**,
  because the user may change either while the approval waits ([mcp-gate](../.wiki/modules/mcp-gate.md)).
- **A release is one draft, assembled and checked in CI as the app checks it**, then published on
  approval ([releasing](../.wiki/guides/releasing.md)).

## Proposals that were turned down

Each of these was weighed in the weeks before 3.0.0 and not done. The decision page holds the
reasons and the measurements, and a test or a file in the repository shows the state that stayed.

- **`FEATURES.md` was not split into a file per section.** The website's checks count lists inside it
  at a fixed path, so both repositories would have to change in step. It is split by engine instead:
  PostgreSQL and ClickHouse, SQLite, and Redis each have a file in `docs/features/`, and every
  section keeps its number and its heading in `FEATURES.md`. A test checks that every section
  pointer names a heading that exists
  ([features-split-by-engine](../.wiki/decisions/features-split-by-engine.md)).
- **The client tests did not move to `bun test`.** On 2026-12-20 the client suite, 921 files and
  18,042 cases, ran under `bun test` on a branch that was not merged. In one process, 478 cases
  failed because the module-level olas queries met a second root. With each file in its own process, 46 cases failed in 14 files.
  Bun writes no branch coverage, so the branch floors in `vitest.config.ts` could not hold. The
  speed gain was not measured cleanly, because other work ran on the machine
  ([client-tests-stay-on-vitest](../.wiki/decisions/client-tests-stay-on-vitest.md)).
- **`keyring` stayed on 3.6.3.** keyring 4 was built and tested on a branch, where Windows and
  Linux read the entries that keyring 3 wrote. macOS was compared by source only, and a wrong read
  there would cost a user every saved password. So the upgrade waits for a test on a Mac, and
  `src-tauri/Cargo.lock` still holds 3.6.3
  ([dependency-overrides](../.wiki/decisions/dependency-overrides.md)).
- **Remote images were not allowed in the window.** The Content Security Policy refuses them, so a
  Markdown preview's remote image would have broken. `img-src https:` was rejected, because a
  note that an assistant or a file wrote could then make the window call any server, with the
  user's address, each time it draws. A sidecar proxy that loads each image by itself was
  rejected for the same reason. The preview shows a placeholder, and the sidecar reads one image
  only when the user presses Load, as `src/sidecar/system/__tests__/remoteImages.unit.test.ts` checks
  ([webview-content-security-policy](../.wiki/decisions/webview-content-security-policy.md)).
- **Clippy on Linux does not run on every pull request.** The Windows job could not see
  `msix::package_data_dir_in`, a function that only Windows code calls and that is dead code on
  Linux, where `-D warnings` fails. A Linux job was added, but its apt step can take over 15
  minutes, so `rust-changes` in `.github/workflows/ci.yml` runs it only for a change under
  `src-tauri/` or in `ci.yml`. No macOS job was added, because a macOS minute bills at 10 times
  the base rate and no code is gated on macOS alone ([testing](../.wiki/guides/testing-ci.md)).
