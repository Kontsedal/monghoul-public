---
title: AWS credentials go through a provider, because driver 7 refuses them anywhere else
type: decision
covers:
  - src/sidecar/providers/mongodb/auth/strategies/awsiamAuthStrategy.ts @a66bea1a7067
  - src/sidecar/providers/mongodb/client/mongoClientOptions.ts @aaa1e260bbe7
  - src/sidecar/dataTransfer/workers/workerClient.ts @cda842c22668
  - src/sidecar/dataTransfer/workerTargets.ts @0640f4841a69
edges:
  - {type: related, target: secrets-key-in-os-keychain.md}
  - {type: related, target: ../pitfalls/an-options-object-is-not-a-contract.md}
  - {type: related, target: ../pitfalls/two-paths-open-a-mongo-client.md}
  - {type: tested-by, target: ../../tests/integration/auth/awsIam.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# AWS credentials go through a provider, because driver 7 refuses them anywhere else

Version 7 of the MongoDB driver refuses AWS credentials in `auth` and in the URI, so the app passes
them as a credential provider function. Read this page before you change how an AWS IAM connection
signs in. The trap: the options that look right (`auth` with an access key) type-check and throw.

## What driver 7 refuses

Both refusals happen at `parseOptions`, before any network call:

```
MongoAPIError: username and password cannot be provided when using MONGODB-AWS.
MongoAPIError: AWS_SESSION_TOKEN cannot be provided when using MONGODB-AWS.
```

So an access key in `auth` or a session token in `authMechanismProperties` reaches no server.
`AWS_SESSION_TOKEN` is also gone from the public `AuthMechanismProperties` type: explicit AWS
credentials are not a public API.

## The replacement, and its one trap

`authMechanismProperties.AWS_CREDENTIAL_PROVIDER` is an async function the driver calls for
credentials. It is documented in the driver's own types, and it is per client. The AWS environment
variables, which the driver's error suggests, were rejected. The sidecar serves many connections in
one process, so `process.env` would be shared state between them.

The driver requires the optional peer `@aws-sdk/credential-providers` even when you inject your own
provider. `AWSSDKCredentialProvider.provider` checks the module before it checks `this._provider`,
so without the peer an injected function throws `MongoMissingDependencyError`. The package is
therefore a real dependency of this app.

## The three paths that build the provider

1. **Form mode.** The three fields build a provider, not `auth`.
2. **URI mode with a pasted Atlas string.** Atlas hands out
   `mongodb+srv://<key>:<secret>@cluster/?authSource=$external&authMechanism=MONGODB-AWS`, and the
   driver refuses a username under that mechanism. So `applyStoredPassword` strips the userinfo,
   and `awsOptionsForUriMode` gives the same three values to the provider. The access key comes
   from the string, the secret from the encrypted `password`, the token from `uriAwsSessionToken`.
3. **Individual Fields after pasting that string.** `applyUriToFields` maps the mechanism to
   `aws-iam` and routes the key, the secret and the token into the AWS fields. It also clears the
   user fields, so a leftover key cannot reach the driver as a database user after a method switch.

A URI that names MONGODB-AWS with no credentials is the "use my instance role" form. It needs no
code of its own, only the peer package.

## Blank fields mean the machine's credentials

With no access key ID and no secret, no provider is set and the driver uses the AWS SDK chain.
The chain reads environment variables, SSO, a web identity token, `~/.aws`, then the EC2/ECS metadata service.
MongoDB Compass reads the same places, and AWS recommends that over a long-lived key in application
config.

In form mode the access key ID decides between the two, and it is not an encrypted field. So it
reads back on a launch that cannot open the keychain, while the secret reads back as `''`. A
connection saved with an explicit key then fails `validate()`, and does not sign in as whatever
identity the machine has.

URI mode has the same rule in `applyStoredPassword` (`sessionPasswords.ts`). When the string names a
key and neither the row nor the session holds its secret, it throws `PasswordRequiredError`, and the
app asks for the secret.

## `authSource` must not be sent

`MONGODB-AWS` accepts `$external` only: an explicit `admin` throws `Invalid source 'admin' for
mechanism 'MONGODB-AWS'` at construction, and `admin` is this app's own default. The app sends none:
the URI builder writes `authSource` for the password mechanisms only, and the AWS
strategy adds none. The driver then defaults the source itself. A test pins it, because nothing else
would notice a builder that writes `authSource` for more mechanisms.

## The worker boundary is why the credentials cross as data

Export, import, generate and copy build their own client, because a worker receives
structured-cloned data. AWS credentials cannot cross in a URI, because the driver refuses them
there. A provider is a function, and a
function cannot be cloned to a worker.

So `nativeConfig` in `dataTransfer/workerTargets.ts` runs the provider that the options hold, on the
sidecar's side. It sends the answer as `aws` data. `openWorkerClient` rebuilds the function on the
worker's side. Without it, every export, import, generate and copy on an AWS connection connects
with no credentials.

The same `nativeConfig` also sends the other driver options, so a worker has the CA file, the
timeout and the X.509, Kerberos and LDAP settings. It turns the MONGODB-OIDC callback into `oidc`
token data in the same way. See [modules/workers](../modules/workers.md).

## The driver's optional peers

Each optional peer of the driver is a feature the app either ships or does not have. When a new
driver feature needs one, check this table and `package.json`.

| peer | state | what it gates |
|---|---|---|
| `kerberos` | declared | GSSAPI |
| `@aws-sdk/credential-providers` | declared | MONGODB-AWS, entirely |
| `socks` | declared | a connection through a SOCKS5 proxy |
| `snappy`, `@mongodb-js/zstd` | left out | wire compression the app never requests |
| `gcp-metadata` | left out | GCP KMS and the OIDC machine sign-in, which the app does not expose |
| `mongodb-client-encryption` | left out | CSFLE, which the app does not expose |
