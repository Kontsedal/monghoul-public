---
title: Redis support, the map of its pages and the rules they share
type: module
covers:
  - src/sidecar/providers/redis/
  - src/shared/providers/redis/redisBytesText.ts @9c2723d768c7
  - src/shared/providers/redis/redisLimits.ts @4d2e8acc9af9
  - src/shared/providers/redis/redisTab.ts @4a749c623ebb
edges:
  - {type: related, target: providers.md}
  - {type: related, target: clickhouse.md}
  - {type: uses, target: redis-transport.md}
  - {type: uses, target: redis-connections.md}
  - {type: uses, target: redis-key-browser.md}
  - {type: uses, target: redis-key-inspector.md}
  - {type: uses, target: redis-inspector-edits.md}
  - {type: uses, target: redis-writes.md}
  - {type: uses, target: redis-console.md}
  - {type: uses, target: redis-command-table.md}
  - {type: uses, target: redis-ai-access.md}
  - {type: uses, target: redis-data-transfer.md}
last_verified: 2026-12-22
confidence: high
---

# Redis support

Redis is a key-value store with no SQL. A Redis profile has one tab type with two views: the key
browser and the command console. This page is the map of the Redis pages and holds the rules that
all of them share. Read it first when a task touches Redis.

The trap: a key and a value are bytes, and a count is text. Code that turns a key into a
JavaScript string, or a reply number into a `number`, loses data.

## Which page to open

| To change or understand | Open |
|---|---|
| The RESP codec, one connection, errors, result types, the test fixture, the demo server | [redis-transport](redis-transport.md) |
| The profile, the pool, Stop, Test Connection, the databases listing, the form, the tree, pins | [redis-connections](redis-connections.md) |
| The keys tab, the scan, the key list, Go to key, the Grouped mode | [redis-key-browser](redis-key-browser.md) |
| What the inspector reads and shows for each type, the TTL, a gone or changed key | [redis-key-inspector](redis-key-inspector.md) |
| A staged edit of a value: the change plan, the apply, the draft, the recheck | [redis-inspector-edits](redis-inspector-edits.md) |
| A console write, New Key, Rename, Set TTL, Delete, bulk actions, the unknown outcome | [redis-writes](redis-writes.md) |
| The console's tab, its run, its result views, favorites, history | [redis-console](redis-console.md) |
| The tokenizer, the command table, the classifier, what is stored and what is secret | [redis-command-table](redis-command-table.md) |
| What an assistant can read and write through MCP | [redis-ai-access](redis-ai-access.md) |
| Export keys and Import keys | [redis-data-transfer](redis-data-transfer.md) |

From a source file, `bun run wiki:for <path>` names the page.

## Where the code is

| Directory | What it holds |
|---|---|
| `src/sidecar/providers/redis/` | The sidecar's Redis code: transport, pool, catalog, readers, writes, the console's run. |
| `src/shared/providers/redis/` | What both sides share: the command table, plans, limits, schemas, byte text. |
| `src/sidecar/query/redisTabs/` | The routes of a Redis tab: `redisTabs.ts`, `redisTabsRun.ts`, `redisTabsApply.ts`, `redisBulkRouter.ts`. |
| `src/renderer/features/redis/` | The controllers and views of the key browser, the inspector and the console. |
| `src/renderer/features/sidebar/` | The tree's Redis member, rows, menus and hover cards: `providerTrees/redis/` and `menu/sidebar.redisMenu*.ts`. |
| `src/renderer/workspace/providers/redis/` | What opens a Redis tab, prepares a console run and words a confirm. |

## The rules every Redis page shares

- **Our own client.** The transport is our code over `node:net` and `node:tls`. The app has no
  Redis driver, as it has none for ClickHouse.
- **Bytes stay bytes.** A key and a value travel as base64 between the sidecar and the window. A
  number of a reply stays text, because a 64-bit integer does not fit a JavaScript number.
- **One text for one sequence of bytes.** `redisBytesText` shows valid UTF-8 as text and each other
  byte as `\xNN`. It escapes a control character, a format character such as U+202E or U+FEFF, and a
  backslash. As a result, two keys of different bytes do not show the same text.
- **No total.** A database's key count is known only when the server gave it. A scan loads a part
  of the keys, and each count in the key list is a count of loaded keys.
- **Bounded reads.** Each read has a bound on its items, its bytes and its time
  (`src/shared/providers/redis/redisLimits.ts`). A cut read says that it was cut.
- **No write is sent a second time.** Redis has no rollback. A write with no reply has the outcome
  `unknown`, and the user checks the key.
- **One UI for every engine.** A Redis view uses the shared components through an adapter: the
  tree's row for a key, the shared grid for a value, the shared toolbar and confirm. Do not build
  a Redis copy of a shared component.
- **A password is asked one time.** A profile that saves no password asks at the first read that
  needs it, and a refused password is forgotten.
- **A command can hold a secret.** The logs, the trails and an assistant's view get the redacted
  form of a command. The rules are on [redis-command-table](redis-command-table.md).

## Tests and fixtures

- The Redis test servers are Docker containers: `bun run test:redis:up` and `test:redis:down`.
- The key browser's scenes are in `src/renderer/stories/tabViews.stories.tsx`, with the names
  `RedisKeyBrowser*`. The console's scenes are in `src/renderer/stories/redisConsole.stories.tsx`.
- `docs/features/redis.md` §23 is the user-facing description.

## Related

- [providers](providers.md): the engine registry and the provider runtime
- [clickhouse](clickhouse.md): the other engine with no driver
- [monitoring](monitoring.md): the Cluster Monitor of a Redis server
