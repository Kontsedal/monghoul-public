---
title: Demo Queries
type: guide
covers:
  - docker/docker-compose.demo.yml @20588b7afd2d
edges:
  - {type: related, target: demo-queries-mongodb.md}
  - {type: related, target: demo-queries-mongodb-datasets.md}
  - {type: related, target: demo-queries-postgresql.md}
  - {type: related, target: demo-queries-postgresql-writes.md}
  - {type: related, target: demo-queries-clickhouse.md}
  - {type: related, target: demo-queries-redis.md}
last_verified: 2026-12-22
confidence: high
---

# Demo Queries

Ready-to-paste queries and steps for the demo servers of `docker/docker-compose.demo.yml`. Every
port listens on `127.0.0.1` only. Each page gives the login of its server.

The trap: a second `docker compose up` alone keeps the old PostgreSQL and ClickHouse rows. `bun run
demo:up` recreates both containers, so it starts them from the seed.

## Start and check the servers

```bash
bun run demo:up        # start every demo server, seed MongoDB and Redis, write the SQLite file
bun run demo:seed      # write the MongoDB, Redis and SQLite seeds again
bun run demo:check     # check the servers against their seeds
bun run demo:down      # stop them and remove their data
bun run demo:clean     # drop MongoDB databases that the seed did not make
bun run demo:sqlite    # write the SQLite demo file
```

| Server | Address |
|---|---|
| MongoDB | `mongodb://localhost:27099` |
| PostgreSQL | `127.0.0.1:54099` |
| ClickHouse (HTTP) | `127.0.0.1:58099` |
| Redis | `127.0.0.1:56399` |

## Which page to open

| To try | Open |
|---|---|
| MongoDB finds, aggregations, writes, scripts with Faker or Lodash, explain plans, the Database Map's `shop` | [demo-queries-mongodb](demo-queries-mongodb.md) |
| MongoDB data for charts: HR, analytics, blog, sensors, places, gaming | [demo-queries-mongodb-datasets](demo-queries-mongodb-datasets.md) |
| PostgreSQL reads, value types, limits, roles, the Database Map | [demo-queries-postgresql](demo-queries-postgresql.md) |
| PostgreSQL writes, click to filter, grid edits, VACUUM and other commands | [demo-queries-postgresql-writes](demo-queries-postgresql-writes.md) |
| ClickHouse reads, the map, writes, grid edits | [demo-queries-clickhouse](demo-queries-clickhouse.md) |
| Redis key browser, export, console reads and refusals | [demo-queries-redis](demo-queries-redis.md) |
