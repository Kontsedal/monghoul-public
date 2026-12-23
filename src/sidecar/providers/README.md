# Providers

This folder holds the parts of the sidecar that every engine shares, and one adapter folder for
each engine. An engine's adapter is in `providers/<engine>/`, such as `providers/mongodb/`.

The root keeps the entry points other folders import: the provider runtime and its types, the
registry, the engine runtime, the runtime models, the unavailable provider and the connection
test log.

| Folder | What it holds |
|---|---|
| `run/` | Every engine's run: the query run coordinator, the operation registry and results, the tab results, the admission wait and the request digest. |
| `writes/` | The write receipts, their model and repository, and the write reviews. |
| `assistant/` | AI access: the provider approvals, the server-wide scope and the result projection. |
| `profile/` | The connection profiles, their secrets and the SSH config. |
| `catalog/` | The provider catalog, its cache, its pins and the pins model. |
| `command/` | The command providers, such as Redis, and their table. |
| `sql/` | The code the SQL engines share: catalog, profile, run, writes and transfer. |

## Names of an engine's sub-folders

An engine folder uses the same name for the same concern. The engine prefix stays on each file
name, so `clickhouse/catalog/clickhouseCatalog.ts` keeps its prefix.

| Sub-folder | What it holds |
|---|---|
| `client/` | The connection, the driver or transport, TLS, errors, Test Connection and leases. |
| `catalog/` | The catalog reads, the cache, describe, the locator, the pins and the Database Map's catalog read. |
| `statements/` | Reading SQL text: tokens, the parser, classify, scope and redaction. |
| `run/` | A run: the SQL adapter, the run plan, the executors, the reads, the result and the script. |
| `writes/` | Writes and grid edits: the write executor, the edit capture and statements, and mutations. |
| `transfer/` | Table export and import, and the Generate Data facts. |
| `monitor/` | The Cluster Monitor. |

Some names belong to one engine:

- PostgreSQL: `contract/` holds the files that load no PostgreSQL package, and `sessions/`
  holds the open transactions. See its `README.md`.
- SQLite: `host/` holds the host process. SQLite has no client.
- Redis: `inspector/` holds the key inspector, and `assistant/` holds AI access.
- MongoDB: `client/`, `auth/`, `script/`, `catalog/`, `schema/`, `atlas/` and `users/`. See its
  `README.md`.

An engine's root keeps its runtime, its config schema, its profile codec and its `README.md`.
