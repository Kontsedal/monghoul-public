---
title: Test servers: PostgreSQL, OIDC and the MongoDB connection matrix
type: guide
covers:
  - docker/docker-compose.test.yml @e98dcb7749d3
  - docker/docker-compose.postgresql-test.yml @214755ab5a0e
  - docker/postgresql/start.sh @28184a4b2926
  - docker/postgresql/certs/make-certs.sh @d11d28dfd6fa
  - docker/postgresql/pgbouncer-userlist.txt @d06773eac3dd
  - tests/fixtures/postgresql/seed.sql @42432e0b2954
  - scripts/fixtures/postgres-fixture.ts @c70c7f1cc4c8
  - tests/helpers/servers/postgresFixture.ts @02d6636e95b6
  - tests/helpers/servers/__tests__/postgresqlFixtureGuard.unit.test.ts @363f3b026911
  - tests/integration/providers/postgresql/fixture.integration.test.ts @f91972be948e
  - scripts/lib/fixtures/postgresFixtureControl.ts @e1934d6c59a0
  - scripts/lib/fixtures/commitDropProxy.ts @5e2757b97053
  - tests/integration/providers/postgresql/client/driverContract.integration.test.ts @2d7fccfc928b
  - tests/integration/providers/postgresql/run/runIdentity.integration.test.ts @11a9367f8841
  - src/sidecar/providers/postgresql/client/__tests__/postgresqlTls.unit.test.ts @640615b7ef41
  - tests/integration/providers/postgresql/client/tlsSsh.integration.test.ts @e669e6de4c64
  - docker/mongodb-oidc/entrypoint.sh @6f6e420a9781
  - docker/mongodb-oidc/healthcheck.sh @4df38c2b344f
  - docker/mongodb-oidc/idp-config.json @38b8796f25c2
  - docker/mongodb-oidc/providers.json @a78c5539413a
  - docker/mongodb-oidc/providers-short.json @e16dc84e028e
  - tests/helpers/servers/docker.ts @c8d9bc9c519f
edges:
  - {type: part-of, target: testing.md}
  - {type: related, target: ../modules/postgresql-driver.md}
last_verified: 2026-12-24
confidence: high
---

# Test servers: PostgreSQL, OIDC and the MongoDB connection matrix

The containers the integration suites talk to, and how far a test of each login mechanism can go.
The map of the testing pages is [testing](testing.md).

## The connection matrix, and how far each row can go

`tests/integration/auth/` covers one mechanism per file, and the containers are
`docker/docker-compose.test.yml`. **Read the right-hand column before adding a case.** Two of these
cannot reach a real login from a container. Knowing which is what stops someone writing a test
that cannot pass.

| Mechanism | Container | How far the test goes |
|---|---|---|
| none | `mongodb-plain` | a real connection |
| username/password, SCRAM-SHA-1, SCRAM-SHA-256 | `mongodb-scram` | a real login, and a refused one |
| X.509 | `mongodb-x509` | a real login with a generated CA and client certificate |
| TLS with a custom CA | `mongodb-x509` | a real connection, and an unreadable CA path refused BEFORE dialling |
| LDAP (PLAIN) | `mongodb-ldap` + `ldap-server` | a real login |
| Kerberos (GSSAPI) | `mongodb-kerberos` + `kerberos-kdc` | **two halves.** `mongosh` inside the container proves the KDC; the app's own path is asserted up to the host credential store, which has no ticket for the container's realm |
| AWS IAM (MONGODB-AWS) | `mongodb-plain` | **up to the server's answer.** The server verifies the signed payload with AWS STS, so no container finishes it. The assertion is that the SERVER answers about the mechanism rather than the driver refusing the options |
| SOCKS5 proxy | `socks-proxy` + `mongodb-ssh-only` | a real connection, anonymous and authenticated, plus a refused proxy password |
| SSH tunnel | `ssh-server` + `mongodb-ssh-only` | a real connection through the tunnel |
| replica set | `mongodb-replica` | a real connection to a three-node set |

**One of those targets has no mapped port on purpose.** Docker Desktop keeps the address of
`mongodb-ssh-only` out of the host's reach, but a Linux host, such as a CI runner, reaches it
directly. The proxy suite names the service instead, a name that only the Docker network resolves,
so its cases cannot pass without the proxy on any system. The tunnel suite uses the address, and
it skips its unreachable case where the host has a route.

A row whose container is down SKIPS rather than fails, through `isServiceUp`. The note under
`tests/helpers/servers/docker.ts` says why. Start everything with `bun run test:docker:up`.

- **The auth-mode user-management cases connect to `mongodb-scram` on port 27018,** not to the
  plain instance.

## The PostgreSQL fixture

`docker/docker-compose.postgresql-test.yml` is a second compose file, project `monghoul-pgtest`. It is
separate from `docker/docker-compose.test.yml`, so `bun run test:docker:up` does not start it. Every port
binds to `127.0.0.1` and the data lives in tmpfs. The tmpfs sits at the volume path of each
image: `/var/lib/postgresql/data` for 15 and `/var/lib/postgresql` for 18. The 15 image declares
`VOLUME /var/lib/postgresql/data`, so a tmpfs one level up lets Docker mount a volume over it, and a
table then survives a restart.

| Service | Port | What it is |
|---|---|---|
| `postgres15` | 25432 | PostgreSQL 15.19 |
| `postgres18` | 25433 | PostgreSQL 18.6 |
| `pgbouncer` | 25434 | PgBouncer 1.26.0 in transaction mode, in front of 18.6 |
| SSH server | 25422 | Reaches the servers by service name, for the tunnel cases |

Both servers use TLS. The test certificates are committed in `docker/postgresql/certs`, and
`make-certs.sh` there makes them again. `docker/postgresql/start.sh` starts a server, and
`docker/postgresql/pgbouncer-userlist.txt` holds the PgBouncer logins. `tests/fixtures/postgresql/seed.sql`
makes the database `monghoul_provider_test` and the roles `monghoul_admin`, `monghoul_reader` and
`monghoul_writer`. The role `monghoul_pool` is for the pool-sensitive cases. PgBouncer gives it its
own pool, so no other case shares its server connections.

```bash
bun run test:postgres:up      # start the fixture and wait for it (scripts/fixtures/postgres-fixture.ts)
bun run test:postgres         # the cases in tests/integration/providers/postgresql
bun run test:postgres:down    # stop it and remove it
```

- **Start the fixture only through the scripts.** `up` passes the SHA-256 of the seed files to
  compose. The servers carry it as `monghoul.seed_sha`, and a case compares it with the files. A
  fixture started by hand has no hash, so compose does not see a seed change. The control code is in
  `scripts/lib/fixtures/postgresFixtureControl.ts`, and `scripts/fixtures/postgres-fixture.ts` calls it.
- **One fixture runs per machine.** The containers and ports are fixed. `up` and `down`
  refuse a fixture that another checkout started, and name that checkout. A run in another checkout
  uses the running fixture as it is and never restarts it. Two `test:postgres` runs at the same time
  are not supported.
- **A missing fixture skips under `bun run test:integration` and fails under `bun run test:postgres`.**
  The script sets `MONGHOUL_PG_REQUIRED=1`, so a release job cannot go green on a skip.
- **The runner guard is `tests/helpers/servers/postgresFixture.ts`.** A case takes its settings from
  `fixtureConfig`, never from a saved connection, `.env.prod` or a user secret, and the settings are
  never a URL. The host must be loopback unless `MONGHOUL_PG_CI_FIXTURE=1` names a CI fixture in
  `MONGHOUL_PG_FIXTURE_HOST`. The database must be `monghoul_provider_test`. A refusal names the
  server and the port, never a password. The settings carry `ssl: false` unless a case asks for TLS,
  so `PGSSLMODE` in the environment cannot change a case.
- **Two files own the claims.** `tests/helpers/servers/__tests__/postgresqlFixtureGuard.unit.test.ts` needs no
  server and tests the guard. `tests/integration/providers/postgresql/fixture.integration.test.ts` checks the
  versions, the seed, the roles, verified TLS and the pooling of PgBouncer. `driverContract.integration.test.ts`,
  `runIdentity.integration.test.ts` and `tlsSsh.integration.test.ts` in the same folder run the adapters live. `tlsSsh.integration.test.ts`
  opens TLS through `SSHTunnelService` against the SSH server of the fixture. The unit case
  `src/sidecar/providers/postgresql/client/__tests__/postgresqlTls.unit.test.ts` needs no server. See
  [postgresql-driver](../modules/postgresql-driver.md).
- **CI runs the PostgreSQL suites in the `postgres` job.** See [testing-ci](testing-ci.md).
- **The packaged harness** that runs the driver in a compiled binary is on [testing-packaged](testing-packaged.md).

## The OIDC fixture

Two services in `docker/docker-compose.test.yml` give MONGODB-OIDC with the interactive browser flow.
`tests/integration/auth/oidc.integration.test.ts` and `oidcStaySignedIn.integration.test.ts` use them. Each test takes the
place of the browser: it reads the authorize URL from the `oidcSignIn:started` event and posts
`username` to it. The files of the fixture are in `docker/mongodb-oidc/`.

| Service | Container | Port | What it is |
|---|---|---|---|
| `mongodb-oidc` | `monghoul-test-oidc` | 27026 | MongoDB Enterprise 7.0 (`7.0-ubi9`), issuer `http://localhost:28090/monghoul`, tokens last 1 hour |
| `mongodb-oidc` | `monghoul-test-oidc` | 27027 | a second `mongod` in the same container, issuer `http://localhost:28090/monghoul-short`, tokens last 15 s |
| `mongodb-oidc-idp` | `monghoul-test-oidc-idp` | 28090 | `ghcr.io/navikt/mock-oauth2-server:6.1.5`, a fake provider with a sign-in page |

```bash
docker compose -f docker/docker-compose.test.yml up -d --build --wait mongodb-oidc mongodb-oidc-idp
docker compose -f docker/docker-compose.test.yml rm -sf mongodb-oidc-idp mongodb-oidc
```

- **The provider shares the network of `mongodb-oidc`** (`network_mode: "service:mongodb-oidc"`),
  so `mongodb-oidc` publishes port 28090. The provider builds the `iss` claim from the host name
  that the client used. `mongod`, a test and a browser on the host all use `localhost:28090`, so
  the issuer in a token equals the issuer that `mongod` trusts. Do not change the port mapping to
  another host port. Like every port in the compose files, it listens on `127.0.0.1` only, and a
  client that asks for `localhost` falls back from `::1` to it.
- **Each `mongod` trusts one provider.** With two providers that allow the browser flow, `mongod`
  refuses a client that sends no user name. The error is "Unable to determine identity provider,
  because multiple providers are known". The 15-second issuer has its own `mongod` for that reason.
- **`enableTestCommands=1` lets the issuer use http.** It also turns on `oidcListKeys`. The
  healthcheck passes only when each `mongod` has keys for its issuer, so `--wait` means a token
  can be verified.
- **The users are in `idp-config.json`, the same on both issuers.** `alice` gets the group
  `readwrite`, and the role `monghoul/readwrite` gives read and write on the database `oidctest`.
  `bob` gets the group `no-role`, which has no role, so `bob` signs in and can do nothing. Any
  other user name signs in with no group.
- **The token audience is the client id.** `mongod` gives the client id `monghoul-test` and
  expects the audience `monghoul-test`. A client that signs in with another client id gets a token
  that `mongod` refuses: "Token audience ... does not match". `mongod` accepts only a token with
  exactly one audience.
- **A test signs in with plain HTTP.** The sign-in page is a form with `method="post"` and no
  action. A POST of `username` to the authorize URL redirects to the `redirect_uri` with the code.
  The form also takes an optional `claims` JSON. The provider accepts any `redirect_uri` and checks
  PKCE.
- **The data lives in tmpfs.** `entrypoint.sh` makes the SCRAM user `admin`, password `adminpass`,
  through the localhost exception. The exception closes when a user exists, so every start must be
  a first start.
- **CI runs it in the enterprise auth job**, `server-integration-enterprise`, with the Kerberos and
  LDAP fixtures. The job checks ports `MONGODB_OIDC`, `MONGODB_OIDC_SHORT` and `OIDC_IDP`, then runs
  the two OIDC suites.
- **The licence of the Enterprise image** is the MongoDB Customer Agreement. Section 2(b) gives a
  free licence "for evaluation and development purposes". It also says "You will not use the
  Software for any other purpose, including testing, quality assurance or production purposes
  without purchasing a Subscription". The source is https://www.mongodb.com/customer-agreement. The
  Kerberos and LDAP fixtures use the same image.
