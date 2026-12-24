---
title: Seeding a generator is not seeding the data
type: pitfall
covers:
  - scripts/lib/demoSeeds/random.ts @caa2c3b8748f
  - scripts/fixtures/seed-demo.ts @1d3953b0d076
edges:
  - {type: related, target: ../guides/scene-stills.md}
  - {type: related, target: ../guides/demo-videos-stage.md}
  - {type: related, target: ../guides/demo-queries.md}
last_verified: 2026-12-22
confidence: high
---

# Seeding a generator is not seeding the data

Read this page before you change the demo seed. `faker.seed(42)` alone does not make the demo data
repeat. The demo seed must give the same
documents on every run, so that screenshots, stills and examples can be made again.

## The sources of variation

1. **`Math.random`.** `faker.seed` seeds faker's own generator and does not reach the global one.
2. **`faker.date.past()` and `faker.date.recent()`.** They are seeded and measured from
   `Date.now()`, so every timestamp moves between runs.
3. **`new Date()` at a call site.**
4. **The `_id` that the driver makes.** A document inserted with no `_id` gets one from
   `new ObjectId()` in the driver, which reads the clock and a per-process random value.

## The fix is in the module, not at the call sites

`scripts/lib/demoSeeds/random.ts` replaces the generator: it assigns
`Math.random = mulberry32(DEMO_SEED)` and exports `now()`, `objectId()` and `withIds()`.
`withIds` is applied at the `insertMany` calls. A rule that every call site has to remember is a
rule the next call site breaks, and nothing fails when it does.

The global patch is safe because nothing under `src/` imports this module. Only the demo seed
(`scripts/fixtures/seed-demo.ts` and `scripts/lib/demoSeeds/`) does.

## How to prove a change stays deterministic

Run the seed twice, hash the documents of every collection after each run, and compare the hashes.

Do not accept a determinism claim without this comparison. Reading the code is not enough.

## Add a database without moving the others

The streams are shared and seeded in order, so one extra draw shifts every document seeded after
it, with the stills and scenes that read them. `createDemoRandom(seed, idPrefix)` returns a
generator, a faker instance and an id counter of its own. `shop` (`demoSeeds/shop.ts`) is seeded
last and draws only from its own, so it is the same seeded alone or after the other databases.

## The cost: the data ages

`DEMO_REF_DATE` is a fixed date. A "last 30 days" chart empties as that date recedes, and a still
of one goes wrong. `seed-demo.ts` prints a warning once the reference date is more than 180 days
old.

## What the fixed data allows

A demo document can be named. A docs example, a still or a test can cite
`kyra_feeney38@example.com`, or the `_id` `685000004d6f6e67680001ff`, and stay right.
`documentDiff.ts` asks the database for a customer with two orders, so that it survives a change of
the seed.
