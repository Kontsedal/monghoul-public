---
title: MongoDB completion in the query editor and the stage editor
type: module
covers:
  - src/renderer/editor/mongodb/completion/queryCompletions.ts @acfb762e2a63
  - src/renderer/editor/mongodb/completion/query/queryCursor.ts @5716511c17a1
  - src/renderer/editor/mongodb/completion/query/stringCompletions.ts @d252fa080c6e
  - src/renderer/editor/mongodb/completion/query/operatorCompletions.ts @07e4f6230a66
  - src/renderer/editor/mongodb/completion/query/keyCompletions.ts @9af4bf7c6365
  - src/renderer/editor/mongodb/completion/query/priorStageFields.ts @6e2d97b043b6
  - src/renderer/editor/mongodb/completion/stageCompletions.ts @2e4bf615aa85
  - src/renderer/editor/mongodb/completion/stage/stageCursor.ts @c1e31afbbd27
  - src/renderer/editor/mongodb/completion/stage/stageCodeCompletions.ts @dc9efc09aed9
  - src/renderer/editor/mongodb/completion/stage/stageInStringCompletions.ts @0d71377d0225
  - src/renderer/editor/mongodb/completion/stageFieldCompletions.ts @e855654946ba
  - src/renderer/editor/mongodb/completion/stageStringCompletions.ts @f78817165708
  - src/renderer/editor/mongodb/completion/completionHelpers.ts @e0a0e4d156c8
  - src/renderer/editor/mongodb/parse/documentScan.ts @be62cfdba777
  - src/renderer/editor/mongodb/parse/analyzeQuery.ts @1c416c9b2923
  - src/renderer/editor/mongodb/parse/analyzeStageBody.ts @a9bb4f788140
  - src/renderer/editor/mongodb/parse/astWalkers.ts @d32ee7b27398
  - src/renderer/editor/mongodb/completion/resolvePosition.ts @33e81a96599f
  - src/renderer/editor/mongodb/completion/stageBodyPosition.ts @121795a3ecd5
  - src/renderer/editor/mongodb/completion/positionTypes.ts @666ed0b8e4ac
  - src/renderer/editor/mongodb/completion/positionFamilies.ts @90d207109675
  - src/renderer/editor/mongodb/completion/stageConstraints.ts @5cbf76abdf60
  - src/renderer/editor/mongodb/completion/operatorContexts.ts @8c887a712584
  - src/renderer/editor/mongodb/operatorSchemas/index.ts @d8f3d7b7ea91
  - src/renderer/editor/mongodb/completion/stringValueContexts.ts @96c580aa00c9
  - src/renderer/editor/mongodb/completion/fieldPathCompletions.ts @1bce93aa202a
  - src/renderer/editor/mongodb/completion/fieldPaths.ts @fcf95d620fc1
  - src/renderer/editor/mongodb/completion/identifierCompletions.ts @f46375e53955
  - src/renderer/editor/mongodb/completion/relationshipCompletions.ts @e5104e87dc4f
  - src/renderer/editor/mongodb/completion/completionDatasets.ts @a9a2c7596e08
  - src/renderer/editor/mongodb/completion/completionItems.ts @7db8c1a7dbb8
  - src/renderer/editor/mongodb/mongoSnippets/index.ts @4b4792b5a785
  - src/renderer/features/mongodbQuery/aggregationBuilder/stageDefinitions.ts @8e4b06458a75
edges:
  - {type: uses, target: editor.md}
  - {type: related, target: editor-types.md}
  - {type: related, target: database-map.md}
  - {type: tested-by, target: ../../src/renderer/editor/mongodb/completion/__tests__/completionRouting.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/mongodb/completion/__tests__/stageCompletionProvider.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/mongodb/completion/__tests__/everydayCompletions.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/mongodb/completion/__tests__/resolverShadow.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/mongodb/__tests__/operatorCoverage.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/mongodb/operatorSchemas/__tests__/operatorSchemas.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/mongodb/completion/__tests__/completionHelpers.client.test.ts}
last_verified: 2026-12-23
confidence: high
---

# MongoDB completion

This page covers the completion lists of the MongoDB query editor and the stage editor: where the
cursor is, which operator families, option keys, fields and string values it offers. What
TypeScript completes from the injected types is on [editor-types](editor-types.md). The Monaco
layer around both editors is on [editor](editor.md).

The trap: two providers, `queryCompletions.ts` and `stageCompletions.ts`, render one surface. A
rule changed in one of them only makes the two editors disagree. The usual symptom is an empty
list, and a test that checks only what is offered does not see it.

## Where the code is

| File | What it holds |
|---|---|
| `queryCompletions.ts` | The query editor's provider: the context, and the order of its phases. |
| `query/operatorCompletions.ts` | Its operators and stages: after `$`, at a brace, in a value position. |
| `query/stringCompletions.ts` | What it offers in a string: names, `$$` variables, option and enum values. |
| `query/keyCompletions.ts` | The keys of an options document and of an operator's body. |
| `query/priorStageFields.ts` | The fields the earlier stages of a pipeline leave. |
| `stageCompletions.ts` | The stage editor's provider: `editorContextMap`, `ensureGlobalProvider` and the order of its phases. |
| `stage/stageCodeCompletions.ts` | Its operators, body keys, literals and constructors, outside a string. |
| `stage/stageInStringCompletions.ts` | What it offers in a string: `$$` variables, option and enum values, collection names. |
| `stageFieldCompletions.ts` | The stage editor's field names and field references. |
| `stageStringCompletions.ts` | The string values that depend on the stage, such as `$lookup.from`, for both providers. |
| `parse/documentScan.ts` | `scanDocument` and `codeOnly`: the one lexical pass. No MongoDB knowledge. |
| `completionHelpers.ts` | Where the cursor is in a MongoDB document: key paths, the operator chain, the stage level. |
| `parse/analyzeQuery.ts` | One `acorn-loose` parse for the query editor: method, argument, stage, collection, prior stages. |
| `resolvePosition.ts`, `stageBodyPosition.ts` | `resolvePosition`: which position the cursor is in, for both editors. |
| `positionTypes.ts` | The contract: `PositionKind`, `ResolvedPosition`, `PositionRoot`. Declarations only. |
| `positionFamilies.ts` | `familiesFor`: what a resolved position takes. |
| `stageConstraints.ts` | `StageConstraints` and `subPipelineConstraints`: what narrows the stage list. |
| `operatorContexts.ts` | Which families each stage takes: `ACCUMULATOR_PATHS`, `SUB_PIPELINE_ONLY`, `ARRAY_MODIFIERS`. |
| `operatorSchemas/` | The option keys inside each operator's body, one file a family. |
| `stringValueContexts.ts` | The closed string set at a key, and `enumFieldAt`. |
| `fieldPathCompletions.ts` | Field paths at a key or in a string: `keyFieldPaths`, `takesDottedKeys`. |
| `mongoSnippets/` | The snippets of each operator, stage and method, one file a family. |
| `identifierCompletions.ts` | The word-triggered phase: `ISODate`, `new Date`, the shell constructors. |
| `relationshipCompletions.ts` | What the Database Map adds to `$lookup`. |

The paths in the table are under `src/renderer/editor/mongodb/`, in `completion/` unless the table
names a folder.

## How a request is answered

- The query editor's provider calls `analyzeQuery` for the context. The stage editor's provider
  reads its stage operator from `editorContextMap`, because its document is a bare `{ … }` with
  no `aggregate()` call to read.
- Both call `resolvePosition(text, root)`, then `familiesFor(resolved)`. The root is
  `{kind: 'query-document', ctx}` or `{kind: 'stage-body', stageOperator}`. It is the one thing
  that the two editors do not share.
- A gate decides whether to fire and which range to replace. It does not decide what is valid.
- The resolver does not decide ranking, insert text, snippet ranges, field paths or schema keys.
- A cursor inside a comment, or in a string that opened on an earlier line, gets no list.
- `src/renderer/editor/README.md` lists the query editor's phases in their order.

## The lexical scan

- `scanDocument()` is the one forward pass over the text before the cursor. It gives the open
  brackets with `(` included, the open string, whether the text ends in a comment, and the spans
  that are not code.
- It skips strings, template literals, comments and regex literals. A scanner that skips one kind
  and not another is wrong in the direction that no test checks, and that direction returns an
  empty list.
- A `/` starts a regex after the punctuation in `REGEX_MAY_FOLLOW`, after a whole-word keyword in
  `REGEX_MAY_FOLLOW_KEYWORD`, so `myreturn/2` stays a division.
- After a `)`, the scan walks back to the matching `(`. A regex follows only the head of a control
  statement (`REGEX_MAY_FOLLOW_PAREN_OF`), because `(a + b) / 2` is a division.
- `codeOnly()` blanks comments, regexes and string values. A string followed by `:` stays
  readable, because a quoted key is the same key as a bare one, as in pasted EJSON.
- A rule that searches the text for a key name uses `codeOnly()` and not the raw text. A `from`
  in a comment or a `$out` in a string then does not count.
- `openBracketStack` leaves out `(`, because `ISODate( | )` inside `$dateAdd` is still in its
  body. `isAtPipelineStageLevel` and `enclosingKeyChain` read the stack with `(`.

## The position resolver

- `PositionKind` gives one kind for each position: `pipeline-stage`, `query-predicate`,
  `expression`, `accumulator-slot`, `update-document`, `sort-direction`, `projection`,
  `no-operators`, `index-key` and `unknown`. Precedence is decided there one time, and not by the
  order of branches.
- `ResolvedPosition` adds flags that narrow a kind, such as `windowOperators`,
  `aggregationPredicate`, `vectorPreFilter`, `arrayModifiers`, `eachOnly`, `sortMeta`,
  `optionKeys` and `dottedKeys`.
- A `pipeline-stage` carries `StageConstraints`, so `familiesFor` is a function. The constraints
  include an update pipeline, a change stream, a view pipeline, the first stage, a collection or a
  database, and a stage after a final stage.
- `subPipelineConstraints()` builds a sub-pipeline's constraints for both editors. A `$lookup`
  whose `from` names a collection is on a collection, also in the stage editor.
- The resolver uses the helpers that already answer each structural question:
  `isAtPipelineStageLevel`, `stageBodyPath`, `enclosingKeyChain`, `enclosingOperatorChain` and
  `isFirstElementOfArray`. Do not add a lexical guess beside them.
- `insideExpr` is a parameter of `resolveInPipeline`, so `$expr` wins over a predicate slot.
- A renderer asks what the position offers, and not which kinds it knows. A gate that lists kinds
  is a second, shorter copy of the families table, and the kinds it leaves out offer nothing.
- A `{` path and a `$` path to the same family offer the same list.

## Scope comes from the operator chain

- `enclosingOperatorChain()` gives the operators that are open at the cursor, from the bracket scan.
  A regex over the text before the cursor cannot tell an open operator from a closed one. A closed
  `$expr` or `$convert` would then change the list for each field after it.
- `isAtPipelineStageLevel` needs two things. The cursor is in a `{` whose parent is an array, and
  that array is a pipeline. `ctx.inPipeline` is no answer here. It is true anywhere in the pipeline
  array, also inside a `$group` accumulator body.
- An array is a pipeline when it is a call argument or the value of a pipeline key such as
  `pipeline` or `whenMatched`. A user-named pipeline in `$facet` or a fusion stage is one too,
  and `PIPELINE_PATHS` lists these paths.
- An options document's pipeline must be an array at a path that the call declares
  (`isCallPipelineKey`). A field named `pipeline` inside a validator is a field.
- The completion follows the Node driver, whose signature is `aggregate(pipeline?, options?)`. A
  `{` that is a direct call argument is the options document. The mongosh form
  `aggregate(stage, stage)` throws in the sandbox, so it gets no stage list.

## Position is a key path

| Question | Root | Rule |
|---|---|---|
| Is this array a pipeline? | The nearest enclosing operator | The path matches a `PIPELINE_PATHS` entry, such as `$lookup` with `['pipeline']` or `$facet` with `['*']`. |
| Is an accumulator valid here? | The current stage | The path is an `ACCUMULATOR_PATHS` prefix plus one user-named segment. |
| Which closed value set applies? | The whole key chain | The nearest name that an owner list claims. |
| Which keys does this body have? | The nearest enclosing operator | `operatorFieldsAt` walks the path, and skips one segment after a `dynamicKeys` field. |

- Depth matters. `{ $group: { | } }` is where a field name goes, and `{ $group: { total: { | } } }`
  is where its accumulator goes. A path one segment too short is a key position.
- `pendingValueKey` tells a started value from a key. `sortBy: |` and `sortBy: { |` have the same
  path, and they take a direction and a field name. A rule about a value position needs it.
- `operatorKeyPath` stops at the nearest operator. `$add` inside `$bucket.groupBy` is inside
  `$add` first, so the path does not read as `$bucket`'s.

## An empty answer has a reason

- `operatorFieldsAt` returns `[]` for different reasons, and the reason is part of the answer. A
  bare `.length > 0` on it is a bug.
- `isDynamicKeyMapAt` is true where the user names the keys, such as `$lookup.let`,
  `$bucket.output` and `$setWindowFields.sortBy`. No operator belongs there.
- `isEmptyDocumentAt` is true for a document described as empty, such as `$collStats`'s
  `count: {}`. Nothing belongs there.
- `takesNothing` is set by the resolver for a position that takes no operator and no field: an
  empty document, and a pipeline element after `$out`.
- `no-operators` is another claim. Most of those positions take the user's fields, such as
  `insertOne`'s document.

## The schema fields

- Both providers end with a fallback that lists the fields. It fires only at a key position
  (`isAtKeyPosition`) and only when `takesNothing` is not set. With no test, it would put the schema
  in a `.limit()` argument, a plain JavaScript line and an update document's top level.
- The typed word is read off the line, because Monaco's `getWordUntilPosition` stops at a dot.
  `{ shipping.| }` then answers with the keys under `shipping`.
- `enclosingDocumentPath` reads a sub-document that the user already opened, so
  `insertOne({ shipping: { | } })` offers `city`. It holds only when the prefix matches a known
  path, so a computed `$project` field resolves to nothing.
- Each site that lists fields filters them by level with `filterFieldsByLevel`. A site that lists
  each path gives a second list at the same cursor. The field name of `distinct()` is the
  exception: it lists each path, nested ones after the top level.
- A collection name, a field path or a field reference that a completion inserts into a string the
  user is typing goes through `nameInString` (`src/shared/snippetPlaceholder.ts`). Some names get the
  snippet placeholder's string escape: a name with a quote, a backslash, a control character, a line
  separator, a lone surrogate or `${`. The escape holds in a `'`, `"` or template string. Any other
  name goes in as it is. `src/renderer/editor/mongodb/completion/__tests__/inStringNames.client.test.ts` reads each one back.
- The stage editor writes a key that is not an identifier in quotes. `shipping.city: 1` bare is a
  syntax error, and the stage does not run.

## Dotted keys in a filter

- `takesDottedKeys(resolved)` is true at a `query-predicate` position and at a key of a `$sort`
  or `$project` body's root (`dottedKeys`). A nested document's keys are relative to it.
- `keyFieldPaths` returns the paths of one level. With a word typed at a dotted key, it also
  returns the deeper paths, and the providers rank them after the level.
- An empty word gets one level and the flag `incomplete`. Monaco filters a complete list with no
  new request, so with no flag a list opened by `{` stays at the first level.
- The query editor's fallback answers nothing at a typed collection's filter (`inTypedFilter`),
  because TypeScript offers each field of `<Name>Filter` there. Monaco does not merge two
  providers' items, so each field would show two times.
- A typed filter is the call's own `{`, or an element of its `$and`, `$or` or `$nor`. On
  `db.getCollection('name')`, in a sub-document and after an unquoted dot, the fallback answers.

## String values

- `enumFieldAt` gives the field whose known values belong in a string. A plain key is the field.
  A key in `ENUM_PROPAGATING_OPERATORS` (`$eq`, `$ne`, `$in`, `$nin`, `$all`) gives the field that
  the AST found one level up. Another `$` key gives null.
- `enumFieldAt` reads the key with `detectPropertyKey` over the whole text, so a key on an
  earlier line counts. Both providers call it.
- A key that names a collection, such as `$lookup.from`, offers the collection list only in the
  stages that give the key that meaning. `{ $project: { from: "|" } }` is a field.
- `stringValueContexts.ts` maps a key to its closed set, such as merge behaviours, granularities,
  date units and BSON types.

## The two editors must agree

- `stageCompletionProvider.client.test.ts` compares the operator names of the two editors at each stage
  and inside a sub-pipeline. If you change a routing rule in one provider, it fails until you
  change the other.
- `everydayCompletions.client.test.ts` compares ordinary stage positions with a real schema loaded. It
  also compares field paths, which the operator comparison does not see.
- `resolverShadow.client.test.ts` checks that the query provider renders `familiesFor(resolved)` and
  adds or hides no family.
- `completionRouting.client.test.ts` holds negative cases: the families that must not appear.
- A probe with an empty dataset sees no schema-driven rule. Test a field rule with a schema.

## The inner keys of an operator

- TypeScript completes a stage body only in the query editor, from `PipelineStage`. Each
  expression position in the injected `.d.ts` is `any`, and the stage editor gets no MongoDB types.
- `operatorSchemas/` gives the keys inside each operator's body to both providers, through
  `findEnclosingOperator()`. It is a table and not a type, because a narrow type would reject
  valid shell-style code.
- `operatorSchemas.client.test.ts` checks the table against `PipelineStage`, `AccumulatorOperators` and
  `WindowOperators`. It fails if an operator gains a keyed body in the snippets and no schema.

## Three descriptions that must agree

- The editor describes MongoDB in three hand-written places. `mongoSnippets/` says what is
  offered, and `mongodbTypesTemplate.ts` with `schemaTypes.ts` says what type-checks. The
  aggregation builder's `stageDefinitions.ts`, in
  `src/renderer/features/mongodbQuery/aggregationBuilder/`, says what the builder can insert.
- A missing operator fails no test and no type. `operatorCoverage.client.test.ts` holds the three to a
  copy of the MongoDB 8.x reference and to each other.
- Each family in `mongoSnippets/` owns a `sortText` prefix, so the everyday operators sort first.
- A set built from a documentation summary is a guess. Read the manual's table, and where it
  gives no closed set, file the question and do not narrow on inference.

## The Database Map hints

- `relationshipCompletions.ts` ranks the `from`, `localField` and `foreignField` lists by the
  map's relationships, and adds one `$lookup` snippet for each relationship at a stage position.
- It builds no list of its own. With no hints, each function returns at once and the list is
  what it was with no map.
- `hintsHold` turns the hints off after a stage that reshapes the documents, and inside a
  sub-pipeline. Only the stages in `FIELD_PRESERVING` keep the hints.

## How to change the common things

- **Add an operator or a stage.** Add it to the reference list in `operatorCoverage.client.test.ts` and
  see the test fail. Add its snippet to the family file in `mongoSnippets/`, its declaration to
  `mongodbTypesTemplate.ts`, and a stage to `stageDefinitions.ts`.
- **Give an operator its inner keys.** Add the entry to its family file in `operatorSchemas/`.
  Mark a user-named map with `dynamicKeys` and an empty document with `emptyDocument`.
- **Change what a position offers.** Change `resolvePosition` or `familiesFor`, not a gate. Add a
  negative case to `completionRouting.client.test.ts` and a parity case to
  `stageCompletionProvider.client.test.ts`.
- **Add a closed string set.** Add the list to `mongoSnippets/stringValues.ts` and its key to
  `stringValueContexts.ts`.

## Positions that offer nothing on purpose

- `$listSessions.users` and `$listLocalSessions.users` take an array of `{ user, db }`, so `users: { |
  }` is not a real cursor. `$geometry.crs` is a GeoJSON reference document that users do not write
  by hand.

## Related

- [editor](editor.md): the Monaco layer and the map of the editor pages
- [editor-types](editor-types.md): what TypeScript completes and checks
- [database-map](database-map.md): the relationships behind the `$lookup` hints
- [postgresql-runs-completion](postgresql-runs-completion.md): SQL completion
- [query](query.md): the sandbox that runs the code
