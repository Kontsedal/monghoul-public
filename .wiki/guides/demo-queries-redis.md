---
title: Demo queries for Redis
type: guide
covers:
  - docker/docker-compose.demo.yml @20588b7afd2d
  - scripts/lib/demoSeeds/redisDemo.ts @6c78f36ce957
  - docker/redis-demo/users.acl @c43e0586526d
edges:
  - {type: part-of, target: demo-queries.md}
last_verified: 2026-12-22
confidence: high
---

# Demo queries for Redis

The repository has a demo Redis server with seeded data, for checking the app by hand and for demo
videos. Read this page to connect to it, and to see what it holds and what each command should answer.

## Redis demo server

`bun run demo:up` starts the Redis demo server beside the others and seeds it. It is Redis 8.10.3
with its JSON and vector set modules, on loopback only. It keeps no data on disk, so `bun run
demo:seed` writes the seed again, and the seed flushes only its databases 0 and 1.

Add a connection with the database type Redis:

| Field | Admin | Reader |
|---|---|---|
| Host | `127.0.0.1` | `127.0.0.1` |
| Port | `56399` | `56399` |
| Database | `0` | `0` |
| User | `monghoul_demo` | `demo_reader` |
| Password | `monghoul-demo` | `monghoul-demo-reader` |
| TLS (Security tab) | Off | Off |

Or paste `redis://monghoul_demo:monghoul-demo@127.0.0.1:56399/0`. The `default` user is off, so a
connection with no user is refused.

### What the seed holds

- `db0`, 327 keys:
  - strings: `config:app:name`, `config:app:version`, `counter:visits` (`1284503`),
    `counter:signups`, `str:greeting` (`hello`), `str:unicode`, `flag:maintenance`, and
    `blob:logo`, 16 bytes that are not text;
  - `user:1` to `user:200` and `product:1` to `product:60`, hashes;
  - 40 `session:*` hashes with a time to live of 2 hours, 1 day, 7 days or 30 days;
  - the lists `queue:emails`, with 30 items, and `queue:retry`, with 5;
  - the sets `tags:post:1` to `tags:post:5` and `online:users` (20);
  - the sorted sets `leaderboard:global`, with 100 players and no tie, and `leaderboard:weekly` (30);
  - `stream:orders`, 40 entries, with the group `billing` (2 consumers, 12 pending, 25 not read)
    and the group `shipping`, with 1 consumer and all read and acknowledged;
  - `hll:visitors:2026-11-01`, a HyperLogLog;
  - `geo:stores` with 5 stores, and `bits:flags` with 5 bits;
  - the JSON keys `json:product:1` and `json:settings`, where `max_upload` is 9007199254740993;
  - `vset:products`, a vector set, which is a type Monghoul does not read;
  - `hashttl:features` (a hash field with a time to live), and the marker `demo:info`.
- `db1`, 1,200 `cache:page:*` strings with a time to live of 90 days.

The sessions of 2 hours end two hours after the seed, and the count of `db0` drops by 10. Run
`bun run demo:seed` to write them again.

### The key browser

1. Open `db0` and then Browse keys. The tree shows `db0` with 327 keys and `db1` with 1,200.
2. Type `session:*` and Scan: 40 keys, each with a time to live that counts down.
3. Type `user:*`, choose the type `hash` and Scan: 200 keys. Grouped shows a folder `user`.
4. Select `leaderboard:global`: a sorted set of 100 items. Select `stream:orders`: 40 entries,
   and the second tab shows the groups `billing` and `shipping` and their consumers.
5. Select `blob:logo`: it opens on Hex. Select `json:settings`: the number past 2^53 keeps every
   digit. Select `vset:products`: the panel of a type Monghoul does not read shows its info
   command.
6. Open `db1` and Scan: 500 keys and Scan more.

### Export keys

In the key browser of `db0`, set the pattern `user:*` and the type `hash`, press Export, and
save `users.jsonl`. The file has a header line, 200 key lines of type `hash` and a summary line
with `"keys":200` and `"ended":"complete"`. Export Keys on the `db0` row of the tree exports every
key; `vset:products` is left out and counted as `otherType`. The `ttlMs` of a `session:*` line is
a number, and of a `user:*` line it is `null`.

### The console reads

Open the Command console of `db0`. Each command is a read the console runs. Put the caret on a
line and Run.

```redis
GET str:greeting
```

`hello`.

```redis
GET counter:visits
```

`1284503`, as text.

```redis
HMGET user:7 name email plan visits
```

`Kenji Tanaka`, `kenji.tanaka7@example.com`, `pro` and `91`.

```redis
SCAN 0 MATCH session:* COUNT 100
```

A cursor and session keys: `session:` and 8 hex digits.

```redis
ZREVRANGE leaderboard:global 0 2 WITHSCORES
```

`player:1` with 99024, `player:2` with 98048 and `player:3` with 97072.

```redis
ZSCORE leaderboard:global player:10
```

`90230`.

```redis
ZREVRANK leaderboard:global player:10
```

`9`.

```redis
XLEN stream:orders
```

`40`.

```redis
XRANGE stream:orders - + COUNT 2
```

The entry `1761955200000-0` is order 1001, and `1761955260000-0` is order 1002.

```redis
XINFO GROUPS stream:orders
```

Two groups: `billing` with 2 consumers, 12 pending and a lag of 25, and `shipping` with 1
consumer, 0 pending and a lag of 0.

```redis
XPENDING stream:orders billing
```

12 pending, from `1761955380000-0` to `1761956040000-0`: 7 for `worker-1` and 5 for `worker-2`.

```redis
LRANGE queue:emails 0 2
```

Three JSON texts.

```redis
SSCAN online:users 0 COUNT 100
```

The 20 members.

```redis
PFCOUNT hll:visitors:2026-11-01
```

`1006`: the estimate of 1,000 visitors.

```redis
GEOSEARCH geo:stores FROMLONLAT 13.36 38.11 BYRADIUS 200 km ASC WITHDIST
```

`Palermo` at 0.6299 km and `Catania` at 166.1385 km.

```redis
BITCOUNT bits:flags
```

`5`.

```redis
JSON.GET json:product:1
```

`{"name":"Product 1","price_cents":1040,"tags":["new","sale"]}`.

```redis
OBJECT ENCODING user:7
```

`listpack`.

```redis
INFO keyspace
```

`db0:keys=327` and `db1:keys=1200`, with their expiry counts.

### What the console refuses

Run each of these and read the refusal under the command.

```redis
KEYS *
```

```redis
SELECT 1
```

```redis
EVAL "return 1" 0
```

```redis
FLUSHDB
```

As `monghoul_demo`, a write such as `SET str:greeting bye` runs. As `demo_reader`, the reads above run,
and a write is the server's NOPERM.

### What to check after `bun run demo:up`

- `monghoul-redis-demo` is healthy, and the output ends with "The Redis demo server holds the seed
  (db0, db1)."
- `bun run demo:check` exits 0. A key in `db5`, such as
  `redis-cli -p 56399 --user monghoul_demo --pass monghoul-demo -n 5 SET x 1`, makes it report a
  stray database and exit 1. Delete the key after.
- The tree, the key browser, Export keys and the console answer as above, and Test Connection works for
  both users.
