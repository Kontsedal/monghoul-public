# Editor Module

Monaco-based code editors for MongoDB queries and aggregation stages with context-aware autocomplete, schema-driven field suggestions, and AST-based code analysis.

## Directory Structure

```
editor/
├── lazy.tsx                  # Every Monaco surface behind a dynamic import, and the preload
├── useMonacoEditor.ts        # Shared hook for Monaco init, theme registration, fonts
├── monacoViewer.tsx          # Read-only Monaco instance for syntax-highlighted display
├── codePreviewPanel.tsx      # Read-only panel showing generated aggregation code
├── formatButton.tsx          # The editor's floating Format button
├── formatCode.ts             # Prettier-based code formatting with method chain breaking
├── displayFormat.ts          # The layout of stored code for reading, by engine
├── contentHeight.ts          # Reports an editor's content height after its first real layout
├── codeStore.ts              # In-memory store for current editor code per tab
├── editorModeStore.ts        # Per-tab code/builder mode toggle store
├── revealStore.ts            # Who can move a tab's editor viewport, by tab id
├── widgetEscapeClaim.ts      # Escape closes an open Monaco widget before the modal
│
├── mongodb/                  # The MongoDB query and stage editors
│   ├── queryEditor.tsx       # Full query editor with multi-phase completion provider
│   ├── useEditorReveal.ts, useIntellisenseReadiness.ts, intellisenseBadge.tsx  # Parts of the query editor
│   ├── stageEditor.tsx       # Aggregation stage editor with stage-scoped completions
│   ├── queryEditorState.ts   # The selection of each query editor in this window
│   ├── typescriptDefaults.ts # The query editor's global TypeScript setup
│   ├── injectedTypes.ts      # Builds the virtual FS that Monaco's TS worker uses for autocomplete
│   ├── mongodbTypesTemplate.ts  # Hand-written MongoDB/shell `.d.ts` template
│   ├── pipelineTypes.ts      # The type a pipeline returns
│   ├── schemaTypes.ts        # generateSchemaTypes: per-collection types from the sidecar schema
│   ├── types.ts              # DbSchema, IndexInfo type definitions
│   ├── completion/           # The completion phases, their datasets and positions
│   │   ├── queryCompletions.ts, stageCompletions.ts  # The query and stage providers' phases
│   │   ├── query/                   # The query provider's phases, one file a kind of position
│   │   ├── completionHelpers.ts     # Cursor-line utilities (string detection, operator matching, snippets)
│   │   ├── operatorContexts.ts      # Which operator families are valid in which stage
│   │   ├── stringValueContexts.ts   # Which closed set of strings is legal at `"<key>": "|"`
│   │   ├── identifierCompletions.ts # ISODate / new Date / shell constructors
│   │   └── fieldPaths.ts, resolvePosition.ts and the rest
│   ├── mongoSnippets/        # Snippet templates, one file per operator family (see its index.ts)
│   ├── operatorSchemas/      # The KEYS inside each operator's body: the inner autocomplete
│   └── parse/                # AST-based code analysis (acorn-loose)
│       ├── parseToAst.ts     # acorn-loose wrapper: parseFullText(), parseExpression()
│       ├── astWalkers.ts     # AST traversal: node lookup, ancestor walking, callee resolution
│       ├── analyzeQuery.ts   # One-call context detection for QueryEditor
│       ├── analyzeStageBody.ts  # Lighter analysis for StageEditor
│       ├── documentScan.ts   # One lexical pass over the text before the cursor
│       ├── stageFields.ts    # Stage output field extraction, pipeline accumulation
│       ├── variableExtractor.ts  # $$variable extraction from $let/$lookup/$map/$filter/$reduce
│       ├── extractReferencedCollections.ts  # Collection name detection for auto schema analysis
│       ├── types.ts          # QueryAnalysis, StageOutputFields, ExtractedVariable, etc.
│       └── index.ts          # Public re-exports
│
├── sql/                      # The SQL editor, its completion, hover and edits
│   └── functions/            # The SQL functions of each engine and their signatures
└── redis/                    # The Redis editor, its language and its completion
```

## Architecture Overview

```
User types in editor
  │
  ├─► Monaco onChange ──► onCollectionsDetected callback
  │                        Detects all referenced collections (db.collection() +
  │                        stage props like $lookup.from) → triggers auto schema analysis
  │
  └─► Monaco completion provider
        │
        ├─ analyzeQuery(fullText, cursorOffset, schemas)    [mongodb/parse/analyzeQuery.ts]
        │    Single acorn-loose parse → AST walk → returns:
        │    • insideLibraryCall (_, dayjs, luxon, faker)
        │    • context: method, argIndex, stageType, collectionName, inPipeline
        │    • priorStages: completed stages before cursor
        │    • operatorValueField: parent field for enum propagation
        │    • userVariables: $$vars from $let/$lookup/$map/$filter/$reduce
        │
        ├─ extractStageOutputFields(operator, body, schemas)  [mongodb/parse/stageFields.ts]
        │    Per-stage field analysis with schema-aware resolution:
        │    • $lookup/$graphLookup: resolves foreign collection schema → nested paths
        │    • $group: detects object _id sub-keys → _id.year, _id.month
        │    • $project: inclusion/exclusion mode detection
        │    • $unset/$addFields/$facet/$count/etc.
        │
        ├─ Cursor-line utilities                            [mongodb/completion/completionHelpers.ts]
        │    isInsideString, matchOperatorAtCursor, isInCollectionCall,
        │    calculateSnippetRange, detectPropertyKey, detectLookupFromCollection
        │
        └─► Monaco CompletionItem[] suggestions
```

## Parse Module (mongodb/parse/)

Uses `acorn-loose` (error-tolerant JS parser) to build an ESTree AST from the editor code. Since MongoDB queries are valid JavaScript, the AST accurately represents the query structure even for incomplete code (which is normal during typing).

**Key design decisions:**
- **Single parse per completion request** — `analyzeQuery` parses once and walks the AST for all context (library calls, method detection, stage type, prior stages, variables).
- **Schema-aware stage analysis** — `extractStageOutputFields` receives `DbSchema[]` and resolves foreign collection schemas for `$lookup`/`$graphLookup`, adding nested field paths like `customer.address.city`.
- **Incomplete stage exclusion** — `extractPriorStagesFromCode` only includes stages whose closing `}` actually exists in the source text, so the current in-progress stage doesn't corrupt the accumulated fields.

## Completion Phases (QueryEditor)

The completion provider runs phases in order. Each phase checks its condition and adds suggestions:

| Phase | Trigger | What it suggests |
|-------|---------|-----------------|
| 1 | Inside `db.collection("` | Collection names with field count |
| 2 | Always | Context detection via `analyzeQuery` + prior stage field accumulation |
| 3 | Typing `$` | Operators/stages/accumulators/expressions (context-dependent), plus geo shape specifiers inside `$geoWithin` / `$near` |
| 4 | After `{` in pipeline | Stage snippets without needing `$` |
| 5 | After `field: {` in query | Type-aware operators (prioritized by field type) |
| 5b | After `: {` in $group / $bucket / $bucketAuto / $setWindowFields | Accumulators ($sum, $avg, …), plus the window operators ($rank, $shift, …) in $setWindowFields |
| 6 | After `:` in expressions | Aggregation expressions ($dateAdd, $concat, etc.) |
| 6b | Key position inside `{ $op: {` | That operator's own option keys ($lookup → from, localField, as), required ones first |
| 8b | String value after `"<key>": "` | The closed value set for that key — merge behaviours, granularities, date formats, timezones |
| 7 | After `).` | Cursor chain methods (.sort, .limit, .skip, etc.) |
| 8 | Inside strings | Stage-aware completions, $$variables, enum values, BSON types |
| 9 | Strings or key position | Field paths with progressive disclosure and index prioritization |
| 10 | String value for enum field | Enum values propagated through $in/$nin/$eq/$ne operators |

## The Inner Autocomplete (operator bodies)

Two different mechanisms answer "what keys go inside `{ $lookup: {` ?", and only one of them
covers the whole surface.

**TypeScript covers STAGES, in the query editor only.** `PipelineStage` declares each stage's
body, `aggregate(pipeline?: PipelineStage[])` puts it in contextual position, and Monaco's TS
worker completes from there. That is real and free — but it stops at stages, and it stops at this
editor. The STAGE editor edits a bare `{ … }` with no `aggregate()` call to read a type from, and
runs with semantic validation off, so it gets nothing from TS at all.

**`mongodb/operatorSchemas/` covers everything, in both editors.** Every expression position in the
injected `.d.ts` is `any` — deliberately, because narrowing it would reject valid shell-style code
— so no type can describe what goes inside `$dateAdd` or `$filter` without costing more than it
buys. Those keys come from a table this repo owns, keyed by operator, read by both providers
through `findEnclosingOperator()`.

The two must not disagree, and `src/renderer/editor/mongodb/operatorSchemas/__tests__/operatorSchemas.client.test.ts` is what
stops them: it cross-checks the table against `PipelineStage`, `AccumulatorOperators` and
`WindowOperators` for every operator all three describe, and fails if an operator gains a keyed
body in the snippets without gaining a schema.

## Type Injection (Autocomplete Backing)

Monaco's TypeScript worker needs `.d.ts` files for every global the user can reference. Two sources feed that virtual filesystem:

1. **Hand-written MongoDB types** — The `MONGODB_TYPES_TEMPLATE` string in `mongodbTypesTemplate.ts` (imported into `queryEditor.tsx`). Covers the shell-style MongoDB driver surface: `Collection<T>`, `Cursor<T>`, `AggregationCursor<T>`, `Filter<T>`, `UpdateFilter<T>`, all 49 pipeline stages, accumulators, window operators, BSON types (`ObjectId`, `Binary`, `UUID`, …), and the shell constructors (`ObjectId()`, `NumberLong()`, `BinData()`, etc.). Kept hand-written because it's a deliberate mash-up of the Node driver API and the mongo-shell ergonomics — no upstream package matches.

   **It must describe the driver this repo actually ships, not the shell.** The driver has no `Collection.stats()` and no `Cursor.noCursorTimeout()`: `stats()` lives on `Db` only and `noCursorTimeout` is an `addCursorFlag()` flag. `AggregationCursor` is a different shape from a find cursor rather than a variant of it — `collation`, `comment`, `hint` and `allowDiskUse` are `aggregate()` options there, and it carries the stage-shorthand chain (`.match()`, `.group()`, `.out()`, `.addStage()`) instead.
2. **Package-shipped library types** — `injectedTypes.ts` pulls the real `.d.ts` files for `@faker-js/faker`, `luxon` (from `@types/luxon`), `dayjs`, and `lodash` (from `@types/lodash`) and registers each under a `file:///node_modules/…` path so TS module resolution follows the real layout. The types always match the installed package versions.

The `.d.ts` contents are surfaced to the renderer via a virtual module (`virtual:editor-injected-types`) produced by the inline **`editorTypesPlugin`** in `vite.config.ts`. At build time the plugin reads each file from `node_modules` and bakes the raw strings into the bundle; TS can't import `.d.ts` files directly as code (TS6137), and `@types/` subpath imports collide with the canonical package path — the virtual module sidesteps both.

**Schema-driven types.** `generateSchemaTypes()` in `schemaTypes.ts` also emits per-collection `<Name>Doc` / `<Name>Filter` / `<Name>Collection` interfaces from the analyzed schema, and `useIntellisenseReadiness.ts` installs them under `ts:filename/schema-types.d.ts`. `db.collection("users")` then resolves to the concrete collection interface and `find()` takes a typed filter.

### Sandbox runtime contract

**The drift runs in BOTH directions, and both directions hurt.** A declaration with no runtime
export is ghost autocomplete that throws at execute time. It does not even fail cleanly, because
the collection shorthand answers an unknown property with a `Collection` and the call reports as
"not a function". A runtime export with no declaration is the mirror image and
looks worse to the user: `db.command({ ping: 1 })` runs perfectly and Monaco underlines it as an
error, because an undeclared member falls through `DbCollectionShorthand`'s index signature and
types as a `Collection`. `schemaTypes.ts` therefore declares the driver's own `Db` surface as well
as the shell helpers, and `SHELL_DB_HELPERS` in `dbProxyShell.ts` is the list the two agree on.

The runtime counterpart lives at `src/sidecar/providers/mongodb/script/sandboxGlobals.ts` (`getShellGlobals()`). **The Monaco declarations and the sandbox export list must stay in sync** — a declaration without a runtime export gives the user ghost autocomplete that throws `ReferenceError` at execute time; a runtime export without a declaration loses autocomplete.

| Global | Runtime source | Type source |
|---|---|---|
| `db` | The query sandbox (`buildQuerySandbox`) injects a proxied MongoDB `Db`, plus the eight mongo-shell helpers `dbProxyShell.ts` adds on top (`getCollection`, `getSiblingDB`, `getCollectionNames`, `getCollectionInfos`, `runCommand`, `adminCommand`, `version`, `getName`) | Hand-written + per-collection `generateSchemaTypes()` |
| `ObjectId`, `id`, `ISODate` | `sandboxGlobals.ts` (flexible `new`-or-call wrappers) | Hand-written block in `mongodbTypesTemplate.ts` |
| `NumberLong`, `NumberInt`, `NumberDecimal`, `Long`, `Int32`, `Double`, `Decimal128` | `sandboxGlobals.ts` (each returns the BSON value of its type) | Hand-written |
| `BinData`, `UUID`, `Timestamp`, `MinKey`, `MaxKey`, `DBRef` | `sandboxGlobals.ts` wrappers around `mongodb` BSON classes | Hand-written |
| `tojson`, `sleep` | `sandboxGlobals.ts` | Hand-written (`sleep` returns `Promise<void>`) |
| `console`, `print`, `printjson` | `createLogCapture` (`providers/mongodb/script/sandbox.ts`), one per run. It collects the output into `QueryResult.logs`, which the `LogsPanel` above the result panel shows | Hand-written |
| `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `atob`, `btoa`, `crypto`, `Blob`, `fetch`, `AbortController`, `AbortSignal` | `sandboxGlobals.ts` passes through Bun's built-ins (Bun's `vm.createContext` only auto-injects V8 intrinsics) | `SANDBOX_WEB_GLOBALS_TYPES` in `injectedTypes.ts`. The `webworker` lib would also offer globals that a query does not have |
| `abortSignal` | The query sandbox injects the per-execution `AbortController.signal` into the sandbox so user code can propagate cancellation (e.g. `fetch(url, { signal: abortSignal })` or `if (abortSignal.aborted) break;`) | Hand-written `declare const abortSignal: AbortSignal;` in `mongodbTypesTemplate.ts` |
| `Math`, `JSON`, `Promise`, `Date`, `RegExp`, `ArrayBuffer`, typed arrays | Provided automatically by Bun's `vm.createContext` | Monaco's built-in `es2020` lib |
| `faker`, `luxon`, `dayjs`, `_`, `_fp`, `z`, `BSON` | The query sandbox injects the imported package instances (`BSON` is re-exported from `mongodb`, `_fp` is `lodash/fp`) | `injectedTypes.ts` (package-shipped `.d.ts` for each) |
| `toEJSON` | `sandboxGlobals.ts` wrapper over `BSON.EJSON.stringify` with an `indent` shortcut | Hand-written `declare function toEJSON(...)` in `mongodbTypesTemplate.ts` |

After editing `sandboxGlobals.ts`, restart `bun run dev`. A debug build runs the sidecar from source with `bun` and never restarts it, and hot reload reaches only the renderer. Only a packaged build runs the compiled sidecar binary.

## Memory Optimization

- **Singleton completion providers** — One global provider per language, dispatched by model URI. 10 tabs = 1 provider, not 10.
- **Shared schema type generation** — Module-level cache for TypeScript interface definitions.
- **Lazy chart mounting** — ECharts only mounted when Chart tab is active.
- **Store cleanup** — `codeStore` and `editorModeStore` entries removed on tab close.
