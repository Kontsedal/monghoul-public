---
title: A declaration and its runtime drift BOTH ways, and only one direction is loud
type: pitfall
covers:
  - src/renderer/editor/mongodb/schemaTypes.ts @52c60cc10b6c
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxy.ts @2410bf474fb9
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyShell.ts @ee8863ffbce1
  - src/renderer/editor/mongodb/mongodbTypesTemplate.ts @eb8a4a4c3f8e
  - src/sidecar/providers/mongodb/script/sandboxGlobals.ts @1790b0cdc6b2
  - src/renderer/editor/mongodb/typescriptDefaults.ts @357604392bfc
edges:
  - {type: related, target: ../modules/editor.md}
  - {type: related, target: ../modules/write-protection.md}
last_verified: 2026-12-22
confidence: high
---

# A declaration and its runtime drift both ways, and only one direction is loud

The editor hand-writes a `.d.ts` that describes a sandbox the sidecar builds separately. Nothing
compiles the two together, because one is a string and the other is a proxy, so they drift. Read
this page before you add or remove a member on either side, or upgrade the driver.

## A declaration with no runtime behind it

Autocomplete offers a member that throws at run time. It does not always fail cleanly:
`dbProxy`'s shell shorthand resolves an unknown property of `db` to `db.collection(prop)`. So a
declared helper that the sandbox does not have returns a `Collection`, and the call then fails as
"not a function". That reads as a broken app and not as an unsupported spelling.

A driver upgrade causes the same drift, because a hand-written `.d.ts` does not notice it. In the
current driver, `Collection.stats()` and `Cursor.noCursorTimeout()` do not exist. `stats()` is on
`Db` only, and `noCursorTimeout` is an `addCursorFlag()` flag.

## A runtime member with no declaration

The query runs, and the editor underlines it as an error. The query editor runs with
`noSemanticValidation: false` (`typescriptDefaults.ts`), and an undeclared member of `db` falls
through `DbCollectionShorthand`'s `[collectionName: string]: Collection<any>` index signature.
TypeScript types the call as a `Collection` and reports TS2349, "this expression is not callable".

This direction is worse. No test sees it, and the user sees a broken editor.

## The rule

A catch-all index signature turns "undeclared" into "declared as the wrong thing". So if a
declaration has one, declare every member of the real object explicitly.

Four lists have to agree: `SHELL_DB_HELPERS` in `dbProxyShell.ts`, `DB_SHELL_HELPERS` in
`src/sidecar/providers/mongodb/script/worker/scriptSurface.ts`, and the `declare const db` block and
`NOT_A_SHORTHAND_COLLECTION` in `schemaTypes.ts`. The script's worker reads the second one.
`src/sidecar/providers/mongodb/script/dbProxy/__tests__/dbShellHelpers.unit.test.ts` pins the
runtime half.

## Both declarations agree, and both are wrong

Two hand-written declarations can agree with each other and not match the library. They are usually
copied from each other, so they fail together, and only the library's release moves either one.

The case to know is `ObjectId()` and `id()`, the shell constructors in `sandboxGlobals.ts`, mirrored
in `mongodbTypesTemplate.ts`. They take no number, because bson throws on one:
`new ObjectId(12345)` gives `BSONError`. `ObjectIdInput` lists what bson accepts, and
`ObjectId.createFromTime(seconds)` makes an id from a timestamp.

An `as any` hides this class of bug, because it silences the compiler's report of the mismatch.
Remove a cast at a boundary and ask the compiler. Do it for each cast in a file you have open.

## Why it is not only an editor problem

The same reconciliation is a security question. Two shell helpers are doors: `runCommand` is
`db.command` under another name, and `getSiblingDB` hands back a second database, which needs its
own write protection. Before you implement a declared but missing member, check what it opens. See
[write protection](../modules/write-protection.md).
