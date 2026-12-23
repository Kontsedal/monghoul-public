---
title: How to add or change a thing
type: guide
covers:
  - package.json @6f46cb897c4e
  - bunfig.toml @94f3b9637c0a
  - patches/libpg-query@18.3.0.patch @d2b041932baf
  - scripts/checks/dependency-age.ts @ba3d20691516
  - scripts/release/third-party-notices.ts @bccd0cd60d91
  - src/sidecar/providers/postgresql/statements/__tests__/postgresqlParser.unit.test.ts @21dd8a8ad0b4
  - docker/docker-compose.test.yml @9bea2ec4937b
  - docker/docker-compose.postgresql-test.yml @214755ab5a0e
  - docker/docker-compose.clickhouse-test.yml @c34a5468586b
  - docker/docker-compose.redis-test.yml @a37d59512990
  - tests/helpers/servers/docker.ts @c8d9bc9c519f
  - tests/helpers/servers/postgresFixture.ts @02d6636e95b6
  - tests/helpers/servers/clickhouseFixture.ts @25d8e2916e3b
  - tests/helpers/servers/redisFixture.ts @c2a81aa7ae0e
edges:
  - {type: related, target: how-to-sidecar.md}
  - {type: related, target: how-to-renderer.md}
  - {type: related, target: how-to-engine.md}
  - {type: uses, target: ../decisions/dependency-overrides.md}
  - {type: uses, target: testing.md}
last_verified: 2026-12-23
confidence: high
---
# How to add or change a thing

Short recipes for the common changes. Each one names the files in the order to edit them, the
trap and the check that fails when a step is missed. Then it gives a test to copy and the page with
the detail.
Find your change in the table. The recipes for a dependency and for the tests of one engine are on
this page.

The trap: a missed step often fails nothing. Each recipe says which steps no check covers.

## Find the recipe

| To add or change | Go to |
|---|---|
| A tRPC procedure, its query or write, and the news to other windows | [sidecar](how-to-sidecar.md#a-trpc-procedure-end-to-end) |
| An export format | [sidecar](how-to-sidecar.md#an-export-format) |
| An import format | [sidecar](how-to-sidecar.md#an-import-format) |
| A column or a table of the store | [sidecar](how-to-sidecar.md#a-store-column) |
| A preference in the settings drawer | [renderer](how-to-renderer.md#a-preference) |
| A command and its shortcut | [renderer](how-to-renderer.md#a-command-and-its-shortcut) |
| A theme token, or a red `lint:tokens` | [renderer](how-to-renderer.md#a-theme-token) |
| A modal | [renderer](how-to-renderer.md#a-modal) |
| A tab type | [renderer](how-to-renderer.md#a-tab-type) |
| A helper on `db`, a driver method or a collection helper in MongoDB scripts | [engine](how-to-engine.md#a-shell-helper-on-db) |
| A Redis value type | [engine](how-to-engine.md#a-redis-value-type) |
| A database engine | [engine](how-to-engine.md#a-new-engine) |
| A dependency | [below](#a-dependency) |
| Nothing: run the tests of one engine | [below](#run-the-tests-of-one-engine) |
| A chart kind or a chart option | [chart-view](../modules/chart-view.md#how-to-change-the-common-things) |
| An MCP tool or a tool group | [mcp-tools](../modules/mcp-tools.md#how-to-change-the-common-things) |
| A telemetry event | [telemetry-tracking](telemetry-tracking.md#adding-new-events) |
| An aggregation operator or stage | [editor-completion](../modules/editor-completion.md#how-to-change-the-common-things) |

## Finish each change

1. Run the gates that `AGENTS.md` lists for the files you touched.
2. If a user sees the change, update `FEATURES.md`, the engine's page in `docs/features/` and the
   log in `release-logs/` for the version on line 1 of `WORKING_VERSION.txt`.
3. Run `bun run wiki:for -- <path>` for each source file you changed, and correct the pages it prints.

## A dependency

1. Change the version in `package.json` and run `bun install`. A crate goes in
   `src-tauri/Cargo.toml`. `bunfig.toml` makes the install take only versions at least 7 days old.
2. If a parent package pins a version below a security fix, add an entry to `overrides`. Write its
   reason in [dependency-overrides](../decisions/dependency-overrides.md), because JSON holds no comment.
   `zod` is in `dependencies` and in `overrides`. Keep both at one version. The override is exact,
   with no `^`.
3. Run `bun run notices` and commit `THIRD_PARTY_NOTICES.md`. The script needs `cargo`. It stops on
   a licence that is not in `ALLOWED` in `scripts/lib/notices/licenseExpression.ts`.
4. Run `bun run lint:deps-age`, `bun run audit:prod`, `bun run deadcode` and `bun run notices -- --check`.
5. Run the suites that use the package.

**For `libpg-query`**, the patch is part of the bump:

1. Change the exact pin and the key in `patchedDependencies`.
2. Write the patch again for the new version in `patches/`. It deletes the `instantiate()` call at
   import from `wasm/index.cjs` and `wasm/index.js`.
3. Update the pins in `tests/rules/acquisitionAudit.unit.test.ts` and in
   `src/sidecar/providers/postgresql/statements/__tests__/postgresqlParser.unit.test.ts`.

**For `mongodb`**, change the key in `patchedDependencies` and write the patch again with
`bun patch mongodb`. `driverDrainPatch.unit.test.ts` fails when the driver has lost it.

**The trap.** Without the `libpg-query` patch, the parser works from source and fails in the packaged app,
because the glue loads its WASM from the build machine's path. The parser test finds a glue file
that lost the patch. Run `bun run smoke:packaged` on a build too.

**What fails.** `lint:deps-age` exits 1 on a version that is too young, and 2 when it cannot read a
date. `acquisitionAudit` fails on a PostgreSQL package with another version or a range. For a
security fix that cannot wait, add an entry to `scripts/checks/dependency-age.allow.json` with a
`reason` and an `until` date.

**Detail.** [dependency-overrides](../decisions/dependency-overrides.md) holds each override and each
held version. [postgresql-parser](../modules/postgresql-parser.md) holds the patch.

## Run the tests of one engine

Start the servers once, then run one file with `bun test <path>`. The unit tests need no server.

| Engine | Start the servers | All live tests of the engine | One file |
|---|---|---|---|
| MongoDB | `bun run test:docker:up` | `bun run test:integration`, which runs every engine | `bun test tests/integration/query/adminHelpers.integration.test.ts` |
| PostgreSQL | `bun run test:postgres:up` | `bun run test:postgres` | `bun test tests/integration/providers/postgresql/fixture.integration.test.ts` |
| ClickHouse | `bun run test:clickhouse:up` | `bun run test:clickhouse` | `bun test tests/integration/providers/clickhouse/fixture.integration.test.ts` |
| SQLite | none | `bun test tests/integration/providers/sqlite` | `bun test tests/integration/providers/sqlite/sqliteReads.integration.test.ts` |
| Redis | `bun run test:redis:up` | `bun run test:redis` | `bun test tests/integration/providers/redis/client/redisConnect.integration.test.ts` |

- **MongoDB** uses `docker/docker-compose.test.yml`. Most tests need `mongodb-plain` on port 27025
  and `mongodb-scram` on 27018. The other services are for the login, TLS, tunnel and replica set tests.
- **PostgreSQL** has version 15 on port 25432, version 18 on 25433, PgBouncer on 25434 and an SSH server.
- **ClickHouse** has version 26.3 on port 28263, version 26.8 on 28268 and an SSH server.
- **Redis** has Redis 7.4 on port 26374, Redis 8 on 26380, Valkey 8 on 26390 and an SSH server.
- **SQLite** opens files that the tests make, so it needs no container.
- Add `-t '<part of the test name>'` to run one case.
- A client test runs with Vitest: `bunx vitest run <part of the path>`.

**The trap.** A direct `bun test` skips a PostgreSQL, ClickHouse or Redis test whose server is down, and a
skip is green. The scripts `test:postgres`, `test:clickhouse` and `test:redis` set `MONGHOUL_PG_REQUIRED`,
`MONGHOUL_CH_REQUIRED` and `MONGHOUL_RD_REQUIRED`, so there a missing server fails. The MongoDB login, TLS,
tunnel and replica set tests skip too, with no such switch. Read the count of skipped tests.

**Detail.** [testing](testing.md) sends you to the page for writing a test, running a suite or
adding a server.
