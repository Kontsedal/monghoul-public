---
title: Database Map, references in results and editors
type: module
covers:
  - src/renderer/results/resultViewer.references.ts @2eddd81d5b7a
  - src/renderer/results/references/referenceHints.ts @d58bc4568d8f
  - src/renderer/results/references/referencePeeks.ts @e689cca13b26
  - src/renderer/results/components/references/referenceLinks.tsx @092f5016a180
  - src/renderer/results/components/references/referencePeek.tsx @6bc311fe081c
  - src/renderer/results/components/references/peekTree.tsx @eb60b859ab25
  - src/renderer/features/sqlQuery/providerQuery.references.ts @21b6b9bbeccc
  - src/renderer/features/sqlQuery/json/providerJson.ts @9cf6adc70b15
  - src/renderer/editor/mongodb/completion/relationshipCompletions.ts @e5104e87dc4f
  - src/renderer/features/modals/database/addRelationshipModal/
  - src/renderer/data/queries/databaseMap.ts @e4c9f6b742a2
  - src/sidecar/databaseMap/databaseMapFeature.ts @7309913db57f
  - src/sidecar/databaseMap/databaseMapRouter.ts @93e2f82a1e8c
  - src/sidecar/query/providerTabs/providerTabsSources.ts @d4a2862fd680
  - src/sidecar/providers/postgresql/statements/postgresqlRelationReads.ts @7cd4e0d59978
  - src/sidecar/providers/clickhouse/run/clickhouseResultSource.ts @f99444fbe3b8
  - src/sidecar/databaseMap/sql/postgresqlMapRow.ts @b0c51537f543
  - src/shared/providers/postgresql/postgresqlMapKey.ts @cb8c0d8704a9
  - src/shared/providers/clickhouse/clickhouseMapKey.ts @7988f304c6bf
edges:
  - {type: uses, target: database-map.md}
  - {type: uses, target: database-map-sql.md}
  - {type: related, target: postgresql-result.md}
  - {type: tested-by, target: ../../src/renderer/results/__tests__/resultViewer.references.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/components/references/__tests__/referenceLinks.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/__tests__/providerQuery.references.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/grid/__tests__/providerResultGrid.references.client.test.tsx}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/sql/__tests__/postgresqlMapRow.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/databaseMap.integration.test.ts}
last_verified: 2026-12-23
confidence: high
---

# Database Map: references in results and editors

Read this page before you change how the map reaches the rest of the app. It covers the hints that the editors rank by, the
links in a query result, the stack of peeks and the menu that confirms or adds a reference. It also
covers the same links in a SQL result. The map's own tab is on [database-map-tab](database-map-tab.md).

The trap: the hints travel through memoized components. A prop that carries them and is not in
the memo comparator of `src/renderer/features/mongodbQuery/queryTab.view.tsx` or
`src/renderer/editor/mongodb/queryEditor.tsx` stops the new hints from reaching the editor.

## Where the code is

| File | What it holds |
|---|---|
| `data/queries/databaseMap.ts` | `databaseMapHintsQuery`, which the editor and the result share. |
| `src/renderer/editor/mongodb/completion/relationshipCompletions.ts` | The `$lookup` order, the snippets and `hintsHold`. |
| `results/resultViewer.references.ts` | `createReferenceLinks`: following a link, the drafts, Confirm, Add. |
| `results/references/referenceHints.ts` | `createReferenceHints`: which fields and SQL columns link, and the Likely ones. |
| `results/references/referencePeeks.ts` | `createReferencePeeks`: the stack of peeks and their reads. |
| `results/components/references/referenceLinks.tsx` | `ReferenceLinksContext`, `ReferenceCellLink`, `useReferenceMenu`, `referenceMenuSection`. |
| `results/components/references/referencePeek.tsx` | The peeks and the tree of each peek (`peekTree.tsx`). |
| `features/sqlQuery/providerQuery.references.ts` | `createProviderReferences`: the `sql` adapter. |
| `src/sidecar/query/providerTabs/providerTabsSources.ts` | `providerTabs.resultSources`: each result column's table and column. |
| `features/modals/database/addRelationshipModal/` | The Add Relationship dialog. |

The renderer paths in the table are under `src/renderer/`.

## The hints

- For MongoDB, `databaseMap.getHints` reads local storage only. A SQL provider reads its saved map row,
  or the catalog when there is none. A query tab fetches it when it has its
  database, and the same push as the map invalidates it.
- A hint holds the relationship's `id`, its ends and `shown`: `verified`, `confirmed` or
  `likely`. A dismissed relationship gives no hint. An assistant's relationship is `likely` until
  a person confirms it.
- A `likely` hint has `sole` when it is its field's only candidate (`isSoleLikely` in
  `databaseMapScoring.ts`). The rule: no verdict, not an assistant's, no rival in its evidence,
  and no other relationship that is not dismissed from the same source collection and columns,
  in any tier. A relationship with no evidence is not sole. `shown` stays `likely`, so the
  editors rank it as before.
- A relationship that a person adds is stored with the verdict `confirmed`, so it needs no scan
  to link.
- `relationshipCompletions.ts` reorders and annotates what a `$lookup` slot already lists, and
  adds snippets where a `$lookup` stage may go. With no hints, each function returns at once, so
  an editor with no map lists what it listed before.
- `hintsHold` keeps the hints only while each stage before the cursor keeps the fields
  (`FIELD_PRESERVING`, such as `$match`, `$sort` and `$lookup`). After another stage, such as `$group`
  or `$project`, and inside a sub-pipeline the documents have another shape.
- With `savedOnly`, which the SQL editor's JOIN completion sends, a SQL provider answers the saved
  map row's lines, or none. It does not read the catalog.

## Links in a MongoDB result

- A result links a Verified or Confirmed reference of the result's collection, and a Likely one
  with `sole`. Another Likely one gets no link. A Verified or Confirmed hint of the same path wins.
- A sole Likely link is an unconfirmed link (`isUnconfirmed`), so a guess does not read as a fact.
  `ReferenceCellLink` gives it `tv-ref-link--unconfirmed`, a dashed box, and the tooltip
  "Likely reference to customers. Not confirmed." `ReferenceHeaderMark` gives it a dashed
  underline. The context's `unconfirmed` set names its paths.
- The peek of an unconfirmed link has one line under its header with Confirm and Not a
  reference. `confirmPeeked` makes the peek's hint a confirmed one, so the line goes and the peek
  stays. `dismissPeeked` closes that peek and the ones above it.
- The servers follow a sole Likely line as any other. MongoDB's `followReference` has no tier
  guard, and the SQL `follow` reads a key that any shown line ends at.
- `referenceLinks.tsx` hands the hints through a context to the table's row and header, the
  tree's rows, the table's expanded viewer and each context menu (`useReferenceMenu`).  A context
  adds no props to the table view.
- `referencePath` maps a view's path to the map's: `doc[0].items[2].productId` and
  `items.[2].productId` become `items.productId`.
- A click peeks. `databaseMap.followReference` calls `DatabaseMapFeature.followReference` under
  the request's signal: one `findOne` on the runtime's pool, with the scan's command limit. It
  registers no operation.
- The `ms` that it answers counts the read and not the pool's connect.
- The two open actions write a query tab and run nothing: the target filtered by the value, and
  the source collection filtered by the same value.
- No button carries a collection's name. The name is in the header and the tooltips.

## The peeks

- `peeks` holds one entry a level, and each entry carries the `token` of its read, so an answer
  lands only in the peek that asked for it.
- `followInPeek(level, ...)` finds the hint in `referencesByCollection` for the peeked
  collection. `show(level + 1)` drops each peek above that level.
- A closed peek has no entry, so a late answer finds no token and cannot bring it back.
- `referencePeek.tsx` wraps each peek's tree in a `ReferenceLinksContext` of the peeked
  collection, so the one `ReferenceCellLink` opens the next peek there. Do not add a second link
  component.
- Escape closes the top peek. A click outside closes all of them.

## Confirm and Add from a result

- The menu section in `referenceLinks.tsx` holds one item, by what the map knows of the field.
  Show Referenced Document (Show Referenced Row in a SQL result) is for a link. Confirm Reference is for a Likely hint, by the hint's
  `id`. Add Relationship is for a value that `mayHoldReference` accepts.
- An unconfirmed link's section holds three items: Show Referenced Document, Confirm Reference,
  and Not a Reference (`databaseMap.reference.dismiss`). These action IDs are labels on the menu
  rows. No registry lists them.
- Not a Reference (`dismissReference`) sets the verdict `dismissed`, as the inspector's Dismiss
  does. It closes a peek of the hint, and its toast says that the map lists the reference under
  Dismissed. The toast's Undo clears the verdict, as the inspector's Restore does.
- `mayHoldReference` is the scan's own idea of a reference. That is an ObjectId or a UUID, or a
  string or a whole number under a name with an ID suffix, such as `customerId` or `order_ref`. A
  key word such as `code` does not count, and `_id` never does. Without the rule, each status and
  currency cell would offer Add Relationship.
- The links context is present also on a database with no links, because Add makes the first
  link there.
- The dialog lists the connection tree's collections and the map's. It fills in the target when
  one collection fits the field's name (`guessTarget`), and after the save it says what the check
  found. A field that an aggregation made has no documents, and the notice says so.
- The link shows as soon as the map's push lands. Neither Confirm nor Add needs a scan.

## Links in a SQL result

- A SQL result uses MongoDB's links, peeks and header mark through a `sql` adapter of
  `createReferenceLinks`. Do not build a SQL copy.
- The router's `getHints` asks the provider's `hints` when it has one. PostgreSQL's are the saved
  map row's declared lines, or one catalog read when there is no row.
- `providerTabs.resultSources` names each result column's node key and column. For PostgreSQL it
  reads the column OIDs that the server sent (`readResultSources`, one catalog read).
  `createProviderReferences` asks it one time for each run.
- A column links when a declared key starts with it and the result holds the key's other columns
  one time each. The link's value is the text of each key column, in key order. A NULL or a cut
  column gives no link.
- A key of more columns does not link when a column of its table is in the result two times. The
  server names one table and column for both aliases of a self-join, so the values could come
  from two rows.
- `postgresqlRelationReads.ts` parses the statement that ran. `resultSources` marks a column
  `repeated` when the statement reads its relation or a CTE more than once, or when the text
  cannot be read. A key of one column still links.
- ClickHouse and SQLite send no source for a result column, so the adapter's `textSources` reads the part
  of the tab's text that the run sent (for ClickHouse, `clickhouseResultSource.ts`). It reads only while the text
  is unchanged, when the result's `requestRevision` equals the tab's.
- ClickHouse's text must be a plain `SELECT * | name, ... FROM [db.]table` with no expression, join,
  union or table function. `AS` and `WITH` at any depth give no source, because an alias in the
  WHERE can name a result column.
- In the window, an edit makes a ClickHouse or SQLite result a previous one, and its links go at once.
  A ClickHouse link needs a confirmed or added line, because no ClickHouse line is Verified.
- The SQL `hints` mark a sole Likely line with the same `isSoleLikely`, only for an engine with
  `uniqueKeys`. That is why PostgreSQL and SQLite link a sole Likely line. ClickHouse marks none,
  because only a person's Confirm makes a ClickHouse link.
- Open and Find references write a SQL draft through the engine's `rowsDraft`, with
  `LIMIT 100` (`OPENED_SQL_LIMIT`). PostgreSQL's is `rowsWhereSql` with escape-string literals.
  ClickHouse's is `clickhouseRowsWhereSql` with backticks and no schema, and SQLite's is
  `sqliteRowsWhereSql`. The draft runs nothing.
- A column that a Likely line starts with offers Confirm Reference. A sourced column named like a
  reference offers Add Relationship (`mayAddSql`). The SQL grid's cell menu adds MongoDB's
  `referenceMenuSection`.

## The peek of a SQL row

- The peek is `follow` with `columns`. It reads only a key that a saved line ends at, with
  `readMapRow`, one bound parameter for each column, on a metadata client in its read-only
  transaction and statement limit.
- `peekDocument` types a value only when its text reads back the same. It cuts a text at 1,000
  characters (`PEEK_VALUE_CAP`) and keeps its length.
- A peek answers `cut`, the columns whose text it cut, and a deeper peek does not take one as a
  key.
- A peek answers `json`, the `json` and `jsonb` columns whose whole text it holds
  (`jsonColumns`). The client reads each with `readSqlJson` (`peekJsonTree`), so `PeekTree` opens
  it as a nested value. A text column that holds JSON stays a string, as in the grid.
- `PeekTree` takes `row` for a SQL row. A column's link sits on the column's own tree row, also
  when a JSON column opens as a tree. A value inside the JSON has no link.
- A ClickHouse value of bytes that are not UTF-8 is the grid's bytes cell (`peekBytesCell`): hex
  cut at 1,000 characters, listed in `cut`, with the `bytes` badge.
- A login that may not read the row gets `RowReadDeniedError`, which the provider answers as
  FORBIDDEN with the relation's name.
- ClickHouse reads the row with `SELECT * ... WHERE col = {v0:String} LIMIT 1`. The server converts
  the value to the column's type. A value that does not parse finds no row. A row whose integer
  key is not the value's number is no row too, because the server reads `-1` as a UInt64 by wrap.
- `LIMIT 1` bounds the rows sent and not the rows read, so a ClickHouse peek has a check's time
  and row limits. A user who may set neither gets no peek, and the refusal says why.
- The server checks its estimate of the rows before it reads, so a peek of a large table that no
  index narrows is refused with `PEEK_LIMIT_TEXT`.

## How to change the common things

- **Add a place that shows links.** Read `ReferenceLinksContext` there and render
  `ReferenceCellLink`. Do not pass the hints as a new prop.
- **Pass the hints through a new component.** Add the prop to its memo comparator, as
  `queryTab.view.tsx` and `queryEditor.tsx` do.
- **Link a new SQL engine's result.** Give the adapter a `textSources` or a catalog source in
  `providerTabsSources.ts`, and a `rowsDraft` in `providerQuery.references.ts`.

## Related

- [database-map](database-map.md): the tiers and the verdicts that decide a link
- [database-map-sql](database-map-sql.md): the SQL lines that the links follow
- [postgresql-result](postgresql-result.md): PostgreSQL's result and its columns
