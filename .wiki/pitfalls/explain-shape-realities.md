---
title: What MongoDB's explain output looks like (and where a reader assumes otherwise)
type: pitfall
covers:
  - src/shared/providers/mongodb/mongodbExplain.ts @8528540959dd
  - src/shared/providers/mongodb/mongodbExplainTree.ts @f64b9bbddd0a
  - src/shared/providers/mongodb/explainShape.ts @2a4ddeca003f
  - src/shared/providers/mongodb/collatedIndexName.ts @1ba205abe10a
  - src/renderer/results/views/explainView/explainView.indexes.ts @6e90a0a9734e
  - src/shared/providers/plan/planModel.mongodb.ts @d5eda15a2feb
  - src/shared/providers/plan/planFindings.mongodb.ts @111f446caddd
  - src/shared/providers/plan/planIndexes.mongodb.ts @8d89ccb5d905
  - src/sidecar/providers/mongodb/script/mongoKernel.ts @f704f67ea9cd
  - src/sidecar/providers/mongodb/catalog/connectionService.ts @841873a6ba94
  - tests/clientIntegration/explainView.client.integration.test.ts @ffcb83db6cb7
edges:
  - {type: tested-by, target: ../../tests/clientIntegration/explainView.client.integration.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/plan/__tests__/planModel.mongodb.client.test.ts}
  - {type: related, target: ../modules/sql-plan-model.md}
  - {type: related, target: headless-tree-blind-spots.md}
  - {type: documented-in, target: ../../tests/clientIntegration/BRANCHES.md}
last_verified: 2026-12-22
confidence: high
---

The Explain view reads the JSON document that MongoDB's `explain` returns, and that document differs
from what a reader expects. Read this page before you change the plan reader or write a test for it.
The trap: do not write an explain reader against hand-authored documents. They can encode a shape
the server does not produce, so the tests pass while the view is blank or wrong.

These shapes are measured against MongoDB 7.0 and MongoDB 8.0. The 7.0 server is `mongodb-plain`,
which runs the classic engine: `internalQueryFrameworkControl` is `forceClassicEngine`. The 8.0
server is a container started with `trySbeEngine`. The captured documents are in `tests/fixtures/mongodbExplains/`.

## 1. An aggregate stage's numbers sit BESIDE its key, and its time holds the stages before it

```json
{ "$group": { "_id": "$region", "n": { "$sum": { "$const": 1 } } },
  "usedDisk": false, "spills": 0, "nReturned": 1, "executionTimeMillisEstimate": 0 }
```

`nReturned`, `executionTimeMillisEstimate`, `usedDisk` and a `$lookup`'s `collectionScans` sit
beside the stage key. A reader that looks inside the key never fires the disk spill, `$group`
reduction, `$sort` after `$group` and pipeline reduction insights. The plan model reads them as
siblings (`pipelineStage`).

The time is cumulative: `$lookup` 42 ms and `$project` 42 ms after it means the `$project` took
about nothing. Summing the stages' times counts the early stages again and again. So the model
gives each later stage its estimate less the one before it (`partsOf`). It does this for every stage
whose `sequential` flag is set: the pipeline, and a 7.0 shard's own pipeline.

Each stage's number is an **estimate**. The `$cursor`'s `executionStats.executionTimeMillis` is
the elapsed time of the executor of the first stage, and it holds the stages that pull from it.
This was measured on 7.0.30 and 8.0.15, classic and slot-based. The pipeline was a cheap indexed
`$match` before a `$group`, a `$facet` or a `$lookup` over 140,000 documents (`agg-heavy-*`). There
it is at least the last stage's inclusive estimate, within 1 ms of rounding. So it is the pipeline's Execution, not the cursor's
time only. A
`$lookup`'s `totalDocsExamined` beside its key is the other collection's (240,000 against the
cursor's 400 in `agg-lookup-exec.7`), so the readout adds it (`examinedOf`).

## 2. The slot-based engine moves the pipeline into the plan

On 8.0, and on 7.0 with the slot-based engine on, a `$group` or a `$lookup` the engine can run is
pushed down. The explain has no `stages` at all, `explainVersion` is `2`, and the plan is
`queryPlanner.winningPlan.queryPlan` with `GROUP` and `EQ_LOOKUP` steps. A rule that reads only an
aggregate's `stages` is dead on such a server, so the aggregate rules read the model's nodes, a
`$group` and a `GROUP` alike.

`executionStats.executionStages` is then a tree of SBE operators (`nlj`, `ixseek`, `seek`, `scan`,
`project`) under `inputStage`, `outerStage` and `innerStage`. Each operator names its query-plan
step by `planNodeId`. The reader takes a step's returned documents and time from its first operator from the top. It sums `numReads` of the operators that read documents (`scan`, `seek`)
and `keysExamined` of the ones that walk an index (`ixseek`, `ixscan`) (`sbeIndexOf`). A SORT over a GROUP sorts groups: no index serves it, so it gives
no in-memory-sort warning and no index offer.

## 2a. A sharded aggregate and a `$unionWith`

The captures come from clusters of 7.0 and 8.0.15: a config server, two single-node shards and a
mongos, with `shop.sales` sharded on a hashed `_id`.

- A sharded aggregate has no `stages`. It has `mergeType`, `splitPipeline` with `shardsPart` and
  `mergerPart` (`$mergeCursors`, then the merge `$group` with `$doingMerge`, then `$sort`), and a
  `shards` object. Each shard is a whole explain: on 7.0 a `stages` pipeline with its `$cursor`,
  on 8.0 a pushed-down `queryPlan` with `executionStats`. The merger part has no numbers at all,
  so the readout says that the numbers cover the shard pipelines.
- An aggregate that the router sends whole to one shard, a `$match` on the whole shard key, has
  `splitPipeline: null`, no `mergeType` and one shard (8.0.15, `agg-one-shard-exec.8`).
  The model draws that shard with no `$mergeCursors` row. Its shard's `nReturned` (500) is
  the whole result, as the aggregate itself returned 500 documents. Its `executionTimeMillis` is the
  whole run on that shard. So they are the readout's Returned and Execution. A
  two-shard aggregate whose shards do all the work has a merge part of `$mergeCursors` alone
  (`agg-sharded-project-exec.8`), which has no numbers either. So `isExplainShape` asks for no
  `mergeType`. An explain is one of these three:
  - A planner tree whose `winningPlan` has a `stage`, a `queryPlan`, `shards` or a
    `slotBasedPlan`.
  - Non-empty `$`-keyed `stages` with a server field of the server's type. That field is
    `serverInfo` with a `version`, a `command` object, or an `explainVersion` of digits.
  - `shards` whose values pass `isShardExplain`, beside a field every captured sharded aggregate has
    at the top (`ok`, `serverInfo`, `serverParameters`, `command`, `splitPipeline`, `mergeType`).

  Every capture in `mongodbExplains/` passes, and a test reads them all. A 7.0 shard's value has only `host` and `stages`,
  and an 8.0 shard's has `host`, `explainVersion`, `queryPlanner` and `executionStats`, so a
  shard needs no server field. A document with only an explain-like field name, or a saved
  pipeline in `stages`, stays a document. The result view and the plan reader share the test.
- So the model keeps the merger part as rows and puts each shard under `$mergeCursors`. The shards
  run side by side. The pipeline subtraction would take one shard's time off the other's, and the
  last shard's `nReturned` would read as the result.
- A shard's and a `SHARD_MERGE`'s `executionTimeMillis` is an elapsed time over estimated stages. As
  a row's time it would give the row a self time and a share that no stage has. So it is an extra
  (Elapsed on the shard) and the row has no time. Neither captured sharded aggregate has a time for
  the whole operation.
- A time-series collection's find explains as an aggregate on `system.buckets.<name>` with
  `$_internalUnpackBucket`. A view's find explains as an aggregate on its source collection with the
  view's pipeline in front (8.0.15, `find-timeseries-exec.8`, `find-view-exec.8`). Neither names the
  collection the query named. The buckets get no index offer. A view's offer stays, because an
  index on the source collection serves the view, and it names its target when the catalog says the
  tab's collection is a view (`labelViewOffers`).
- An index made with no collation of its own takes the collection's default collation, and so does
  `_id_` (8.0.15).
- The effective collation of a query is at `queryPlanner.collation`, expanded with every field, when
  it is not simple: a find, an aggregate's `$cursor` and each shard (8.0.15, `find-da-exec.8`). A
  sharded find writes it under each `queryPlanner.winningPlan.shards[i]`, not at the top
  (`find-sharded-collation-exec.8`). `collationPlaces` reads every place. No place,
  or two places that disagree, leave the collation unknown. A
  simple collation, typed or the default, leaves the field out. A query that types
  `{locale: 'simple'}` on a French collection reads by binary order and is not served by a French
  index (`find-simple-on-fr-exec.8`). A `$lookup` and a `$unionWith` read the other collection
  with the operation's collation, not that collection's default, in both directions
  (`agg-lookup-fr-into-simple-exec.8`, `agg-lookup-simple-into-fr-exec.8`,
  `agg-unionwith-*-exec.8`). Each foreign read scanned past an index of the other collation. So an
  offer on another collection carries the operation's collation always, `{locale: 'simple'}`
  included, and does not wait for that collection's index list.
- `isCoveredByAnyIndex` compares the whole collation, every field but `version`. When the plan does
  not give the collation, no index counts as covering. Two indexes with collations that differ only
  in `numericOrdering` can live side by side under two names. So `collatedIndexName` adds a hash of
  the other fields, and the offer takes `_2`, `_3` when an index of the list holds its name.
- The offer carries and names its index from the collation as the command names it
  (`EffectiveCollation.named`), not from the server's expansion. The hash of `{locale: 'en',
  strength: 2}` differs from the hash of its expansion. So a name from the expansion would differ
  between the copied command and a Create index with the typed collation. The window opened from an
  offer shows the offer's name until the keys or the collation change.
- The driver's `Collection` has no `unhideIndex`, so a tab that runs `db.collection(x).unhideIndex`
  fails. The unhide offer is `db.runCommand({ collMod, index: { name, hidden: false } })`, checked
  through the app in `explainView.client.integration.test.ts`.
- A sharded find's rejected plans are per shard: `winningPlan.shards[i].rejectedPlans`, and the
  trials in `executionStages.shards[i].allPlansExecution`.
- A `$unionWith`'s `pipeline` starts with its own `$cursor`, with the other collection's
  `queryPlanner` and `executionStats`.
- MongoDB 8's `EQ_LOOKUP_UNWIND` (a `$lookup` with its `$unwind`) shows only with
  `internalQueryFrameworkControl` `trySbeEngine`. With the default `trySbeRestricted`, 8.0.15 and
  8.3.8 ran the pipeline on the classic engine, as a `$lookup` with `unwinding`.
- A `count`, `update`, `delete` or `findAndModify` explain reads as a find. Its root stage has the
  counters: `nCounted`, `nMatched`, `nWouldModify`, `nWouldUpsert`, `nWouldDelete` (`BATCHED_DELETE`
  on 8.0). Its `nReturned` is 0, so the readout gives the counters in place of Returned.

## 3. The plan reports a NORMALIZED query, not the one that was typed

| typed | reported in the plan |
|---|---|
| `{region: {$ne: 'eu'}}` | `{region: {$not: {$eq: 'eu'}}}` |
| `{$nor: [{region: 'eu'}]}` | identical again |
| `{meta: {tier: 'gold'}}` | `{meta: {$eq: {tier: 'gold'}}}` |
| `{a: 1, b: {$gt: 2}}` | `{$and: [{a: {$eq: 1}}, {b: {$gt: 2}}]}` |

A field-level `$not` lands in the ESR walker's last arm and reads as a **range**, which is safe:
range fields go last. **A predicate the chosen index serves has no `filter`**: it is in the index
bounds, which the builder reads when the plan has one index scan.

An `$or` or a `$nor` stays in the filter. Its branches do not hold together, so the builder takes no
field from it: `{a: 1, b: 1}` for `$or: [{a}, {b}]` serves neither branch alone. The conditions
beside the `$or` still give an index. The
server adds no `_id` to a sort, so an `_id` in `sortPattern` is the query's own tie-break and stays
in the offer.

## 4. `getIndexes` answers from the sidecar's SQLite

`connectionTree.getIndexes` returns the synced rows (`ConnectionService.getIndexes`), not a live
`listIndexes`, so an unsynced collection reports `[]` and the offer filter falls back to the
built-in `_id_`. The index procedures send `providerCatalog:invalidate` through `refreshAfterWrite`,
so an index created in the app drops the offer that prompted it. A partial, sparse or hidden index
does not count as covering. An index covers only with ordinary keys, the same directions or
their exact reverse, and the query's collation (`isCoveredByAnyIndex`). The cache
keeps an index's `hidden` and `collation` in its properties for that.

## 5. Verbosity decides which halves exist

- `queryPlanner`: no `executionStats`, and an aggregate's stages carry no numbers. The model's mode
  is `estimate` and its nodes have no metrics.
- `executionStats`: the plan and its numbers, and no trial of a rejected plan. Compare candidates
  runs the query again at `allPlansExecution`.
- `allPlansExecution`: `executionStats.allPlansExecution` holds one trial per candidate, the winner
  among them and in no fixed place. The reader matches a trial to its rejected plan by its stages and
  indexes (`signatureOf`) and only then by its place.
- An aggregate whose first stage reads metadata (`$collStats`) has stages and no `$cursor`, so no
  plan tree.

## 6. What a Run does to the view

`tab.executePreview` re-explains only when the evaluated code returns a cursor. Code that already
ends in `.explain(…)` returns a plain document, so the toolbar's verbosity does not apply to it
(`mongoKernel.ts`, the `explainVerbosity` branch). And the Explain view's member is keyed by view
type, so a Run between two explains disposes it. The tab's plan history lives in the result viewer
(`explainView.history.ts`) for that reason.
