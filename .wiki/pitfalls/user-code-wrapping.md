---
title: Wrapping user query code
type: pitfall
covers:
  - src/sidecar/providers/mongodb/script/worker/compileUserCode.ts @0253d094baa3
  - src/sidecar/providers/mongodb/script/mongoKernel.ts @f704f67ea9cd
edges:
  - {type: uses, target: ../entities/MongoKernel.md}
  - {type: related, target: ../flows/query-execution.md}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/script/worker/__tests__/compileUserCode.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Wrapping user query code

A MongoDB query tab holds JavaScript. Before the sidecar runs that text, it wraps it in a function,
and a wrong wrap can run half of the user's code or change its meaning. Read this page before you
change `compileUserCode`. The sandbox runs the user's query inside an async IIFE. `compileUserCode`
builds that wrap. A naive wrap, `(async () => { return await ${code} })()`, breaks three ways:

- a trailing `//` comment swallows the closing braces, and the query dies with "Unexpected end of
  script";
- a second statement is unreachable, so of two `insertOne` calls on two lines one runs and the
  query reports success;
- a test for `return` such as `/^\s*return\s+/m` misses `const a = 1; return a`, which then takes
  the expression branch and is a syntax error.

## What must hold

1. **The closing braces go on their own line.**
2. **Multi-statement code runs every statement**, so it must be a statement body. The wrap
   therefore has to decide whether the code is one expression.
3. **A trailing `;` stays in expression mode.** `db.collection('x').find();` is one expression, and
   in statement mode it answers `undefined`: an empty result panel for a query that ran.
   `compileUserCode` drops one trailing `;` and retries, only when nothing but whitespace and
   comments follows it. Without that limit, `a();\n(b)` becomes the single call `a()(b)`.
4. **The wrap must not repair the code.** An expression wrap in parentheses adds a `)`, which
   closes a bracket the user left open, so a half-typed `db.collection('x').deleteMany(` runs as
   `deleteMany()` and empties the collection. So the probe is an array literal,
   `(async () => [\n${code}\n][0])()`: a `]` cannot close a `(`, and unbalanced code stays a syntax
   error. The expression wrap runs only after that probe passes.
5. **Do not prepend `return` to the last statement.** For a trailing
   `for (…) { await insertOne(d) }` the loop returns on its first pass. Statement mode with no
   `return` yields `undefined`, which is the documented contract (`../../FEATURES.md` §3.3).

## Do not rely on `vm.Script` to check syntax

The mode decision needs a real parse. Bun 1.5.0 throws a `SyntaxError` from `new vm.Script(source)`,
but a Bun version that compiles the script lazily accepts any text there and fails only at the run.
So the probe uses `vm.compileFunction(source)`, which parses at once, and `vm.Script` only executes. A statement-mode
script is also parsed with `vm.compileFunction` first, so a syntax error is reported at compile
time.

## A statement body awaits nothing for the user

`(async () => { insertOne(a)\n insertOne(b) })()` resolves before either write lands, and a
rejected write goes unhandled. So `createDbProxy` collects every promise a collection method
returns, and `mongoKernel.ts` awaits `settlePending()` after the script resolves, for a tab run, a
preview, an Explain and a generated write. `find` and `aggregate` are exempt: they return a cursor,
which is read separately.
