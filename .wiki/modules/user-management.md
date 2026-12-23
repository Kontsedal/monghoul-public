---
title: User & Role Management
type: module
covers:
  - src/sidecar/providers/mongodb/users/usersService.ts @754b249f6a41
  - src/sidecar/providers/mongodb/users/users.ts @70b2e130256e
  - src/sidecar/providers/mongodb/users/userProcedures.ts @3b4444450b0c
  - src/sidecar/providers/mongodb/users/roleProcedures.ts @1be8e9ccbd5b
  - src/sidecar/providers/mongodb/users/usersRequest.ts @632c5739b16b
  - src/sidecar/providers/mongodb/atlas/
  - src/sidecar/providers/mongodb/atlas/atlas.ts @3d9cc47c59ce
  - src/sidecar/providers/mongodb/atlas/mongoErrors.ts @34281505757e
  - src/shared/privilegeActions.ts @6e20908c0b1e
  - src/shared/atlas.ts @5f3fdb8f8df7
  - src/renderer/features/userManagement/
  - src/renderer/features/modals/users/
  - src/renderer/features/modals/atlas/
  - src/renderer/data/queries/connections/users.ts @f060700df903
edges:
  - {type: uses, target: mongo-utils.md}
  - {type: uses, target: api-composition.md}
  - {type: uses, target: logic.md}
  - {type: documented-in, target: ../../FEATURES.md}
  - {type: related, target: ../pitfalls/tab-check-constraint-rebuild.md}
  - {type: related, target: ../pitfalls/bridge-seam-testing.md}
last_verified: 2026-12-22
confidence: high
---

# User & Role Management

Read this page before you change how the app lists or edits MongoDB database users and roles. They have a tab of their own (`'user-management'`), which the sidebar's connection menu opens. On a self-hosted server it runs raw `db.command` calls. On MongoDB Atlas it calls the Atlas Administration API v2 behind the same `UsersService` surface.

The trap: `updateUser` and `updateRole` replace arrays wholesale, so a role or privilege edit must be a grant and revoke delta (`diffRoles`, `diffPrivileges`), never a full-array update.

## Where the code is

| Area | Files |
|---|---|
| Service | `src/sidecar/providers/mongodb/users/usersService.ts` (`UsersService`), `src/sidecar/providers/mongodb/users/userMappers.ts` (capability derivation) |
| Router | `src/sidecar/providers/mongodb/users/users.ts` (`createUsersRouter`, mounted in `src/sidecar/connections/connectionRouters.ts` as `users`), with its routes in `userProcedures.ts` and `roleProcedures.ts` beside it |
| Errors | `src/sidecar/providers/mongodb/atlas/mongoErrors.ts` (`mapUserMgmtError`, `mapAtlasApiError`) |
| Atlas, shared layer | `src/sidecar/providers/mongodb/atlas/`: `atlasApiClient.ts`, `atlasCredentialStore.ts`, `atlasDiscovery.ts`, `atlasProbe.ts`, `atlas.ts` (the `atlas` router) |
| Atlas, users | `src/sidecar/providers/mongodb/users/`: `atlasUserProvider.ts`, `atlasMappers.ts` |
| Shared | `src/shared/types.ts` (`MongoUser`, `MongoRole`, `MongoPrivilege`, `RoleRef`, `ResourceSpec`, `AuthRestriction`, `UserMgmtCapability`, the `UserManagementTab`), `src/shared/privilegeActions.ts` (the grouped privilege-action catalog), `src/shared/atlas.ts` (the Atlas action catalog) |
| Tab | `src/renderer/features/userManagement/`: `userManagement.bridge.ts`, `userManagement.view.tsx`, `components/` |
| Tab logic | `src/renderer/features/userManagement/`: `userManagement.controller.ts`, `capability.ts`, `userManagement.actions.ts`, `roleDetail.ts` |
| Modals | `src/renderer/features/modals/users/` (`userModal/`, `roleModal/`), `src/renderer/features/modals/atlas/atlasApiKeysModal/` |
| Shell preview | `src/renderer/features/modals/users/shellCommand.ts`, `shellPreview.tsx` |
| Queries | `src/renderer/data/queries/connections/users.ts`, `src/renderer/data/queries/connections/atlas.ts` |

## Server

- `UsersService` has no driver helpers for user and role administration, so every operation is a raw `db.command(...)` run through `withClient`. `withClient` is `withAdminClient` on the admin role (`providers/mongodb/client/adminClients.ts`), bound to the caller's signal and closed on every exit. Each method takes the signal as its second argument.
- Identity is `<db>.<name>`. Commands run against `client.db(<that db>)`. Roles are always `{role, db}` objects and never bare strings, so admin-only built-ins carry `db: 'admin'`.
- `revokePrivilegesFromRole` needs an exact resource match, so the diff reads the current privileges with `getRole({showPrivileges: true})` and reuses those resource documents.
- `setUserRoles` and `setRolePrivileges` grant before they revoke, so a stop between the two leaves too much access and not too little.
- `dropUser` on the last user administrator answers `PRECONDITION_FAILED` until the call passes `confirmLastUserAdmin`.
- `probeCapability` runs `admin.command({connectionStatus: 1, showPrivileges: true})` and derives `full`, `self-only` or `auth-disabled`. For an Atlas host, it probes the Admin API and derives `atlas-managed` (working keys) or `atlas-readonly`. `isAtlasHost` decides that, and it also reads a list of several hosts. A stop that aborts the probe is thrown to the caller and is not a degraded capability.
- `validateRoleScope` rejects (`BAD_REQUEST`) a role in a non-`admin` database that asks for cluster, anyResource, all-database or cross-database privileges, or that inherits an admin-only built-in or a role of another database. It runs before the round trip.
- The `atlas` router has four routes: `saveCredentials`, `getConfigState`, `discoverProject` and `deleteCredentials`.
- Every procedure of the users router (`createUsersRouter`) resolves the `users` feature with `requireFeatureProfile`.
- Each mutation runs through `runAdminWrite` (`providers/mongodb/catalog/adminWrite.ts`). That gives one `admin` row in the operations footer with no Cancel, and one operation log row. Passwords are never logged.
- A disconnect, a delete or an edit of the connection stops the wait. The write then answers `ADMIN_WRITE_STOPPED_TEXT`, or `ADMIN_WRITE_PARTLY_APPLIED_TEXT` when a write of several commands had already sent one. A read takes the request signal and registers no operation.
- An Atlas-managed write goes to the Atlas Admin API, which takes no signal here.
- `mapUserMgmtError` maps raw driver errors: code 13 or "not allowed in this Atlas tier" gives `FORBIDDEN`, not found gives `NOT_FOUND`, a duplicate gives `CONFLICT`. An `AtlasApiError` goes through `mapAtlasApiError` by HTTP status.

## Permission modes

- `full`: manage all.
- `self-only`: own account only, because the user has no user or role administration action.
- `atlas-managed`: an Atlas cluster with API keys, full CRUD through the Admin API.
- `atlas-readonly`: Atlas without keys, read-only plus a Connect CTA.
- `auth-disabled`: the server enforces no access control. The tab lists, creates and edits, but does not delete a user.

The UI disables or hides affordances per mode. It never blanks the screen. `features/userManagement/capability.ts` turns the descriptor into view flags.

## Renderer

- `userManagementController` is an olas controller and a `tabMemberFactory` member of the tab collection of `appController`. The bridge pushes `setActive` in a layout effect and unwraps the controller with `useMemo`.
- `userManagement.actions.ts` registers `mongodb.user.editRoles`, `mongodb.user.changePassword`, `mongodb.user.delete`, `mongodb.role.edit` and `mongodb.role.delete`. The row menus of users and roles build from it and dispatch through `createActionMenu`. See [providers](providers.md), "Rows from descriptors, one dispatch".
- `userModal/` handles create, edit roles and change password. `roleModal/` is the privilege builder. `atlasApiKeysModal` is shared by both features. A controller opens each by registry id (`user-editor`, `role-editor`, `atlas-api-keys` in `workspace/modals/registry.tsx`), and each loads as a lazy chunk.
- The Create User and Create Role forms show the `mongosh` command they are about to run, with a copy
  button (`ShellPreview`). The password in it is `passwordPrompt()`, never the typed one. An edit and
  an Atlas-managed connection show no preview.
- The privilege builder uses `primitives/display/badge` and `components/groupedCheckList`, the tri-state searchable actions grid with select-all per group.
- The reads in `data/queries/connections/users.ts` are `defineQuery` queries (`userCapabilityQuery`, `usersListQuery`, `userQuery`, `rolesQuery`, `roleQuery`, `roleMembersQuery`). Each `enabled` gates on the tab record's `connectionId`, so a never-shown or parked tab fetches nothing. The writes are `trpcMutation`s.
- `rolesQuery` with the key `[connectionId, true]` is shared by the tab and both modals.
- Nothing on the server pushes a `users:*` event, so only these writers invalidate. See [logic](logic.md).

## The Roles master-detail

`RoleDetail` shows the effective (flattened) privileges and the reverse "who has this role" lookup. It draws them from `roleQuery` (with `showPrivileges`, so `inheritedPrivileges` comes back) and `roleMembersQuery`.

- The row is the control. The `<tr>` takes the click, Enter and Space, and gives one tab stop. The actions button in the last cell stops propagation in `useContextMenu`'s `open`, so it does not select the row on its way to opening the menu.
- Each read has its own loading flag. `roleDetailIsLoading` follows `roleQuery` and `roleMembersIsLoading` follows `roleMembersQuery`. `getRoleMembers` is the slow read, because it runs several commands in sequence. Each section draws when its own answer lands, and `Inherits` needs no read because it comes with the list entry.
- `roleDetailError` comes from `roleQuery` alone. A `getRoleMembers` that fails must not blank the privileges the user can see. A login that may not list users gets an empty member list, not an error.

## Atlas support

MongoDB Atlas blocks user and role `db.command`s on every tier. The routes in `userProcedures.ts` and `roleProcedures.ts` and the renderer's `trpc.users.*` calls are the same for Atlas.

- **Shared layer** (`src/sidecar/providers/mongodb/atlas/`, with no user or role types, so Cluster Monitor can reuse it): `AtlasApiClient` has two credential kinds. One is HTTP Digest through a public and private key. The other is OAuth2 bearer through a service account's client ID and secret with a module-level token cache. See [decisions/atlas-two-credential-kinds](../decisions/atlas-two-credential-kinds.md). It also sets the versioned `Accept: application/vnd.atlas.<date>+json`, paginates, backs off on 429 and throws a typed `AtlasApiError`. `AtlasCredentialStore` keeps the credentials. `atlasDiscovery` (`resolveProject`, `findClusterName`) matches the SRV host against each cluster's `connectionStrings.standardSrv`, because Atlas has no lookup by hostname. `atlasProbe.ts` has `probeAtlasConnection` and `isAtlasHost`.
- **User provider** (`src/sidecar/providers/mongodb/users/`): `AtlasUserProvider` implements the operations against the API. `atlasMappers` maps the DTOs. It transposes custom-role privileges, because Atlas groups by action (`actions[].resources[]`) and self-hosted groups by resource (`privileges[].actions[]`). It converts action names between `UPPER_SNAKE` and `lowerCamel` (irregular: `KILL_OP` and `killop`) with the `@shared/atlas` catalog. Atlas custom roles are project-scoped, so a synthetic `db: 'admin'` keeps the `<db>.<role>` identity.
- **Dispatch:** `UsersService(adminClients, { credentialStore })` resolves an `AtlasUserProvider` per method (`resolveAtlasProvider`) when the host is Atlas and the stored credentials name a project. Otherwise it runs the `db.command` path.
- **Credentials:** an encrypted `atlas_config` column on the connection holds them (`getAtlasConfig`, `setAtlasConfig` and `clearAtlasConfig` of `ConnectionsModel`). The write-only `atlas` router (`src/sidecar/providers/mongodb/atlas/atlas.ts`) resolves the `atlas` feature with `requireFeatureProfile` and writes through `AtlasCredentialStore`, the one writer. A replaced or removed service account loses its cached tokens. Decrypted credentials stay in the sidecar's provider code. They are never on `ConnectionData` and never go to the renderer, which gets only the secret-free `AtlasConfigState`. The private key and the client secret are encrypted with `fieldEncryption`. The public key and the project id are plaintext.
- **Renderer:** the `atlas-readonly` pill has a "Connect Atlas credentials" CTA. It opens `atlasApiKeysModal`, which auto-detects and validates, re-probes and then gives `atlas-managed`. `UserModal` adds Atlas-only fields (description, temporary user). `getConfigState` is `data/queries/connections/atlas.ts`. The writes in `atlasApiKeysModal.controller.ts` are `trpcMutation`s. `discoverProject` uses a raw `createMutation` because it has no default error toast.
- **Constraints:** the minimum key role is Project Database Access Admin (not Data Access Admin). The credential's API access list must include the caller's IP, or calls fail with 403. Atlas actions are a subset of the self-hosted ones. The provider treats PATCH as full replace and sends the full desired object. See [pitfalls/atlas-user-management](../pitfalls/atlas-user-management.md).

## How to change the common things

- Add a user or role operation: add the method to `UsersService` (and to `AtlasUserProvider` for Atlas), add the procedure to `userProcedures.ts` or `roleProcedures.ts` inside `runAdminWrite`, then add a `trpcMutation` and the UI.
- Add a privilege action: edit `src/shared/privilegeActions.ts`, and the `@shared/atlas` catalog for the Atlas name.
- Add a permission mode: edit `userMappers.ts`, `UserMgmtMode` in `src/shared/types.ts` and `features/userManagement/capability.ts`.

## Related

- [logic](logic.md): the controller and query layer.
- [decisions/atlas-two-credential-kinds](../decisions/atlas-two-credential-kinds.md)
- [pitfalls/atlas-user-management](../pitfalls/atlas-user-management.md)
- [pitfalls/bridge-seam-testing](../pitfalls/bridge-seam-testing.md)
