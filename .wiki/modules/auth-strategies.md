---
title: Connection auth strategies (src/sidecar/providers/mongodb/auth/)
type: module
covers:
  - src/sidecar/providers/mongodb/auth/createAuthStrategy.ts @7516f88a07e2
  - src/sidecar/providers/mongodb/auth/strategies/noAuthStrategy.ts @c6cc4c4ddbb7
  - src/sidecar/providers/mongodb/auth/strategies/usernamePasswordAuthStrategy.ts @87f1846bffde
  - src/sidecar/providers/mongodb/auth/strategies/scramAuthStrategy.ts @16f4ea002704
  - src/sidecar/providers/mongodb/auth/strategies/x509AuthStrategy.ts @afa9b3e666b7
  - src/sidecar/providers/mongodb/auth/strategies/ldapAuthStrategy.ts @b21cbbcdbe58
  - src/sidecar/providers/mongodb/auth/strategies/kerberosAuthStrategy.ts @e64eee78c5a9
  - src/sidecar/providers/mongodb/auth/strategies/awsiamAuthStrategy.ts @a66bea1a7067
  - src/sidecar/providers/mongodb/auth/strategies/oidcAuthStrategy.ts @cc6c66f3526c
  - src/sidecar/providers/mongodb/auth/authStrategy.ts @6c03e00a341e
  - src/sidecar/connections/connectionSerialization.ts @21c95e714ad9
  - src/sidecar/providers/profile/profileInputSchema.ts @f46689f25a8e
  - src/sidecar/providers/mongodb/client/mongoClientOptions.ts @aaa1e260bbe7
edges:
  - {type: related, target: ../decisions/one-oidc-sign-in-per-profile.md}
last_verified: 2026-12-22
confidence: high
---

# Connection auth strategies (`src/sidecar/providers/mongodb/auth/`)

This page covers how the sidecar signs in to a MongoDB server. When it opens a connection,
`createAuthStrategy` makes one strategy from `connection.authMethod`, and the strategy gives the
driver options for that method. Read this page before you add an auth method or when one fails.

The trap: the driver defines the option names, and a wrong name can pass a unit test of the options
object. See
[an-options-object-is-not-a-contract](../pitfalls/an-options-object-is-not-a-contract.md).

The driver's `auth` option also replaces the credential in the URI, and an empty password there
replaces a good one. So a strategy sets `auth` with a password only when it has one. Kerberos and
OIDC pass an empty password on purpose.

## Files

| File | Role |
|---|---|
| `src/sidecar/providers/mongodb/auth/createAuthStrategy.ts` | The function `createAuthStrategy(connection, oidc)`. It switches on `connection.authMethod` and throws for an unknown method. |
| `src/sidecar/providers/mongodb/auth/strategies/noAuthStrategy.ts` | No auth |
| `src/sidecar/providers/mongodb/auth/strategies/usernamePasswordAuthStrategy.ts` | Username and password. It sets no mechanism, so the driver negotiates it. |
| `src/sidecar/providers/mongodb/auth/strategies/scramAuthStrategy.ts` | SCRAM-SHA-1 and SCRAM-SHA-256. One class, and the constructor takes the mechanism string. |
| `src/sidecar/providers/mongodb/auth/strategies/x509AuthStrategy.ts` | X.509 client certificate (`MONGODB-X509`) |
| `src/sidecar/providers/mongodb/auth/strategies/ldapAuthStrategy.ts` | LDAP (`PLAIN`) |
| `src/sidecar/providers/mongodb/auth/strategies/kerberosAuthStrategy.ts` | Kerberos (`GSSAPI`) |
| `src/sidecar/providers/mongodb/auth/strategies/awsiamAuthStrategy.ts` | AWS IAM (`MONGODB-AWS`) |
| `src/sidecar/providers/mongodb/auth/strategies/oidcAuthStrategy.ts` | OIDC with the browser sign-in (`MONGODB-OIDC`). It sets `OIDC_HUMAN_CALLBACK`, and `ALLOWED_HOSTS` when the profile trusts its server. |
| `src/sidecar/providers/mongodb/auth/authStrategy.ts` | The interface: `getAuthMechanism()`, `buildOptions(connection)` and `validate(connection)` |

The folder `src/sidecar/providers/mongodb/auth/` also holds `uriCredentials.ts`, and `src/sidecar/providers/profile/` holds `secretRules.ts`, `secretsFallback.ts` and `sessionPasswords.ts`. They handle secrets and URI credentials and are not strategies. The folder `oidc/` holds the MONGODB-OIDC sign-in: the token store, the flow, the loopback listener and the stored refresh token. See [decisions/one-oidc-sign-in-per-profile](../decisions/one-oidc-sign-in-per-profile.md).

SCRAM has two methods in one file, with a different mechanism string for each.

## Connection data shape

- DB layer: the `connections` table has an `auth_config` JSON column that holds the auth data.
- `src/sidecar/connections/connectionSerialization.ts` packs the flat `ConnectionData` fields into `auth_config` with `packAuthConfig`. It unpacks `auth_config.method` into the flat `authMethod` field.
- `createAuthStrategy(connection)` reads `connection.authMethod` and uses `'none'` when it is empty.

## How the strategy attaches to the client

`buildMongoClientOptions` in `src/sidecar/providers/mongodb/client/mongoClientOptions.ts` calls `createAuthStrategy`. It then calls `buildOptions` with the session password applied, and merges the result into the driver options. The connection pool, the client factory and the export and import workers (`src/sidecar/dataTransfer/workerTargets.ts`) use it. `validateConnection.ts` in the same folder calls `createAuthStrategy` to validate a connection.

Each strategy returns `MongoClientOptions`:

- Username and password and SCRAM add `auth` (only when both values exist), `authSource` when set, and `authMechanism` for SCRAM.
- X.509 adds the mechanism, the source `$external`, the certificate file path, its passphrase, the CA file and the username, each when set.
- LDAP adds the mechanism, the source `$external` and `auth`. It uses `ldapUsername`, else `username`.
- Kerberos adds the mechanism, the source `$external`, the service name (`mongodb` by default) and the host canonicalization.
- AWS IAM adds the mechanism, and an `AWS_CREDENTIAL_PROVIDER` when the connection has its own keys. With no keys the driver uses the credentials of the machine. A key with no secret is refused, so the app asks for the secret. It sets no `authSource`, because the driver refuses any source but `$external` for this mechanism.
- OIDC adds `authMechanism: 'MONGODB-OIDC'`, the source `$external` and the callback. The callback asks the sidecar's token store, so the caller of `buildMongoClientOptions` passes the store's context. Without it, the callback answers that a sign-in is needed. A connection string that names MONGODB-OIDC gets the same callback through `uriUsesOidcHumanFlow`, with the method `none`. A string that names MONGODB-AWS gets its keys through `awsOptionsForUriMode`.

## How to navigate

- To add an auth method, implement `AuthStrategy` and add a strategy file. Register the case in `createAuthStrategy`. Add the method to `AuthMethod` in `src/shared/connectionTypes.ts`. Add it to the `authMethod` enum in `src/sidecar/providers/profile/profileInputSchema.ts`. Add it to the options of the method `Select` in `connectionModal.generalTab.tsx`. Draw the fields of the method in the same file. A method with a new field also needs that field in `packAuthConfig` and in the read below it.
- To find why an auth method fails, read the strategy in `strategies/`. Then read the driver URI and options that it produces.

## Related

- `src/sidecar/providers/mongodb/client/` holds the client factory and the other consumers.
