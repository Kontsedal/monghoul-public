---
title: Database Map, the map of its pages and the rules they share
type: module
covers:
  - src/sidecar/databaseMap/
  - src/shared/databaseMap/databaseMap.ts @0a8b9e794856
  - src/shared/databaseMap/databaseMapScoring.ts @8deaf413026e
  - src/shared/databaseMap/databaseMapText.ts @364fee5d18a2
  - src/shared/databaseMap/databaseMapFindings.ts @50b61ec0b3f1
  - src/sidecar/databaseMap/databaseMapModel.ts @cdf85ec2bd0b
  - src/sidecar/databaseMap/databaseMapRepository.ts @460a96661b33
  - src/sidecar/databaseMap/databaseMapRouter.ts @93e2f82a1e8c
  - src/sidecar/databaseMap/mapProvider.ts @f55f6cde239d
  - src/sidecar/databaseMap/history.ts @b306b894c7fb
  - src/sidecar/mcp/tools/databaseMapTools.ts @540f3430b5a5
  - src/sidecar/mcp/tools/databaseMapDialects.ts @2549da755302
  - src/renderer/data/queries/databaseMap.ts @e4c9f6b742a2
edges:
  - {type: uses, target: database-map-scan.md}
  - {type: uses, target: database-map-sql.md}
  - {type: uses, target: database-map-references.md}
  - {type: uses, target: database-map-tab.md}
  - {type: uses, target: mcp.md}
  - {type: uses, target: providers.md}
  - {type: documented-in, target: ../../FEATURES.md}
  - {type: tested-by, target: ../guides/testing.md}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/scan/__tests__/inference.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/__tests__/history.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/__tests__/mapProvider.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/databaseMap.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/mcp/tools/databaseMapTools.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Database Map

The `database-map` tab draws one database's collections or tables and the references between
them, and says how sure it is of each. MongoDB builds its map with a scan of sampled documents.
PostgreSQL, ClickHouse and SQLite read the catalog. Start here before you change the map: this page
holds the rules that every engine shares and says which page has the rest. `FEATURES.md` §9.6 is what
a user sees.

The trap: a relationship keeps what a scan measured apart from what a person decided. A scan
writes the measurement only, so code that writes a scan's result over a verdict loses the user's
work.

## Which page to open

| To change or understand | Open |
|---|---|
| MongoDB's scan: the sample, the candidates, the checks, the budget, Resume, the findings | [database-map-scan](database-map-scan.md) |
| The SQL engines' maps: the catalog read, the Likely lines, the SQL Scan, ClickHouse's rules | [database-map-sql](database-map-sql.md) |
| Links in a query result, the peeks, Confirm and Add Relationship, the editor's hints | [database-map-references](database-map-references.md) |
| The tab: the canvas, the layout, the scan settings, the exports, Delete Map, the scan offer | [database-map-tab](database-map-tab.md) |

From a source file, `bun run wiki:for <path>` names the page.

## Where the code is

| Directory or file | What it holds |
|---|---|
| `src/shared/databaseMap/databaseMap.ts` | The contract: the map, a relationship, a scan, `ScanOptions`, `DEFAULT_SCAN_OPTIONS`, `SCAN_LIMITS`. |
| `src/shared/databaseMap/databaseMapScoring.ts` | `scoreRelationship`, `SCORE_PARTS` and `TIER_RULES`. |
| `src/shared/databaseMap/databaseMapText.ts` | The evidence sentences, `whyNotVerified` and the `$lookup` stage. |
| `src/shared/databaseMap/databaseMapFindings.ts` | The Findings view's groups, labels and sentences. |
| `src/sidecar/databaseMap/` | The model, the repository, the router, the map providers, MongoDB's scan, the SQL maps. |
| `src/sidecar/mcp/tools/databaseMapTools.ts` | The map tools of each engine: `mongodb_map_*`, `postgresql_map_*`, `clickhouse_map_*` and `sqlite_map_*`. |
| `src/sidecar/mcp/tools/databaseMapDialects.ts` | `MapDialect`: the words, the map access and the joins of each engine's map tools. |
| `src/renderer/features/databaseMap/` | The tab's controller, model, views, layout, geometry, exports, SQL helpers. |

## Measured and decided

- A relationship keeps what the scan measured apart from what a person decided. The measurement
  is `tier`, `score` and `evidence`, and the decision is `verdict`.
- A relationship's `origin` says who made it: `scan`, `user`, `mcp` or `catalog`.
- `upsertMeasured` in `databaseMapRepository.ts` updates the measurement and keeps the origin, the
  note and the verdict. This is how a verdict survives a rescan.
- A scan deletes only a relationship that it made itself, that has no verdict, and whose source
  collection it scanned with success.
- An assistant's write stores origin `mcp` and, in `mcp_client`, the name that the session's
  client gave (`getSessionClient`). The inspector shows that name for an added relationship and
  for a verdict. A person's verdict on an assistant's relationship keeps the adder's name.

## Tiers and the score

- `scoreRelationship` adds named parts (`SCORE_PARTS`). The tab's "why likely" line reads
  `shortOfVerified`, which gives the first rule for Verified that the relationship misses.
- **Verified** needs a score of 75, at least 20 values looked up, 90% of them found and no rival
  that holds half of them. Its evidence must also be more than the values alone. A smaller target needs
    each of its documents, but not fewer than 5 values (`valuesNeeded`).
- The target of a Verified line is `_id` or a SQL primary key, unless a `$lookup` names it. An engine
  with no unique keys has no Verified line. The GridFS rule alone gives Verified, with no check.
- Values alone cannot make Verified, because ids 1..N match any collection that counts from 1.
  Verified also needs a name, a DBRef, a `$lookup` or the GridFS rule.
- **Likely** needs 55. A field with no check is Likely when an exact or own-collection name
  backs an ObjectId or a UUID, or a `$lookup` or a DBRef backs any type. A SQL column with no check is Likely when an
  exact or own-table name backs it and both declared types are of one family
  (`declaredTypesMatch`).
- A Likely relationship that is its field's only candidate links in a query result before a
  person confirms it, as an unconfirmed link (`isSoleLikely`, `sole` on the hint). An assistant's
  relationship and a ClickHouse line do not. The rule is on
  [database-map-references](database-map-references.md).
- **Possible** needs 30, and the map hides it until the user asks. A check of at least 5 values
  that found fewer than 30% rejects the line. A `$lookup` keeps it Possible, because a person
  wrote that join.
- The inspector and the MCP tools read the same sentences from `databaseMapText.ts`, so a user
  and an assistant get the same words.

## One model and a provider for each engine

- `DatabaseMapModel` is built one time in `src/sidecar/app.ts` and goes to the tRPC router and to
  the MCP dependencies. Because of this, a scan that an assistant starts shows in the tab and stops
  from it ([trpc-and-mcp-share-one-runtime](../pitfalls/trpc-and-mcp-share-one-runtime.md)).
- The router reads the profile's provider and takes its `MapProvider` (`providerFor`). A
  provider has `map`, `follow`, `startScan`, `addLine` and `check`, and may have `hints`,
  `stopScan`, `isScanning`, `isAdding` and `describe`.
- `createMongoMapProvider` is MongoDB's. The SQL engines share `createSqlMapProvider`. The rules
  are on [database-map-scan](database-map-scan.md) and [database-map-sql](database-map-sql.md).
- A provider with no map is refused by the registry's `databaseMap` feature before the model is
  read. MongoDB, PostgreSQL, ClickHouse and SQLite register it.
- The stored parts stay in `DatabaseMapModel` for each engine: verdicts, removals, hidden
  findings, the scan rows and Delete Map.
- The shared types carry `providerId` on the map, `group` (a PostgreSQL schema) on a node, and
  `columns` on an end. `endColumns` gives the columns in key order, or MongoDB's one path.

## Findings and history

- A finding's id is its kind, its collection and what it is about, such as a field and its target, or
  an index. The id is the same across scans, so a hidden finding stays hidden.
- The hidden ids of a database live in the `kv` table under
  `databaseMap.hiddenFindings:<connection>:<db>`. The map's field marks read the same list.
- A finished MongoDB scan writes `buildSnapshot(facts)` into its row's `snapshot`: for each
  collection the sample size, and for each field the documents and the types.
- The map read compares the newest snapshot with the one before (`newlySeen`).
  `databaseMap.compare` compares any two. A comparison reports only what is new, and not what
  the newer sample missed.
- Each database keeps its 10 newest scan rows (`SNAPSHOTS_KEPT`, `pruneScans`).
- `compare` and MongoDB's hints read only local storage, so they resolve no provider feature. A SQL
  provider's `hints` can read the catalog.

## Delete Map

- `DatabaseMapModel.deleteMap` deletes the scan rows, so also the history, and the relationships.
- With `keepDecisions` it keeps each relationship whose origin is not `scan` or that has a
  verdict, and the hidden findings. The next scan uses them again by their key. Without it, the
  hidden list is emptied too.
- It returns `null` while a scan of the database runs or starts, because the run writes its rows
  back. The router then answers `CONFLICT`. For a SQL map the router also refuses while the
  provider `isScanning` or `isAdding`.
- A delete also declines the scan offer, so the app does not offer a scan of a map that the user
  deleted. No MCP tool deletes a map.

## What an assistant can do

- Each engine has the same tools under its own prefix. MongoDB's are `mongodb_map_get`,
  `mongodb_map_scan`, `mongodb_map_open`, `mongodb_map_join_path`, `mongodb_map_findings` and
  `mongodb_map_set_verdict`.
- A MongoDB tool resolves the feature through `toolFeature`, and a SQL one through `sqlAccess`. Each
  refuses a profile of another engine. The rules of the MCP server are on [mcp](mcp.md).
- `mongodb_map_get` answers from the last scan. A SQL engine's `_map_get` reads the catalog. Neither
  starts a scan. A relationship that an assistant
  adds counts as Likely until the user confirms it.

## Related

- [providers](providers.md): the engine registry and its features
- [mcp](mcp.md): the MCP server and its tools
- [schema-analysis](../flows/schema-analysis.md): the schema store that a scan writes through
- [sqlite](sqlite.md): SQLite's map engine
- [clickhouse](clickhouse.md): the ClickHouse engine
