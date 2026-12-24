---
title: How passwords are stored
type: module
covers:
  - src/sidecar/platform/secrets/secretKey.ts @4d6444e2d002
  - src/sidecar/platform/secrets/secretKeyEnv.ts @4fac2d851db5
  - src/sidecar/platform/secrets/secrets.ts @b19fe72b6dcc
  - src/sidecar/platform/secrets/fieldEncryption.ts @880faa19c9f0
  - src/sidecar/platform/filePermissions.ts @1e0d4952c5ad
  - src/sidecar/platform/storage/secretsMigration.ts @20511d7c07b0
  - src/sidecar/providers/mongodb/auth/uriCredentials.ts @6ff82a7d2dc3
  - src/sidecar/providers/profile/secretRules.ts @0804ddf8ab1e
  - src/sidecar/providers/profile/secretsFallback.ts @d3bd01dbeb7b
  - src/sidecar/connections/profileWrite.ts @14d705e65f2d
  - src/sidecar/connections/profileSecretAAD.ts @ae773f6b30e4
  - src/sidecar/connections/storedPasswords.ts @05be09e29150
  - src/shared/providers/mongodb/mongoUriEndpoint.ts @83f9ed80b5d8
  - src/shared/providers/mongodb/mongoUriOptions.ts @680629e1e51a
  - src/renderer/platform/secretsFallback/passwordStorage.ts @880174e79229
  - src-tauri/src/secret_key.rs @c5158bac2e77
edges:
  - {type: documented-in, target: ../decisions/secrets-key-in-os-keychain.md}
  - {type: related, target: connections.md}
  - {type: related, target: tauri-shell.md}
  - {type: related, target: mac-app-store.md}
  - {type: related, target: providers-profiles.md}
  - {type: related, target: ../decisions/one-oidc-sign-in-per-profile.md}
  - {type: tested-by, target: ../../src/sidecar/platform/secrets/__tests__/secrets.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/platform/secrets/__tests__/secretKey.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/platform/__tests__/loggerSecretKeyScrub.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/platform/__tests__/filePermissions.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/connections/__tests__/degradedSecrets.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/secretsMigration.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/profile/profileRevisions.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# How passwords are stored

A saved password is in the store file `monghoul-v2.db`, encrypted. The key that opens it is in the
credential store of the operating system: the macOS Keychain, Windows Credential Manager or the
Linux Secret Service. The connection string beside it holds no password. Read this page before you
change how a connection is saved, opened or upgraded. The reasons for the design are on
[secrets-key-in-os-keychain](../decisions/secrets-key-in-os-keychain.md).

The trap: a secret that this launch cannot read comes back as an empty string, and an empty string
on the next save looks like a cleared field. Without the ordered rules in `secretRules.ts`, a rename
of a connection would delete its password.

## Where each secret is

| Secret | Where it is |
|---|---|
| The key: 32 random bytes | The credential store of the operating system. A debug build uses the file `.secret-key-dev` in its own data folder. |
| A database password | `connections.auth_config`, field `password`, encrypted |
| An X.509 passphrase, an AWS secret, an AWS session token | Other fields of `auth_config`, encrypted |
| A proxy password, a TLS key password or an AWS token that was typed in a connection string | Taken out of the string into `auth_config`, encrypted |
| An SSH password | `connections.ssh_config`, encrypted |
| Atlas API credentials | `connections.atlas_config`, encrypted |
| The refresh token of "Stay signed in" (MONGODB-OIDC) | The `kv` row `oidc.signIn:<profileId>`, encrypted. A delete of the profile removes the row in the same transaction. |
| The AI access token | `mcp_settings.token`, encrypted |
| A password with "Save password" off | The memory of the sidecar, until the app quits (`sessionPasswords.ts` for MongoDB) |

## Where the code is

| File | What it holds |
|---|---|
| `src-tauri/src/secret_key.rs` | Reads or creates the key in the credential store. |
| `src/sidecar/platform/secrets/secretKeyEnv.ts`, `secretKey.ts` | Take the key from the environment, delete it there, and decode it. |
| `src/sidecar/platform/secrets/secrets.ts` | `SecretsContext`: the key state of this launch, `encrypt`, `tryDecrypt`, `keepsEnvelope`. |
| `src/sidecar/platform/secrets/fieldEncryption.ts` | The two envelope formats. |
| `src/sidecar/providers/mongodb/auth/uriCredentials.ts` | Takes secrets out of a connection string and puts them back. |
| `src/sidecar/providers/profile/secretRules.ts` | Which stored secret survives a save. |
| `src/sidecar/connections/profileWrite.ts`, `profileSecretAAD.ts` | Keep an unchanged envelope, and name the field that an envelope belongs to. |
| `src/sidecar/providers/profile/secretsFallback.ts`, `src/sidecar/connections/storedPasswords.ts` | The choice on a computer with no credential store. |
| `src/sidecar/platform/storage/secretsMigration.ts` | The sweep: the pass at each start that moves old secrets to the current form. |
| `src/sidecar/platform/filePermissions.ts` | The owner-only mode of the data folder and the store file. |

## The four key states

`secrets.ts` decides one state per launch. It compares the key it holds with the fingerprint in
`ui_state.secret_key_id`, the **stamp**, which names the key that wrote the rows. The stamp has a
time beside it, `secrets_migrated_at`, in seconds. Some stores hold milliseconds there, and
`migratedAtOf` in `uiStateRepository.ts` reads both.

| State | What it means | Can it read the stored secrets? | What a save does |
|---|---|---|---|
| `keychain` | The key is here and matches the stamp, or nothing is stamped yet. | Yes | Writes the v2 envelope. |
| `legacy` | There is no key, and none ever wrote here. | Yes | Writes the legacy envelope, under a key made from `ui_state.device_id`. |
| `degraded` | A key wrote the rows, and this launch has no key. | Only rows in the legacy envelope | Writes no secret. |
| `mismatch` | A key is here, and another key wrote the rows. | Only rows under the key it has, and legacy rows | Writes the v2 envelope, under the key it has. |

**`degraded` is the one state that writes no secret.** The only key it could use is the weaker device
key, and a value that the keychain key protects must not move to it. The save itself still works. A
username and password connection then behaves as with "Save password" off, and the app asks for the
password. Nothing asks for an X.509 passphrase, an AWS secret, an SSH password or a secret of a
connection string. Therefore `assertWritableSecrets` refuses a save that carries a new value for one
of those, with a message. A rename still works.

**`mismatch` writes.** A profile copied to a new computer lands here. If the state were read-only,
each save would drop the password and the app would ask forever. New secrets go under the current
key, and the preserve rules keep the unreadable ones. The stamp does not change, so the state and its
warning stay. The app never stamps again on its own: after one good save the store would hold secrets
under two keys and call itself healthy.

**A deleted keychain entry gives `mismatch`, not `degraded`.** The shell treats a missing entry as a
first run and makes a new key. The old credentials do not come back, because their key is gone.

### What the settings drawer shows

`system.getSecretsStatus` answers the state, the source of the key, `unreadableSecrets` and
`pendingSecrets`. The app menu drawer (`appMenuDrawer.controller.ts`) turns them into one row:

| Row | When |
|---|---|
| `unreadable` | The state is `degraded`. |
| `foreign` | The state is `mismatch`. |
| `unswept` | The keychain key is here, and `pendingSecrets` is above 0 because a sweep failed. |
| `partial` | The keychain key is here, and some stored values do not open with it. |
| `keychain` | The keychain key is here, and all is in order. |
| `device` | Any other case: the key does not come from the credential store. |

- **The state alone is not enough.** A database carried back to the computer that stamped it resolves
  to `keychain`, while each row saved on the other computer stays unreadable.
- **Both counts are taken at the moment of the call.** `getSecretsStatus` runs
  `planSecretsMigration`, which writes nothing. A count from the start-up sweep is missing when the
  sweep throws, and stays above 0 after the user replaces the last unreadable credential.
- **`partial` needs the keychain as the source.** Its text says that the system keychain opens most of
  what is stored. For a device key that is false, and it would hide the warning about reduced
  protection.

## On a computer with no credential store

This happens on Linux with no Secret Service, or with one that refuses the read. The shell sends no
key, and the store is in `legacy`. A copy of the store file is then enough to read a stored secret,
because the device ID that makes the key is a row in the same file.

The app therefore does not store a database password until the user chooses. `resolveFallbackMode` in
`secretsFallback.ts` answers one of three modes, in the `legacy` state only:

| Mode | When | A typed database password |
|---|---|---|
| `ask` | No choice is recorded, and no secret is stored. | Is kept for the session. The first window that saves one asks the question. |
| `session` | The user chose "Keep for this session". | Is kept in memory until the app quits. |
| `stored` | The user chose "Store with reduced protection", or the store already holds an envelope. | Is stored in the legacy envelope. |

- **One window asks.** It claims the question with `system.claimSecretsQuestion`, and
  `passwordStorage.ts` in the renderer shows it. Another window saves for the session without asking.
- **The choice** is the `kv` row `secrets.fallbackMode`. `secretsFallback.ts` owns the row and writes
  it only when the user chooses.
- **An install that already stored a secret gets no question.** It keeps working, with no deletion and
  no password typed again. The AI access token does not count, because the app makes it.
- **How a session save works.** The profile routes change the save before they write it (`sessionOnly`
  and `savedAs`): `persist` off and "Save password" off, as if the user had unticked the box.
- **Only the database password can be a session secret.** `profileInputSchema.ts` refuses any other.
  The SSH password, the other secrets and the AI access token are stored in every mode.
- **A switch to `session` can delete the stored passwords** (`deleteStoredPasswords`). One transaction
  removes each `auth_config.password`, turns "Save password" off and raises the revision. The profile
  service then holds each readable one for this run (`holdTypedPassword`).

### When a Linux keyring runs and still fails

- **No default collection.** A Secret Service can run and refuse each read with "no result found",
  because the session has no unlocked login keyring. A start of gnome-keyring does not help. The
  environment variable `MONGHOUL_KEYRING` names a collection that exists, for example
  `MONGHOUL_KEYRING=login`. Keep it set, because the key is in the collection it names.
- **An unanswered unlock prompt.** The read runs before the window exists and before the
  sidecar starts. The shell therefore waits at most 30 seconds for the credential store, then starts
  with no key.

## How the key reaches the sidecar

The shell passes the key in `MONGHOUL_SECRET_KEY` and its origin in `MONGHOUL_SECRET_KEY_SOURCE`. The
sidecar cannot tell from the bytes whether a key came from the credential store, the development file
or a shell variable. The drawer may say "protected by your system keychain" for the first one only.

**The sidecar deletes both variables when `secretKeyEnv.ts` is imported.** A worker thread copies the
environment of the process when it starts, and keeps the copy for life. The delete cannot wait for
the first read of the key: with `NODE_ENV=development`, `logger.ts` starts a `pino.transport` worker at import,
long before `app.ts` reads the key. Otherwise the logger has no worker. Two rules keep this true:

- `secretKeyEnv.ts` imports nothing, so any module can import it first and no cycle can delay it.
- `loggerSecretKeyScrub.unit.test.ts` checks the order from a child process, because the test suites run with
  `LOG_LEVEL=silent` and do not reach the development branch of the logger.

## The envelope

An encrypted value starts with `$ENC$`. There are two formats, both AES-256-GCM:

| Format | Key | Text |
|---|---|---|
| legacy | made from the device ID | `$ENC$<iv>$<tag>$<data>` |
| v2 | the key of the credential store | `$ENC$v2.<iv>$<tag>$<data>` |

The v2 mark is inside the old prefix on purpose. See the reason on
[the decision page](../decisions/secrets-key-in-os-keychain.md#the-v2-mark-is-inside-the-old-prefix).

**A v2 envelope names its exact field**, for example `connections.auth_config.password.<rowId>`, as
authenticated data (AAD). A person who can write the database therefore cannot move an envelope from
one field to another. The helpers `authAAD` and `sshPasswordAAD` are in `profileSecretAAD.ts`, which
imports little, so the serializers and `profileWrite.ts` share them with no import cycle.

## A connection string holds no secret

`stripUriPassword` takes the password out of `user:password@host` on each save, and
`applyStoredPassword` puts it back when a client opens. It does so for a stored password and for a
session password. The column itself is not encrypted, because the app needs the host and the port when
the key is missing.

**Each path that opens a client must put the password back.** The data transfer workers do not use
the client factory. A worker gets a `WorkerTarget` (`src/sidecar/dataTransfer/workerTargets.ts`), whose
URI holds no password. The password is in its `options.auth`. See [workers](workers.md).

A string can also hold a secret in its options. `stripUriOptionSecrets` takes these three out:

```
mongodb://host/?proxyHost=p&proxyUsername=u&proxyPassword=hunter2
mongodb://host/?tlsCertificateKeyFile=/c.pem&tlsCertificateKeyFilePassword=pem-pw
mongodb://host/?authMechanism=MONGODB-AWS&authMechanismProperties=AWS_SESSION_TOKEN:tok
```

The list matches what the redactor of `mongodb-connection-string-url` treats as a secret.

### The two password options

- **The value decodes as `URLSearchParams` decodes it.** A `+` becomes a space before the percent
  decode, because the driver reads its options that way. `decodeURIComponent` alone would give the
  driver another password.
- **The option needs its owner.** The driver refuses `proxyPassword` with no `proxyHost`.
  `injectUriOptionSecrets` writes the secret back only while the URI names its owner, and rule 1d
  below clears a secret whose owner has left. To remove the owner is also the only way for a user to
  delete such a secret, because no field in the dialog shows it.
- **The renderer sends them for a Test and not for a save.** The driver does not parse a
  `proxyUsername` with no `proxyPassword`, so a Test needs both. A save must leave them out, because
  the preserve rules skip a value that is present.
- **"Save password" off does not drop them.** Nothing asks for a proxy password, so the connection
  would break. For the same reason they are in `NO_PROMPT_RECOVERY`, and `degraded` refuses to save a
  new one.

### The AWS session token

`AWS_SESSION_TOKEN` is one entry inside the option `authMechanismProperties`, so its rules differ.

- **An option left empty is removed.** The driver refuses `authMechanismProperties=` with no value.
- **Its owner is `authMechanism`.** With `authMechanismProperties` as the owner, rule 1d would delete
  the token in the save that stored it, because that save removes the option.
- **The value decodes before the record splits**, and only the first colon of an entry separates the
  key from the value. The driver reads it in that order. A comma inside a value does not survive, and
  the driver cannot parse one either.
- **The renderer leaves it out of a Test and a save.** The driver refuses the token under MONGODB-AWS,
  the one mechanism that reads it, and ignores it under any other. The job here is only to keep the
  token out of the plain column. The AWS IAM form passes its credentials another way. See
  [aws-credentials-go-through-a-provider](../decisions/aws-credentials-go-through-a-provider.md).

`src/shared/providers/mongodb/mongoUriOptions.ts` parses the record for both sides, because the form
also reads the token out of a pasted string. It has two entries: `readRecord` decodes a raw query
segment, and `splitRecord` takes a value that `URLSearchParams` already decoded. With the wrong one a
value decodes twice.

## A save: the order of the rules

`preserveUnchangedSecrets` decides for each stored secret that the save does not send. It runs these
rules from the top, and the first that applies decides. The order is the design: each rule covers a
case that the next one would get wrong.

| Rule | When | Then | Why |
|---|---|---|---|
| 0 | the save clears the field (`clear`) | clear | The user asked for it, in every key state. |
| 1 | the password, with "Save password" off | clear | It is a clear request to delete. |
| 1b | the auth method no longer uses the field | clear | The form asked the user to confirm the switch. |
| 1c | a password, AWS secret or AWS token, and the server or the SSH route changed | clear | A credential does not follow a connection to another server. |
| 1d | an option secret whose owner left the URI | clear | The driver refuses it alone. |
| 1e | the field is absent and the save keeps it (`keep`) | keep | The user asked for it. |
| 2 | this launch cannot write, and the field is absent | keep | The write was dropped, not cleared. |
| 3 | the password is absent in URI mode | keep | That mode never sends it back. |
| 3b | an option secret is absent | keep | No mode sends it back. |
| 4 | the stored value is unreadable | keep | Do not blank what you cannot read. |
| 5 | anything else | clear | |

"Keep" carries the stored envelope over byte for byte.

- **Rules 0 and 1e read the intent.** The profile routes send a `SecretUpdate` for each secret.
  `clearedSecrets` and `keptSecrets` list the ones that say `clear` and `keep`. Without rule 0, an
  empty value is no clear in a launch that cannot read the stored one, because rule 4 keeps it. A
  save with no intents uses the other rules.
- **Rules 1, 1b and 1c are one function**, `storedSecretMayStay`. A Test of a saved connection calls
  it too, so a Test does not send a credential that the save would remove.
- **Rule 1b leaves the password alone in URI mode.** URI mode always sends the method `none`, because
  the credential is in the string. Without the exception, a rename of a URI-mode connection deletes
  its password before rule 3 can keep it. The X.509 and AWS fields have no exception. A string cannot
  describe them, and `switchToUriMode` asks the user to confirm that they go.
- **Rule 1c comes before rule 2.** Otherwise a launch with no key keeps the old password on a
  connection that the user pointed at another host, and sends it there when the key comes back.
- **Rule 1c compares the SSH route too** (`sameSshRoute`): SSH on or off, the jump host and its port.
  `mongodb://app@localhost` reaches another server through another jump host. The X.509 passphrase
  opens a local file and goes to no server, so the rule leaves it.
- **An SSH password has the same rules** in `preserveSshPassword`. `sameSshEndpoint` compares the host,
  the port and the user, because the password belongs to one login.

**The comparison of two servers must not see a difference that is not there**, because a false
"different" deletes a password. `sameEndpoint` in `src/shared/providers/mongodb/mongoUriEndpoint.ts`
folds the case of the scheme and the host, fills in the default port of a `mongodb://` host, and sorts
a list of hosts. It compares the user name as typed, because a user name is case-sensitive. The
sidecar and the renderer share this one function.

**The Test route compares no URI.** An edit sends `saved: { connectionId }`, and the server uses it
to take the stored proxy and TLS key passwords. The form never holds the stored password, so a string
pasted from another cluster carries no old password to the new host.

### An unchanged save keeps its envelopes

A save carries each kept secret in plain text, and a new envelope gets a new random IV. A comparison
of the columns would then see a change in each save. `keepUnchangedEnvelopes` and
`keepUnchangedSshEnvelope` therefore put the stored envelope back when
`SecretsContext.keepsEnvelope` answers true. It does when all of these hold:

- The state can write secrets. In `degraded` the secrets left the save before this step.
- The stored value and the new value are not empty.
- The stored value decrypts to the new value, for the same field.
- The stored value is in the format that this launch writes.

A save in `keychain` or `mismatch` therefore moves a readable legacy envelope to the key it holds. It
raises the revision once, and the next identical save writes nothing. This step runs after the
preserve rules and does not change their order.

## The sweep at start

`secretsMigration.ts` runs at each start, before `MCPSettingsManager.init`. Otherwise the MCP manager
would cache a token it cannot read, or make a new one.

| State | Does it sweep? | Does it stamp? |
|---|---|---|
| `keychain` | Yes | Yes, when nothing was unreadable |
| `legacy` | Yes | No |
| `degraded`, `mismatch` | No | No |

- **What it does.** It takes passwords out of the MongoDB URIs. It puts each secret into the envelope
  that this launch writes.
- **Which rows.** It takes the MongoDB, PostgreSQL, ClickHouse, SQLite and Redis rows whose
  `provider_config_version` this build knows. A row of an engine other than MongoDB uses the same
  envelopes and field names, so the sweep moves its secrets, counts an unreadable one and does no URI
  work. A row of another version or of an unknown provider belongs to the build that wrote it, and
  stays as it is. The sweep also covers the AI access token and the two secrets of the old `license`
  row.
- **Why `legacy` sweeps.** To take a password out of a URI needs no key, and a computer with no
  credential store needs it most. It does not stamp, because the next launch would then read as
  `degraded`.
- **Why `mismatch` does not.** If the database went back to the computer that wrote it, each value
  moved to the new key would be lost. A row that the user edits does move, and the cost there is one
  password prompt.
- **It looks at each value, not at the stamp.** An older build can write plain text under a stamp that
  still matches. A value is done when it is in this launch's own format: v2 in `keychain`, legacy in
  `legacy`. Otherwise `legacy` would write each secret again at each start.
- **A column that is not JSON stops its row.** The row stays as it is and counts as unreadable, and the
  sweep does not stamp. If the sweep read it as empty, it would replace the column and lose the old
  bytes. An array is safe to replace: it parses, and it holds no credential that the app can read.
- **The transaction is written by hand.** `drizzle.transaction()` commits when its callback returns, so
  an `await` inside commits too early. The sweep plans each change first, then applies the plan in one
  `BEGIN IMMEDIATE` and `COMMIT`. The stamp goes in last, with `stampSecretKeyIn`.
- **It changes no `config_revision`** and does not go through the profile service. It writes only
  columns that hold secrets.

## The data folder

On macOS and Linux the data folder is `0700` and the store file is `0600`
(`filePermissions.ts`). The app changes the mode of a folder only when it can prove that the folder
is its own:

- For a folder that arrives in `MONGHOUL_DATA_DIR`, the proof is that this process created it. A store
  file in it proves nothing, because a shared folder gets one at the first start. The second start
  would then lock other accounts out.
- For a folder that the app chose itself, a store file is the proof. `STORE_MARKERS` names
  `monghoul-v2.db` and `monghoul.db`.

The shipped app loses nothing by this, because the shell sets the mode of its own data folder before
it starts the sidecar.

## How to change the common things

- **Store a new secret of a connection.** Add the field to `ENCRYPTED_AUTH_FIELDS` and its auth
  methods to `FIELD_AUTH_METHODS` in `secretRules.ts`. Add it to `NO_PROMPT_RECOVERY` when nothing can
  ask the user for it again. The serializers, the sweep and the rules all read the first list.
- **Take another secret out of a connection string.** Add it to `URI_OPTION_SECRETS` or
  `URI_RECORD_SECRETS` in `uriCredentials.ts`, with its owner.
- **Change a preserve rule.** Change the table in the comment above `preserveUnchangedSecrets` with it.
  The rules are pure functions over one row, so a test needs no database.
- **Import into `secretRules.ts`.** Take `ConnectionData` from `src/shared/connectionTypes.ts`. The
  re-export of `connectionsModel` would close an import cycle that `bun run cycles` counts.
- **Test with no key.** The client integration sidecars run with no key, so `harness.ts` chooses
  `stored` for them. `tests/clientIntegration/passwordStorage.client.integration.test.ts` leaves the
  question open and checks both answers across a restart.

## Related

- [secrets-key-in-os-keychain](../decisions/secrets-key-in-os-keychain.md): the reasons, the rejected ways and what the design does not protect
- [connections](connections.md): the profile rows, and the connect flow that asks for a password
- [providers-generations](providers-generations.md): session passwords of each engine
- [tauri-shell](tauri-shell.md): the process that reads the key
