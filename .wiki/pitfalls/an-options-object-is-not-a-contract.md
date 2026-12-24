---
title: An options object is not a contract until the library reads it
type: pitfall
covers:
  - src/sidecar/providers/mongodb/auth/strategies/__tests__/strategies.unit.test.ts @33e1fb25091b
  - tests/integration/auth/awsIam.integration.test.ts @467f7e6e0a32
edges:
  - {type: related, target: ../decisions/aws-credentials-go-through-a-provider.md}
  - {type: related, target: two-paths-open-a-mongo-client.md}
last_verified: 2026-12-22
confidence: high
---

# An options object is not a contract until the library reads it

A unit test that asserts the shape of an options object proves only what its author believed the
library accepts. Read this page before you test a configuration object that another library reads,
such as the options for the MongoDB driver. This test of AWS IAM authentication passes, and the
authentication it covers cannot work:

```ts
const opts = strategy.buildOptions(conn);
expect(opts.auth?.username).toBe('AKIAIOSFODNN7EXAMPLE');
expect(opts.authMechanismProperties?.['AWS_SESSION_TOKEN']).toBe('SESSION_TOKEN');
```

Both assertions describe a shape the driver throws on: `MongoAPIError: username and password cannot
be provided when using MONGODB-AWS`. An object literal cannot disagree with the test.

## The rule

**When a test's subject is "the options we hand to a library", the test has to hand them to the
library.** For the driver that is one line and needs no server. `parseOptions` runs inside the
constructor, so the constructor does the whole job:

```ts
expect(() => new MongoClient('mongodb://host:27017', opts)).not.toThrow();
```

## A mechanism no container can complete

No container can complete a MONGODB-AWS login, because the server verifies the client's signed
payload with AWS STS. So a full integration test like those of the other mechanisms in
`tests/integration/auth/` cannot be written.

Test up to the line the environment can reach, and assert **which side answered**:

- `MongoAPIError` means the driver refused the options. The request did not leave.
- `MongoServerError: Received authentication for mechanism MONGODB-AWS which is not enabled` means
  the handshake reached the server, which is everything the client is responsible for.

The two look alike in a log and are opposite in meaning. The second is a good assertion against a
plain `mongo:7.0` container. `tests/integration/auth/awsIam.integration.test.ts` uses it, and
`tests/integration/auth/kerberos.integration.test.ts` uses the same shape for the ticket it cannot
obtain on the host.

## Where else this shape hides

Anywhere the app builds a configuration object for something it does not itself execute:

- every `AuthStrategy.buildOptions` return value,
- `buildMongoClientOptions`, whose TLS and topology fields have the same property,
- a worker payload. `parseWorkerData` checks its shape, but the driver options inside
  `nativeConfig.options` come from `buildMongoClientOptions` and pass as a plain record.

Command monitoring does not help for auth. The monitoring spec excludes `saslStart` and
`saslContinue`, so the error is the only observable.
