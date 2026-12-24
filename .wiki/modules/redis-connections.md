---
title: Redis connections (the profile, the pool, Test Connection, the databases and the tree)
type: module
covers:
  - src/shared/providers/redis/redisConfig.ts @bc7e2301867d
  - src/shared/providers/redis/redisLocator.ts @99bf8f68c331
  - src/shared/providers/redis/redisNavigation.ts @54cb9d7519b7
  - src/shared/providers/redis/redisUrl.ts @37e64e3b476f
  - src/sidecar/providers/redis/redisConfigSchema.ts @ea8cc52ddc0a
  - src/sidecar/providers/redis/catalog/redisPinsRepository.ts @26efbce1dfa1
  - src/sidecar/providers/catalog/providerCatalogRedis.ts @3c83b92696df
  - src/sidecar/providers/redis/client/redisEndpoint.ts @eb45b745f605
  - src/sidecar/providers/redis/client/redisConnections.ts @d96582cd5d9a
  - src/sidecar/providers/redis/client/redisGeneration.ts @01362632d24f
  - src/sidecar/providers/redis/client/redisBrowse.ts @d55297aff3e2
  - src/sidecar/providers/redis/client/redisTest.ts @edcfdac54c8b
  - src/sidecar/providers/redis/client/redisConnect.ts @065b51ee0433
  - src/sidecar/providers/redis/catalog/redisCatalog.ts @90cc98ff4719
  - src/sidecar/providers/redis/catalog/redisCatalogService.ts @49ff04228d93
  - src/sidecar/providers/redis/catalog/redisServerInfo.ts @0cb073344f8b
  - src/renderer/data/queries/catalog/redisCatalog.ts @03fbef91865c
  - src/renderer/features/sidebar/providerTrees/redis/sidebar.redisNavigation.ts @fedc9b68dacf
  - src/renderer/features/sidebar/providerTrees/redis/sidebar.redisRows.ts @2e1a49fc3030
  - src/renderer/features/sidebar/providerTrees/redis/sidebar.redisTree.ts @61975fcbc712
  - src/renderer/features/sidebar/menu/sidebar.redisMenu.ts @fb24c217976a
  - src/renderer/features/sidebar/menu/sidebar.redisMenuActions.ts @1d725fcf0628
  - src/renderer/features/sidebar/providerTrees/redis/sidebar.redisPreview.ts @8124eb5c0f7b
  - src/renderer/features/modals/system/connectionModal/redis/redisForm.draft.ts @30b9fb4186b2
  - src/renderer/features/modals/system/connectionModal/redis/redisForm.controller.ts @6ee9be364d7a
  - src/renderer/features/modals/catalog/redisServerInfoModal/redisServerInfoModal.controller.ts @814ab37a3e83
  - src/renderer/features/commandPalette/items/commandPalette.redisItems.ts @d36033ab1ae9
  - src/sidecar/providers/redis/catalog/redisCatalogCache.ts @0a4e7de5b54c
  - src/sidecar/providers/redis/catalog/redisLocator.ts @1f9082fb3b87
  - src/renderer/features/modals/catalog/redisServerInfoModal/index.tsx @5fb361ceeada
  - src/renderer/features/modals/system/connectionModal/redis/redisForm.securityTab.tsx @34ca4efab969
  - src/renderer/features/modals/system/connectionModal/redis/redisForm.view.tsx @5d25d229819c
  - src/shared/providers/redis/redisCatalog.ts @969bf955ff16
  - src/shared/providers/redis/redisProfile.ts @757f205f84c6
edges:
  - {type: uses, target: redis.md}
  - {type: uses, target: redis-transport.md}
  - {type: uses, target: redis-key-browser.md}
  - {type: uses, target: redis-console.md}
  - {type: uses, target: providers.md}
  - {type: uses, target: sidebar.md}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/client/__tests__/redisConnections.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/client/__tests__/redisTest.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/catalog/__tests__/redisCatalogService.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/profile/__tests__/redisFormContract.unit.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/providerTrees/redis/__tests__/sidebar.redisNavigation.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/commandPalette/__tests__/commandPalette.redis.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Redis connections

This page covers how a Redis profile connects and what the sidebar shows of it. Its parts are the
profile, the pool, Stop, Test Connection, the databases listing, the form, the tree and Ctrl+K.
Read it before you change how a connection opens, closes or lists its databases.

The trap: the cached listing reads no server. `listDatabases` with no `refresh` needs no password
and opens no connection. A change that makes it read the server connects each open root at the
app's start, and it prompts for a password that no user asked to give.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/redis/client/redisConnections.ts` | `RedisConnections`, the pool, and `read`. |
| `src/sidecar/providers/redis/client/redisGeneration.ts` | A generation, `clientKeyOf`, `stopConnection`. |
| `src/sidecar/providers/redis/client/redisBrowse.ts` | `RedisBrowse`: the browse connection and the kill. |
| `src/sidecar/providers/redis/catalog/redisCatalogService.ts` | `RedisCatalog`: the listing and its page. |
| `features/sidebar/providerTrees/redis/sidebar.redisNavigation.ts` | The navigation member of one profile. |
| `features/sidebar/providerTrees/redis/sidebar.redisRows.ts` | The rows as data: databases, entry rows, notes. |
| `features/sidebar/providerTrees/redis/sidebar.redisTree.ts` | `createRedisTree`: refresh, targets, `openEntry`. |
| `features/sidebar/menu/sidebar.redisMenu.ts` | The menus. `sidebar.redisMenuActions.ts` runs them. |
| `features/modals/system/connectionModal/redis/` | The form's draft and controller. |

The renderer paths in the table are under `src/renderer/`.

## The profile

- A Redis profile is one `connections` row with `provider_id = 'redis'`. `RedisConfig` is its
  `provider_config`, version 1. The row codec is the shared SQL one, see [providers](providers.md).
- The config holds no secret. The password and the SSH password are envelopes. There is no third
  secret, so the app refuses an encrypted client key.
- `redisConfigSchema` reads the config strictly, with the ranges of `redisLimits.ts`.
- An empty user means the server's `default` user. The database index is 0 to 65,535, and the
  server's range error is the real bound.
- TLS is `disable`, `verify-system` or `verify-ca`. A CA file goes with `verify-ca` only, and
  `verify-ca` needs one. A client certificate and a client key go together.
  `skipHostCheck` skips the host name check only.
- The key separator is one of `:`, `/`, `.`, `|`, `_`, `#` or none. The scan count is 100 to 5,000.
- The profile has no result cap and no run on open, because a Redis result has fixed bounds.
- `stageEdits` is absent or true for the inspector's draft, and false for edits that write when
  they are saved ([redis-inspector-edits](redis-inspector-edits.md)). It is a `view` key of
  `REDIS_PROFILE_KEYS`, so a change of it keeps the revision and leaves a draft as it is.
- The form seeds Save password from the view's `savePassword`. `passwordSaved` is false for a
  profile with no password, so a seed from it would make that profile ask on each read.

## The endpoint and the pool

- `redisEndpointOf` removes one pair of IPv6 brackets from the saved host. That host is the TLS
  name. Through an SSH tunnel the connection dials 127.0.0.1 at the tunnel's port.
- An empty user goes to the transport as no user, because `AUTH "" password` answers WRONGPASS.
- A TLS file that cannot be read gives `Cannot read the <role> file <path>.`
- A generation is one profile between two edits that change `clientKeyOf`. It holds the tunnel,
  the TLS file texts, the browse connection, the monitor connection and four permits
  (`RD_PROFILE_REQUESTS`). It opens the tunnel and reads the files one time.
- A fifth caller waits first in, first out, and reports its wait with `admissionWaitOf`.
- Each lease opens a new connection and its release closes it. HELLO names the connection
  `monghoul-run-<operationId>` or `monghoul-lease`. The lease then reads its ID and its address
  with `CLIENT INFO`, and sends `SELECT` when the caller names a database. A refused `CLIENT INFO`
  leaves `clientId` undefined, and a Stop then sends no kill.
- A generation with no lease and no read for 60 s ends (`REDIS_IDLE_MS`).
- An edit lets the old leases finish. A disconnect, a delete or the shutdown closes each
  connection at once and rejects the waiters. The runtime closes the pool before the SSH tunnels.
- `redisGeneration.ts` does not import `redisConnections.ts`. It does not touch the pool's maps.

## The browse connection

- Each generation has one browse connection, `monghoul-browse`. It opens in the background with
  the first lease or read. It takes no permit, and no lease waits for it.
- On Redis 7.2 and newer, and on Valkey, it sends `CLIENT NO-TOUCH ON`, so its reads leave a key's
  idle time as it was.
- `RedisConnections.read(target, { database, commands })` runs a catalog read on it. The read
  opens the generation, so the root then shows connected.
- A read writes `SELECT n` and its commands in one write. The server answers a connection in
  order, so two reads of two databases at once each see their own database.
  A refused `SELECT` fails the read, because the commands after it ran on the database before.
- A read has a deadline of 15 s (`RD_BROWSE_READ_TIMEOUT_MS`), or the profile's command time limit
  when that is shorter. Past it the read throws `QueryTimeoutError` and the connection closes.
  TCP keepalive finds a dead peer only after about 10 minutes outside Windows.
- A caller that stops gets its abort reason at once. Its replies still come and are dropped in
  order, so the next read's replies stay in step.
- A read of a generation that an edit closed starts again one time.
- The monitor connection, `monghoul-monitor`, is a second `RedisBrowse` for the Cluster Monitor.
  Its reads send no `SELECT`, and a stopped read closes it. See [monitoring](monitoring.md).

## Stop and the deadline

- `stopped()` of a lease answers a `RedisStopped`: its `cause` and its `confirmation`.
- The cause `stop` is the caller's signal: a user's Stop, or a run's deadline. The cause
  `deadline` is the lease's own `deadlineAt`, and a wait for a permit past it also ends.
- For both, `stopConnection` sends `CLIENT KILL ID <id> ADDR <addr>` from the browse connection.
  It waits 2 s at most (`REDIS_KILL_TIMEOUT_MS`), then closes the lease's socket. The address
  keeps the kill to this connection behind a load balancer.
- A blocking run first gets `CLIENT UNBLOCK`, with half the kill's time.
- An answer `1` is `server-confirmed`. NOPERM, an error, no answer in time, no connection for the
  kill or no client ID is `client-disconnected`. The closed socket ends the command in both cases.
- With a read in flight or no open browse connection, the kill opens its own connection,
  `monghoul-kill`.
- The cause `closed` is a disconnect, a delete or the shutdown. The socket closes and no kill goes.
- A stopped lease gives its permit back after the kill answers, so the shutdown waits for it.

## Test Connection and Connect

- `testRedis` is disposable: its own tunnel and one connection named `monghoul-test`, both closed
  before it answers. It writes nothing.
- The server's kind, version, mode and role come from HELLO first, then from `INFO server`.
  NOPERM on INFO is an answer. A Valkey that says `redis` in HELLO takes its name from INFO.
- A version under 7.2 or a major version above 8 gets the notice "This version is not tested."
- A profile database that the server lacks reads "Database N does not exist on this server."
- `ACL WHOAMI` names the user with `verified: true`. NOPERM leaves the configured name.
- A read-only profile gets a `guard` line. A read-only replica is `server`. Else
  `ACL DRYRUN <user> SET monghoul-probe 1` decides: OK is `app-only` and a denial is `server`.
  An error reply or a server older than 7.0 is `unchecked`. DRYRUN runs no command.
- `redisConnectError` words a failure. WRONGPASS or NOAUTH reads "The server refused the user
  name or the password". A reach failure, a late answer, a TLS failure and bytes that are not
  RESP each have a text with the saved host and port. Each message passes `hideSecrets`.
- Connect of a root (`createRedisConnect`) sends `PING` on the browse connection, with the
  request's signal. It words a failure as Test Connection does.

## Which servers it refuses

A profile names one standalone server: a primary or a replica. The app does not follow a cluster's
slots and does not ask a Sentinel for the primary. So `redisTest.ts` refuses three kinds of server:

| Server | Message | What the user does |
|---|---|---|
| A cluster node | "Redis Cluster is not supported in this version. Connect to a standalone endpoint." | Nothing in the app reaches a cluster. |
| A Sentinel | "This is a Redis Sentinel endpoint. Redis Sentinel is not supported in this version. …" | Connect to the primary or to a replica. After a failover, change the host by hand. |
| Older than 6.2 | "… is older than 6.2, the oldest version Monghoul supports." | Upgrade the server. |

A pasted `redis+sentinel://` or `redis-sentinel://` URL is refused before any connection
(`src/shared/providers/redis/redisUrl.ts`). The cluster commands in an editor are refused by the
[command table](redis-command-table.md#the-command-table).

## The databases listing

- `RedisLocator` is a database, or a key of a database. A key's identity is its bytes as base64,
  so two keys with equal display text keep two locators.
- `redisParentKey` is `root` for a database and `db:<n>` for a key.
- `readRedisDatabases` sends `CONFIG GET databases` and `INFO keyspace` in one read on the
  profile's own database.
- A user that may not run CONFIG gets 16 or more, and the page says `databasesAssumed`.
- A user that may not run INFO gets a `SELECT i` and `DBSIZE` pair for each database, up to 256
  (`RD_DBSIZE_PROBE_MAX`), with no expire count. The own database is probed also past that
  bound. A refused `SELECT` drops its pair.
- A user that may run neither INFO nor `DBSIZE` gets the count source `none`, not a failure.
- The cache holds database rows only, and no keys. The server's count and the count source stay
  in `RedisCatalog`'s memory for the revision. With none, a page has `factsKnown: false`.
- With no `refresh`, `listDatabases` answers the cache. With `refresh`, it reads the server and
  writes the cache. A failed read throws, and the tree shows its own failure lines.
- A listing that changed rows broadcasts `providerCatalog:invalidate` with `listing: 'redis'`.
  The client then reads each Redis listing again. An older listing that a newer one passed
  answers the cache as it stands.
- `databaseFilter` decides the rows. `with-keys` shows the databases with keys and the own one.
  `all` shows each database up to the count. Its listing also writes the empty ones to the cache,
  so they stay after a restart.
- A page shows 1,024 rows at most (`RD_DATABASE_LIST_MAX`), and `cut` says that the list stopped
  there. The page holds the own database in each case, also before a first listing.
- `#asking` wraps each server read. It forgets a refused typed password and throws
  `PASSWORD_REQUIRED`, so the client asks again. A stored password gives the server's words.
- `redisRouteError` keeps a server's refusal and a lost connection as `BAD_REQUEST`. A read's
  deadline is `TIMEOUT`, and a stale revision is `CONFLICT`.

## The connection form

- The form has its own draft and controller, because the SQL form's draft is typed on SQL's
  fields. Its checks match `redisConfigSchema`, and `redisFormContract.unit.test.ts` holds this.
- A URL in Host is refused: "Host takes a name or an address. To use a URL, choose Paste URL."
- A new profile starts with TLS off. A host that is not this computer shows "The password and the
  data are not encrypted." With SSH, the text says what SSH leaves open.
- The TLS modes are Off, Verify with the system CAs and Verify with a CA file. Both verify modes
  show the client certificate, the client key and "Skip the host name check".
- The draft keeps each TLS field in each mode. `tlsOf` writes only what the mode uses, and
  `keptTlsText` says which kept value is not saved.
- The fingerprint reads the TLS that a mode uses, so a hidden field does not hide a Test result.
  A mode change drops the errors of the fields it hides (`shownErrors`).
- `parseRedisUrl` reads `redis://` and `rediss://`. `:password@` is the default user, the path is
  the database, and a query option becomes a note. It refuses a Sentinel URL and a socket URL.
- A paste keeps a CA mode for `rediss://`, and keeps the files when `redis://` turns TLS off.
- A passed Test shows "Connected: Redis 7.4.12, database 0" in the footer. A block in the body
  names the user and the role, and shows the guard line and the notices.

## The sidebar tree

- A root opens to the server's databases. A database opens to two entry rows, Browse keys and
  Command console. `sidebar.redisTree.ts` is one entry of `createSqlTrees`.
- The member holds one listing while the root is open, keyed by the revision. It asks one time
  for a password that the profile does not save.
- `redisListingQuery` reads with `refresh: false`, and `refreshRedisPage` with `refresh: true`.
  The listing carries `facts` only when the page says `factsKnown`.
- Refresh on a root with no member opens the root. `markRedisRefreshOnOpen` makes the new member
  list the server after its cached read.
- A database row shows `db0`, with the spoken kind `database 0`. Its count suffix is the key
  count. `isCounted` hides a count that no read gave. With no facts, the cached row's source
  decides, and the title says when the listing counted it.
- `redisListingNotes` adds note lines after the status line: "Showing the first 1,024 databases.",
  "The server may have more databases.", "Key counts need the INFO or DBSIZE permission." and
  where `DBSIZE` counts stop. A note's parent is its root, so F5 on a note lists the databases.
- An entry row has a `nav:` ID (`redisEntryRowId`), no menu target and no card. Enter or a
  double-click on it runs `openEntry`. Browse keys opens the key browser.
  Command console opens a new console tab through `openRedisConsole`, one more tab for each call.
  A single click selects the row only.
- Reveal opens the root and focuses the database row, for a key too. For a database that a listed
  root does not hold, `revealOf` answers "db5 has no keys, so the list does not show it."
- `providerUiState` saves a profile's open rows under `providerNavigation:redis:<id>`.

## Menus, pins and hover cards

- `RedisMenuTarget` is `redisRoot`, `redisDatabase` or `redisPin`. A row checks its captured
  target again at the click (`isLive`).
- The root's menu: Connect or Disconnect, Refresh Databases, Refresh All, Cluster Monitor, Edit
  Connection, Delete Connection. `redisRoot` is a SQL root, so Connect is the shared one.
- A database's menu: Browse Keys, Export Keys, Import Keys, Copy Name and Refresh Databases. Copy
  Name writes the index, such as `15`.
- A pin's menu: Open, Copy Name, Unpin and Reveal in Connection Tree. Browse Keys and Open are
  one action, `redis.keys.open`.
- Copy Name of a pin writes the key's UTF-8 text, or its base64 with "Copied as base64: the key
  is not UTF-8 text". An empty key copies nothing. No code copies the pin's cut display name.
- `providerCatalog.redisPin` pins a key and not a database. It refuses a key over 8 KiB
  (`RD_PIN_KEY_BYTES`). The pin has the `pp:` ID, so the shared unpin route takes it.
- `redisPinName` gives `db<n> <key>`, cut at 200 characters between whole tokens.
- A pin's state is `unknown` until a read of its key marks it: a facts read with sizes, or the
  inspector's read. The mark is in memory.
- A gone pinned key reads "Key not found". A pin's click opens its database's key browser with
  the key in the inspector. A profile delete removes its pins.
- The root's hover card shows `host:port`, the database count, TLS, SSH, "Command time limit" and
  the shared `profileCardRows`. The count shows only after a listing of this run, with `16+` for
  an assumed count. A cached listing shows a Listed row. An IPv6 host is in brackets.

## Server Info

- The window `redis-server-info` opens from the Cluster Monitor's "All INFO fields" link only.
- `readRedisServerInfo` sends one `INFO <section>` for each of eight sections in one read. The
  `INFO a b c` form needs Redis 7.0. A NOPERM section goes into `denied`, and another error
  into `failed` with the server's words. A section keeps 4,096 characters and then says `cut`.
- `redisServerInfoQuery` is stale at once, so each open reads. A window focus or a reconnect
  reads nothing, because the read opens the connection.
- `deniedNote` names the refused sections, or says to ask the admin when each one is refused.

## Ctrl+K

- `buildRedisItems` gives a profile's row, its cached databases as `db<N>`, and its pinned keys.
  No code scans for it, so a key that is not pinned does not show.
- Enter on a database reveals it. The second action opens its key browser, and the preview names
  the bound key of that action (`secondaryChord`).
- Enter on a pinned key opens the key browser on it and reads that key only. Copy gives a
  database's number, and a key's name or its base64.

## How to change the common things

- **Add a profile field.** Add it to `RedisConfig`, `redisConfigSchema`, `redisConfigOf` and
  `validateRedisDraft`. Add it to one part of `REDIS_PROFILE_KEYS`
  (`redisProfilesRepository.ts`), which decides what an edit of it ends. A field that a connection
  is made from goes in `client` there and in `clientKeyOf`.
- **Add a menu row.** Add the action to `RedisMenuActions`, the row to `redisMenuSections` and the
  handler to `sidebar.redisMenuActions.ts`. The handler closes the menu first.
- **Add a note under a root.** Add the fact to `RedisListingFacts` and to `redisListingNotes`.
- **Add a catalog read.** Call `RedisConnections.read` inside `#asking` of `RedisCatalog`.
- **Check the look.** `bun run shot 'Sidebar/Redis'` and `'Modals/Add Redis Connection'`.

## Known limits

- The root's card shows the read time of a cached listing also on an offline root.

## Related

- [redis](redis.md): the map of the Redis pages
- [redis-transport](redis-transport.md): one connection, HELLO and the errors
- [redis-key-browser](redis-key-browser.md): the tab that Browse keys and a pin open
- [redis-console](redis-console.md): the tab that Command console opens
- `docs/features/redis.md` §23: the user-facing description
