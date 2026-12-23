---
title: SQL completion in a SQL draft (the source, the column loader and the list)
type: module
covers:
  - src/renderer/features/sqlQuery/providerQuery.completion.ts @8349b961520a
  - src/renderer/features/sqlQuery/providerQuery.completionColumns.ts @7bc906a9ff65
  - src/renderer/editor/sql/sqlCompletion.ts @91cb9059a064
  - src/renderer/editor/sql/sqlCompletionProvider.ts @52093b3da5d4
  - src/renderer/editor/sql/sqlEditorState.ts @48a09eca072c
  - src/renderer/editor/sql/sqlEditor.tsx @95c0a82908d5
  - src/shared/providers/sql/sqlTokens.ts @fb3245167803
  - src/renderer/editor/sql/sqlScope.ts @233ca0952e5f
  - src/renderer/editor/sql/sqlWindowScope.ts @81dda46a2434
  - src/renderer/editor/sql/sqlSuggest.ts @dedc21352238
  - src/renderer/editor/sql/sqlJoin.ts @bd6d5c2de2ef
  - src/renderer/editor/sql/sqlPosition.ts @2d333ba2a0cc
  - src/renderer/editor/sql/sqlKeywords.ts @be86176147d7
  - src/renderer/editor/sql/sqlOutputs.ts @74e8e3d972e2
edges:
  - {type: uses, target: postgresql-runs.md}
  - {type: related, target: postgresql-runs-hover.md}
  - {type: related, target: editor.md}
  - {type: related, target: clickhouse.md}
  - {type: related, target: database-map.md}
  - {type: tested-by, target: ../../src/renderer/editor/sql/__tests__/sqlSuggest.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/sql/__tests__/sqlScope.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/sql/__tests__/sqlCompletionProvider.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/sql/__tests__/sqlCompletion.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/sql/__tests__/sqlJoin.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/sql/__tests__/sqlKeywords.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/sql/__tests__/sqlOutputs.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/sql/__tests__/sqlTokens.client.test.ts}
last_verified: 2026-12-23
confidence: high
---

# SQL completion in a SQL draft

This page covers the completion list of a PostgreSQL, ClickHouse or SQLite draft. It says where
the names come from, what the column loader reads, and how the editor reads the statement at the
caret. The functions, the values, the hover and the signature help are on
[postgresql-runs-hover](postgresql-runs-hover.md).

The trap: no keystroke may read the server. `suggest`, `hoverAt` and `signatureAt` read memory
only. The column loader reads the server after a pause of 300 ms, 8 relations at most a round.

## Where the code is

| File | What it holds |
|---|---|
| `features/sqlQuery/providerQuery.completion.ts` | `wireCompletion`: the source of one draft. |
| `features/sqlQuery/providerQuery.completionColumns.ts` | `createColumnLoader`: columns, links and comments. |
| `editor/sql/sqlCompletion.ts` | The entry types, the keyword lists, `sqlIdentifier`, `completionList`. |
| `editor/sql/sqlCompletionProvider.ts` | `registerSqlCompletion` and `toMonacoItems`. |
| `src/shared/providers/sql/sqlTokens.ts` | `lexSql` and `tokenAt`: the lexer. |
| `editor/sql/sqlScope.ts`, `editor/sql/sqlWindowScope.ts` | `analyzeScope`, `namedRelations`, `windowPartAt`. The relation scanner is in `shared/providers/sql/sqlRelations.ts`. |
| `editor/sql/sqlSuggest.ts` | `suggest`: the list for the caret. |
| `editor/sql/sqlPosition.ts`, `editor/sql/sqlKeywords.ts` | `positionAt`, `keywordsAt`, `windowKeywordsAt`. |
| `editor/sql/sqlJoin.ts` | `joinOnItems`, `joinTargetItems`, `freeAlias`. |
| `editor/sql/sqlOutputs.ts` | `outputsOf`, `relationColumns`, `outputAliases`. |

The renderer paths in the table are under `src/renderer/`. The modules in `editor/` are
pure, and `editor/` imports nothing from `features/sqlQuery/`.

## The source of a draft

- `wireCompletion` builds a `SqlCompletionSource` from what the controller already reads. It gives
  the source to `sqlEditorState.ts` with `setSqlCompletion`. An edit of the text rebuilds nothing.
- **PostgreSQL.** The source holds the schema names of the draft's database and the relations of
  the draft's schema, from the sidecar's cached listing. With `Default search path` the relations
  come from `public`, when the database lists it.
- **ClickHouse.** The source holds the database names in place of schemas, and the tables, views
  and dictionaries of the draft's database.
- **SQLite.** The source holds the tables and views of the file, and no level above them.
- The source also holds the readable columns of the Browse relation, when that relation is in the
  draft's database. One describe a context gives them.
- Only the rows whose `parentKey` is the request's count. A listing keeps its last answer while a
  new one loads, so a schema change must not offer the old schema's relations.
- The source is `incomplete` when a listing has more rows than the cache gave.
- A name goes in bare when PostgreSQL folds nothing in it and it is no reserved word
  (`sqlIdentifier`). ClickHouse keeps the case and quotes with a backtick (`clickhouseIdentifier`).
- The source's `quote` is a backtick for ClickHouse only. The editor reads a draft with no `quote`
  in the PostgreSQL dialect, so a SQLite draft gets PostgreSQL's quoting and function list.

## The column loader

- `createColumnLoader` serves PostgreSQL and ClickHouse. A SQLite draft has no loader context, so
  it gets no columns of a named table, no links and no comments.
- The editor asks `load` with `namedRelations` on mount and 300 ms after the last edit. `suggest`
  and `hoverAt` ask `load` for a relation they miss.
- `load` only queues the names. The loader reads the server 300 ms after the last ask
  (`LOAD_DELAY_MS`), the newest names first. A round reads `LOAD_LIMIT` relations at most, which
  is 8.
- A name with no schema reads the draft's schema or `public` on PostgreSQL, and the draft's
  database on ClickHouse. With neither, the loader loads nothing.
- The loader finds each name in its schema's listing. It reads the sidecar's cached pages, or one
  listing on the server when the cache has no complete one, as the sidebar does.
- A complete listing without the name means no columns, with no describe.
- The loader reads 10 listing pages at most (`LISTING_PAGES`). Past that, it describes a name as
  each relation kind in turn, because the describe route needs the kind. The first answer wins.
- The loader describes each relation one time for a context. The context is the catalog, the
  profile, its revision and the database. A new context drops what the loader holds.
- A name that no object has gets no columns until the catalog changes. A read that fails stores
  nothing, so the next ask reads again.
- `providerDataChanged` on the draft's connection drops each answer (`clear('all')`), because a
  write can be DDL. `sqlCatalogChanged` drops the listings and the names no object had. It also
  drops a listing that was on its way when the change came.
- The loader calls the routes and not the query cache, because it keeps its own answers.
- `columnsOf`, `writeColumnsOf`, `relationsIn`, `linksOf`, `resolve` and `commentOf` read memory.
- A relation's facts are its columns, its foreign keys as links (`SqlLink`) and its comment. A
  column holds its type, default, identity, generation, rights, enum labels and comment.
- `columnsOf` gives the readable columns. A PostgreSQL column that the role may insert or update
  but not read has `canSelect: false`, and only `writeColumnsOf` gives it.

## The provider and the order of the list

- `sqlEditor.tsx` registers one completion, one hover and one signature help provider a mount. Each
  answers only for its own model, and the editor disposes them on unmount.
- The provider lexes the text one time a keystroke. It gives the tokens to `valueContextAt`,
  `suggest`, `operandAt` and `valueColumn`, which also takes `suggest`'s scope.
- The trigger characters are `.` and `'`. `quickSuggestions.strings` is on, and comments are off.
- `completionList` puts prefix matches before matches inside a name. The rank then orders the
  kinds: joins and columns, values, aliases and CTE names, functions, relations, schemas, keywords.
- An entry's own `rank` wins over its kind's rank (`rankOf`). Columns and join items keep the order
  they come in. The other kinds sort by label.
- The list holds 100 entries at most (`SQL_COMPLETION_LIMIT`). A cut list, or an incomplete source,
  is `incomplete`, so Monaco asks again at the next key.
- An incomplete list ends with the item "More names are not loaded". That item keeps the typed
  text.
- A span that starts at a typed quote is a name. `toMonacoItems` leaves out keywords, functions,
  join items and values there, and quotes each name (`quotedEntry`). A shared column inserts each
  part quoted, `"o"."id"`.
- A column shows its type, its relation or alias, and the marks PK, FK and NOT NULL.

## How the editor reads the statement at the caret

- `lexSql` splits the text into words, quoted names, strings, comments and symbols. It does not
  throw on half-typed text. An open string or quoted name runs to the end and has `open`.
- `tokenAt` tells whether the caret is inside a string, a quoted name or a comment. The end of a
  `--` comment is inside it.
- The comments follow the sidecar's lexers. `# ` and `#!` start a ClickHouse line comment, and
  block comments nest in both dialects.
- `lexSql` also reads SQLite as `LexDialect`, for the formatter's guard only. The completion reads
  the two dialects of `SqlDialect`.
- `analyzeScope` finds the statement of the caret, its clause, its CTEs, and the relations of each
  block with their alias and depth. It folds an unquoted PostgreSQL name to lower case.
- `analyzeScope` is a light scanner and not the server's parser. Where it cannot tell, it gives
  less: no relation, or the clause `other`.
- Names compare exactly, because an unquoted PostgreSQL name is already folded.

The scope keeps these rules of SQL:

- Only the arm of a UNION, INTERSECT or EXCEPT that holds the caret counts.
- A subquery in an expression sees the relations of the blocks around it. A subquery in FROM or
  JOIN that is not LATERAL, and a CTE body, see none of them.
- A derived table in more than one bracket pair, `FROM ((SELECT ...)) x`, reads no outer relation.
- A CTE is visible in its own block and in each block inside it.
- INSERT's target is in scope for its column list, VALUES, RETURNING and ON CONFLICT. It is out of
  scope for the query that gives the rows and for a subquery in VALUES.
- RETURNING reads the target only, also after `INSERT ... SELECT`.
- `DELETE ... USING` and `MERGE ... USING` add relations. `ARRAY JOIN`, `INTO OUTFILE`,
  `SELECT ... INTO var` and `DEFAULT VALUES` add none.
- ON reads the items of its own join: no UPDATE or DELETE target and no later JOIN. PostgreSQL
  reads no item before a comma, because a comma binds looser than JOIN. ClickHouse reads it.
- ON is a join condition only after a JOIN or in MERGE. `DISTINCT ON` stays in the select list.
- `IS [NOT] DISTINCT FROM` opens no FROM and ends no select list.
- Inside `OVER (...)` or `WINDOW w AS (...)`, `windowPartAt` gives the part of the window.
  PARTITION BY reads as GROUP BY, and ORDER BY as ORDER BY.

## What the list holds, by the place of the caret

- **In a string or a comment:** nothing. A string that is compared with an enum column is the
  exception, on [postgresql-runs-hover](postgresql-runs-hover.md).
- **After `alias.` or `table.`:** that relation's columns. After `schema.`, the schema's
  relations. After `schema.table.`, the table's columns. A known schema is not described as a table.
- **In FROM, JOIN and a write's target:** relations, schemas, CTE names and table functions. No
  columns.
- **In an expression clause:** the columns of the relations in scope, the caret's own block first.
  Then the aliases, the CTE names, the functions, the relations and the keywords. The values of a
  column and the INSERT and UPDATE helpers are on the hover page.
- A column name that two relations of one block share comes as `alias.column`. The typed word
  matches the column name through `filterText`.
- An outer block's column is left out when a relation of the caret's block has the same name.
- **In `JOIN ... USING (...)`, INSERT's column list and a SET target:** bare column names only.
- While a relation's columns load, the list is incomplete. The Browse relation's columns stay in
  the list until the loaded columns come.
- Where the scope names no relation it can read, the list is the draft's whole source.

## Keywords

- `positionAt` reads the token before the word: the start, an operand, an operator, a comma, an
  open bracket, a keyword or a dot. It also tells an open CASE.
- An operand is a name, a number, a string, `*`, a closing bracket, NULL, TRUE, FALSE or END.
- `keywordsAt` gives the keywords that fit, from a table keyed by the clause and that token. A
  keyword of several words goes in whole, and after `GROUP` the list holds only `BY`.
- With an empty word, the list holds the valid keywords in the table's order. A typed letter adds
  the other keywords, last. A position the table does not know keeps each keyword of the source.
- After a complete FROM item: WHERE, the JOINs, GROUP BY, ORDER BY, LIMIT and UNION. ClickHouse
  adds PREWHERE, FINAL, SAMPLE and ARRAY JOIN. After a join target, ON and USING come first.
- After an operand in an expression clause, and after a complete FROM item, the list holds
  keywords and no name.
- At the start, the list holds the statement verbs. After IS, it holds NULL, NOT NULL, TRUE, FALSE
  and DISTINCT FROM.
- The verb decides what follows a write's target: SET after UPDATE's, USING after MERGE's, and
  VALUES, SELECT or DEFAULT VALUES after INSERT's.
- Right after a relation's name, the word may be its alias. One letter gets no list, so Enter
  cannot replace the alias. A longer word gets the valid keywords that start with it.
- A word after AS in FROM or JOIN is an alias and gets no list.
- `windowKeywordsAt` gives a window's own words. `OVER (|` offers PARTITION BY and ORDER BY only.
  An ORDER BY item there gets ASC, DESC, NULLS and the frame, and no AS or FROM.

## JOIN items

- `linksOf` answers a relation's own foreign keys, the keys of other loaded relations to it, and
  the lines of the saved Database Map of the draft's database.
- `sqlMapLinksQuery` asks `databaseMap.getHints` with `savedOnly`, so a database with no saved map
  costs no catalog read. A map line that repeats a key is left out.
- After `JOIN t a ON`, `joinOnItems` offers the ON text of each link between `a` and an earlier
  relation. The joined side is on the left. `AND` joins the pairs of a key of several columns.
- A self join offers the key both ways.
- After a typed join target, the same text comes with `ON` before it, first in the list.
- After `JOIN`, `joinTargetItems` offers each relation that a link joins to the block, as a
  snippet such as `orders ${1:o} ON ${1:o}.customer_id = c.id`. `freeAlias` picks the alias.
- Join items come before the columns, 8 at most (`JOIN_ITEM_LIMIT`). Keys and confirmed lines come
  before `likely` lines, which the entry marks.
- A CTE or a derived table on either side gives no item. A relation that still loads gives none
  yet, and the list is incomplete.

## CTE and derived table columns, and output aliases

- `analyzeScope` records each CTE's body and column list in `cteDefs`. It records a derived
  table's `body`, and the select list of the caret's own arm as `select`.
- `outputsOf` reads the select list of a body's first arm: `AS` names, implicit aliases, and plain
  columns with the type of their one owner.
- `outputsOf` expands `*` through tables, CTEs and derived tables, four levels deep at most
  (`MAX_DEPTH`).
- A CTE's column list renames the outputs by position, an expression with no alias included. A list
  longer than the outputs gives none, as the server refuses it.
- With no column list, an expression with no alias gives no output.
- A name that two outputs share gives no entry, because a reader's `r.id` is ambiguous.
- An unqualified `*` through JOIN USING or NATURAL gives none, because `outputsOf` does not read the
  merged columns' place and type.
- A body that `outputsOf` cannot read gives no columns, and not a part of them.
- A bare name in a body that a CTE has is that CTE. A CTE reads the CTEs before it in the same
  WITH, and the CTEs of a derived table's body are visible in the bodies inside it.
- An output that reads a column keeps the column's enum labels.
- `relationColumns` reads a relation's columns this way for the completion, the values and the
  hover.
- The output aliases of the caret's own select list come first in ORDER BY and GROUP BY on
  PostgreSQL. On ClickHouse they come in each clause, and in the select list for the items before
  the caret.
- In PostgreSQL's ORDER BY and in each ClickHouse clause, a bare name means the output. An output
  named as a column keeps its entry there, and the column comes as `relation.column`.
- PostgreSQL's GROUP BY reads a bare name as the input column. The column stays and the output
  entry goes.

## How to change the common things

- **Add a keyword after a position.** Edit the table in `keywordsAt` of `sqlKeywords.ts`. Add the
  word to `SQL_KEYWORDS` or `CLICKHOUSE_KEYWORDS` when the flat list must hold it too.
- **Add a clause.** Add it to `SqlClause` in `sqlScope.ts`. Then decide its place in
  `EXPRESSION_CLAUSES` or `RELATION_CLAUSES` of `sqlSuggest.ts`, in `functionKindAllowed` and in
  `keywordsAt`.
- **Add a column fact.** Add the field to `SqlColumnFacts`, fill it in `postgresqlFacts` and
  `clickhouseFacts` of the loader, and read it in `sqlSuggest.ts`.
- **Change a load bound.** Edit `LOAD_LIMIT`, `LOAD_DELAY_MS` or `LISTING_PAGES` in the loader.
  The editor's own 300 ms timer is in `sqlEditor.tsx`.

## Not built

- A SQLite draft has no column loader and no dialect of its own. It gets the names of its tables
  and views, the Browse relation's columns, and PostgreSQL's keywords and functions.

## Related

- [postgresql-runs](postgresql-runs.md): the map of the pages on a SQL draft
- [postgresql-runs-hover](postgresql-runs-hover.md): functions, values, hover, signature help
- [postgresql-runs-route](postgresql-runs-route.md): the route, the tab, Run, Stop and Explain
- [postgresql-runs-editor](postgresql-runs-editor.md): the date helper, Format and query parameters
- [postgresql-runs-results](postgresql-runs-results.md): the result grid and its views
- [editor](editor.md): the Monaco editors of the app
- [clickhouse](clickhouse.md): the ClickHouse draft
- [database-map](database-map.md): the saved map that gives JOIN lines
- [postgresql-parser](postgresql-parser.md): the server's parser, which a run uses
