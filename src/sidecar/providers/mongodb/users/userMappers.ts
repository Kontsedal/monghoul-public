import type {
  AuthRestriction,
  MongoPrivilege,
  MongoRole,
  MongoUser,
  ResourceSpec,
  RoleRef,
  UserMgmtCapability,
  UserMgmtMode
} from '@shared/types';
import { isAtlasHost } from '../atlas/atlasProbe';

/**
 * Raw command results → DTOs.
 *
 * `usersInfo`/`rolesInfo` answer with untyped BSON documents whose shape varies by server version
 * and deployment, so every field is read defensively and coerced here rather than at the dozen
 * call sites that consume it. `deriveCapability` is the same job for `connectionStatus`: what this
 * connection is actually allowed to do with users, decided once from what the server said rather
 * than guessed per screen.
 */

// Command results are untyped BSON documents.
// biome-ignore lint/suspicious/noExplicitAny: every mapper reads nested fields defensively and coerces them
export type Raw = any;

export function mapRoleRef(raw: Raw): RoleRef {
  return { role: String(raw?.role ?? ''), db: String(raw?.db ?? '') };
}

function mapResource(raw: Raw): ResourceSpec {
  if (raw?.cluster) return { cluster: true };
  if (raw?.anyResource) return { anyResource: true };
  return { db: String(raw?.db ?? ''), collection: String(raw?.collection ?? '') };
}

export function mapPrivilege(raw: Raw): MongoPrivilege {
  return {
    resource: mapResource(raw?.resource),
    actions: Array.isArray(raw?.actions) ? raw.actions.map(String) : []
  };
}

function mapAuthRestriction(raw: Raw): AuthRestriction {
  return {
    clientSource: Array.isArray(raw?.clientSource) ? raw.clientSource.map(String) : undefined,
    serverAddress: Array.isArray(raw?.serverAddress) ? raw.serverAddress.map(String) : undefined
  };
}

export function mapUser(raw: Raw): MongoUser {
  return {
    _id: String(raw?._id ?? `${raw?.db}.${raw?.user}`),
    userId: raw?.userId != null ? String(raw.userId) : undefined,
    user: String(raw?.user ?? ''),
    db: String(raw?.db ?? ''),
    mechanisms: Array.isArray(raw?.mechanisms) ? raw.mechanisms.map(String) : [],
    customData: raw?.customData,
    roles: Array.isArray(raw?.roles) ? raw.roles.map(mapRoleRef) : [],
    authenticationRestrictions: Array.isArray(raw?.authenticationRestrictions)
      ? raw.authenticationRestrictions.flat().map(mapAuthRestriction)
      : undefined,
    inheritedRoles: Array.isArray(raw?.inheritedRoles)
      ? raw.inheritedRoles.map(mapRoleRef)
      : undefined,
    inheritedPrivileges: Array.isArray(raw?.inheritedPrivileges)
      ? raw.inheritedPrivileges.map(mapPrivilege)
      : undefined
  };
}

export function mapRole(raw: Raw): MongoRole {
  return {
    role: String(raw?.role ?? ''),
    db: String(raw?.db ?? ''),
    isBuiltin: Boolean(raw?.isBuiltin),
    roles: Array.isArray(raw?.roles) ? raw.roles.map(mapRoleRef) : [],
    inheritedRoles: Array.isArray(raw?.inheritedRoles) ? raw.inheritedRoles.map(mapRoleRef) : [],
    privileges: Array.isArray(raw?.privileges) ? raw.privileges.map(mapPrivilege) : undefined,
    inheritedPrivileges: Array.isArray(raw?.inheritedPrivileges)
      ? raw.inheritedPrivileges.map(mapPrivilege)
      : undefined,
    authenticationRestrictions: Array.isArray(raw?.authenticationRestrictions)
      ? raw.authenticationRestrictions.flat().map(mapAuthRestriction)
      : undefined
  };
}

function extractConnectedUser(connStatus: Raw): { user: string; db: string } | null {
  const u = (connStatus?.authInfo?.authenticatedUsers ?? [])[0];
  return u ? { user: String(u.user), db: String(u.db) } : null;
}

/**
 * Derive the capability descriptor from a `connectionStatus` result. Atlas is
 * detected by host and short-circuits to read-only (its user/role commands are
 * blocked on every tier). This is a UI hint only — the authoritative guard is
 * per-operation error mapping in the router.
 */
export function deriveCapability(uri: string, connStatus: Raw): UserMgmtCapability {
  // `isAtlasHost`, not a local regex. An unanchored `/mongodb\.net/i.test(uri)` scans the WHOLE
  // uri, so a database named `mongodb.net`, an `appName=mongodb.net` parameter or a lookalike host
  // like `mongodb.net.evil.example.com` forces a self-hosted connection into `atlas-readonly` —
  // user management greyed out with no way to reach it. The shared helper reads the authority by
  // hand, which is what the multi-host seed list `new URL` cannot parse needs.
  const isAtlas = isAtlasHost(uri);

  if (isAtlas) {
    return {
      mode: 'atlas-readonly',
      isAtlas: true,
      authEnabled: true,
      canManageUsers: false,
      canManageRoles: false,
      canViewOtherUsers: false,
      serverType: 'atlas',
      connectedUser: extractConnectedUser(connStatus),
      message:
        'This is a MongoDB Atlas cluster. Database users and roles are managed in the Atlas console — this view is read-only.'
    };
  }

  const users: Array<{ user: string; db: string }> = connStatus?.authInfo?.authenticatedUsers ?? [];
  const authEnabled = users.length > 0;

  if (!authEnabled) {
    return {
      mode: 'auth-disabled',
      isAtlas: false,
      authEnabled: false,
      canManageUsers: true,
      canManageRoles: true,
      canViewOtherUsers: true,
      serverType: 'self-hosted',
      connectedUser: null,
      message:
        'This deployment has access control disabled. User and role commands run, but RBAC is not enforced — every client has full access.'
    };
  }

  const actions = new Set<string>();
  for (const p of connStatus?.authInfo?.authenticatedUserPrivileges ?? []) {
    for (const a of p?.actions ?? []) actions.add(String(a));
  }
  const canManageUsers = ['createUser', 'dropUser', 'grantRole', 'revokeRole'].some((a) =>
    actions.has(a)
  );
  const canManageRoles = ['createRole', 'dropRole', 'grantRole', 'revokeRole'].some((a) =>
    actions.has(a)
  );
  const canViewOtherUsers = actions.has('viewUser');
  const mode: UserMgmtMode = canManageUsers || canManageRoles ? 'full' : 'self-only';

  return {
    mode,
    isAtlas: false,
    authEnabled: true,
    canManageUsers,
    canManageRoles,
    canViewOtherUsers,
    serverType: 'self-hosted',
    connectedUser: users[0] ?? null,
    message:
      mode === 'self-only'
        ? 'You can view and manage only your own account on this connection — it lacks user-administration privileges (userAdmin).'
        : undefined
  };
}
