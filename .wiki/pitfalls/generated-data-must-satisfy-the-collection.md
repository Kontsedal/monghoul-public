---
title: Generated data has to satisfy the collection's indexes, not just its shape
type: pitfall
covers:
  - src/renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.helpers.ts @10072b1c744b
  - src/sidecar/dataTransfer/generate/dataGenerator.ts @e31035bc421b
  - src/sidecar/providers/mongodb/catalog/mongoCatalogModel.ts @00b9c9180edd
  - src/sidecar/providers/mongodb/schema/schemaSampling.ts @3eea464f2f42
  - src/sidecar/dataTransfer/generate/sqlRowGenerator.ts @d005f21ac146
edges:
  - {type: tested-by, target: ../../tests/clientIntegration/generateDataModal.client.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/generate/__tests__/dataGenerator.unit.test.ts}
  - {type: uses, target: ../modules/dataTransfer.md}
  - {type: related, target: zod-strips-unknown-fields.md}
last_verified: 2026-12-22
confidence: high
---

# Generated data has to satisfy the collection's indexes, not just its shape

Read this page before you change the data generator or its field tree. The generator seeds its field
tree from a sampled schema. Documents of the right shape are
not enough: every index on the target collection is a constraint on what may be generated. The
worker inserts each batch with `ordered: false`. It counts duplicate-key rejections and goes on
(`duplicateWriteErrors` in `generateData.ts`). Any other write error, such as a bad geo value, ends
the run.

## The traps on a MongoDB collection

- A 2dsphere index refuses `Can't extract geo keys: … Point must only contain numeric elements`
  when a coordinate is a string.
- A unique index refuses `E11000 duplicate key error`.
- A wrong element type gives no error at all: words where numbers belong.

These rules prevent them:

- **Keep the array's element type.** The analyzer labels an array by what it saw, such as
  `array<Double>` or `array<object>` (`schemaSampling.ts`, `analyzeLevel`). A default element
  config of lorem words makes every numeric, date and boolean array a list of strings.
- **Compare type names without case.** The analyzer reports BSON types by their constructor names,
  such as `Double`, `Int32`, `Long`, `Decimal128`, `ObjectId` and `Date`, while `typeof` results
  are lower case (`getTypeName`). Types arrive sorted, so `null` sorts before `number`: do not take
  the first entry of a nullable field as its type.
- **Read the indexes.** `getDbSchemas` carries each collection's indexes to the renderer
  (`mongoCatalogModel.ts`), and `unique` must survive that mapping.

## What the generator relies on, and where it stops

- **Uniqueness cannot come from randomness.** `faker.lorem.word()` draws from a few hundred words,
  so a 200-document run collides. `makeUnique` in `dataGenerator.ts` derives a unique field's value
  from the document's sequence number. The sequence climbs across batch boundaries: the worker
  passes `seqOffset + builtCount + i`. `seqOffset` is the collection's estimated document count, so
  a second run does not repeat the first.
- **Every member of a compound unique index is marked.** That asks more than the constraint, which
  is on the tuple, but the fields are generated independently and need no coordination.
- **A GeoJSON coordinate pair needs ±90 on both members**, because nothing in the tree knows whether
  the collection stores longitude first, and ±90 is legal either way.
- **A Polygon needs `closeRing`**, because a ring's first and last vertex must be identical and each
  element of `arrayConfig` is generated independently. `geoRingConfig` fixes the ring at three
  vertices: a 2dsphere index accepts every such ring, and it refuses many five-vertex random rings
  as self-intersecting (`generateDataModal.helpers.ts`).

A sampled schema describes the documents; the indexes describe what the collection accepts. Only
the second fails the write, and typecheck, lint and unit tests over the generator cannot see it. So
`tests/clientIntegration/generateDataModal.client.integration.test.ts` runs against a live
`2dsphere` and a live unique index.

## The same traps on a SQL table

`sqlRowGenerator.ts` generates PostgreSQL, ClickHouse and SQLite rows. Each of these passes a small preview
and fails a real run.

- **A random base a row is not unique, even with a step.** Two random dates a few days apart plus
  their row numbers meet. A unique date or timestamp steps from one base for each run, past the column's
  maximum when the app read one.
- **The step has to be one the column keeps.** A `timestamp(0)` keeps seconds, so a millisecond step
  writes two equal rows and the server refuses the batch with 23505. The step is the column's own
  unit (`stepOf`), and the base rounds past the maximum.
- **A wall-clock text is read in the column's zone.** A ClickHouse `DateTime` text is read in the
  column's zone, and a time in the hour a clock change skips is refused. The formatter writes the
  zone's wall clock of a real instant (`zoneWallText`), which never falls in a skipped hour.
- **A count up has to fit the type, unique or not.** On a `smallint`, row 32,768 is refused, and the
  earlier batches are already committed. `capacityProblem` (`src/shared/providers/sql/sqlGenerate.ts`) checks each column that counts up.
- **A NOT NULL foreign key needs parent rows first.** A parent with no rows cannot give a key, so the
  review refuses and says to fill the parent first. A nullable key takes NULL. The generator does not
  fill a parent on its own.
