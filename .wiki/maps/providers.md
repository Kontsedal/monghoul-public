# Map: providers, Redis and the shared features

The provider layer that every engine shares, the Redis engine, and the features that serve several
engines: data transfer, the Database Map, the Cluster Monitor and the operation logs. Each line is
one page and the question it answers. Back to [the router](../index.md).

## The provider layer

- [providers](../modules/providers.md): what is a provider, and which page covers each part of the layer?
- [how-to-engine](../guides/how-to-engine.md): how do I add an engine, a Redis type or a script helper?
- [providers-runtime](../modules/providers-runtime.md): who owns the live clients, and how does a build register its providers?
- [providers-profiles](../modules/providers-profiles.md): who writes a connection profile, and how do revisions and delete work?
- [providers-generations](../modules/providers-generations.md): what does an edit close, and who trusts an SSH host key?
- [providers-catalog](../modules/providers-catalog.md): what do the sidebar, the palette and MCP read from the catalog and its cache?
- [trpc-and-mcp-share-one-runtime](../pitfalls/trpc-and-mcp-share-one-runtime.md): which services do tRPC and MCP share, and what still needs two wires?

## Operations and their logs

- [OperationsModel](../entities/OperationsModel.md): where does every server-side operation live while it runs?
- [operation-lifecycle](../flows/operation-lifecycle.md): how does an operation register, push progress, merge and cancel?
- [workers](../modules/workers.md): how do export, import, Generate Data and copy run in workers?
- [operation-logs](../modules/operation-logs.md): what is one `operation_logs` row, and who writes it?
- [connection-log](../modules/connection-log.md): how are test, open and reconnect attempts recorded, step by step?
- [logs-modal](../modules/logs-modal.md): how does the Operation Logs window read, filter and show the rows?

## Data transfer

- [dataTransfer](../modules/dataTransfer.md): which page covers export or import, and what does a failed one leave?
- [dataTransfer-mongodb](../modules/dataTransfer-mongodb.md): how are MongoDB documents exported, imported, copied and generated?
- [dataTransfer-sql-export](../modules/dataTransfer-sql-export.md): how is a SQL table, database or draft result exported?
- [dataTransfer-sql-import](../modules/dataTransfer-sql-import.md): how does Import into Table read a file into a SQL table?
- [dataTransfer-sql-generate](../modules/dataTransfer-sql-generate.md): how does Generate Data fill a SQL table?
- [deliberate-duplication-in-dataTransfer](../pitfalls/deliberate-duplication-in-dataTransfer.md): which near-copies must not be merged?
- [byte-order-marks-at-read-boundaries](../pitfalls/byte-order-marks-at-read-boundaries.md): why does an imported file lose its first column name?
- [generated-data-must-satisfy-the-collection](../pitfalls/generated-data-must-satisfy-the-collection.md): why do generated documents fail to insert?

## Database Map

- [database-map](../modules/database-map.md): what does the Database Map draw, and which page covers each part?
- [database-map-scan](../modules/database-map-scan.md): how does the scan of a MongoDB database find references?
- [database-map-sql](../modules/database-map-sql.md): how is a PostgreSQL, ClickHouse or SQLite map read from the catalog?
- [database-map-tab](../modules/database-map-tab.md): how do the map's canvas, colours, progress and exports work?
- [database-map-references](../modules/database-map-references.md): how do the map's references reach the editors and the results?

## Cluster Monitor

- [monitoring](../modules/monitoring.md): what does the Cluster Monitor show, and which rules do all engines share?
- [monitoring-view](../modules/monitoring-view.md): how do the monitor's controller, adapters and views work in the renderer?
- [monitoring-mongodb](../modules/monitoring-mongodb.md): how does the monitor sample MongoDB, kill an operation and use the profiler?
- [monitoring-postgresql](../modules/monitoring-postgresql.md): how does the monitor sample PostgreSQL, cancel and terminate?
- [monitoring-clickhouse](../modules/monitoring-clickhouse.md): how does the monitor read every ClickHouse replica and the query log?
- [monitoring-redis](../modules/monitoring-redis.md): how does the monitor read Redis INFO, the client list and the slow log?

## Redis

- [redis](../modules/redis.md): which page covers which part of Redis, and which rules do they share?
- [redis-transport](../modules/redis-transport.md): how does our own Redis client read replies, and what are the result types?
- [redis-connections](../modules/redis-connections.md): how does a Redis profile connect, and what does the sidebar show of it?
- [redis-command-table](../modules/redis-command-table.md): how is console text tokenized, classed and planned?
- [redis-console](../modules/redis-console.md): how does the console run commands and store the reply?
- [redis-key-browser](../modules/redis-key-browser.md): how do the keys tab, the scan and Go to key work?
- [redis-key-inspector](../modules/redis-key-inspector.md): how is one key read and shown, with its TTL?
- [redis-inspector-edits](../modules/redis-inspector-edits.md): how is an edit of a value staged, planned, applied and checked again?
- [redis-writes](../modules/redis-writes.md): how are console writes, key actions and bulk actions kept safe?
- [redis-data-transfer](../modules/redis-data-transfer.md): how do Export keys and Import keys work?
- [redis-ai-access](../modules/redis-ai-access.md): what can an assistant read and run on Redis through MCP?
