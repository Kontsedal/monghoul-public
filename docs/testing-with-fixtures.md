# Testing with database fixtures

The unit and client suites need no database. The integration suites, the per-engine suites and
the packaged-build harnesses run against real servers in Docker. This page says which command
starts which servers, on which ports, what each suite needs, and how to stop them. The table in
[`AGENTS.md`](../AGENTS.md#check-a-change) says which suite a change needs.
[`.wiki/guides/testing.md`](../.wiki/guides/testing.md) explains each suite in depth.

Every compose file in the repository publishes its ports on `127.0.0.1` only, so another machine
on the network cannot reach a fixture. Every credential is test-only. The commands below are the
ones in `package.json`. None of them was run when this page was written, so the start-up times
are not measured here: the first start builds the MongoDB images and pulls the others.

## MongoDB: `docker/docker-compose.test.yml`

```bash
bun run test:docker:up      # builds and starts every service, and waits for them
bun run test:integration    # the server integration suites
bun run test:integration:rerun-failed   # the same, then each failed file alone once
bun run test:docker:down    # stops them and removes their volumes
```

| Service | Port | Image | What needs it |
|---|---|---|---|
| `mongodb-plain` | 27025 | `mongo:7.0` | most suites, the client integration suite, the packaged smoke |
| `mongodb-scram` | 27018 | built on `mongo:7.0` | SCRAM sign-in, most suites |
| `mongodb-x509` | 27019 | built on `mongo:7.0` | X.509 and TLS |
| `mongodb-replica` | 27022 to 27024 | built on `mongo:7.0` | replica set |
| `mongodb-ssh-only`, `ssh-server` | 2222 for SSH | `mongo:7.0`, built | the SSH tunnel; the database has no port of its own |
| `socks-proxy` | 1080 | built | the proxy settings |
| `ldap-server`, `mongodb-ldap` | 10389, 27020 | MongoDB Enterprise 7.0 | LDAP sign-in |
| `kerberos-kdc`, `mongodb-kerberos` | 10088, 27021 | MongoDB Enterprise 7.0 | Kerberos sign-in |
| `mongodb-oidc`, `mongodb-oidc-idp` | 27026, 27027, 28090 | MongoDB Enterprise 7.0, mock-oauth2-server | OIDC sign-in |

- **A suite whose server is down skips itself.** It does not fail
  (`tests/helpers/servers/docker.ts`). `bun run scripts/fixtures/check-test-services.ts` names each service that is
  not listening. Give it names, such as `MONGODB_PLAIN MONGODB_SCRAM`, to check only those.
- **Start only what you need.** `test:docker:up` starts every service. CI starts subsets with
  `docker compose -f docker/docker-compose.test.yml up -d --build --wait <services>`: the core job starts
  `mongodb-plain mongodb-scram mongodb-x509 mongodb-replica mongodb-ssh-only ssh-server`, and the
  client integration job starts `mongodb-plain mongodb-scram`.
- **The enterprise sign-in suites run in a CI job of their own.** It starts `kerberos-kdc
  mongodb-kerberos ldap-server mongodb-ldap mongodb-oidc mongodb-oidc-idp` and runs only the
  Kerberos, LDAP and OIDC files under `tests/integration/auth/`. The MongoDB Enterprise image is
  licensed for evaluation and development only. The terms are in the testing guide.

## PostgreSQL: `docker/docker-compose.postgresql-test.yml`

```bash
bun run test:postgres:up      # starts the fixture and waits for the health checks
bun run test:postgres         # tests/integration/providers/postgresql; fails if the fixture is down
bun run test:postgres:down    # removes this fixture's containers and volumes only
```

| Service | Port | What it is |
|---|---|---|
| `postgres15` | 25432 | PostgreSQL 15.19, with TLS on |
| `postgres18` | 25433 | PostgreSQL 18.6, with TLS on |
| `pgbouncer` | 25434 | PgBouncer 1.26.0 in front of `postgres18` |
| `ssh` | 25422 | an SSH server for the tunnel cases |

Both servers take plain TCP too, and a test chooses TLS. CI also runs the packaged PostgreSQL
harness against PostgreSQL 18, against 15 with a verified certificate, and through PgBouncer. The
steps are in the `postgres` job of `.github/workflows/ci.yml`.

## ClickHouse: `docker/docker-compose.clickhouse-test.yml`

```bash
bun run test:clickhouse:up
bun run test:clickhouse       # tests/integration/providers/clickhouse
bun run test:clickhouse:down
```

| Service | Ports | What it is |
|---|---|---|
| `clickhouse263` | 28263 HTTP, 28264 HTTPS | ClickHouse 26.3.60.2 |
| `clickhouse268` | 28268 HTTP, 28269 HTTPS | ClickHouse 26.8.34.13 |
| `ssh` | 28222 | an SSH server for the tunnel cases |

## Redis and Valkey: `docker/docker-compose.redis-test.yml`

```bash
bun run test:redis:up
bun run test:redis            # tests/integration/providers/redis
bun run test:redis:down
```

| Service | Ports | What it is |
|---|---|---|
| `redis74` | 26374, 26375 with TLS | Redis 7.4.12 |
| `redis8` | 26380, 26381 with TLS | Redis 8.10.3, with its JSON module |
| `valkey8` | 26390, 26391 with TLS | Valkey 8.1.11, with valkey-json |
| `ssh` | 26322 | an SSH server for the tunnel cases |

## Rules every engine fixture shares

- **Start and stop it with its script**, not with `docker compose`. The `up` script passes the
  hash of the seed files, which a test checks, and it checks that the ports are free.
- **One fixture of each engine runs on a machine.** The ports and names are fixed. A fixture that
  another checkout started belongs to that checkout: `up` and `down` name it and do nothing.
- **Each start begins from the seed.** The data lives in a tmpfs, so no state survives a restart.
- **The `test:postgres`, `test:clickhouse` and `test:redis` scripts fail when their fixture is
  down**, because they set a `MONGHOUL_*_REQUIRED` variable. `bun run test:integration` skips
  those suites instead.

## The client integration suite

`bun run test:client:integration` drives the real renderer tree against a sidecar that its
harness starts. In CI it runs with `mongodb-plain`, `mongodb-scram`, the PostgreSQL fixture and
the ClickHouse fixture up. The same job then runs the packaged sidecar smoke, and the suite once
more with `MONGHOUL_SIDECAR_BINARY` set to the compiled sidecar:

```bash
bun run build:server && bun run smoke:packaged --mongo mongodb://localhost:27025
```
