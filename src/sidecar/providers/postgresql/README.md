# PostgreSQL adapter

This folder is the PostgreSQL adapter of the sidecar. The adapter files load `pg`, `pg-cursor`
and the parser. `postgresqlRuntime.ts` builds them once for the runtime.

| Folder | What it holds |
|---|---|
| `client/` | The connection, the driver, TLS, the contexts, errors, Test Connection, leases, admission and the server version. |
| `catalog/` | The catalog reads, their SQL, the DDL reads, describe and the Database Map's catalog read. |
| `statements/` | Reading SQL text: the parser and its WASM asset, classify, the analysis, the relation reads, the write targets and the filter check. |
| `run/` | A run: the executors, the reads, stop, the run identity, the script executor, maintenance, the index probe, the parameter types and the run wiring. |
| `sessions/` | The open transactions: their runs, commit and control. |
| `writes/` | Writes and grid edits: the write query, the edit capture and statements, and mutations. |
| `transfer/` | Table export and import, and the Generate Data facts. |
| `monitor/` | The Cluster Monitor. |
| `contract/` | The files that load no PostgreSQL package. See below. |

## The contract

`contract/` holds the PostgreSQL files that load no PostgreSQL package: the config and request
schemas, the scope, the run and script plans, the redaction, the result, the catalog cache and
pins, the profiles repository and the session secrets. Code outside this folder may import them,
and the renderer's build may reach them.

`tests/rules/acquisitionAudit.unit.test.ts` holds the boundary:

- Only the adapters import a PostgreSQL package. A file under `contract/` that imports one fails.
- Outside the adapters, only `providers/connectionTestLog.ts` and `providers/providerRuntime.ts`
  import an adapter file by value.
- The worker entry reaches no adapter file and no PostgreSQL package.
