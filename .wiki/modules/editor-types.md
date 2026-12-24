---
title: The injected types of the query editor (the .d.ts, the schema types and the result types)
type: module
covers:
  - src/renderer/editor/mongodb/typescriptDefaults.ts @357604392bfc
  - src/renderer/editor/mongodb/injectedTypes.ts @eca35fddb984
  - src/renderer/editor/mongodb/mongodbTypesTemplate.ts @eb8a4a4c3f8e
  - src/renderer/editor/mongodb/schemaTypes.ts @52c60cc10b6c
  - src/renderer/editor/mongodb/pipelineTypes.ts @63b3def93460
  - src/renderer/editor/mongodb/parse/stageFields.ts @8d208ccc2983
  - src/renderer/editor/mongodb/queryEditor.tsx @6783d1b311ee
  - src/renderer/editor/mongodb/useIntellisenseReadiness.ts @68e9b4f37762
  - src/shared/providers/mongodb/mongoDriverOptions.ts @13e512eb1cb0
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxy.ts @2410bf474fb9
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyShell.ts @ee8863ffbce1
  - src/sidecar/providers/mongodb/script/worker/scriptSurface.ts @305be30159b6
  - src/sidecar/providers/mongodb/script/sandboxGlobals.ts @1790b0cdc6b2
  - vite.config.ts @04af1035ded1
edges:
  - {type: uses, target: editor.md}
  - {type: related, target: editor-completion.md}
  - {type: related, target: query.md}
  - {type: related, target: ../pitfalls/a-sentinel-a-real-key-can-equal.md}
  - {type: related, target: ../pitfalls/a-declaration-and-its-runtime-drift-both-ways.md}
  - {type: tested-by, target: ../../src/renderer/editor/mongodb/__tests__/injectedTypes.typecheck.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/mongodb/__tests__/schemaTypes.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/mongodb/__tests__/mongoDriverOptions.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The injected types

This page covers the TypeScript declarations that Monaco's worker reads for the query editor. They
are the sandbox's globals, the MongoDB template, the per-collection schema types, and the result
types of a projection and a pipeline. The completion lists that the app builds itself are on
[editor-completion](editor-completion.md).

The trap: the injected `.d.ts` is a string. A syntax error in it fails no build, and each
completion in each tab silently becomes `any`. Run `injectedTypes.typecheck.client.test.ts` after each
change to the template, the schema types or the fold.

## Where the code is

| File | What it holds |
|---|---|
| `typescriptDefaults.ts` | `configureTypeScriptCompiler` and `registerSandboxTypeLibraries`. |
| `injectedTypes.ts` | The sandbox's globals, the BSON aliases, the web globals, and `buildInjectedTypeFiles`. |
| `mongodbTypesTemplate.ts` | `MONGODB_TYPES_TEMPLATE`: `Collection<T>`, cursors, `Filter<T>`, `PipelineStage`, `ProjectedDoc`. |
| `schemaTypes.ts` | `generateSchemaTypes` and `getCachedSchemaTypes`: the per-collection types and `db`. |
| `pipelineTypes.ts` | `aggregateSignature` and `PIPELINE_FOLD_TYPES`: what a pipeline returns. |
| `parse/stageFields.ts` | The same stage table at run time, for the fields of later stages. |
| `src/shared/providers/mongodb/mongoDriverOptions.ts` | The option keys of each driver method, for the completion and the sandbox. |
| `src/sidecar/providers/mongodb/script/dbProxy/dbProxy.ts` | The sandbox's `db`. |
| `src/sidecar/providers/mongodb/script/dbProxy/dbProxyShell.ts` | `SHELL_DB_HELPERS`: the mongosh helpers of `db`. |
| `src/sidecar/providers/mongodb/script/worker/scriptSurface.ts` | The names a script may call on `db`, a collection, a cursor and `db.admin()`. |
| `src/sidecar/providers/mongodb/script/sandboxGlobals.ts` | `getShellGlobals`: the other globals of the sandbox. |

The editor paths in the table are under `src/renderer/editor/`.

## What the TypeScript worker sees

- The query editor uses the `typescript` language. Monaco keeps its options and libraries per
  language, so each query editor shares them. A second `addExtraLib` with the same filename
  replaces the library.
- `queryEditor.tsx` calls `configureTypeScriptCompiler` and `registerSandboxTypeLibraries` when
  an editor mounts. `useIntellisenseReadiness.ts` registers the schema types and asks the worker
  when it has read them, which the badge over the editor shows.
- The ambient blocks of `injectedTypes.ts` register synchronously. The package types of faker,
  luxon, dayjs, lodash, zod and bson arrive later from `buildInjectedTypeFiles`, and the editor
  works before they land.
- Those package types come from `virtual:editor-injected-types`, which `editorTypesPlugin` in
  `vite.config.ts` builds from `node_modules`. They are large, so they load as a chunk of their own.
- `MONGODB_TYPES_TEMPLATE` registers as `ts:filename/mongodb.d.ts`, and the schema types as
  `ts:filename/schema-types.d.ts`.
- `lib` is `es2020` alone. The `webworker` lib would put the whole worker scope into each key
  completion, so `SANDBOX_WEB_GLOBALS_TYPES` declares the web globals that the sandbox passes.
- `diagnosticCodesToIgnore` drops 1108, because the code runs inside an async function, so a
  top-level `return` is valid. It drops 2451 and 2300, because each tab is a global script but
  each query runs in its own sandbox. It also drops 80007, 1375 and 1378.
- The stage editor uses the `javascript` language with `noLib`, and gets no MongoDB types.

## Who declares `db`

- `schemaTypes.ts` declares `db`. The template declares only the types that `db` is made of.
  Therefore an empty schema-types string means no `db` at all: see
  [a-sentinel-a-real-key-can-equal](../pitfalls/a-sentinel-a-real-key-can-equal.md).
- `generateSchemaTypes` writes `<Name>Doc`, `<Name>Filter` and `<Name>Collection` for each
  collection, and `declare const db` with one overload a collection.
- `db.collection('orders')` resolves to the generated `OrdersCollection` and not to `Collection<T>`.
  Therefore a change to the template's `Collection<T>` alone changes nothing a user sees.
- Each generated `Doc` has `[key: string]: any`, because the schema comes from a sample.
- `DbCollectionShorthand` types an unlisted name as `Collection<any>`. `db.getCollection('name')`
  is also `Collection<any>`.
- `<Name>Filter` writes each dotted path as a quoted key, so TypeScript completes `payment.method`
  in a typed `find` filter.
- `getCachedSchemaTypes` keeps one string, the last one built, for all query editors. It derives
  its key from the whole schema set, sample size and counts included. The unset key is `null`,
  because an empty schema set derives a real key.

## The declarations follow the driver

- The `.d.ts` describes the Node driver that the sandbox runs, not mongosh. A declaration with no
  runtime is a completion that throws. A runtime member with no declaration is valid code with a
  red underline. See
  [a-declaration-and-its-runtime-drift-both-ways](../pitfalls/a-declaration-and-its-runtime-drift-both-ways.md).
- `schemaTypes.ts` declares the shell helpers that `SHELL_DB_HELPERS` in `dbProxyShell.ts` implements:
  `getCollection`, `getSiblingDB`, `getCollectionNames`, `getCollectionInfos`, `runCommand`,
  `adminCommand`, `version` and `getName`. It also declares the driver's own `Db` members.
- The script runs in a worker, whose `db` is a stand-in. It knows only the names in
  `scriptSurface.ts`: `DB_SHELL_HELPERS` for the shell helpers, `COLLECTION_METHODS`,
  `DB_DRIVER_METHODS` and the cursor lists for the driver. It answers a collection for another name on `db`.
- A helper that waits on the server returns a `Promise`, because the sandbox cannot block as
  mongosh does. The user writes `await`.
- The other globals come from `getShellGlobals()`. After a change to `sandboxGlobals.ts`, restart
  `bun run dev`, because the sidecar does not reload. See
  [tauri-dev-does-not-restart-the-sidecar](../pitfalls/tauri-dev-does-not-restart-the-sidecar.md).

## The second argument of `find`

- The second argument of `find` is an options document. The sandbox refuses
  `find(filter, projection)` with a message that names `{ projection: … }` and `.project()`
  (`assertNotAShellProjection` in `dbProxy/shellProjection.ts`). The driver ignores a projection
  there, so a query pasted from mongosh would return each field.
- The completion offers the driver's option keys there (`optionKeys`, from `driverOptionsFor`).
  The sandbox's check imports `FIND_OPTION_NAMES` from the same file, so the two cannot differ.
- The template's option interfaces stay hand-written, because they need real types.
  `mongoDriverOptions.client.test.ts` holds them to the table.

## Projection types

- `find` and `findOne` take `const O extends FindOptions<T>`, and the `findOneAnd*` methods take
  `const O extends FindOneAndModifyOptions<T>`. Each gives `ProjectedDoc<T, ProjectionOf<O>>`. The
  cursor's `project<const P>` does the same.
- The derivation errs toward the whole document. A field dropped by mistake is a red underline on
  valid code, and a field kept by mistake is only a needless suggestion.
- An inclusion projection keeps the named keys and `_id`, unless `_id` is excluded. A key that the
  schema does not know stays as `any`.
- An exclusion projection keeps the index signature, so the excluded field reads as `any`.
- A projection with a dotted key gives the whole document, because it returns a nested shape.

## Pipeline result types

- `aggregateSignature()` is the one declaration of `aggregate`. The template's `Collection<T>`,
  each generated `<Name>Collection` and `db.aggregate` call it. `db.aggregate` folds from `any`.
- Three parts of the signature are needed. `const P` keeps the `0` and `1` of a `$project`.
  `readonly PipelineStage[]` lets the `const` parameter infer a tuple.
- The third part is the mapped type `{ readonly [K in keyof P]: P[K] & PipelineStage }` on the
  parameter. With `pipeline?: P`, the element gets no contextual type, and `aggregate([{ | }])`
  offers global names in place of the stages.
- The wrong spellings type-check and derive the right result. Therefore the test asserts
  `getCompletionsAtPosition`, and not only the diagnostics.
- An intersection on one object parameter keeps the contextual type. The cursor's
  `addStage<const S>(stage: S & PipelineStage)` and `lookup` need no mapped type.
- A pipeline that is not a literal tuple, such as a variable, gives the source document.

| Stages | What the fold does |
|---|---|
| `$project`, `$group`, `$replaceRoot`, `$replaceWith`, `$facet`, `$bucket`, `$bucketAuto`, `$sortByCount`, `$count` | Give a new, closed shape. |
| `$addFields`, `$set`, `$setWindowFields`, `$lookup`, `$graphLookup`, `$unwind`, `$geoNear` | Add the keys the stage writes. |
| `$unset` | Removes its keys. |
| `$documents`, `$collStats`, `$indexStats`, `$currentOp`, `$listSessions`, `$searchMeta` | Give an open index signature, because the stage supplies its own input. |
| `$unionWith` | Opens the key set again. |
| Each other stage | Passes the shape through, also a stage that MongoDB adds later. |

- Pass-through is safe only while the shape is open. After a `$group` the shape is closed, so a
  stage that replaces the document must not pass it through.
- `ExpressionShape` reads `$replaceRoot`'s `newRoot` and `$group`'s `_id`. A `'$field'` gives the
  field's type, and a document with no `$` key gives its keys. `{ $year: … }` gives `any`.
- A `$`-prefixed key tells an expression from a document. Without that test,
  `{ $mergeObjects: [ … ] }` would give a closed type with one useless field.
- `$sum`, `$avg`, `$count` and the standard deviations give `number`. `$push`, `$addToSet` and
  the N-valued accumulators give arrays. Each other value stays `any`.
- The stage table is a copy of `parse/stageFields.ts`. The test asserts that the two agree stage
  by stage, sub-keys such as `_id.year` included.
- Most of the fold's cost is fixed, for the libraries, and each call site adds a few milliseconds.
  Measure it as the difference of two runs at twenty sites, because one site's cost is smaller than
  the variance of the fixed cost.

## The typecheck harness

- `injectedTypes.typecheck.client.test.ts` compiles the template and the generated schema types with the
  TypeScript that `monaco-editor` bundles, with its `libFileMap`. The repo's own TypeScript is
  another compiler.
- It loads that compiler by an absolute path under
  `node_modules/monaco-editor/esm/vs/languages/features/typescript/lib/`.
- It ignores the same diagnostic codes as `typescriptDefaults.ts`, so a type that checks there
  checks in the app.
- Each case builds a language service, so the file sets a 30-second test timeout.

## How to change the common things

- **Add a driver method.** Follow [how-to-engine](../guides/how-to-engine.md#a-driver-method-in-scripts).
- **Add a shell helper to `db`.** Follow [how-to-engine](../guides/how-to-engine.md#a-shell-helper-on-db).
- **Teach the fold a stage.** Add an arm to `FoldStage` in `pipelineTypes.ts` and the same rule to
  `parse/stageFields.ts`. Add a case to `injectedTypes.typecheck.client.test.ts`.
- **Add a driver option.** Add it to `src/shared/providers/mongodb/mongoDriverOptions.ts` and to the template's
  options interface. `mongoDriverOptions.client.test.ts` fails when the two differ.

## Not built

- The fold does not evaluate aggregation expressions, so `$min: '$total'` stays `any`.
- A dotted projection key does not give a nested shape.

## Related

- [editor](editor.md): the Monaco layer and the map of the editor pages
- [editor-completion](editor-completion.md): the lists that the app builds itself
- [query](query.md): the sandbox that runs the query
