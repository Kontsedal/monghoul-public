---
title: Database Map, MongoDB's scan
type: module
covers:
  - src/sidecar/databaseMap/scan/scanRunner.ts @3b210db220b4
  - src/sidecar/databaseMap/scan/readCollection.ts @cd24c1d00ec1
  - src/sidecar/databaseMap/scan/candidates.ts @481c143cff7c
  - src/sidecar/databaseMap/nameMatching.ts @5132d509bd5d
  - src/sidecar/databaseMap/scan/lookupUsage.ts @e96e7c963c47
  - src/sidecar/databaseMap/scan/scanChecks.ts @61d4e25ee0ff
  - src/sidecar/databaseMap/scan/scanState.ts @6fd71f678184
  - src/sidecar/databaseMap/scan/observations.ts @de7e71351fe3
  - src/sidecar/databaseMap/findings.ts @d82f7ceeb69e
  - src/sidecar/databaseMap/mapFields.ts @9568157bd11c
  - src/sidecar/databaseMap/history.ts @b306b894c7fb
  - src/sidecar/databaseMap/databaseMapFeature.ts @7309913db57f
  - src/sidecar/databaseMap/databaseMapModel.ts @cdf85ec2bd0b
  - src/sidecar/providers/mongodb/schema/schemaSampling.ts @3eea464f2f42
  - src/shared/databaseMap/databaseMap.ts @0a8b9e794856
  - src/shared/databaseMap/databaseMapScoring.ts @8deaf413026e
  - src/shared/databaseMap/databaseMapFindings.ts @50b61ec0b3f1
  - src/sidecar/providers/mongodb/mongodbFeatures.ts @f8cfbf1049c0
  - scripts/lib/demoSeeds/shop.ts @4a4ea2136564
edges:
  - {type: uses, target: database-map.md}
  - {type: uses, target: ../flows/schema-analysis.md}
  - {type: uses, target: providers.md}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/scan/__tests__/inference.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/__tests__/findings.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/__tests__/history.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/__tests__/databaseMapRoutes.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/databaseMap/databaseMapFeature.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/databaseMap/scanRunner.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/databaseMap.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Database Map: MongoDB's scan

Read this page before you change the scan that builds a MongoDB database's map. It covers the client and the stop, the two
passes and Resume, the sample and the candidates. It also covers the checks and their budget, the
findings, and what the scan writes into the schema store. The tiers and the verdicts are on the hub
[database-map](database-map.md).

The trap: unknown is not empty. A collection or a check that did not answer keeps what an earlier
scan found. Code that treats a timeout as "no references" deletes the user's map.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/databaseMap/scan/scanRunner.ts` | `ScanRun`: one scan of one database, pass 1 and pass 2, the checkpoint. |
| `src/sidecar/databaseMap/scan/readCollection.ts` | Pass 1 for one collection: its size, its indexes, the `read` mark. |
| `src/sidecar/providers/mongodb/schema/schemaSampling.ts` | `sampleCollection`, `promoteDocument`, `collectValueSample`, `SCHEMA_PATH_LIMIT`. |
| `src/sidecar/databaseMap/nameMatching.ts` | `nameCandidates` and `stemOf`: what a field's name points at. |
| `src/sidecar/databaseMap/scan/lookupUsage.ts` | The `$lookup` miner over saved queries, the history and view definitions. |
| `src/sidecar/databaseMap/scan/candidates.ts` | `buildCandidates`, `limitPaths` and `fieldsGap`. |
| `src/sidecar/databaseMap/scan/scanChecks.ts` | `checkCandidate`, the probes, `probeRivals`, the budget. |
| `src/sidecar/databaseMap/scan/observations.ts` | `observeDocuments`: the counts behind the findings. |
| `src/sidecar/databaseMap/findings.ts` | `buildFindings`, run when the map is read. |
| `src/sidecar/databaseMap/scan/scanState.ts` | A stored scan as the tab reads it, `scanFromRow`, the footer line. |
| `src/sidecar/databaseMap/databaseMapFeature.ts` | `openClient` and `followReference`: the server work of the feature. |
| `src/sidecar/databaseMap/databaseMapModel.ts` | Each run, the map read, `checkOnce`, the writes. |

## The client and the stop

- `DatabaseMapFeature` is the `databaseMap` member of MongoDB's features. `src/sidecar/providers/mongodb/mongodbRuntime.ts`
  builds it with the admin clients and the connection pool. The model keeps no client.
- Each entry that names a profile resolves the feature first: the router through
  `requireFeatureProfile`, the MCP tools through `toolFeature`. A profile of another provider is
  refused before any work.
- A scan has one client, and it sends one command at a time. The client is an admin lease
  (`openClient`, which calls `AdminClients.acquire`).
- Each command carries `SCAN_LIMITS.commandMs` (3 seconds) as `maxTimeMS`. The whole scan has
  a deadline, `ScanOptions.deadlineSeconds` (120 by default, 0 for no limit).
- The open of the client is a counted command. A failed open ends the scan `failed` with
  `command: 'connect'`.
- `ScanRun` holds an `AbortController`. A stop aborts it, the lease closes the client, and the
  command in flight ends too. The run releases the lease on each exit.
- The scan registers one operation of kind `databaseMap` against the tab's ID. A close of the
  tab stops it (`OperationsModel.stopByTabId`).
- The tab strip shows the tab as busy from that operation's `tabId` in the operations feed
  (`TAB_WORK_KINDS` in `useTabPanelController.tsx`). The tab's own controller cannot do it,
  because it is suspended while another tab is active.

## An edit of the profile

- The scan's operation carries the configuration revision (`revisionOf`).
  `OperationsModel.stopProfileWork`, which a profile edit calls, stops a running scan. Resume
  then starts a new run with the new settings. The rule is on [providers](providers.md).
- A scan that starts for a configuration that an edit already ended fails with the stale-profile
  text, because `AdminClients.acquire` refuses it.
- The check of an added relationship (`checkOnce`) leases an admin client under the request's
  signal. A stale or stopped check records no evidence, and the relationship is stored without
  it.
- `checkOnce` reads the signal again after its last command. A stop that lands with the server's
  answer closes the client, but it does not undo the answer.

## Two passes, the checkpoint and Resume

- Pass 1 (`readCollection.ts`) reads each collection's size and indexes before pass 2 samples the
  first one, because each candidate's target needs them.
- Pass 1 keeps the indexes in the collection's facts, and it marks the collection `read` when no
  stop cut the read short. A resume skips each collection with `read`. A `listIndexes` gap stays
  as long as its read does.
- Pass 1 of a large remote database can take longer than the deadline. The `read` mark is what lets a
  Resume get past it.
- In pass 2, a collection is one unit of work: sample, build candidates, check them, store the
  relationships, checkpoint, forget. As a result, no sampled value reaches disk, and Resume starts
  at the first unfinished collection.
- A subset scan (`only`) reopens the last scan row, so the other collections keep their facts. With no
  last scan, or a failed one, it starts a new row. It reads only its own collections again in pass 1.
- Views are read from their definitions and not sampled. GridFS chunks are not sampled either.
- The summary keeps `elapsedMs`, the time of all the runs. `startedAt` stays the first run's
  start. The band, the board and "Last scan" read `elapsedMs`, so the time a stopped scan waited
  for Resume does not count. A row with no `elapsedMs` reads its start to its end
  (`scanFromRow`).

## The sample

- `scanRunner` samples with `promoteValues: false`, so the schema that it saves names Int32 and
  Double apart, as each other writer's schema does.
- `collectValueSample`, `observeDocuments` and the checks run on `promoteDocument` copies,
  because they were written against promoted values.
- `fieldTypes` (`mapFields.ts`) folds Int32, Double and Long into `number`, because it is
  compared with the promoted sample's types. Without the fold, a collection with numeric IDs
  stops matching the references that point at it.
- `collectValueSample` keeps at most 32 values a path, on at most 2,048 paths of any type, and
  calls `onPathLimit` when it reaches that limit. `sampleCollection` stops at 32 MiB of BSON a
  collection (`SCAN_LIMITS.bytesPerCollection`).

## Candidates

- A candidate comes from a field's name, a DBRef, a literal `$lookup`, the GridFS rule
  (`<bucket>.chunks.files_id` to `<bucket>.files._id`), or values alone.
- `lookupUsage.ts` parses `$lookup` stages from saved queries, the query history and view
  definitions. It runs no code, and it skips a `$lookup` whose three keys are not string literals.
- A name points at a collection when it ends in an ID suffix or a key suffix, in any case. The
  ID suffixes are `_id`, `id`, `_ids`, `_ref` and the rest in `ID_SUFFIXES`. The key suffixes are
  `code`, `key`, `slug`, `sku`, `uuid` and `email`. `couponCode` points at `coupons.code`.
- `stemOf` reads the parent key when the leaf is `_id`, `id` or a key word: `customer._id` points
  at `customers._id`, `product.sku` at `products.sku`. A top-level `_id` or `id` has no stem.
- A sub-document's own new IDs do not become references, because a check that finds under 30% of
  at least 5 values rejects the name.
- A target other than `_id` needs a unique index on the target field, or a `$lookup` that names
  it.
- Only ObjectId and UUID fields are probed by values alone, because those types are unique across
  collections and an integer is not. They are probed only in a database of up to 60 collections
  (`SCAN_LIMITS.probeAllUpTo`).
- `limitPaths` keeps the 256 likeliest paths of a collection (`SCAN_LIMITS.fieldsPerCollection`).
  It ranks a path by its best candidate: a DBRef, a `$lookup` or GridFS, then an exact or self
  name, then a partial name, then values alone.
- Paths of one rank keep the sample's order, and the candidates come out in that order, so the
  likeliest spend the budget first. A path with no candidate is not counted, because it costs
  nothing.
- `fieldsGap` writes a `fields` gap for a collection with more paths, or whose sample reached the
  2,048-path limit. The collection is still `scanned`.

## Checks and the budget

- A check looks up at most 32 distinct values of a candidate, and the whole scan looks up at
  most 2,000. The bounds are `valuesPerCandidate` and `valuesPerScan`.
- A values-only candidate is probed with 4 values first, and it is kept when 2 of them are found
  (`PROBE_VALUES`, `PROBE_KEEP`). The probe runs only while half the scan's budget is left.
- `probeRivals` probes a checked ObjectId or UUID field against the `_id` of other collections, for a
  rival. It does so in a database of up to 30 collections and while half the budget is left. A field found by
  values alone was probed already.
- A target field with no index is never checked. With `verify` off, no value is looked up.
- A collection whose sample failed is `unknown`, and its stored relationships stay. It counts as done,
  so a Resume does not read it again. Retry on its gap does.
- A check that failed, or that the budget left undone (`outOfBudget`), keeps the evidence that
  an earlier check found. The keep runs before the score, because a values-only candidate with no
  values scores nothing, and a relationship with no row is deleted.

## Findings

- `observeDocuments` walks the sample that the scan already has, one time. It keeps
  counts: documents per type, the largest document's size, the longest array.
- The counts go into the scan row with the collection's facts. No value is kept.
- An array is a finding when its longest holds 100 items and ten times the median
  (`LONG_ARRAY_MIN`). A document is large from 8 MiB (`LARGE_DOCUMENT_BYTES`). An index is unused
  only after the server counted for 7 days (`UNUSED_INDEX_MIN_DAYS`).
- `buildFindings` builds the list when the map is read, with the relationships as they are, so
  a verdict changes the list at once.
- The groups, labels and sentences are in `databaseMapFindings.ts`, which `mongodb_map_findings`
  also returns.

## What the scan writes outside the map

- The scan saves its schema through `MongoCatalogModel.schemaStore.commitAnalysis` with
    `onlyIfLarger`, which keeps a stored schema of the same or a larger sample. The user's value edits
  survive because the store applies them again on every commit.
- When the tree has not listed the database, the scan starts the tree's own refresh of it and
  does not wait for it. A list that the tree holds stays as it is.
- `DatabaseMapModel.get` takes each collection's `sizeStats` from
  `catalogModel.getCollections`, for a collection that the scan has not read. These are the
  sizes that Calculate Size and the stats feature stored.

## A demo database that the scan reads

The `shop` database (`scripts/lib/demoSeeds/shop.ts`) is built so that each reference is
Verified: each has a name the scan reads, an index on its field, and enough distinct values.

- A check needs 20 values, or each document of a smaller target. `categories.parentId` points at
  a larger target, so the seed gives the tree 20 parents. A tree with 3 parents checks 3 values and
  stays Likely, however many match.
- `customers.referral.customerId` is a self reference, because its leaf is `customerId` inside
  `customers`. A field named `referredBy` has no name that the scan reads. It stays Likely, so a
  result links it only as an unconfirmed link, and only when it is the field's one candidate.

## How to change the common things

- **Add a name suffix.** Add it to `ID_SUFFIXES` or `KEY_SUFFIXES` in `nameMatching.ts`, and add
  a case to `src/sidecar/databaseMap/scan/__tests__/inference.unit.test.ts`.
- **Change a scan limit.** Edit `SCAN_LIMITS` in `src/shared/databaseMap/databaseMap.ts`. The first-run screen
  states these numbers, so check its text.
- **Add a finding.** Count it in `observeDocuments`, turn it into a finding in `findings.ts`, and
  add its group and sentence to `databaseMapFindings.ts`. Test it in `findings.unit.test.ts`.
- **Prove a slow link.** `tests/integration/databaseMap/scanRunner.integration.test.ts` runs a scan on a test
  clock with a slow link: a Resume after a stop in pass 1 reads no collection twice.

## Related

- [database-map](database-map.md): the tiers, the verdicts and the shared rules
- [database-map-sql](database-map-sql.md): the SQL engines' Scan, which uses the same scoring
- [schema-analysis](../flows/schema-analysis.md): the schema store
- [providers](providers.md): the feature registry and `stopProfileWork`
