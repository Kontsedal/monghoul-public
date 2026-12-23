---
title: One OIDC sign-in per profile, and only a person's action opens the browser
type: decision
covers:
  - src/sidecar/providers/mongodb/auth/oidc/oidcSignIns.ts @f71c7a7dcfea
  - src/sidecar/providers/mongodb/auth/oidc/oidcCallback.ts @1919337c8e6e
  - src/sidecar/providers/mongodb/auth/oidc/oidcStoredSignIns.ts @2b1b8088f7ca
  - src/sidecar/providers/mongodb/auth/oidc/oidcFlow.ts @eb17eb576b54
  - src/sidecar/providers/mongodb/auth/oidc/oidcLoopback.ts @4a29ef620fec
  - src/sidecar/providers/mongodb/auth/oidc/oidcIssuer.ts @3f027c2081cf
  - src/sidecar/providers/mongodb/auth/strategies/oidcAuthStrategy.ts @cc6c66f3526c
edges:
  - {type: related, target: ../modules/auth-strategies.md}
  - {type: related, target: ../modules/connections.md}
  - {type: related, target: secrets-key-in-os-keychain.md}
  - {type: related, target: ../guides/testing-fixtures.md}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/auth/oidc/__tests__/oidcSignIns.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/auth/oidc/__tests__/oidcLoopback.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/auth/oidc.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/auth/oidcStaySignedIn.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# One OIDC sign-in per profile, and only a person's action opens the browser

MONGODB-OIDC lets a person sign in to a MongoDB server through a company's identity provider, in the
browser. Read this page before you change that sign-in, or before you add code that opens a MongoDB
client. The trap: a client that nobody asked for must never open the browser. The driver gives the
app a callback, `OIDC_HUMAN_CALLBACK`, and calls it when a `MongoClient` needs a token. These are
the decisions the sidecar makes around that callback.

## 1. The app owns the token store, not the driver

The driver keeps a token per `MongoClient` and shares no sign-in between clients. One profile has
a pooled client, a monitor client, a catalog client and worker clients, so the driver alone would
open the browser one time for each.

`OidcSignIns` in `oidcSignIns.ts` is one store for the whole sidecar. Every client's callback asks
it for a token. It answers in this order:

1. a token in memory that is not near its expiry;
2. else the refresh grant, with the refresh token in memory or the stored one;
3. else one browser sign-in, only for an interactive caller.

At most one refresh or sign-in runs for a key, and every caller of that key awaits it.

## 2. The key is the profile, the issuer, the client ID and the username hint

- **The profile ID** keeps a sign-out to one profile.
- **The issuer and the client ID** come from the server's reply. A server that names another
  provider is another key, so a token does not go to a provider or an audience that did not issue
  it.
- **The username hint** makes another person another key.
- **The configuration revision is not in the key.** A rename or a new timeout does not ask the
  person to sign in again.

## 3. Only a person's action opens the browser

A browser tab that opens with no action from the person looks like an attack, and it takes the
focus. So a token request carries `interactive`.

| Caller | Interactive |
|---|---|
| Test Connection that a person runs (`connectionService.ts`) | yes |
| Test Connection from an MCP tool | no |
| the pooled client, when the connect attempt has the origin `user` (`connectionPool.ts`) | yes |
| the monitor, the catalog and the admin clients | no |
| a worker job (`tokenForJob`) | no |

A caller that is not interactive can still use the memory token and the refresh grant, because
neither opens a browser. When both fail it gets `OidcSignInRequiredError`, and the person sees
`OIDC_SIGN_IN_REQUIRED_TEXT`.

A worker does not run the flow. The sidecar gets the token and ships it to the worker as data. A
token that expires during a job ends the job with "The sign-in expired during the job. Run the job
again."

## 4. The app does the OAuth flow with `openid-client`

`oidcFlow.ts` runs the authorization code flow with PKCE (S256), `state` and `nonce`, through
`openid-client`. `@mongodb-js/oidc-plugin` was rejected: it adds 87 packages and 15 MB, and the
build must mark `electron` as external for it.

- **The listener** (`oidcLoopback.ts`) is `Bun.serve` on a loopback host only. `localhost` binds
  `127.0.0.1` and `::1`. A request with a wrong `state` gets a plain page and does not end the
  wait, so a local program can neither complete nor cancel a sign-in.
- **The authorize URL comes from the provider's metadata**, so `authorizationUrlProblem` in
  `oidcIssuer.ts` checks it before the app opens it. The app opens only an `https` URL, or an
  `http` URL on a loopback host.
- **A plain `http` issuer is allowed only on a loopback host.** The test fixture uses it.
- **The sign-in has a 5 minute limit** (`OIDC_SIGN_IN_TIMEOUT_MS`). The driver has no limit of its
  own for the callback.

## 5. The refresh token is stored in `kv`, not in the profile

"Stay signed in" keeps the refresh token between starts. `oidcStoredSignIns.ts` writes one row for
a profile in the `kv` table, with the key `oidc.signIn:<profileId>`. The token is encrypted as a
saved password is, with an AAD that names the profile.

It is not a field of the profile's `auth_config`, for these reasons:

- A provider can rotate the refresh token at each refresh. A write to the profile row raises
  `config_revision` and sends the events and the reconnect of a profile change.
- The dialog does not see the token, so a save of the profile needs no `keep` intent for it.
- No read of a profile can show it: `providerProfiles.get`, the MCP `profile_list` and the
  diagnostics bundle do not read this row.

The access token is not stored. Each write and each read checks the profile row in the same
transaction. A profile that is deleted, that does not use OIDC or that has "Stay signed in" off has no
stored sign-in. A save that changes the server or the username hint removes it, by the same
thinking as rule 1c in `secretRules.ts`.

## What is not proven

- No test ran against a real `https` provider. The fixture is `mock-oauth2-server` on loopback.
- The fixture does not rotate refresh tokens. Rotation is proven with a fake flow in the unit tests
  only.
- No test waits for the real 5 minute limit. A unit test uses a short limit.
- A refresh that still runs when a save changes the server address can write the record after the
  save removed it. The record is used only if the new server names the same issuer and client ID.
