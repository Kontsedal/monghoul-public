---
title: Atlas user/role management pitfalls
type: pitfall
covers:
  - src/sidecar/providers/mongodb/atlas/atlasApiClient.ts @a97d832da255
  - src/sidecar/providers/mongodb/users/atlasMappers.ts @8278ebfcc85c
  - src/sidecar/connections/connectionsRepository.ts @dbeb829175e9
  - src/sidecar/providers/profile/secretRules.ts @0804ddf8ab1e
  - src/sidecar/providers/mongodb/atlas/atlas.ts @3d9cc47c59ce
edges:
  - {type: uses, target: ../modules/user-management.md}
last_verified: 2026-12-22
confidence: high
---

# Atlas user/role management pitfalls

Traps for a person who changes how Monghoul manages the users and roles of a MongoDB Atlas cluster.
Monghoul does this through the Atlas Admin API v2 and not through `db.command`, so the credentials,
the role shapes and the errors differ from a self-hosted server. The trap that matters most: an
Atlas API key must never reach the renderer.

## Credentials must never reach the renderer

Unlike every other connection secret (`password`, AWS keys), which are decrypted into `ConnectionData` in the sidecar, Atlas API keys must stay sidecar-only. They live in a **dedicated** `atlas_config` column with dedicated accessors (`getAtlasConfig`/`setAtlasConfig`/`clearAtlasConfig`) that are **never** read by `toConnectionData()`. The accessors are methods of `ConnectionsRepository` (`src/sidecar/connections/connectionsRepository.ts`), and `toConnectionData()` is in `src/sidecar/connections/connectionSerialization.ts`. The column holds an API key pair or a service-account `clientId` and `clientSecret`, and the same rule applies to both secrets. The renderer only ever sees the secret-free `AtlasConfigState`. Do not add the config to `ConnectionData` or map it in `toConnectionData`, because that would leak it. Verified by `src/sidecar/providers/mongodb/atlas/__tests__/atlasCredentialStore.unit.test.ts`.

## Don't route Atlas creds through `providerProfiles.update`

`ConnectionsRepository.update()` rebuilds the `auth_config` blob from the payload with `packAuthConfig` (in `src/sidecar/connections/connectionsRepository.ts`). `preserveUnchangedSecrets` then carries some stored secrets forward (with `storedSecretMayStay`, in `src/sidecar/providers/profile/secretRules.ts`). They are these four:
- A password that a URI-mode save leaves out.
- A URI option secret.
- A secret that the save marks with the keep intent.
- A secret that this launch cannot read or write.
Any other absent or empty secret clears the stored value, so a form-mode save still needs `password` to round-trip to the renderer. Atlas creds sidestep this by living in a separate column. Only the dedicated accessors write that column, and `migrateSecrets` re-encrypts it in place at startup (in `src/sidecar/platform/storage/secretsMigration.ts`). So a normal "edit connection name" save never touches them (the test "is not wiped by an unrelated connection edit" in `src/sidecar/providers/mongodb/atlas/__tests__/atlasCredentialStore.unit.test.ts`). The accessors write only `atlas_config` and `updated_at`, so they never raise `config_revision`. Never fold `atlas_config` into `packAuthConfig`/`update()`.

## A cached token outlives the secret that made it

The service-account token cache is a module `Map`. A cached token stays valid until it expires, so a
rotated or removed secret would still work. Only `AtlasCredentialStore.set` and `clear` may write the stored
config, and they drop the cached tokens of the account they replace. A write that skips the store skips the
drop. See [decisions/atlas-two-credential-kinds](../decisions/atlas-two-credential-kinds.md).

## Custom-role shape is transposed AND renamed

Atlas custom roles group privileges **by action** (`actions: [{action, resources[]}]`); self-hosted `createRole` groups them **by resource** (`privileges: [{resource, actions[]}]`). `atlasMappers` transposes both directions. Action names also differ: Atlas is `UPPER_SNAKE_CASE` (`FIND`, `CREATE_COLLECTION`), self-hosted is `lowerCamelCase` (`find`, `createCollection`). The mapping is mostly mechanical but has irregulars (`KILL_OP` ↔ `killop`). Use the `@shared/atlas` catalog + `atlasActionToMongo`/`mongoActionToAtlas`. The Atlas action set is a **subset** of self-hosted, so a role imported from a self-hosted cluster may reference actions Atlas can't grant (the API returns 400).

## PATCH replaces the whole role

Treat Atlas `PATCH .../customDBRoles/roles/{role}` as full-replace (docs don't confirm partial-merge). `setRolePrivileges`/`setRoleInheritedRoles` therefore GET the current role first and re-send the full desired object (preserving the arrays they aren't changing). Otherwise the untouched array is wiped.

## IP access list → 403, not 401

The Atlas Admin API enforces a per-credential API access list (separate from the cluster network list; org-wide requirement is default-on for new orgs). Calls from an unlisted IP return **403** even with valid keys. This is a real gotcha for a desktop app that roams networks. The probe/router surface this with actionable guidance ("add your IP to the key's access list"). Also: the minimum role is **Project Database Access Admin** (`GROUP_DATABASE_ACCESS_ADMIN`), NOT the near-identical decoy `GROUP_DATA_ACCESS_ADMIN` ("Project Data Access Admin"), which grants zero user/role management.

The 403 hint is in `atlasErrorMessage` (`src/sidecar/providers/mongodb/atlas/atlasProbe.ts`) and `mapAtlasApiError` (`src/sidecar/providers/mongodb/atlas/mongoErrors.ts`). No test calls live Atlas, so the 403 cause, the org-wide default and the two role identifiers rest on the Atlas docs only.

## No reverse hostname → project lookup

There is no Atlas endpoint that maps an SRV host to a Project ID. Discovery enumerates the credential's projects and matches each cluster's `connectionStrings.standardSrv` against the connection host (O(projects × clusters), first match wins). It only sees projects the key can access; the reliable fallback is the user pasting the Project ID.

## Where the atlas-managed capability is tested

`deriveAtlasCapability` (in `src/sidecar/providers/mongodb/users/atlasUserProvider.ts`) returns
`atlas-managed` only when the Atlas Admin API probe succeeds against a real project and cluster,
so no local container can reach it end to end.

The mode has a test all the same. `capabilityFlags` in
`src/renderer/features/userManagement/capability.ts` is a **pure function over the capability
record**, so the mode is an input rather than an outcome. The test "atlas-managed enables full CRUD
via the API and exposes the cluster name" in
`src/renderer/features/userManagement/__tests__/capability.client.test.ts` passes `{mode:
'atlas-managed', atlasClusterName: 'Cluster0', …}` directly. It asserts full CRUD plus the cluster
name.

Every other mode is covered by the client integration suite.
`tests/clientIntegration/userManagementAuth.client.integration.test.ts` covers `self-only`, `full` and
`atlas-readonly` against the existing `mongodb-scram` container. A fake `*.mongodb.net` URI
reaches `atlas-readonly` deterministically because the keyless probe returns without opening a
socket (`probeAtlasConnection` in `src/sidecar/providers/mongodb/atlas/atlasProbe.ts`). The test "reports what a server without auth allows" in `tests/clientIntegration/userManagement.client.integration.test.ts`
covers `auth-disabled` against `mongodb-plain`.

So the probe needs real Atlas, and the branch the probe selects does not.
