---
title: PostgreSQL writes, the map of their pages and the rules they share
type: module
covers:
  - src/shared/providers/writeReceipts.ts @aeb25e67cb45
  - src/sidecar/providers/sql/writes/sqlWriteRules.ts @b5d703d16427
  - src/sidecar/providers/sql/writes/sqlRecordedWrite.ts @c1e3ceefcc08
  - src/sidecar/providers/sql/writes/sqlWriteEffects.ts @d93d1d9cd4a4
  - src/sidecar/providers/providerRegistry.ts @1cb24240ea43
  - src/shared/providers/providerErrors.ts @cb3e51dde832
  - src/shared/providers/sql/sqlResult.ts @c4cce68211ec
edges:
  - {type: uses, target: postgresql-writes-executor.md}
  - {type: uses, target: postgresql-writes-review.md}
  - {type: uses, target: postgresql-writes-results.md}
  - {type: uses, target: postgresql-leases.md}
  - {type: related, target: postgresql-runs.md}
  - {type: related, target: postgresql-reads.md}
  - {type: related, target: postgresql-edits.md}
  - {type: related, target: postgresql-sessions.md}
  - {type: related, target: postgresql-scripts.md}
  - {type: related, target: query-run-coordinator.md}
  - {type: related, target: storage.md}
  - {type: tested-by, target: ../../src/sidecar/providers/writes/__tests__/providerWriteReceipts.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/writes/postgresqlWrites.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/writes/postgresqlWritesRoute.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# PostgreSQL writes

A write is a statement of the class `dml` or `ddl`. It comes from a SQL draft, a tree action, a
table dialog, a grid batch, an import or an assistant. This page is the map of the write pages and
holds the rules that all of them share. ClickHouse and SQLite take the same receipts, review and
tree routes, so most rules hold for them too.

The trap: after the statement goes out, no code may send the write again. A write with no reply
to its COMMIT has the outcome `unknown`, and the user checks the database.

## Which page to open

| To change or understand | Open |
|---|---|
| The receipts, the transaction, the commit boundary, the outcomes, a repeated operation ID, the restart, what a write invalidates, VACUUM and the CONCURRENTLY commands | [postgresql-writes-executor](postgresql-writes-executor.md) |
| When a write needs a review, the token, the confirm, the tree's Drop, Clear All Rows and Rename, ClickHouse's database actions | [postgresql-writes-review](postgresql-writes-review.md) |
| The draft's result of a write, Inspect database, an assistant's write, the log row, export, the demo and the scenes | [postgresql-writes-results](postgresql-writes-results.md) |
| A grid batch of changes | [postgresql-edits](postgresql-edits.md) |
| Manual commit and the tab's open transaction | [postgresql-sessions](postgresql-sessions.md) |
| Run all and a script's review | [postgresql-scripts](postgresql-scripts.md) |
| Create Table, Add Column and Create Index | [sql-table-dialogs](sql-table-dialogs.md) |

From a source file, `bun run wiki:for <path>` names the page.

## Where the code is

| Directory | What it holds |
|---|---|
| `src/sidecar/providers/postgresql/` | `postgresqlWrites.ts`, `postgresqlWriteQuery.ts`, `postgresqlMaintenance.ts`, `postgresqlExecutor.ts`, `postgresqlWriteTargets.ts`. |
| `src/sidecar/providers/sql/` | What each SQL engine shares: `sqlWriteRules.ts`, `sqlRecordedWrite.ts`, `sqlWriteEffects.ts`. |
| `src/sidecar/providers/` | The receipts model and repository, `writeReceiptResult.ts`, `writeReviews.ts`. |
| `src/sidecar/query/` | The routes: `providerTabsRun.ts`, `providerWriteReview.ts`, `providerActions.ts`. |
| `src/renderer/workspace/providers/` | The window's Run (`runSubmissions.ts`), `sqlWriteConfirm.ts`, `sqlTreeActions.ts`. |
| `src/renderer/features/sqlQuery/` | The draft's result of a write. |

## The rules every write page shares

- **One receipt for each write.** The write registers a row of `provider_write_receipts` before
  it is accepted. Each phase is written before the remote action it allows, and a receipt holds
  no statement text.
- **Nothing is sent again.** Each write error has `retryable: false`. A write that did not commit
  runs again only as a new write with a new operation ID, after the user asks for it.
- **The outcomes.** `committed`, `rolled-back`, `not-dispatched` and `unknown`. A statement in
  the tab's open transaction has `pending` until its COMMIT.
- **Two walls.** The route checks a write, and the executor checks it again
  (`sqlWriteRefusal`): the class, an executor with no write path, a read-only profile and the
  review.
- **A read-only profile** refuses a write before any review, token or lease, with
  `WRITE_DISABLED`.
- **A review** is needed for a destructive write and for any write on a write-protected profile.
  Its token is single use and lives 60 seconds.
- **The final recheck.** The executor reads the profile's revision with no await, as the last
  step before the point of no return. A deleted or changed profile rolls the write back with
  `WRITE_NOT_COMMITTED`.
- **Every build runs SQL writes.** An engine whose executor cannot write, as in a test runtime,
  answers "Writes are not available for this engine." (`WRITES_UNAVAILABLE_TEXT`).
- **One UI for every engine.** A write uses MongoDB's confirm, write card and error panel through
  adapters. Do not build a SQL copy of them.
- **After a write that committed, or may have,** every window hears `providerData:changed`, and
  DDL marks the catalog stale.

## Tests and fixtures

- `src/sidecar/providers/writes/__tests__/providerWriteReceipts.unit.test.ts` holds the phase graph.
- `tests/integration/providers/postgresql/writes/postgresqlWrites.integration.test.ts` runs the executor on a live
  PostgreSQL, and `postgresqlWritesRoute.integration.test.ts` the draft's routes with the review.
- `scripts/lib/fixtures/commitDropProxy.ts` loses the reply to COMMIT, for the live cases and for
  `bun run demo:commit-drop`.
- `FEATURES.md`, at the root of the repository, describes writes for the user.

## Related

- [postgresql-runs](postgresql-runs.md): the draft's Run and its plan
- [postgresql-reads](postgresql-reads.md): the read executor that a write shares its lease with
- [query-run-coordinator](query-run-coordinator.md): the coordinator that runs each operation
- [clickhouse](clickhouse.md): ClickHouse's writes, which take the same receipts and review
- [storage](storage.md): the app's SQLite store, which holds the receipts
