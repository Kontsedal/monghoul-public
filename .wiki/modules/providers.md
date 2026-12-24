---
title: Providers, the map of the provider pages and the rules they share (src/sidecar/providers/)
type: module
covers:
  - src/sidecar/providers/providerRuntime.ts @30e16586c78b
  - src/sidecar/providers/providerRegistry.ts @1cb24240ea43
  - src/sidecar/providers/profile/providerProfilesService.ts @7368f4c90217
edges:
  - {type: uses, target: storage.md}
  - {type: related, target: connections.md}
  - {type: related, target: api-composition.md}
  - {type: related, target: sidebar.md}
  - {type: related, target: ../pitfalls/trpc-and-mcp-share-one-runtime.md}
  - {type: related, target: mcp.md}
  - {type: related, target: query-run-coordinator.md}
  - {type: documented-in, target: ../guides/db-guide.md}
  - {type: uses, target: providers-runtime.md}
  - {type: uses, target: providers-profiles.md}
  - {type: uses, target: providers-generations.md}
  - {type: uses, target: providers-catalog.md}
  - {type: uses, target: providers-catalog-postgresql.md}
  - {type: uses, target: postgresql-connections.md}
last_verified: 2026-12-22
confidence: high
---

# Providers

A provider is the kind of database that a saved connection names: `mongodb`, `postgresql`,
`clickhouse`, `sqlite` or `redis`. A profile is one saved connection. The provider layer is what the
engines share: one runtime, one registry, one profile service and one catalog service. Read this
page before you change code under `src/sidecar/providers/` or add an engine. It is the map of the
provider pages and holds the rules that all of them share.

The trap: `ConnectionsRepository` decodes only MongoDB rows. Code that must see the rows of each
provider uses `count`, `nameExists`, `allIds`, `providerOf` or `summaries`. A list that reads
`getAll` leaves out each connection of another engine, with no error.

## Which page to open

| To change or understand | Open |
|---|---|
| The runtime and its disposal, the registry, the two identity columns, the SQL provider table, `PROVIDER_UNAVAILABLE`, the action registry | [providers-runtime](providers-runtime.md) |
| The profile service and its critical section, configuration revisions, the delete, the providerProfiles routes, the secrets sweep | [providers-profiles](providers-profiles.md) |
| What a profile generation owns, what an edit or a delete closes, session passwords, SSH host keys | [providers-generations](providers-generations.md) |
| The catalog service, the providerCatalog routes, pins, the SQL catalog cache, the palette's read | [providers-catalog](providers-catalog.md) |
| The PostgreSQL listings, descriptions, Browse and the CREATE text of a relation | [providers-catalog-postgresql](providers-catalog-postgresql.md) |
| A PostgreSQL profile from the form to the socket: secrets, contexts, Test Connection, the locator | [postgresql-connections](postgresql-connections.md) |

Each engine has its own pages: [postgresql-runs](postgresql-runs.md), [clickhouse](clickhouse.md),
[sqlite](sqlite.md) and [redis](redis.md) are the entry points. From a source file,
`bun run wiki:for <path>` names the page.

## The rules every provider page shares

- **One runtime.** `providerRuntime.ts` builds the owners and the services one time, with one
  runtime for each engine, and both transports use it: the tRPC router and the MCP server. Its
  `dispose` closes each owner.
- **Two identity columns.** Each `connections` row has a `provider_id` and a `config_revision`. The
  revision rises on each saved edit of the configuration.
- **A generation owns its resources.** The clients, pools and tunnels of a profile belong to one
  generation of its configuration. An edit that changes the client key closes them. Compare the
  client key and not the revision alone, or an edit of a run policy stops a running query.
- **Checks and writes share a critical section.** The profile service runs a check and its write
  inside one section, and it runs no network wait there.
- **An engine that the build does not hold answers `PROVIDER_UNAVAILABLE`.** A route decodes a row
  of such an engine as unavailable. It does not fail, and it does not show the row as MongoDB. An
  engine without the feature that a route needs answers `CAPABILITY_UNAVAILABLE`.
- **Each engine has its own cache tables or cache class.** MongoDB lists into the tables of
  `MongoCatalogModel`. The other engines share the `provider_resources` tables through a cache class
  each.
- **One cache writer for each engine.** A catalog write commits only after it checks that it is
  still the newest listing of the current revision.
- **A description has no side effect.** A catalog read calls no routine and changes nothing on the
  server.
- **One UI for every engine.** An engine reaches the shared views through an adapter. The SQL
  provider table is the one in the sidecar. The one in the window is
  `src/renderer/workspace/providers/sql/sqlClientAdapters.ts`.

## Add an engine

1. Register it in `src/sidecar/providers/providerRegistry.ts` with its features.
2. Write its profile codec and add it to `src/sidecar/providers/profile/profileCodecs.ts`. The codec
   reads and writes the settings of one saved connection.
3. Write `src/sidecar/providers/<engine>/<engine>Runtime.ts` with a `create<Engine>Connections` and a
   `create<Engine>Runtime`. Add both to `providerRuntime.ts`, and the close of its resources to
   `src/sidecar/providers/profile/profileResources.ts`.
4. Add its row to the SQL provider table, `src/sidecar/providers/sql/run/sqlProviderTable.ts`. An
   engine with no SQL goes into `src/sidecar/providers/command/commandProviderTable.ts`.
5. In the window, add its connection form in
   `src/renderer/features/modals/system/connectionModal/`, and its row in `SHIPPED_NAVIGATION` of
   `src/renderer/workspace/providers/navigation/providerNavigationRegistry.ts`, which builds its
   sidebar tree. A SQL engine also needs its adapter in `sqlClientAdapters.ts`.
6. Run `src/sidecar/providers/__tests__/engineLists.unit.test.ts`. It finds each source file that
   names at least two SQL engines and not Redis. Read its list to find where your engine must join.
   It does not look for the new engine by name.

[how-to-engine](../guides/how-to-engine.md#a-new-engine) has the full order, from the profile to MCP, and
the audit tests. [providers-runtime](providers-runtime.md) holds the detail of the sidecar steps.
[redis-transport](redis-transport.md) shows them for an engine with no SQL.

## Related

- [connections](connections.md): the MongoDB connection domain
- [storage](storage.md): the store and its migration stages
- [how-to-sidecar](../guides/how-to-sidecar.md#a-store-column): how to change the schema
