---
title: PostgreSQL connections (the profile, the contexts, Test Connection, the form, the locator)
type: module
covers:
  - src/sidecar/providers/postgresql/contract/postgresqlProfilesRepository.ts @39d606dbcb8c
  - src/sidecar/providers/sql/profile/sqlProfilesRepository.ts @91805cefabce
  - src/sidecar/providers/sql/profile/sqlProfileWrites.ts @5eb955ac6266
  - src/sidecar/providers/sql/profile/sqlTypedPassword.ts @73e9073efbd4
  - src/sidecar/providers/postgresql/contract/postgresqlSessionSecrets.ts @8c28d077c9cb
  - src/sidecar/providers/profile/profileInputSchema.ts @f46689f25a8e
  - src/sidecar/providers/postgresql/contract/postgresqlConfigSchema.ts @ec6ba70f1c55
  - src/shared/providers/postgresql/postgresqlConfig.ts @1f22d181950a
  - src/shared/providers/postgresql/postgresqlProfile.ts @ddab2f7a3a48
  - src/sidecar/providers/postgresql/client/postgresqlContexts.ts @76fe296c87d0
  - src/sidecar/providers/postgresql/client/postgresqlConnect.ts @8ea5ac8636d2
  - src/sidecar/providers/postgresql/client/postgresqlTest.ts @1e99be3c8840
  - src/shared/providers/postgresql/postgresqlUrl.ts @7768c144d1a2
  - src/renderer/features/modals/system/connectionModal/connectionModalShell.controller.ts @c5c3e9b5cf5b
  - src/renderer/features/modals/system/connectionModal/connectionModal.tlsWeaker.ts @06e6283fb42b
  - src/renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.draft.ts @c5f12dd811f1
  - src/renderer/features/modals/system/connectionModal/sql/sqlForm.draft.ts @b606e02654c2
  - src/renderer/features/modals/system/connectionModal/sql/sqlForm.controller.ts @ee1e1120e39c
  - src/renderer/features/modals/system/connectionModal/sql/sqlForm.testRun.ts @f9b26043d480
  - src/shared/providers/postgresql/postgresqlLocator.ts @16ee19142546
  - src/sidecar/providers/postgresql/contract/postgresqlLocator.ts @83244d362a25
  - src/sidecar/providers/postgresql/contract/postgresqlRequestSchema.ts @6f84369dc759
  - src/sidecar/providers/sql/run/sqlParameterSchema.ts @b3fcc3cd9c26
edges:
  - {type: uses, target: providers.md}
  - {type: uses, target: providers-profiles.md}
  - {type: related, target: postgresql-leases.md}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/postgresqlProfileWrites.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/client/postgresqlContexts.integration.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/postgresql/__tests__/postgresqlUrl.client.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/connectionModalPostgresql.client.integration.test.ts}
last_verified: 2026-12-23
confidence: high
---

# PostgreSQL connections

This page covers a PostgreSQL profile from the form to the socket. It holds the stored row and its
secrets, the session password, the contexts, Test Connection, the connection form, and the locator
and request types. The profile service and the routes that the engines share are on
[providers-profiles](providers-profiles.md).

The trap: the client key has two copies, and both are named `clientKeyOf`. The copy in
`sql/profile/sqlProfileWrites.ts` classes a save. The copy in `postgresqlContexts.ts` decides which
generation a target joins. A field in one copy only keeps old clients, or closes them for nothing.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/sql/profile/sqlProfilesRepository.ts` | The row codec of a SQL or Redis profile: reads, `add`, `update`, `secretsOf`. |
| `src/sidecar/providers/sql/profile/sqlProfileWrites.ts` | `sealSecrets`, `changesOf`, the identity checks and `SQL_PROFILE_KEYS`. |
| `src/sidecar/providers/postgresql/contract/postgresqlSessionSecrets.ts` | The passwords held in memory for this app session. |
| `src/sidecar/providers/postgresql/client/postgresqlContexts.ts` | `PostgresqlContexts`, `readOnly`, `clientConfigOf`, the metadata limits. |
| `src/shared/providers/postgresql/postgresqlUrl.ts` | `parsePostgresqlUrl` and `postgresqlUrlOf`. |
| `connectionModal/connectionModalShell.controller.ts` | The modal's shell: the Database type and one engine form. |
| `connectionModal/sql/sqlForm.draft.ts`, `sqlForm.controller.ts` | The SQL form's pure rules, and its Save, Paste URL and Reload. |
| `connectionModal/sql/sqlForm.testRun.ts` | `createSqlFormTest`: the form's Test and its Cancel. |
| `connectionModal/postgresql/postgresqlForm.draft.ts` | `POSTGRESQL_FORM`: PostgreSQL's part of the SQL form. |
| `src/sidecar/providers/postgresql/contract/postgresqlLocator.ts` | The locator's strict schema and its hashed keys. |

`connectionModal/` is `src/renderer/features/modals/system/connectionModal/`.

## The stored row and what a read answers

- `PostgresqlProfilesRepository` is `SqlProfilesRepository` with the provider ID `postgresql`,
  `POSTGRESQL_CONFIG_VERSION` and `postgresqlConfigSchema`. `ProviderProfilesRepository` sends a row
  to its codec by `provider_id`.
- A row with another `provider_config_version`, a NULL config, bad JSON, or a config the schema
  refuses is `unsupported`. The codec decodes nothing more of it, and a save refuses it with the
  reason `unknown-config`. A registry that does not hold PostgreSQL, as in a test, gives the same
  answer for each PostgreSQL row.
- The database password is an envelope in `auth_config.password`, and the SSH password one in
  `ssh_config.password`. Both use the AAD labels of a MongoDB row. An absent
  `auth_config.savePassword` reads as true.
- `ProviderProfilesService.get` answers `PostgresqlProfileView`: the config, the `settings`, the
  presence of each secret, `passwordSaved`, `savePassword`, `hasPassword` and `credentialsRequired`.
  No password value leaves the sidecar.
- A presence is `stored`, `unreadable` or `none`. The database password is `session` while the
  session cache holds a value for the current revision and no readable stored one exists.
- A summary is `credentials-required` when the user must type the database password first.

## What a save takes and how it seals the secrets

- `PostgresqlProfileInput` holds the display fields, `storeResultDocs`, `writeProtection`,
  `savePassword`, the `config`, and a `SecretUpdate` for `password` and for `sshPassword`.
- A `SecretUpdate` is `keep`, `set` or `clear`. A `set` takes an empty value, because an empty
  password differs from no password.
- `postgresqlProfileInputSchema` is strict. It refuses a NUL in the name and an SSH host key in the
  config. A host key reaches the row only through `trustedHostKey` (`nextHostKey`), and the stored
  key stays only for the same SSH host and port.
- The password's `persist` must equal `savePassword`. The SSH password must persist, and a `set`
  of it needs the SSH method `password`. A config holds a `caPath` only with `verify-full`.
- `profileInputSchema` is a discriminated union on `providerId`, so a refused input carries the
  issues of its own engine's schema only.
- `providerProfiles.update` and `test` refuse an input for a saved row of another provider with
  `KEEPS_ITS_TYPE`. A profile does not change its engine.
- `sealSecrets`: `keep` keeps the stored envelope, `clear` removes it, `set` writes a new one. A
  `set` of the value the envelope holds keeps the envelope, also for an empty value.
- A `set` with `persist: false` stores no envelope, and the service holds the value in the session
  cache. A `set` that persists forgets the held value. Save password off drops the stored one.
- A kept database password stays only while `sameDatabaseIdentity` holds: the same host, port
  and user, and the same SSH hop or none. A new jump host can reach another server at the same
  address. The password stays through a TLS edit, and the form warns when the mode gets weaker
  (`TLS_WEAKER_TEXT`).
- A kept SSH password stays only while the SSH host, port, user and method stay (`sameSshIdentity`).
- A launch that cannot write secrets refuses a new envelope with the text of the MongoDB codec.

## Change classes and the revision

`changesOf` classes a save. `update` raises `config_revision` one time for a `policy` or a `client`
change, and writes nothing for an identical save.

| Class | Fields | Effect |
|---|---|---|
| `display` | The name and the color. | The revision stays. |
| `view` | `stageEdits`, which only the window reads (`ProfileKeys.view`, `viewKeyOf`). | The revision stays, so an open result stays editable. |
| `policy` | `resultCap`, `accessMode`, `autoRunOnOpen`, result storage, write protection. | The revision rises. The clients stay. |
| `client` | Host, port, database, user, TLS, SSH, both timeouts, either envelope, Save password, a session value held anew or forgotten. | The revision rises, and the old generation closes. |

- `changesOf` compares meanings. Key order does not count, NULL result storage reads `on`, no write
  protection reads off, and an absent `savePassword` reads true. An absent `stageEdits` reads on.
- A field that no key names is no change, so a save of only that field writes nothing. Each new
  config field needs a key.
- `stageEdits` is a `view` change because a direct write takes the server path of an Apply, with
  every check. The setting changes no check, so no read needs to turn stale. The window reads it
  from `sqlProfileViewQuery`, which `providerProfiles:invalidate` reads again.
- `update` reads the row, checks the expected revision, seals, classes and writes in one
  transaction. A stale revision throws `ProfileConflictError` and writes nothing.
- `ProviderProfilesService.createSql` and `editSql` run in the service's critical section. After a
  `client` change, `editSql` calls `endConfiguration` and then disposes the profile's resources. A
  change that makes write protection stricter calls `stopQueries`.

## The session password and the target

- `postgresqlSessionSecrets.ts` holds values in a process map by connection ID, revision and
  purpose (`database` or `ssh`). No code holds an `ssh` value, because the SSH password persists.
- A read ignores a value of another revision. A save that raises the revision moves the values
  with `moveSessionSecrets`, unless the identity changed or the save set or cleared the value.
  `disconnect` and `delete` forget the profile's values before the network close.
- `providerProfiles.setSessionPassword` takes the `configRevision` that the prompt showed. Another
  revision answers `CONFLICT`, so a password typed for one server does not reach another.
- `sqlTarget` builds the target of a saved profile. The password is the stored one when this
  launch reads it, else the session value of the current revision. No code logs the secrets.
- With neither, a profile that saves no password, or whose stored one is unreadable, throws
  `PasswordRequiredError`, which answers `PASSWORD_REQUIRED` as the MongoDB path does.
- An SSH password that this launch cannot read throws `UNREADABLE_SSH_PASSWORD`, which asks the
  user to enter it again.
- A target whose password came from the session cache has `passwordTyped`. When the server
  refuses it with `28P01`, `passwordRefusalOf` forgets that value and throws
  `PasswordRequiredError`, so the prompt asks again. A refused stored password stays, and so does
  a password after another class 28 code, such as `28000`, which did not check it.

## The contexts

`PostgresqlContexts` owns the PostgreSQL connections. The runtime builds it one time over the SSH
tunnel manager, and its callback sends `connectionStatus:changed`.

- **Generation.** A generation is one profile between two client-key edits. It holds the target, the
  SSH tunnel and the metadata clients by database. A policy edit raises the revision and not the
  floor, so the generation takes the newer target and keeps its clients.
- A target of another client key does not join the generation, also between the edit's commit and
  the rise of the floor. An older target of another key is refused as stale.
- **Floor.** `raiseFloor` runs from `endConfiguration`. `assertCurrent` refuses a target below the
  floor and a profile that a delete marked with `refuse`. A read that completes after the floor rose
  is refused too, so an old generation cannot become current.
- **Tunnel.** The tunnel opens with the first client and closes when the last live client goes. A
  later client opens a new tunnel. The last client's exit also aborts a handshake that still runs. A
  caller waits on the tunnel through `withAbort` (`platform/abort.ts`), so its own abort ends its
  wait at once.
- **Slots.** A database has two metadata clients at most (`METADATA_CLIENTS_PER_DATABASE`). A third
  caller waits first in, first out, and a released client goes to it directly.
- A caller that waited while an edit closed its generation starts again on the current one. After a
  disconnect, a delete or the shutdown, it rejects with `CONNECTION_CANCELLED`.
- A metadata client with no use for 60 s closes (`METADATA_IDLE_MS`). `watchIdle` ends an idle
  client whose connection the server ended, so no read runs on it.
- **User queries.** `PostgresqlLeases` opens its clients through `openDataClient`, so they share the
  generation's tunnel, floor and status. It hears each closed generation through
  `onGenerationClose`. See [postgresql-leases](postgresql-leases.md).
- **Closing.** `close(connectionId, below)` runs from the profile resources' dispose. An edit closes
  a generation older than `below`, and a delete or a disconnect closes any. A client in use ends
  when its read returns. The shutdown calls `closeAll` before the SSH tunnels close.
- **Status.** A generation goes online after its first client connects, and offline when its last
  live client goes. `connectionRouters.ts` passes the `openIds()` of every engine in `sqlOpenIds` to
  the connection tree.
- `providerProfiles.connect` opens one metadata client on the profile's database and gives it back.

## A metadata read and the connect

- `withMetadataClient` runs a read in `BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY`. A default
  of serializable and deferrable would make a read-only transaction wait for a safe snapshot.
- Its `onClient` option runs once the client is in hand, before `BEGIN`. A caller whose deadline
  must not count the slot wait or the connect starts it there, as the parameter describe does.
- `SET LOCAL statement_timeout` is the smaller of the profile's query timeout and 30 s
  (`METADATA_STATEMENT_LIMIT_MS`). A startup parameter does not work, because PgBouncer refuses
  `statement_timeout` at connect.
- `SET LOCAL search_path = pg_catalog, pg_temp`. A database or role setting could put another
  schema first, and its function would then run inside a catalog read with the profile's role.
- `options.limitMs` replaces the 30 s, and the query timeout still caps it. `options.rollback`
  ends a read that worked with ROLLBACK. `options.mark` changes the text of the transaction's own
  statements, as the Cluster Monitor needs.
- `connectClient` races the connect against the abort signal and its own timer, and a connect that
  fails or stops closes its socket. Under Bun, `pg` does not settle some connects. See
  [pg-connect-hangs-under-bun](../pitfalls/pg-connect-hangs-under-bun.md).
- The runtime calls `clearLibpqEnvironment` one time, and `clientConfigOf` gives the password to
  `pg` as a function. With a function, `pg` reads no `PGPASSWORD` and no pgpass file, and an empty
  password stays empty. It also sets `enableChannelBinding: true`, which is libpq's `prefer`.
- `verify-full` with no CA file trusts the runtime's bundled root list and not the operating
  system's store. A server with a private CA needs its CA file in the profile.

## Test Connection

- `providerProfiles.test` takes the input union. A registry that does not hold PostgreSQL, as in a
  test, refuses the test with `ProviderUnavailableError`.
- `sqlTestTarget` builds the target from the input's secrets. A kept secret comes from the saved
  profile only while its identity stays. The host key is the key a save would store.
- `testPostgresql` uses its own tunnel and its own client, and closes both before it answers. It
  opens no context, writes no row and keeps no secret.
- The route registers the caller's operation before any network work. Therefore
  `operations.cancelTask` stops the tunnel's handshake, the connect and the identity query.
- The answer is `{ providerId, serverVersion, connectionTimeMs, database, username }`. The route
  tracks `CONNECTION_TESTED` and records one log row. See [connection-log](connection-log.md).

## The connection form

- `connectionModalShellController` holds one engine form in a `ctx.collection` of none or one item.
  The Database type lists the engines that `providerProfiles.providers` answers. With one engine the
  modal shows none, and Edit shows the profile's engine as fixed text.
- `changeDatabaseType` works on Add only, and does nothing while the form is busy. When the user
  changed a field other than the name and the color, it asks `DISCARD_QUESTION` first.
- The next form starts with the old form's `carry()`: the name and the color only. This keeps every
  secret out of the other engine's fields. After a switch, the Database type selector takes the
  focus.
- The modal does not close on Escape or a backdrop click while a Test or a Save runs.
- `createSqlFormController` takes an engine's `SqlFormEngine`, URL parser, URL summary and tree
  options. ClickHouse uses the same views, and the words that differ are in `sqlFormTexts.ts`.
- The number fields are text. Seconds become milliseconds one time, in `configOf`, and a timeout
  takes three decimal places, so a stored timeout that is not whole seconds keeps its value. A NUL
  in the name is the error `name`, which shows under Connection Name and is on no tab.
- A host edit moves the TLS mode to the host's default until the user chooses a mode. The default is
  `disable` for a loopback host and `verify-full` for another.
- **Test.** A Test captures `fingerprintOf` the draft: the endpoint, the identity, the secrets, TLS,
  SSH and the connect timeout. An edit that changes it shows `idle` again, so a stale success does
  not show. Cancel calls `cancelTask` and keeps the draft, and a close does the same. A Trust that
  the user answers after a Cancel keeps the key and runs no second test.
- **Save.** A valid profile saves with no Test. A name or color change alone calls `updateDisplay`,
  unless a host key trusted in this session must go with the save. An empty name takes the endpoint
  (`generateSqlName`), with ` (2)` and up for a taken one.
- A stale save offers Reload. Reload takes the new profile into each field the user did not change,
  keeps the Clear presses and ends the Test result.

## Paste URL

- `parsePostgresqlUrl` reads `postgres://` and `postgresql://`. It takes `sslmode`, `sslrootcert`,
  `connect_timeout`, `application_name` as a note, and `channel_binding=prefer`.
- It refuses each other option by name, and it looks a name up with `Object.hasOwn` only. It
  refuses `channel_binding=require`, because the driver cannot enforce it.
- The user part ends at the last `@`. An `@` after the first `/`, `?` or `#` refuses the URL with
  one fixed message, because a split there would move part of the password into the path.
- A bracketed host is decoded, so `[fe80::1%25eth0]` reads `fe80::1%eth0`, and brackets around a
  name are refused. `sslrootcert` with no `sslmode` means `verify-full`. No error text holds the
  URL, the user name or the password.
- The box is `PasteUrl`, a password input. Enter applies, and Escape closes the box only. Apply
  moves the fields into the draft and clears the box.
- A URL with no `sslmode` takes its host's default mode, also over a mode the user chose. A pasted
  password ends a Clear of the password.
- The summary is `postgresqlUrlOf(fields)` with no password. After Apply or Cancel the Paste URL
  button takes the focus back, and a tab change ends that.

## The locator and the request

- `PostgresqlLocator` names an object for a cache row, a pin and an activity target. It has a
  version, the provider ID, a kind and the exact identifiers. A kind is `database`, `schema`, a
  relation kind, `sequence`, `type`, `function` or `procedure`.
- `locatorKey` is the SHA-256, in lower-case hex, of the JSON tuple
  `[1, providerId, kind, database, schemaOrNull, nameOrNull]`. A routine adds its `inputTypes`, so
  overloads differ. `locatorKeyText` is in `src/shared`, so the renderer derives the same key.
- `providerResourceId` is `pr:` and the SHA-256 of `[connectionId, locatorKey]`, so a new profile
  does not take another profile's cache. `parentKey` is the parent's key, or `root`.
- The native request is `SqlRequest`: `kind: 'sql'`, the database, a schema or null, the text and
  the parameters. The text is at most `SQL_SOURCE_BYTES` (1 MiB) of UTF-8, and no code trims it.
- A `SqlParameter` is a name, a type OID that is not sent, and a text. A null text is SQL NULL,
  and an absent entry means "not entered". The list takes 100 values, 16 KiB each and 64 KiB in
  all (`sqlParametersSchema`).
- The operation log stores the request in `provider_request` and the locator in
  `target_snapshot`. See [operation-logs](operation-logs.md).

## How to change the common things

- **Add a profile field.** Add it to `PostgresqlConfig` and `postgresqlConfigSchema`. Put it in
  `SQL_PROFILE_KEYS.policy`, in both `clientKeyOf` functions, or in `viewKeyOf` for a field only the
  window reads. Add it to `SqlDraft`, `seedDraft` and `configOf`, and to `fingerprintOf` when a Test
  reads it.
- **Accept a URL option.** Add a case to `parseQuery` and a field to `PostgresqlUrlFields`. Read it
  in `applyUrlFields`, write it in `postgresqlUrlOf`, and add a case to
  `src/shared/providers/postgresql/__tests__/postgresqlUrl.client.test.ts`.
- **Add a locator kind.** Add it to `PostgresqlLocator` and `postgresqlLocatorSchema`. Do not change
  `locatorKeyText` for a kind that exists, because stored cache rows and pins hold its hash.

## Related

- [providers](providers.md): the map of the provider pages
- [providers-profiles](providers-profiles.md): the profile service, revisions, routes and host keys
- [providers-runtime](providers-runtime.md) and [providers-catalog](providers-catalog.md)
- [postgresql-sessions](postgresql-sessions.md): the sessions that hold a lease
