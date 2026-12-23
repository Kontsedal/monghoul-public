---
title: The tRPC transformer carries dates and nothing else, because superjson costs too much per call
type: decision
covers:
  - src/shared/transformer.ts @517656d356ec
edges:
  - {type: related, target: ../modules/shared.md}
last_verified: 2026-12-22
confidence: high
---

# The tRPC transformer carries dates and nothing else, because superjson costs too much per call

`src/shared/transformer.ts` is a small hand-rolled tRPC data transformer that round-trips **only** `Date` instances. The usual choice, `superjson`, handles more types and costs more than this app gains from it.

This page is about the tRPC call. Read it before you return a new kind of value from a procedure. Which BSON types a stored result loses is on
[exact-result-types](../flows/exact-result-types.md).

## What it does

```ts
serialize(value):
  if value instanceof Date → { __date: value.toISOString() }
  if primitive / null / undefined → return as-is
  if Array / Object → recursively map, lazy-copy

deserialize(value):
  if shape is { __date: <ISO string> } and only that key → new Date(...)
  if shape is { __plain: <object> } and only that key → that object, its values deserialized
  else recurse, lazy-copy
```

`serialize` sends an object whose one key is `__date` or `__plain` inside `{ __plain: … }`, so the
other side never reads a document's own `__date` field as a Date.

## Why

- **Bundle size.** superjson would add its own code to the client bundle.
- **Wire overhead.** superjson checks for 10+ non-JSON types (BigInt, Set, Map, RegExp, undefined…) on every value, and builds a separate metadata structure on every request/response.
- **Hot-path matters.** Large EJSON query results (the main MongoDB payloads) are plain JSON, with at most `Date` values to handle. superjson's work on each request would be a real cost there.

## The lazy-copy trick

The traversal returns the **original references unchanged when no Dates are found**. See
`lazyMapArray`:

```ts
function lazyMapArray(arr, fn) {
  let copy = null;
  for (let i = 0; i < arr.length; i++) {
    const mapped = fn(arr[i]);
    if (mapped !== arr[i] && !copy) {
      copy = arr.slice(0, i);   // only now do we allocate
    }
    if (copy) copy.push(mapped);
  }
  return copy ?? arr;            // no allocation if untouched
}
```

So a 100-MB query result with zero Date fields incurs **near-zero allocation overhead**. The recursion still visits every value, but no new arrays/objects are built.

## Why BSON types don't need transforming

The full BSON payload is already encoded as EJSON before it hits tRPC (the query result has `{$oid: ...}`, `{$date: ...}`, `{$numberLong: ...}`, etc. as plain JSON). So `ObjectId`, `Long`, `Decimal128`, etc. are JSON-clean before they reach the transformer. The renderer reconstructs the BSON types from EJSON shape, not from transformer metadata.

Native JS `Date` values are the one type that **isn't** EJSON-coded but appears widely (tRPC return values often have `createdAt: Date`, etc.). That's the gap the transformer fills.

## Trade-offs

- **No support for `BigInt`, `Set`, `Map`, `undefined`-in-objects, `RegExp` at the transformer level.** If a procedure returns one, JSON.stringify silently drops/changes it, and it throws a `TypeError` on a `BigInt`. Use plain types or EJSON in tRPC return values.
- **A document's own `__date` field is escaped, not trusted to be rare.** Query results cross tRPC,
  so without an escape a sub-document `{ __date: "…" }` in a user's data would reach the renderer as
  a Date. The `__plain` wrapper costs one own-key check per object and allocates only for such an
  object. `src/shared/__tests__/transformer.client.test.ts` crosses documents with both keys.

## How to apply

- Do not use superjson for completeness. Its bundle size and its work on each call come with it.
- Don't extend this transformer to handle more types unless there's a measured win. If you need to ship a Set/Map across tRPC, prefer converting to array/object at the boundary.
- BSON values inside MongoDB results — leave them as EJSON. The transformer isn't the right layer.

## Related

- [modules/shared](../modules/shared.md) — where the file lives.
- [decisions/trpc-over-http-not-tauri-ipc](trpc-over-http-not-tauri-ipc.md) — why the two sides talk
  over HTTP.
