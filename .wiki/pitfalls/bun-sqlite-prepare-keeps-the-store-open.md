---
title: A bun:sqlite statement from prepare() keeps the store file open after close()
type: pitfall
covers:
  - src/sidecar/platform/storage/stages/legacyLogRedaction.ts @74f71578a387
edges:
  - {type: related, target: ../modules/storage.md}
last_verified: 2026-12-22
confidence: high
---

# A statement from `prepare()` keeps the store file open

`sqlite.prepare(sql)` in `bun:sqlite` gives a statement that the database does not track. If the
code does not call `finalize()` on it, `sqlite.close()` does not close the file at once: the file
stays open until the statement is garbage collected. `sqlite.query(sql)` gives a statement the
database caches, and `close()` finalizes it. Read this page before you write a migration stage.

On Windows an open file cannot be renamed. Startup moves a store aside after a failed or unserved
first launch (`storeStartup.ts`, `copyFromV1`), so a migration stage that leaves a `prepare()`
statement makes that rename fail with `EBUSY: resource busy or locked`. The cases of
`upgradeMatrix.unit.test.ts` then fail, and each one names the rename and not the stage.

## The rule

In a migration stage and in any code that a test closes and moves, use `sqlite.query(sql)`, as
every stage does. If a statement must come from `prepare()`, call `finalize()` in a
`finally` block.
