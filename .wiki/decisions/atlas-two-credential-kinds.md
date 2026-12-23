---
title: Two Atlas credential kinds, behind one function each way
type: decision
covers:
  - src/sidecar/providers/mongodb/atlas/atlasApiClient.ts @a97d832da255
  - src/sidecar/providers/mongodb/atlas/atlas.ts @3d9cc47c59ce
  - src/sidecar/connections/connectionsModel.ts @5c561c8e1083
  - src/sidecar/connections/connectionsRepository.ts @dbeb829175e9
  - src/sidecar/providers/mongodb/atlas/atlasCredentialStore.ts @7ee6bf10c3e0
  - src/renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.controller.ts @82c87340da83
edges:
  - {type: uses, target: ../modules/user-management.md}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/atlas/__tests__/atlasServiceAccount.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/atlas.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/atlas/__tests__/atlasCredentialStore.unit.test.ts}
  - {type: related, target: ../pitfalls/two-paths-open-a-mongo-client.md}
last_verified: 2026-12-22
confidence: high
---

# Two Atlas credential kinds, behind one function each way

To manage the users of a MongoDB Atlas cluster, Monghoul calls the Atlas Admin API. That API takes
two kinds of credential, and a project can have API keys disabled entirely. This page says how the
code supports both. Read it before you touch the Atlas client, its stored config or its dialog.

| Kind | Scheme | Credential | Expires |
|---|---|---|---|
| Project API key | HTTP Digest (RFC 2617) | public key / private key | no — works until revoked |
| Programmatic Service Account | OAuth2 client credentials | client ID / client secret | **yes**, on an interval chosen at creation |

Both are supported. The shape that keeps this from spreading is **one function per direction**:

- **`credentialsFromConfig(cfg)`** (`atlasApiClient.ts`). It is the only place that decides whether
  a stored config is usable and which arm it is. `atlasProbe` and `usersService` call it. A caller
  that tested `cfg.publicKey && cfg.privateKey` itself would miss the second kind.
- **`toCredentials(input)` / `toStoredConfig(...)`** (`atlas.ts`). Input to credentials, input to
  stored row. Two functions rather than one because they answer to different types, but each is the
  only one of its kind.
- **`credentials()`** (the modal controller). It is the active field pair, feeding both
  `discoverProject` and `saveCredentials`. Two copies would eventually diverge into a detect that
  goes out as a key pair and a save that goes out as a service account.

## What the union looks like, and why it is asymmetric

```ts
type AtlasCredentials =
  | { authType?: 'api-key';           publicKey: string; privateKey: string }
  | { authType: 'service-account';    clientId: string;  clientSecret: string }
```

`authType` is **optional on the API-key arm and required on the other**. Stored rows and callers can
hold a bare `{publicKey, privateKey}` with no `authType`, and those are API keys.

The same asymmetry runs through the wire schema and the stored row. A tRPC input without `authType`
validates as an API key, and an `atlas_config` row without one reads back as an API key. The arms
are told apart by their **credential fields**; `authType` is a label. So the schema has
`.optional()`. A `z.literal('api-key').default('api-key')` was rejected because the default changes
nothing: everything downstream tests for `=== 'service-account'` and falls through.

## The token cache is module-level, and has to be

`atlas.ts` builds a fresh `AtlasApiClient` per request (`makeClient(creds)`). An instance-scoped
token cache would therefore never be read twice, and every Admin API call would mint a token
first. The cache is a module `Map` keyed by `` `${tokenUrl}|${clientId}` ``. The key holds the token
URL as well as the id, so a test pointing at a fake origin cannot collide with a real entry.

**The store forgets what it replaces.** A token minted with a secret stays in the cache until
it expires, so without this a changed or removed secret would still be used. `AtlasCredentialStore`
(`atlasCredentialStore.ts`) is the one writer of the stored config. Its `set` and `clear` call `forgetAtlasTokens(clientId)` in `atlasApiClient.ts` for the service
account that the old config named, and `set` also calls it for the new one. The function deletes each key that
ends with `|<clientId>`. A profile delete calls `clearAtlasTokenCache` instead (wired in `providers/providerRuntime.ts`), because the config leaves with
the row and the client ID is no longer known. Another profile then mints its token again.

Do not change these details:

- The entry holds the **promise**, written synchronously before the fetch is awaited, so concurrent
  first callers share one mint. Which means the placeholder needs a **future** expiry: written as
  already-expired, the second caller skips it and mints again.
- The derived promise gets a `.catch(() => {})`. When a mint fails the entry is deleted, so no caller
  awaits it, and an unobserved rejected promise is an unhandled-rejection warning in the sidecar
  log. Under `bun test` it is a failure attributed to whatever file happens to be running.

## The 401 retry is exactly one

A wrong secret fails at the **token endpoint**, before any Admin API request. So the single retry
after a 401 is not a credential retry. It covers a token that was inside its expiry margin when
read and expired anyway (revoked, rotated, invalidated Atlas-side). Retrying more than once turns a
rejected token into a loop. A 403 does not retry at all: that is the IP access list, and
a new token will not help.

## A missing expiry date has two causes

`readSecretExpiry` (`atlas.ts`) reads `GET /groups/{id}/serviceAccounts` for
`results[].secrets[].expiresAt`. That shape comes from the Admin API documentation, and no test
runs it against a live service account. The function never throws, because listing service accounts
needs Project Owner, which an account that manages database users usually does not have. So a wrong
field path and a missing permission look the same: the app knows no expiry date.
