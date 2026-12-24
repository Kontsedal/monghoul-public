---
title: The secrets key lives in the OS keychain, and the URI carries no user password
type: decision
covers:
  - src/sidecar/platform/secrets/secrets.ts @b19fe72b6dcc
  - src/sidecar/platform/secrets/fieldEncryption.ts @880faa19c9f0
  - src/sidecar/providers/mongodb/auth/uriCredentials.ts @6ff82a7d2dc3
  - src-tauri/src/secret_key.rs @c5158bac2e77
edges:
  - {type: related, target: ../modules/password-storage.md}
  - {type: related, target: ../modules/connections.md}
  - {type: related, target: ../modules/tauri-shell.md}
  - {type: related, target: ../modules/dataTransfer.md}
  - {type: related, target: ../modules/mcp.md}
  - {type: related, target: ../entities/AppDatabase.md}
last_verified: 2026-12-22
confidence: high
---

# The secrets key lives in the OS keychain, and the URI carries no user password

Monghoul encrypts the credentials of a saved connection with a key that the operating system keeps,
and stores the connection string without its password. This page has the reasons and the rejected
ways. How the storage works, state by state, is on
[password-storage](../modules/password-storage.md).

## The problem

Two holes let a copy of the store file reveal a password. To close only one changes nothing.

- **A key made from the store protects nothing.** A key derived from `deviceId` is next to the data it
  protects, because `ui_state.device_id` is a row in the same file.
- **A password inside `connections.uri` is plain text**, because that column is not encrypted. When a
  user pastes a connection string, the string holds the only copy of the password.

## The choice

1. The Rust shell keeps a random key in the credential store of the operating system and passes it to
   the sidecar in the environment.
2. The sidecar takes the password out of the connection string on each save, stores it encrypted, and
   puts it back when a client opens.
3. A launch with no key writes no secret over one that a key protects.

## The reasons, and what was rejected

### The shell reads the keychain, not the sidecar

The sidecar is a compiled Bun binary with no native addon. A keyring addon would have to survive
`bun build --compile` on each release target. The shell already has an identity that the keychain can
bind an entry to.

### The password leaves the URI, and the column is not encrypted

The URI also holds the host, the port and the SRV mode. The app needs them when the key is missing: to
show the connection, to build an SSH tunnel, and to let the user delete the row. With an encrypted
column, a lost key would leave a connection that the user cannot open or remove.

### The v2 mark is inside the old prefix

The envelope is `$ENC$v2.…`. A new prefix such as `$ENC2$` reads better, and it corrupts data after a
downgrade. A build of 1.11 or before takes any text without `$ENC$` as plain text. It would send the
ciphertext to the server as a password, and wrap it in an old envelope on the next save. That loses
the secret. With the mark inside, the old build fails on the authentication tag and reads a missing
password. It is the tag that stops it, because AES-GCM accepts an IV of any length. A save there loses
the password, and nothing is corrupted.

### The envelope names its exact field

A coarser name would let a person who can write the database swap ciphertexts between the password,
the X.509 passphrase and the AWS secrets, and the tag would still verify.

### A missing key makes the store read-only for secrets, and a different key does not

Without a key, a save could only use the weaker device key, so it writes no secret. With a different
key, a read-only store would drop the password of each save, and the app would ask forever.

- **Rejected: refuse each save with no key.** The app would be unusable because of a missing keychain.
- **Rejected: stamp the store again after one good save.** The store would hold secrets under two keys
  and call itself healthy, and the rows of the old key would be lost with no warning.
- **Rejected: treat a deleted keychain entry as an error.** The user could save no credential until
  they repaired the keychain by hand. The shell makes a new key instead, and the store is in
  `mismatch`.

### With no credential store, the app asks

The fallback key is in the same file as the data. The user therefore chooses between a password for
the session and a stored one with reduced protection. An install that already stored secrets this way
is not asked, so an upgrade deletes nothing.

### The Mac App Store build has its own key

It uses the keychain account `db-secret-key-macappstore`, not `db-secret-key`. The entry of the website
build belongs to another code signature, so macOS would ask the user before the store build could read
it. A "Deny" would leave the store on the weaker device key. The store build imports no data from the website
build, so it needs no secret that the other key wrote. A Rust test pins the account of each build,
because a changed account orphans the key of each installed user.

## What this does not cover

**The promise is about stored connection credentials and the internal MCP token.** It is not a promise
that the disk holds no secret. The store keeps user code in plain text: `operation_logs.query_code`,
`query_response`, `favorite_queries`, `snippets` and `tab_results`. A password typed into
`db.createUser({pwd: …})` is on disk as typed. That needs redaction, not encryption. Public texts
therefore speak of the `user:password@host` credential, and not of every password.

**The threat is a copied file**: a backup, a synced folder, a stolen disk. A program that runs as the
user is another matter, and it differs by platform:

- **On Linux it can take everything.** `secret-tool` reads the entry with no prompt.
- **On macOS the entry is bound to the app.** Another program gets a system dialog that asks for the
  login keychain password. To test this, use a tool that was never granted "Always Allow". One process
  also cannot read the environment of another without more rights.

A public claim must hold on the platform where it is weakest, which is Linux.

## Related

- [password-storage](../modules/password-storage.md): where each secret is, the key states, the save rules and the sweep
- [aws-credentials-go-through-a-provider](aws-credentials-go-through-a-provider.md): how AWS credentials reach the driver
- [one-oidc-sign-in-per-profile](one-oidc-sign-in-per-profile.md): the stored refresh token
- [known-gaps-left-open](known-gaps-left-open.md): the risks that were accepted
