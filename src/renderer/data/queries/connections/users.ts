/**
 * The `users` router's queries. Each states `retry: 0` against the root's `retry: 1`, because these
 * fail legitimately (a non-Atlas connection has no capability endpoint; a user without `viewRole`
 * cannot list roles). No `users:*` server event exists; the writers invalidate directly:
 * `UserModal` (`listUsers`, `getUser`), `RoleModal` (`listRoles`, `listUsers`), `UserManagement`'s
 * drops, and `AtlasApiKeysModal` (`getCapability`).
 */
import { defineQuery } from '@kontsedal/olas-core';

/**
 * Which user-management features the connection supports. `atlas-managed` unlocks the extra
 * Atlas-only fields (description, temporary users). `staleTime: 30_000`.
 */
export const userCapabilityQuery = defineQuery({
  id: 'users.getCapability',
  key: (connectionId: string) => [connectionId],
  fetcher: ({ signal, deps }, connectionId: string) =>
    deps.trpc.users.getCapability.query({ connectionId }, { signal }),
  staleTime: 30_000,
  retry: 0
});

/**
 * Every user on the connection. Read by `UserManagement` when the capability allows enumeration
 * (`cap.canList`); a scoped account falls back to `userQuery` below.
 *
 * `forAllDBs` is fixed in the fetcher rather than keyed: the one reader always asks for every
 * database, and a second reader that wanted per-db users would want its own entry — add the flag
 * to `key` then, or the two would share a cache holding the wrong set.
 */
export const usersListQuery = defineQuery({
  id: 'users.listUsers',
  key: (connectionId: string) => [connectionId],
  fetcher: ({ signal, deps }, connectionId: string) =>
    deps.trpc.users.listUsers.query({ connectionId, forAllDBs: true }, { signal }),
  retry: 0
});

/**
 * One user, by name and auth db — the self-only fallback for a connection whose account cannot
 * enumerate users (a scoped user can always read itself).
 *
 * The composite `enabled` gate belongs to the subscriber, not the query; `showPrivileges` is the
 * procedure's own default (`true`).
 */
export const userQuery = defineQuery({
  id: 'users.getUser',
  key: (connectionId: string, user: string, db: string) => [connectionId, user, db],
  fetcher: ({ signal, deps }, connectionId: string, user: string, db: string) =>
    deps.trpc.users.getUser.query({ connectionId, user, db }, { signal }),
  retry: 0
});

/**
 * Roles assignable on this connection, built-ins included. The `enabled` gate belongs to the
 * `createQuery(ctx, ..., { enabled })` call site, since it is per-subscriber rather than a property of the
 * query.
 *
 * **Three readers**, all on the same `[connectionId, true]` key: `UserModal`'s role picker,
 * `RoleModal`'s inherited-roles picker, and `UserManagement`'s Roles table. They dedupe to one
 * entry, so opening the Roles view does not refetch what a modal just fetched.
 */
export const rolesQuery = defineQuery({
  id: 'users.listRoles',
  key: (connectionId: string, showBuiltin: boolean) => [connectionId, showBuiltin],
  fetcher: ({ signal, deps }, connectionId: string, showBuiltin: boolean) =>
    deps.trpc.users.listRoles.query({ connectionId, showBuiltin }, { signal }),
  retry: 0
});

/**
 * One role with its direct privileges, for the edit-role form. The `enabled` gate belongs to the
 * subscriber, not the query.
 */
export const roleQuery = defineQuery({
  id: 'users.getRole',
  key: (connectionId: string, role: string, db: string) => [connectionId, role, db],
  fetcher: ({ signal, deps }, connectionId: string, role: string, db: string) =>
    deps.trpc.users.getRole.query({ connectionId, role, db, showPrivileges: true }, { signal }),
  retry: 0
});

/**
 * Who holds a role — the users assigned it and the roles that inherit it. `retry: 0` for the same
 * reason as its siblings: the procedure needs `viewUser`, so a rejection is an answer rather than
 * a blip.
 *
 * The server tolerates a missing `forAllDBs` privilege by returning an EMPTY `users` list rather
 * than failing, so "no members" and "not allowed to see members" arrive identically. The pane
 * says the neutral thing.
 */
export const roleMembersQuery = defineQuery({
  id: 'users.getRoleMembers',
  key: (connectionId: string, role: string, db: string) => [connectionId, role, db],
  fetcher: ({ signal, deps }, connectionId: string, role: string, db: string) =>
    deps.trpc.users.getRoleMembers.query({ connectionId, role, db }, { signal }),
  retry: 0
});
