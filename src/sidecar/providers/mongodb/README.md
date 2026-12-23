# MongoDB adapter

This folder is the MongoDB adapter of the sidecar. It holds what only MongoDB has: the driver's
clients, its auth methods, the script runtime, the catalog, Atlas, and users and roles. Each other
engine keeps its adapter the same way, in `providers/<engine>/`.

A product feature stays in its domain folder, with an engine prefix in its name. MongoDB's tab
routes are in `query/mongodbTabs.ts`, its transfers in `dataTransfer/`, its map in `databaseMap/` and its monitor
in `monitoring/`. The PostgreSQL, ClickHouse, SQLite and Redis features sit beside them.

Only this folder and a named list of files import `mongodb` or `bson`.
`src/sidecar/providers/__tests__/mongodbDriverImports.unit.test.ts` holds the list, so a new import of the driver
outside this folder fails until someone names it there.

| Path | What it holds |
|---|---|
| `mongodbRuntime.ts` | Builds MongoDB's clients, services, features and executor, once for the runtime. |
| `mongodbFeatures.ts` | The map from a MongoDB feature's name to its typed implementation. |
| `client/` | The driver's clients: the pool, the client factory, the URI and options, bson, and the admin, catalog and monitoring clients. |
| `script/` | The script runtime: the kernel, the query executor, the sandbox, the preview and the export stream. `script/worker/` holds the worker, its pool, its protocol and the user code's compiler. `script/dbProxy/` holds the db proxy, its cursor and calls, and the write guard. |
| `catalog/` | `ConnectionService`, the catalog reads and its cache tables, and the collection and admin writes. |
| `schema/` | Schema sampling and analysis, the schema store and the size stats. |
| `auth/` | The auth methods: one strategy for each driver mechanism, the OIDC sign-in, and the credentials in a URI. |
| `atlas/` | The Atlas API client, its credentials, discovery and probe, the `atlas` router, and the error mapping. |
| `users/` | Users and roles: the `users` router, `UsersService`, and the Atlas user provider. |
