---
title: PostgreSQL plan numbers that do not compare (bitmap rows, a Limit's cost, loops under a Gather)
type: pitfall
covers:
  - src/shared/providers/plan/planModel.postgresql.ts @8cf316295ff9
  - src/shared/providers/plan/planMath.ts @21e16b1c9d4d
  - src/shared/providers/plan/planFindings.postgresql.ts @ffc5c75f1a95
  - tests/fixtures/postgresql/plans/pg18-parallel-leaderoff.json @7c14d020a967
edges:
  - {type: related, target: ../modules/sql-plan-model.md}
  - {type: tested-by, target: ../../src/shared/providers/plan/__tests__/planModel.postgresql.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/plan/__tests__/planMath.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# PostgreSQL plan numbers that do not compare

Some numbers of a PostgreSQL JSON plan look like the same kind of number in every node, and they are
not. A rule or a column that treats them alike shows a wrong answer as a right one. Each section names
the code, the test or the fixture that shows its case. The fixtures are in
`tests/fixtures/postgresql/plans/`, and a name starts with the server's version, such as `pg17`.

## 1. A bitmap node's rows do not compare with its estimate

- `BitmapAnd` and `BitmapOr` report 0 actual rows, by PostgreSQL's design.
- A `Bitmap Index Scan` reports the index entries it found for the bitmap, and not rows of the
  table. Its estimate counts something else.
- A factor from these numbers is noise: the Est. column would show a large error and the
  misestimate rule would blame a step that is right. The model deletes the misestimate of these
  three kinds (`ROWS_NOT_COMPARABLE` in `planModel.postgresql.ts`).
- The `Bitmap Heap Scan` above them does compare, and keeps its factor.
- Checked in: `planModel.postgresql.ts` and `planModel.postgresql.client.test.ts`.

## 2. A Limit's cost is less than its input's, so a self cost can be negative

- A Limit stops reading early. The cost it passes up is the part of its input that it will use.
  A Limit that passes up 50 over a Sort of 500 has a child that costs more than the Limit.
- The self cost is the cost less the children's costs, so the raw difference is negative.
  `selfOf` cuts it at 0. In a plan with no times, `derivePlanMetrics` marks the node `approximate`
  when its children cost more than it does.
- The cost share's base is the sum of the self costs and not the root's cost. With the root's cost
  as the base, the shares of a plan under a Limit add to more than 100%.
- A rule must not read a negative as a saving. The self cost is a share base only.
- Checked in: `planMath.ts` (`costSelf`, `costOver`) and the test `the cost share under a Limit`
  in `planMath.client.test.ts`.

## 3. Under a Gather the loops count the processes that ran the node

- A node under `Gather` or `Gather Merge` has `Actual Loops` equal to the number of processes that
  ran it, each one time. Its time and rows are the time and rows of one loop.
- The time over all loops is the time of one loop times the loops. The wall time is that over the
  processes, because the processes run at the same time (`totalMsOf`).
- The leader can be absent. With `parallel_leader_participation = off`, two launched workers give
  loops of 2 under the Gather, and not 3. The plan's `Workers Launched` is then no count of the
  processes. The model reads the loops of the Gather's first child (`processesUnder`) and falls
  back to the launched workers and one leader only when the loops are unknown.
- A node near workers is `approximate`.
- Checked in: `planModel.postgresql.ts` and two fixtures. `pg18-parallel.json` has loops of 3,
  for two workers and the leader. `pg18-parallel-leaderoff.json` has loops of 2, for two workers.

## 4. Two subqueries can define a CTE of the same name

- A CTE runs when a CTE Scan reads it, so the CTE Scan holds the CTE's time. A search by name over
  the whole plan finds the first CTE of that name, which can be the one of another subquery.
- The model finds the producer per query scope: the InitPlan `CTE name` of the nearest node above
  the scan (`producerOf` in `planModel.postgresql.ts`). The buffers follow the time.
- A CTE read by two scans is materialized once, and the scan that ran it holds its time. The plan
  does not say which scan that was. The reader with the largest `totalMs` holds the CTE (`ownCtes`),
  because the other reader read stored rows. In a PostgreSQL 18 plan the join's scan takes 1.842
  ms and the InitPlan's scan 0.001 ms (`pg18-cte-two-readers.json`). The first reader in plan order
  is the InitPlan's, so "the first reader" would put 1.8 ms of steps under a 0.001 ms scan.
- Checked in: `planModel.postgresql.ts` and its test file.

## 5. Lossy Heap Blocks is normal for a BRIN index

- A Bitmap Heap Scan reports lossy blocks when its bitmap kept the page and not the rows. A bitmap
  over `work_mem` does this. A BRIN index does it by design, because it stores block ranges.
- The plan does not name the index kind. Exact Heap Blocks 0 says every block was lossy, which is
  how a BRIN scan reads. PostgreSQL 17 gave 64 lossy blocks, 704 rows rechecked away and 8,000
  kept in 0.5 ms for a healthy BRIN scan (`pg17-brin-default.json`).
- So the finding (`lossyBlocks` in `planFindings.postgresql.ts`) fires only when the recheck removed
  more rows than it kept and the scan holds 10% or more of the plan. With every block lossy the
  text says BRIN gives whole blocks by design and names no setting. With exact blocks beside the
  lossy ones under one Bitmap Index Scan whose name does not say BRIN, the bitmap went over
  `work_mem`, and the finding names it (`overWorkMem`). A BitmapOr or a BitmapAnd can join a BRIN
  index's lossy pages with a B-tree's exact rows. In three cases it names `work_mem` only for an
  index that is not BRIN (`LOSSY_WORK_MEM`). The cases are such a join, no count of exact blocks, and
  an index named `*brin*`.

## 6. TIMING OFF has rows and no time

- An ANALYZE with TIMING OFF gives each node its rows and loops and no time, so no node has a share
  of time. A rule that reads only the time share is then silent, and a Seq Scan that reads 300,000
  rows to keep 1,500 gets the success finding (`pg17-filtered-timing-off.json`).
- The rules read their shares through `sharesOf` in `planFindings.postgresql.ts`: of the time, else
  of the estimated cost, else of the rows read. A finding's text names the share it read.

## Related

- [sql-plan-model](../modules/sql-plan-model.md): the model, the math and the rules
