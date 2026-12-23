---
title: No release switches: every build ships every engine and every write
type: decision
covers:
  - src/sidecar/providers/providerRegistry.ts @1cb24240ea43
  - scripts/release/build-server.ts @feb72eb60d07
  - src/sidecar/mcp/instructions.ts @539a4ff4d9fa
edges:
  - {type: related, target: ../modules/providers-runtime.md}
  - {type: related, target: ../pitfalls/env-vars-baked-at-compile-time.md}
last_verified: 2026-12-22
confidence: high
---

# No release switches: every build ships every engine and every write

Every build of Monghoul supports every database engine and every write. A build switch that leaves
one out of the sidecar was rejected, such as a baked `__MONGHOUL_*__` define with a reader that
refuses the part. Every feature is free in every build, and the store builds are the same app. A
switch would add a refusal, its text and tests of an off state that no build ships. Read this page
before you add a flag that turns a part of the app off.

What the code holds:

- `providerRegistry` holds every engine, in a fixed order. A registry in a test can still leave
  one out, so a route still answers `PROVIDER_UNAVAILABLE` for a provider it does not hold.
- `WRITES_UNAVAILABLE_TEXT` is the refusal of an engine whose executor cannot write, as in a test
  runtime with no write executor. `ACTION_UNAVAILABLE_TEXT` is the same for a tree action or a
  table dialog with no run or no review tokens.
- A SQL plan still takes `writes`, because Count rows and an export plan with `writes: false`.
  Their refusal of a write says "Only a read statement runs here." A Redis plan takes no `writes`:
  every caller planned with writes.
- The Redis inspector's `write` is `unknown` when the route could not read the profile. The edit is
  then refused, with words that say the access mode is not known.

