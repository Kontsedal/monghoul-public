---
title: Shared code (src/shared/)
type: module
covers:
  - src/shared/
  - src/shared/types.ts @4a404e55f71b
  - src/shared/events.ts @f0950d50e485
  - src/shared/snippetDefaults.ts @cd8741937460
  - src/shared/snippetPlaceholder.ts @65814e6550c9
  - src/shared/transformer.ts @517656d356ec
  - src/shared/writeProtection.ts @bc45e07a0488
  - src/shared/theme/
edges:
  - {type: related, target: ../decisions/event-bus-atomic-events.md}
  - {type: related, target: ../decisions/lightweight-trpc-transformer.md}
last_verified: 2026-12-22
confidence: high
---

# Shared code (`src/shared/`)

This folder holds the code that both the sidecar, which is the server process, and the renderer (the
React window) import: the types, the events and a few utilities. Read this page before you change a
type that crosses between them, or when you look for where a shared rule lives. The trap: a
Node-only or browser-only import here breaks the other side.

## Files

| File | Purpose |
|---|---|
| `types.ts` | Most cross-boundary types (`Tab`, `Workspace`, `QueryTab` (with `payloadUnavailable`, set when a newer app saved the row: [modules/workspace](workspace.md)), `Connection`, `Database`, `Collection`, `SchemaField`, etc.). Re-exports the connection, event, sidebar tree, chart, tab type and provider tab types from their modules in `src/shared/` |
| `events.ts` | `AtomicEvent` discriminated union — every server→renderer broadcast event. See [decisions/event-bus-atomic-events](../decisions/event-bus-atomic-events.md) |
| `snippetDefaults.ts` | Default code snippets shipped with the app (renderer Monaco picks them up; sidecar seeds them into `snippets` on first run) |
| `snippetPlaceholder.ts` | `fillCollectionName(code, name)` puts a collection name into snippet code as that name, whatever characters it holds. A scanner finds the place (a string, a template, a regular expression, a comment or code), and each place's escape is also inert in the others, so a scanner that reads a snippet wrong cannot let a name run code. The stored template keeps the `{{collectionName}}` placeholder. `nameInString(name)` gives a completion the same string escape for a name it inserts into an open string |
| `transformer.ts` | Lightweight tRPC data transformer that round-trips Dates and nothing else, with a lazy copy. A plain object whose one key is `__date` or `__plain` crosses inside `{__plain: …}`, so the other side reads it as an object. See [decisions/lightweight-trpc-transformer](../decisions/lightweight-trpc-transformer.md) |
| `writeProtection.ts` | `detectDestructiveOperations(code)` + `checkWriteProtection(config, dbName, code)` — finds the destructive operations in a query's text and whether they meet the connection's protected databases and collections. See [modules/write-protection](write-protection.md) |
| `chart/chartExactness.ts` | `inexactChartFields` and `roundedChartNote`: which chart fields hold a Long beyond 2^53 or a Decimal128, and the note a chart shows for them. The chart view and `chart_set` share it ([flows/exact-result-types](../flows/exact-result-types.md)) |
| `theme/` | Theme-related types and shared utilities (theme system in [modules/theme](theme.md)) |
| `appRouter.ts` | The type of the tRPC router, and the one module here that imports from `src/sidecar/`. Only the modules that build a tRPC client import it |
| `providers/` | The contracts of each engine: requests, results, tab payloads, plans and monitor samples |
| `mcp/`, `databaseMap/`, `query/`, `tree/` | The rules both sides share for AI Access, the Database Map, a stored result and the sidebar tree |
| `activity.ts`, `operations.ts` | The log row and the running operation as both sides read them |

## Conventions

- Anything imported by **both** the sidecar (`src/sidecar/`) and the renderer (`src/renderer/`) lives here. If only one side needs it, keep it on that side.
- No Node-only or browser-only APIs. No runtime tRPC import either (the transformer here is the shape; tRPC setup happens per-side).
- Types here are the *contract*. If you change a type shape, both sides recompile.

## How to navigate

- "Where is this type defined?" → start at `types.ts`.
- "What event types exist?" → `events.ts` (one discriminated union; grep for the event name there).
- "How does Monghoul decide a query is destructive?" → `writeProtection.ts` `DESTRUCTIVE_OPERATIONS` pattern list.

## Related

- [decisions/event-bus-atomic-events](../decisions/event-bus-atomic-events.md).
- [decisions/lightweight-trpc-transformer](../decisions/lightweight-trpc-transformer.md).
