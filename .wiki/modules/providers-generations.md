---
title: Profile generations (the resources a profile owns, the pools and SSH host keys)
type: module
covers:
  - src/sidecar/providers/profile/profileResources.ts @985916ba5520
  - src/sidecar/providers/mongodb/client/clientConfig.ts @2f829e01c9c9
  - src/sidecar/providers/profile/profileRevision.ts @86093014dfa1
  - src/sidecar/providers/profile/profileGates.ts @55ef32efe969
  - src/sidecar/providers/profile/profileDeleteEffects.ts @97418339abff
  - src/sidecar/providers/profile/providerProfilesService.ts @7368f4c90217
  - src/sidecar/providers/mongodb/client/connectionPool.ts @1390571d4e4e
  - src/sidecar/providers/mongodb/client/monitoringClientPool.ts @66404a7a046d
  - src/sidecar/providers/mongodb/client/catalogClients.ts @9e33cceea5fe
  - src/sidecar/providers/mongodb/client/adminClients.ts @bbbd5faa6c04
  - src/sidecar/operations/operationsModel.ts @3aee12b4bdb9
  - src/sidecar/platform/sshTunnelService.ts @d34390004c82
  - src/sidecar/platform/sshHostKey.ts @2693d6649c43
  - src/sidecar/connections/profileHostKey.ts @194176213ecf
  - src/sidecar/trpc.ts @6753b7f70132
  - src/shared/providers/providerErrors.ts @cb3e51dde832
  - src/renderer/platform/hostKeyTrust.ts @60c4b8c7fcb9
  - src/renderer/features/sidebar/menu/mongodb/sidebar.connectPrompts.ts @b9178af8b96f
  - src/renderer/features/modals/system/connectionModal/connectionModal.hostKey.ts @0cd2d53434ee
edges:
  - {type: uses, target: providers-profiles.md}
  - {type: related, target: providers.md}
  - {type: related, target: monitoring.md}
  - {type: related, target: mcp.md}
  - {type: related, target: postgresql-driver.md}
  - {type: related, target: ../pitfalls/connection-pool-two-signal-tiers.md}
  - {type: tested-by, target: ../../src/sidecar/providers/profile/__tests__/profileResources.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/client/__tests__/clientConfig.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/profile/profileGeneration.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/client/__tests__/connectionPool.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/client/__tests__/monitoringClientPool.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/platform/__tests__/sshHostKey.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/profile/profileHostKeys.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/sshTunnel.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/platform/__tests__/hostKeyTrust.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Profile generations

A profile's **generation** is its ID and its configuration revision. This page covers what an
edit, a delete or a disconnect closes and stops, and how the two MongoDB pools serve a
revision. It also covers the session passwords and the SSH host key check. The writes that
end a generation are on [providers-profiles](providers-profiles.md). Read it before you change a
pool, a close or the host key check.

The trap: the revision rises on an edit that no client reads. The pools compare the client key
too, so do not close a client by revision alone, or a run policy edit stops a running query.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/profile/profileResources.ts` | `createProfileResources`, `dispose`, `changesServerIdentity`, `obsoletesSessionPassword`. |
| `src/sidecar/providers/mongodb/client/clientConfig.ts` | `clientConfigKey` and the fields that no client reads. |
| `src/sidecar/providers/profile/profileRevision.ts` | `changesMongoClient` and the run policy columns. |
| `src/sidecar/providers/profile/profileGates.ts` | `ProfileGate` and the effects that stop work. |
| `src/sidecar/providers/mongodb/client/connectionPool.ts` | The query pool: `getOrCreate`, `isStale`, `raiseFloor`, `close`. |
| `src/sidecar/providers/mongodb/client/monitoringClientPool.ts` | The monitoring pool: `getClient`, `invalidate`, `closeAll`. |
| `src/sidecar/operations/operationsModel.ts` | `stopProfileWork`, `raiseProtectionFloor`, `USER_CODE_KINDS`. |
| `src/sidecar/platform/sshTunnelService.ts` | `createTunnel` and its `hostVerifier`. |
| `src/sidecar/platform/sshHostKey.ts` | `hostKeyOf`, `checkHostKey`, `hostKeyAlgorithms`, the two errors. |
| `src/sidecar/connections/profileHostKey.ts` | `nextHostKey`, `writeHostKey`, `HostKeyServerChangedError`. |
| `src/renderer/platform/hostKeyTrust.ts` | The "Trust this SSH server?" dialog. |

## The generation and the client key

- `ConnectionData` carries an optional `configRevision`, which the row read fills. A write
  ignores it.
- The query pool and the monitoring pool tag each client with the revision it was opened for,
  and with the `key` that `clientConfigKey` gives for its configuration.
- `clientConfigKey(connection)` is a SHA-256 digest of the `ConnectionData` fields a client is
  opened with. The digest holds no secret in readable form.
- The key leaves out `id`, `configRevision`, `name`, `color`, the filter fields, the schema fields,
  the run policy fields, `stageEdits`, `serverVersion` and `folderId`.
- A field that is not on that list counts, also one added later. The safe side is a client that
  opens again.

## What dispose closes

`createProfileResources(owners)` returns `dispose(id, reason, edited?)`. The reason is `edit`,
`delete` or `disconnect`. For an edit, `edited` holds the changed columns and the new revision.

- An edit for which `changesMongoClient(columns)` is false returns before a close. A run policy
  edit raises the revision and closes nothing, so a running query goes on.
- `changesMongoClient` is false when each changed column is `display`, `view` or a run policy
  column. `timeout` closes, because it is a client option. An unlisted column closes.
- A SQL client edit reports the one column `postgresqlClientKey`, so it closes.
- The disposal closes in parallel: the pooled client, the monitoring client, the catalog
  clients, the admin clients, and the PostgreSQL, ClickHouse, SQLite and Redis generations.
  Each pool closes its own tunnel.
- A failure of one close is logged, and the other closes still run.
- An edit passes its revision as `below`. It closes only a client or a connect that serves an
  older revision. A connect that read the edit before the disposal ran keeps its client.
- `stopSchema` stops the schema service's background runs of the profile before the closes.
- A delete also calls `forgetCatalog`, `forgetAtlasTokens` and `forgetOidcSignIn`. The runtime
  points `forgetAtlasTokens` at `clearAtlasTokenCache`, which forgets each cached Atlas token.
  A disconnect keeps the OIDC tokens.
- The service calls `dispose` after its critical section: after an edit that raised the
  revision, after the row delete, and in `disconnect`.

## What stops running work

- `disconnect` calls `deleteEffects.stopWork` first. The runtime wires it to
  `operationsModel.stopProfileWork` with the reason `'user'`.
- An edit calls `endConfiguration(id, revision)` inside the critical section, right after the
  write, when `write.bumped` and `changesMongoClient(write.changedColumns)` are both true.
- `endConfiguration` raises the floor of each gate (`gates.raiseFloor`) and calls
  `stopProfileWork` with the reason `'profile-changed'`. So nothing goes on on the old client.
- `stopProfileWork` skips the operations of kind `connect`, because the pool cancels its own
  attempts by revision.
- A run policy edit cancels nothing, with one exception. An edit that protects more
  (`protectsMore` in `src/shared/writeProtection.ts`) calls `stopQueries(id, revision)`.
- `stopQueries` raises the operations model's protection floor and stops the profile's
  `USER_CODE_KINDS` operations with `'protection-changed'`: `query`, `explain`, `preview` and
  `generatedWrite`. One that read an older revision and registers later stops at once.
- An export, an import and a copy go on after a protection edit. An edit that turns protection
  off or narrows it cancels nothing.
- A delete refuses the profile in each gate (`gates.refuse`) and cancels each operation of it.
  A failed delete calls `gates.allow`.

## Session passwords

- Only the profile service and `dispose` write the MongoDB session password store.
  `src/sidecar/providers/__tests__/profileOwnership.unit.test.ts` holds this rule.
- `holdSessionPasswordAt(id, password, expectedConfigRevision)` runs in the service's critical
  section. It holds the password only while the profile is at that revision. Otherwise it
  returns `false`, and `connectionTree.connect` answers `CONFLICT` with `PROFILE_CHANGED_TEXT`.
- `connectionTree.connect` refuses a password with no `configRevision` at input. A password
  typed for one server must not reach another.
- `dispose` forgets the password (`clearSessionPassword`) on a delete and on a disconnect.
- An edit forgets it in the critical section, right after the write, when
  `obsoletesSessionPassword` holds: `uri`, `host`, `port`, `connectionMode`, `sshConfig`,
  `authConfig` or `sslConfig` changed. Then the save's own `sessionPassword` applies. So an
  older save cannot change the store after a newer one.
- `sslConfig` is in the list because a TLS edit can turn TLS off or allow invalid certificates.
  A password must not cross a weaker channel than the one the user typed it for.
- An edit of the timeout keeps the typed password.
- `changesServerIdentity` names the same columns without `sslConfig`. So a TLS edit keeps the
  catalog listings.
- `providerProfiles.get` takes each secret out of the URI it answers, because a row that the
  startup sweep could not finish keeps its old URI.
- A SQL or Redis profile keeps its typed database password by revision in
  `postgresqlSessionSecrets.ts`. `editSql` moves it to the new revision while the identity stays.
- `passwordRefusalOf(forgetTypedPassword)` handles a refused typed password on a SQL open. It
  forgets only the refused value and throws `PasswordRequiredError` with the server's first
  line. A stored password is not forgotten. The prompt is on
  [postgresql-connections](postgresql-connections.md).
- Tests reset the store with `__clearSessionPasswordsForTests`. No production code calls it.

## The query pool

- `ConnectionPool.getOrCreate` loops. Each pass decides with no await before it acts, and an
  await sends the pass round again.
- A profile in `deleted` throws `ProfileNotFoundError`.
- `isStale` is true when the caller's revision is under the profile's floor. It is also true
  when a pooled client or a connect in flight has a higher revision and another key. The caller
  then gets `StaleProfileRevisionError`: "The connection settings changed while this was
  starting. Run it again."
- A caller with an older revision and the same key still joins what is there. This is the case
  of a run policy edit.
- `replaceOlder` serves a newer caller from an older client or attempt of the same key, and
  raises its revision. With another key, it closes the client and cancels the attempt.
- `raiseFloor` and `close(id, below)` raise the floor.
- `cancelAttempt` removes the attempt from `connecting` at once and settles its `connect:<id>`
  operation through `operationsModel.stop`. With no operations model it aborts the controller.
- `close(id, below?)` closes the client and its tunnel and cancels a connect in flight. The
  waiters of that connect reject with `CONNECTION_CANCELLED`. So a disconnect, an edit or a
  delete during a connect publishes nothing.
- A caller that opens a client of its own, outside the pool, calls `assertCurrent` first.
- The pool wraps a tunnel error in "SSH tunnel creation failed: ..." and keeps it as the `cause`.
- See [the two signal tiers](../pitfalls/connection-pool-two-signal-tiers.md) for the caller
  signal and the attempt controller.

## The monitoring pool

- `MonitoringClientPool` joins concurrent opens of one profile. Its entries and opens carry a
  revision and a `key`.
- An entry serves a caller when its revision is not lower or its key is the same. The entry's
  revision then rises to the caller's.
- A client of an older revision and another key is replaced. The pool records the new open
  with no await after `invalidate` starts, so a second caller does not open again.
- `invalidate(id, below?)` raises a generation counter of the profile and closes the client.
  With `below`, it acts only on a client or an open of an older revision.
- An open in flight that finds a new counter closes its own client and throws "The connection
  was closed while its monitor connected."
- `closeAll` raises the counter of each open in flight.
- The pool closes a client whose connect failed, with its tunnel.
- `getClient` calls `assertCurrent` first, which the runtime points at
  `connectionPool.assertCurrent`. A caller that read the profile before an edit gets
  `StaleProfileRevisionError` before the pool serves a client. See [monitoring](monitoring.md).

## What an MCP stop keeps

- A stop of MCP cancels only the unattended MCP operations of the generation it ends
  (`'mcp-stopped'`).
- The pooled clients, the monitoring clients, the tunnels and the typed session passwords
  belong to the runtime and stay. See [mcp](mcp.md).

## The SSH host key check

- `createTunnel` gives ssh2 a `hostVerifier`. ssh2 calls it during key exchange with the key in
  wire format. No authentication request goes out until it returns `true`.
- `hostKeyOf` reads the key type and the fingerprint in OpenSSH's form: `SHA256:` and the
  unpadded base64 of the key's SHA-256.
- `checkHostKey` decides:

| Recorded key (`ssh_config.hostKey`) | Offered key | Outcome |
|---|---|---|
| none | any | `HostKeyUntrustedError`, code `HOST_KEY_UNTRUSTED`, with the offered key |
| a key | the same type and fingerprint | the handshake goes on |
| a key | another type or fingerprint | `HostKeyChangedError`, code `HOST_KEY_CHANGED`, with both keys |

- A refusal ends the handshake, and ssh2 reports a bare "Host denied". The tunnel keeps the
  error that says why and rejects with it.
- `hostKeyAlgorithms` asks ssh2 for the recorded key's type first, so a server with several
  keys offers the recorded one. ssh2's `prepend` skips a name already in its default list, so
  the setting removes the names and then puts them in front.
- The other key types stay in the list. A server that dropped the recorded type then offers
  another key, and the check answers that the key changed.
- `client.connect` throws synchronously for a config that ssh2 cannot use, such as a private
  key it cannot parse. `createTunnel` catches the throw and rejects with "SSH connection
  failed: ...".
- The tunnel listens on port 0 with `Bun.listen` and reads the port that Bun assigns.
- The PostgreSQL adapters use the same tunnel. See [postgresql-driver](postgresql-driver.md).

## Who may trust a key

- Only the user's answer to the dialog trusts a key. The strict route input has no host key.
- A save keeps the stored key while the SSH host and port stay (`nextHostKey`). It drops the
  key when either changes or SSH is turned off, because the key belongs to the server.
- A key the user trusted in the editor session goes with the save as `trustedHostKey`. The
  codec stores it only when it names the saved SSH server.
- `providerProfiles.trustHostKey` and `forgetHostKey` write the key alone (`writeHostKey`, one
  transaction) in the critical section. They keep the configuration revision.
- A save does not write the key from its input, so a stale editor cannot undo a trust or a
  forget.
- A trust for a server that the profile no longer uses throws `HostKeyServerChangedError`. The
  route answers `CONFLICT`.
- A trust and a forget close nothing. The open tunnels stay, because their key was checked
  when they opened.
- `profileOwnership.unit.test.ts` holds that only the row codec runs `writeHostKey`.
- MCP tools take no SSH configuration, so an assistant can neither set nor trust a key.

## How a host key error reaches the window

- The tRPC middleware `surfaceHostKey` in `src/sidecar/trpc.ts` walks the cause chain and answers
  `PRECONDITION_FAILED` with the error's text.
- The error formatter adds `data.appCode` and `data.hostKey` (`{ offered, recorded }`). So
  `connect`, each sync and `providerProfiles.test` answer the same way.
- An unattended caller sees the untrusted text: "The SSH host key of host:port is not trusted
  yet. Connect to the connection from the Monghoul sidebar once to trust it."
- `platform/hostKeyTrust.ts` reads the offered key from the error data and asks "Trust this SSH
  server?" with the key type and the fingerprint.
- The sidebar's Connect (`connectTrusting` in `sidebar.connectPrompts.ts`) asks, records the key
  with `trustHostKey`, and connects again. It answers a `ConnectOutcome`, so a cancelled row
  names the step the user cancelled: the password or the key.
- The modal's Test (`connectionModal.hostKey.ts`) keeps the trusted key for the editor session
  and sends it with each later Test and the Save. The recorded key has a Forget action with
  the confirm "Forget this host key?".

## How to change the common things

- **Add a client option to the profile.** Add nothing to `NOT_CLIENT_FIELDS` in
  `clientConfig.ts`, and class the column `config` in `profileRevision.ts`. The clients then
  open again on its edit. Check with `src/sidecar/providers/mongodb/client/__tests__/clientConfig.unit.test.ts`.
- **Add a field that no client reads.** Add it to `NOT_CLIENT_FIELDS`, and add its column to
  `RUN_POLICY_COLUMNS` or class it `view`. Otherwise its edit closes a running query's client.
- **Add a resource that a profile owns.** Add an owner to `createProfileResources`, close it in
  the `Promise.allSettled` list with `below`, and wire it in
  `src/sidecar/providers/providerRuntime.ts`.
- **Add an engine's gate.** Give its contexts `refuse`, `allow` and `raiseFloor`, and add the
  gate to the list that the runtime passes to `profileGates`.
- **Add a host key type.** Add its algorithm names to `ALGORITHMS_BY_KEY_TYPE` in
  `sshHostKey.ts` and a case to `src/sidecar/platform/__tests__/sshHostKey.unit.test.ts`.

## Related

- [providers](providers.md): the map of the provider pages
- [providers-profiles](providers-profiles.md): the profile service and the routes
- [providers-runtime](providers-runtime.md): the runtime that wires the owners and the gates
- [monitoring](monitoring.md): the monitoring pool's callers
- [mcp](mcp.md): the MCP stop
- [postgresql-driver](postgresql-driver.md): the PostgreSQL use of the tunnel
- [connection-pool-two-signal-tiers](../pitfalls/connection-pool-two-signal-tiers.md)
