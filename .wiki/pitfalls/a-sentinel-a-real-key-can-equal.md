---
title: A cache sentinel that a real key can equal
type: pitfall
covers:
  - src/renderer/editor/mongodb/schemaTypes.ts @52c60cc10b6c
  - src/renderer/editor/mongodb/queryEditor.tsx @6783d1b311ee
  - src/renderer/editor/mongodb/useIntellisenseReadiness.ts @68e9b4f37762
  - src/renderer/features/mongodbQuery/queryTab.controller.ts @b0e6067a4f69
  - src/shared/schemaSummary.ts @f6bfd065462b
edges:
  - {type: related, target: ../modules/editor.md}
  - {type: tested-by, target: ../../src/renderer/editor/mongodb/__tests__/schemaTypes.client.test.ts}
last_verified: 2026-12-23
confidence: high
---

# A cache sentinel that a real key can equal

Read this page before you write a module-level cache, or change the one that feeds the query
editor its types. `schemaTypes.ts` holds a one-entry memo of the generated `.d.ts` string, keyed by
a signature of the schema set. The module derives the signature itself (`schemaSetSignature`), and
the unset key is `null`. Both facts matter.

## The sentinel

With `''` as the unset marker, the trap is a signature that joins names: an empty schema set derives
the same `''`. The first call then reads as a cache hit and returns the empty cached value. Today's
signature is JSON, so an empty set gives `[]`, and the `null` marker is safe with any signature. The
returned string is
registered with Monaco as `ts:filename/schema-types.d.ts` (`useIntellisenseReadiness.ts`), and that lib is the
only declarer of `db`. An empty one underlines the editor's own query with "Cannot find name 'db'".

`dbSchemas` starts empty for reasons that have nothing to do with an empty database. The query is
gated on an available connection and a database name, and a disabled olas subscription has no data
([olas-enabled-detaches](olas-enabled-detaches.md)). So the first editor of a session mounts with
`[]`.

The symptom looks like stale diagnostics, not like a cache bug. `addExtraLib` is global. So as soon
as another tab loads a real schema set, its new lib replaces the empty one for every editor, and a
tab switch "fixes" the error. Monaco re-validates every model on `onDidExtraLibsChange`, so its
diagnostics are not at fault.

The rule: if the key space includes the sentinel, it is not a sentinel. `''`, `0`, `-1` and `{}`
are values a caller can produce. `null`, with the key typed `string | null`, cannot collide. The
same applies to `hasCachedSchemaTypes()`.

The empty input also needs a correct answer: `generateSchemaTypes([])` emits `declare const db`
with the generic `collection<T>(name: string)` shape and the `DbCollectionShorthand` index
signature. A cache may decide performance, never whether a declaration exists.

## The key must cover what the generator reads

A signature of top-level `name` and `types` alone is too narrow. `generateSchemaTypes` also reads
optionality (`isKnownSparse` in `src/shared/schemaSummary.ts`, from `count`, `sampleSize`,
`present` and `eligible`) and the whole `nested` subtree, and `collectFieldPaths` walks it again
for the `Filter` type. With a narrow key, a re-analysis at another sample size keeps the key, and
the editor keeps the old types with no error.

A correct `useMemo` dependency array does not help: it only makes the memo re-run, and the cache
below it is keyed on less than the memo depends on.

The rule: derive a cache key next to the code that consumes it, never at the call site. A caller
cannot see which fields the generator reads, and a too-narrow key looks exactly like a cache hit.

## How to test it

- Reset the module first. The initial state of the cache is the whole sentinel bug, and a test
  that runs after other cases cannot see it.
- Do not pass a synthetic key or rebuild the derivation in the test. Call
  `getCachedSchemaTypes(dbSchemas)` with pairs of schema sets that differ only in a nested
  subfield, in a `count` or in `sampleSize`, and assert on the generated output.

The cases are in `src/renderer/editor/mongodb/__tests__/schemaTypes.client.test.ts`.
