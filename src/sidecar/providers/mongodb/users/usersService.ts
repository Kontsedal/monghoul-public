import type {
  AtlasAwsIamType,
  AtlasLabel,
  AtlasLdapAuthType,
  AtlasOidcAuthType,
  AtlasUserScope,
  AtlasX509Type,
  AuthRestriction,
  MongoPrivilege,
  MongoRole,
  MongoUser,
  ResourceSpec,
  RoleMembers,
  RoleRef,
  UserMgmtCapability
} from '@shared/types';
import { TRPCError } from '@trpc/server';
import type { MongoClient } from 'mongodb';
import type { ConnectionData } from '../../../connections/connectionsModel';
import { AtlasApiClient, credentialsFromConfig } from '../atlas/atlasApiClient';
import type { AtlasCredentialStore } from '../atlas/atlasCredentialStore';
import { type AtlasClientFactory, isAtlasHost, probeAtlasConnection } from '../atlas/atlasProbe';
import { type AdminClients, withAdminClient } from '../client/adminClients';
import { AtlasUserProvider, deriveAtlasCapability } from './atlasUserProvider';
import {
  deriveCapability,
  mapPrivilege,
  mapRole,
  mapRoleRef,
  mapUser,
  type Raw
} from './userMappers';

/**
 * MongoDB user and role administration through raw `db.command(...)`. Identity is `<db>.<name>`,
 * and `updateUser`/`updateRole` replace arrays whole, so edits are grant and revoke deltas.
 */

// They exist only on `admin`, so a non-admin custom role can neither carry nor inherit them.
const ADMIN_ONLY_BUILTIN_ROLES = new Set([
  'clusterAdmin',
  'clusterManager',
  'clusterMonitor',
  'hostManager',
  'backup',
  'restore',
  'readAnyDatabase',
  'readWriteAnyDatabase',
  'userAdminAnyDatabase',
  'dbAdminAnyDatabase',
  'root',
  '__system'
]);

// Roles that confer user-administration capability, used by the last-admin guard.
const USER_ADMIN_ROLES = new Set(['userAdmin', 'userAdminAnyDatabase', 'root']);

export interface CreateUserInput {
  db: string;
  username: string;
  password?: string;
  customData?: Record<string, unknown>;
  roles: RoleRef[];
  authenticationRestrictions?: AuthRestriction[];
  mechanisms?: string[];
  // Atlas-managed extras (ignored by the self-hosted path).
  scopes?: AtlasUserScope[];
  deleteAfterDate?: string;
  description?: string;
  labels?: AtlasLabel[];
  x509Type?: AtlasX509Type;
  awsIAMType?: AtlasAwsIamType;
  oidcAuthType?: AtlasOidcAuthType;
  ldapAuthType?: AtlasLdapAuthType;
}

export interface UpdateUserProfileArgs {
  user: string;
  db: string;
  customData?: Record<string, unknown>;
  mechanisms?: string[];
  // Atlas-managed extras (ignored by the self-hosted path).
  scopes?: AtlasUserScope[];
  description?: string;
  labels?: AtlasLabel[];
  deleteAfterDate?: string;
}

export interface CreateRoleInput {
  db: string;
  role: string;
  privileges: MongoPrivilege[];
  roles: RoleRef[];
  authenticationRestrictions?: AuthRestriction[];
}

// ── Pure helpers (exported for unit tests via `__usersServiceTesting`) ───────

function toRoleElem(ref: RoleRef): { role: string; db: string } {
  return { role: ref.role, db: ref.db };
}

function normalizeResource(r: ResourceSpec): ResourceSpec {
  if ('cluster' in r) return { cluster: true };
  if ('anyResource' in r) return { anyResource: true };
  return { db: r.db ?? '', collection: r.collection ?? '' };
}

function resourceKey(r: ResourceSpec): string {
  if ('cluster' in r) return 'cluster';
  if ('anyResource' in r) return 'anyResource';
  return `db:${r.db ?? ''}\u0000coll:${r.collection ?? ''}`;
}

/** By `db`, then name, by code point; the servers and Atlas promise no order. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byNamespace<T extends { db: string }>(items: T[], name: (item: T) => string): T[] {
  return [...items].sort((a, b) => compare(a.db, b.db) || compare(name(a), name(b)));
}

function roleKey(ref: RoleRef): string {
  return `${ref.role}\u0000${ref.db}`;
}

function diffRoles(
  current: RoleRef[],
  desired: RoleRef[]
): { toGrant: RoleRef[]; toRevoke: RoleRef[] } {
  const currentKeys = new Set(current.map(roleKey));
  const desiredKeys = new Set(desired.map(roleKey));
  return {
    toGrant: desired.filter((r) => !currentKeys.has(roleKey(r))),
    toRevoke: current.filter((r) => !desiredKeys.has(roleKey(r)))
  };
}

function diffPrivileges(
  current: MongoPrivilege[],
  desired: MongoPrivilege[]
): { grants: MongoPrivilege[]; revokes: MongoPrivilege[] } {
  const curByKey = new Map(current.map((p) => [resourceKey(normalizeResource(p.resource)), p]));
  const desByKey = new Map(desired.map((p) => [resourceKey(normalizeResource(p.resource)), p]));
  const grants: MongoPrivilege[] = [];
  const revokes: MongoPrivilege[] = [];

  for (const [key, dp] of desByKey) {
    const cp = curByKey.get(key);
    if (!cp) {
      grants.push({ resource: normalizeResource(dp.resource), actions: [...dp.actions] });
    } else {
      const add = dp.actions.filter((a) => !cp.actions.includes(a));
      if (add.length) grants.push({ resource: normalizeResource(dp.resource), actions: add });
    }
  }
  for (const [key, cp] of curByKey) {
    const dp = desByKey.get(key);
    if (!dp) {
      // Revoke uses the stored resource doc (from rolesInfo) so it matches exactly.
      revokes.push({ resource: normalizeResource(cp.resource), actions: [...cp.actions] });
    } else {
      const remove = cp.actions.filter((a) => !dp.actions.includes(a));
      if (remove.length)
        revokes.push({ resource: normalizeResource(cp.resource), actions: remove });
    }
  }
  return { grants, revokes };
}

/** A caught value's message, for a user-facing "could not check" sentence. */
function errorText(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'unknown error';
}

function scopeError(roleDb: string, what: string): TRPCError {
  return new TRPCError({
    code: 'BAD_REQUEST',
    message: `A role on database "${roleDb}" cannot include ${what}. Create the role on the "admin" database instead.`
  });
}

/** Reject what MongoDB would, with an actionable message: cluster, cross-db or admin-only scope. */
function validateRoleScope(
  roleDb: string,
  spec: { privileges: MongoPrivilege[]; roles: RoleRef[] }
): void {
  if (roleDb === 'admin') return; // admin roles may span databases and the cluster
  for (const p of spec.privileges) {
    const r = p.resource;
    if ('cluster' in r) throw scopeError(roleDb, 'a cluster-wide privilege');
    if ('anyResource' in r) throw scopeError(roleDb, 'an anyResource privilege');
    if (r.db === '') throw scopeError(roleDb, 'an all-databases privilege');
    if (r.db !== roleDb) throw scopeError(roleDb, `a privilege on database "${r.db}"`);
  }
  for (const ref of spec.roles) {
    if (ADMIN_ONLY_BUILTIN_ROLES.has(ref.role)) {
      throw scopeError(roleDb, `inheritance of the admin-only role "${ref.role}"`);
    }
    if (ref.db !== roleDb) {
      throw scopeError(roleDb, `inheritance of role "${ref.role}" from database "${ref.db}"`);
    }
  }
}

/** Set by a write of several commands when its first write command goes out. */
export interface WriteProgress {
  writeSent?: boolean;
}

export class UsersService {
  private readonly adminClients: AdminClients;
  private readonly atlasCredentialStore?: AtlasCredentialStore;
  private readonly atlasClientFactory: AtlasClientFactory;

  constructor(
    adminClients: AdminClients,
    atlas?: { credentialStore: AtlasCredentialStore; clientFactory?: AtlasClientFactory }
  ) {
    this.adminClients = adminClients;
    this.atlasCredentialStore = atlas?.credentialStore;
    this.atlasClientFactory = atlas?.clientFactory ?? ((creds) => new AtlasApiClient(creds));
  }

  /** The Atlas provider, or null; the host check first, so self-hosted never reads creds. */
  private async resolveAtlasProvider(
    connection: ConnectionData
  ): Promise<AtlasUserProvider | null> {
    if (!this.atlasCredentialStore || !isAtlasHost(connection.uri)) return null;
    // The Admin API also refuses an ended configuration.
    this.adminClients.assertCurrentConfiguration(connection);
    const cfg = await this.atlasCredentialStore.get(connection.id);
    const creds = credentialsFromConfig(cfg);
    if (!creds || !cfg?.projectId) return null;
    const client = this.atlasClientFactory(creds);
    return new AtlasUserProvider(client, cfg.projectId);
  }

  /** An admin client for the current configuration, closed on every exit. */
  private withClient<T>(
    connection: ConnectionData,
    signal: AbortSignal,
    fn: (client: MongoClient) => Promise<T>
  ): Promise<T> {
    return withAdminClient(this.adminClients, connection, signal, fn);
  }

  private async cmd(
    client: MongoClient,
    dbName: string,
    command: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    return (await client.db(dbName).command(command)) as Record<string, unknown>;
  }

  async probeCapability(
    connection: ConnectionData,
    signal: AbortSignal
  ): Promise<UserMgmtCapability> {
    // Atlas with credentials: probe for `atlas-managed`, else `atlas-readonly` below.
    if (this.atlasCredentialStore && isAtlasHost(connection.uri)) {
      const cfg = await this.atlasCredentialStore.get(connection.id);
      const probe = await probeAtlasConnection(connection.uri, cfg, this.atlasClientFactory);
      return deriveAtlasCapability(probe);
    }
    let connStatus: Record<string, unknown> | null = null;
    try {
      connStatus = await this.withClient(connection, signal, (c) =>
        this.cmd(c, 'admin', { connectionStatus: 1, showPrivileges: true })
      );
    } catch (error) {
      // A stop is the caller's to hear, not a degraded capability.
      if (signal.aborted) throw error;
      connStatus = null;
    }
    return deriveCapability(connection.uri, connStatus);
  }

  // ---- Users: read ------------------------------------------------------------

  async listUsers(
    connection: ConnectionData,
    signal: AbortSignal,
    opts: { db?: string; forAllDBs?: boolean } = {}
  ): Promise<MongoUser[]> {
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return byNamespace(await atlas.listUsers(opts), (u) => u.user);
    const forAllDBs = opts.forAllDBs ?? false;
    const targetDb = forAllDBs ? 'admin' : (opts.db ?? connection.authSource ?? 'admin');
    // These flags are illegal on the all-users forms.
    const command = forAllDBs
      ? { usersInfo: { forAllDBs: true }, showCustomData: true }
      : { usersInfo: 1, showCustomData: true };
    const res = await this.withClient(connection, signal, (c) => this.cmd(c, targetDb, command));
    return byNamespace(((res['users'] as Raw[]) ?? []).map(mapUser), (u) => u.user);
  }

  async getUser(
    connection: ConnectionData,
    signal: AbortSignal,
    args: { user: string; db: string; showPrivileges?: boolean }
  ): Promise<MongoUser | null> {
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return atlas.getUser(args);
    const res = await this.withClient(connection, signal, (c) =>
      this.cmd(c, args.db, {
        usersInfo: { user: args.user, db: args.db },
        showCustomData: true,
        showPrivileges: args.showPrivileges ?? true,
        showAuthenticationRestrictions: true
      })
    );
    const raw = ((res['users'] as Raw[]) ?? [])[0];
    return raw ? mapUser(raw) : null;
  }

  // ---- Users: write -----------------------------------------------------------

  async createUser(
    connection: ConnectionData,
    signal: AbortSignal,
    input: CreateUserInput
  ): Promise<void> {
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return atlas.createUser(input);
    const command: Record<string, unknown> = { createUser: input.username };
    // $external users (x.509/LDAP/Kerberos/AWS) have no password.
    if (input.db !== '$external' && input.password != null && input.password !== '') {
      command['pwd'] = input.password;
    }
    if (input.customData) command['customData'] = input.customData;
    command['roles'] = input.roles.map(toRoleElem); // required; [] allowed
    if (input.authenticationRestrictions?.length) {
      command['authenticationRestrictions'] = input.authenticationRestrictions;
    }
    if (input.mechanisms?.length) command['mechanisms'] = input.mechanisms;
    // Never set digestPassword: default (server-side) is required for SCRAM-SHA-256.
    await this.withClient(connection, signal, (c) => this.cmd(c, input.db, command));
  }

  /** Update only password-adjacent fields (never `roles` — those use grant/revoke). */
  async updateUserProfile(
    connection: ConnectionData,
    signal: AbortSignal,
    args: UpdateUserProfileArgs
  ): Promise<void> {
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return atlas.updateUserProfile(args);
    const command: Record<string, unknown> = { updateUser: args.user };
    if (args.customData !== undefined) command['customData'] = args.customData;
    if (args.mechanisms?.length) command['mechanisms'] = args.mechanisms;
    await this.withClient(connection, signal, (c) => this.cmd(c, args.db, command));
  }

  async changePassword(
    connection: ConnectionData,
    signal: AbortSignal,
    args: { user: string; db: string; password: string }
  ): Promise<void> {
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return atlas.changePassword(args);
    if (args.db === '$external') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message:
          'External ($external) users authenticate via x.509/LDAP/Kerberos and have no password to change.'
      });
    }
    await this.withClient(connection, signal, (c) =>
      this.cmd(c, args.db, { updateUser: args.user, pwd: args.password })
    );
  }

  async dropUser(
    connection: ConnectionData,
    signal: AbortSignal,
    args: { user: string; db: string; confirmLastUserAdmin?: boolean }
  ): Promise<void> {
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return atlas.dropUser(args);
    await this.withClient(connection, signal, async (c) => {
      if (!args.confirmLastUserAdmin) {
        await this.assertNotLastUserAdmin(c, args.user, args.db);
      }
      await this.cmd(c, args.db, { dropUser: args.user });
    });
  }

  /**
   * Refuse to drop the last user-administrator without confirmation. A check that cannot tell asks
   * rather than proceeds; `confirmLastUserAdmin` skips it.
   */
  private async assertNotLastUserAdmin(
    client: MongoClient,
    user: string,
    db: string
  ): Promise<void> {
    let targetIsAdmin = false;
    try {
      const info = await this.cmd(client, db, { usersInfo: { user, db } });
      const target = ((info['users'] as Raw[]) ?? [])[0];
      targetIsAdmin = ((target?.roles ?? []) as Raw[]).some((r) => USER_ADMIN_ROLES.has(r?.role));
    } catch (err) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: `Could not check whether "${db}.${user}" is the last user-administrator (${errorText(err)}). Dropping it may lock everyone out of user management. Confirm to proceed anyway.`
      });
    }
    if (!targetIsAdmin) return;

    let others: Raw[];
    try {
      const all = await this.cmd(client, 'admin', { usersInfo: { forAllDBs: true } });
      others = ((all['users'] as Raw[]) ?? []).filter(
        (u) =>
          !(u?.user === user && u?.db === db) &&
          ((u?.roles ?? []) as Raw[]).some((r) => USER_ADMIN_ROLES.has(r?.role))
      );
    } catch (err) {
      // A user admin, and we cannot tell whether another exists.
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: `"${db}.${user}" is a user-administrator, and the other users could not be listed to check whether it is the last one (${errorText(err)}). Dropping it may lock everyone out of user management. Confirm to proceed anyway.`
      });
    }

    if (others.length === 0) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: `"${db}.${user}" appears to be the last user-administrator. Dropping it may lock everyone out of user management. Confirm to proceed anyway.`
      });
    }
  }

  async grantRolesToUser(
    connection: ConnectionData,
    signal: AbortSignal,
    args: { user: string; db: string; roles: RoleRef[] }
  ): Promise<void> {
    if (!args.roles.length) return;
    await this.withClient(connection, signal, (c) =>
      this.cmd(c, args.db, { grantRolesToUser: args.user, roles: args.roles.map(toRoleElem) })
    );
  }

  async revokeRolesFromUser(
    connection: ConnectionData,
    signal: AbortSignal,
    args: { user: string; db: string; roles: RoleRef[] }
  ): Promise<void> {
    if (!args.roles.length) return;
    await this.withClient(connection, signal, (c) =>
      this.cmd(c, args.db, { revokeRolesFromUser: args.user, roles: args.roles.map(toRoleElem) })
    );
  }

  /** Grant and revoke to reach the set; after `progress.writeSent` a stop may leave it partial. */
  async setUserRoles(
    connection: ConnectionData,
    signal: AbortSignal,
    args: { user: string; db: string; desiredRoles: RoleRef[] },
    progress: WriteProgress = {}
  ): Promise<void> {
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return atlas.setUserRoles(args);
    await this.withClient(connection, signal, async (c) => {
      const info = await this.cmd(c, args.db, { usersInfo: { user: args.user, db: args.db } });
      const current = (((info['users'] as Raw[]) ?? [])[0]?.roles ?? []).map(mapRoleRef);
      const { toGrant, toRevoke } = diffRoles(current, args.desiredRoles);
      if (toGrant.length) {
        progress.writeSent = true;
        await this.cmd(c, args.db, { grantRolesToUser: args.user, roles: toGrant.map(toRoleElem) });
      }
      if (toRevoke.length) {
        progress.writeSent = true;
        await this.cmd(c, args.db, {
          revokeRolesFromUser: args.user,
          roles: toRevoke.map(toRoleElem)
        });
      }
    });
  }

  // ---- Roles: read ------------------------------------------------------------

  async listRoles(
    connection: ConnectionData,
    signal: AbortSignal,
    opts: { db?: string; showBuiltin?: boolean } = {}
  ): Promise<MongoRole[]> {
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return byNamespace(await atlas.listRoles(opts), (r) => r.role);
    const targetDb = opts.db ?? 'admin';
    const res = await this.withClient(connection, signal, (c) =>
      this.cmd(c, targetDb, { rolesInfo: 1, showBuiltinRoles: opts.showBuiltin ?? false })
    );
    return byNamespace(((res['roles'] as Raw[]) ?? []).map(mapRole), (r) => r.role);
  }

  async getRole(
    connection: ConnectionData,
    signal: AbortSignal,
    args: { role: string; db: string; showPrivileges?: boolean }
  ): Promise<MongoRole | null> {
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return atlas.getRole(args);
    const res = await this.withClient(connection, signal, (c) =>
      this.cmd(c, args.db, {
        rolesInfo: { role: args.role, db: args.db },
        showPrivileges: args.showPrivileges ?? true,
        showAuthenticationRestrictions: true
      })
    );
    const raw = ((res['roles'] as Raw[]) ?? [])[0];
    return raw ? mapRole(raw) : null;
  }

  // ---- Roles: write -----------------------------------------------------------

  async createRole(
    connection: ConnectionData,
    signal: AbortSignal,
    input: CreateRoleInput
  ): Promise<void> {
    // Scope first: the rule is MongoDB's, and Atlas would answer with a generic error.
    validateRoleScope(input.db, { privileges: input.privileges, roles: input.roles });
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return atlas.createRole(input);
    const command: Record<string, unknown> = {
      createRole: input.role,
      privileges: input.privileges.map((p) => ({
        resource: normalizeResource(p.resource),
        actions: p.actions
      })),
      roles: input.roles.map(toRoleElem)
    };
    if (input.authenticationRestrictions?.length) {
      command['authenticationRestrictions'] = input.authenticationRestrictions;
    }
    await this.withClient(connection, signal, (c) => this.cmd(c, input.db, command));
  }

  /** Reconcile a role's direct privileges to a desired set via grant/revoke. */
  async setRolePrivileges(
    connection: ConnectionData,
    signal: AbortSignal,
    args: { role: string; db: string; desiredPrivileges: MongoPrivilege[] },
    progress: WriteProgress = {}
  ): Promise<void> {
    validateRoleScope(args.db, { privileges: args.desiredPrivileges, roles: [] });
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return atlas.setRolePrivileges(args);
    await this.withClient(connection, signal, async (c) => {
      const res = await this.cmd(c, args.db, {
        rolesInfo: { role: args.role, db: args.db },
        showPrivileges: true
      });
      const current = (((res['roles'] as Raw[]) ?? [])[0]?.privileges ?? []).map(mapPrivilege);
      const { grants, revokes } = diffPrivileges(current, args.desiredPrivileges);
      // Grant before revoke to avoid a transient no-privilege window.
      if (grants.length) {
        progress.writeSent = true;
        await this.cmd(c, args.db, {
          grantPrivilegesToRole: args.role,
          privileges: grants.map((p) => ({
            resource: normalizeResource(p.resource),
            actions: p.actions
          }))
        });
      }
      if (revokes.length) {
        progress.writeSent = true;
        await this.cmd(c, args.db, {
          revokePrivilegesFromRole: args.role,
          privileges: revokes.map((p) => ({
            resource: normalizeResource(p.resource),
            actions: p.actions
          }))
        });
      }
    });
  }

  /** Reconcile a role's inherited (subordinate) roles via grant/revoke. */
  async setRoleInheritedRoles(
    connection: ConnectionData,
    signal: AbortSignal,
    args: { role: string; db: string; desiredRoles: RoleRef[] },
    progress: WriteProgress = {}
  ): Promise<void> {
    validateRoleScope(args.db, { privileges: [], roles: args.desiredRoles });
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return atlas.setRoleInheritedRoles(args);
    await this.withClient(connection, signal, async (c) => {
      const res = await this.cmd(c, args.db, { rolesInfo: { role: args.role, db: args.db } });
      const current = (((res['roles'] as Raw[]) ?? [])[0]?.roles ?? []).map(mapRoleRef);
      const { toGrant, toRevoke } = diffRoles(current, args.desiredRoles);
      if (toGrant.length) {
        progress.writeSent = true;
        await this.cmd(c, args.db, { grantRolesToRole: args.role, roles: toGrant.map(toRoleElem) });
      }
      if (toRevoke.length) {
        progress.writeSent = true;
        await this.cmd(c, args.db, {
          revokeRolesFromRole: args.role,
          roles: toRevoke.map(toRoleElem)
        });
      }
    });
  }

  async dropRole(
    connection: ConnectionData,
    signal: AbortSignal,
    args: { role: string; db: string }
  ): Promise<void> {
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return atlas.dropRole(args);
    await this.withClient(connection, signal, (c) => this.cmd(c, args.db, { dropRole: args.role }));
  }

  // ---- Reverse lookup ---------------------------------------------------------

  /** Users and roles that directly reference the role, filtered client-side. */
  async getRoleMembers(
    connection: ConnectionData,
    signal: AbortSignal,
    args: { role: string; db: string }
  ): Promise<RoleMembers> {
    const atlas = await this.resolveAtlasProvider(connection);
    if (atlas) return atlas.getRoleMembers(args);
    const targetKey = roleKey({ role: args.role, db: args.db });
    return this.withClient(connection, signal, async (c) => {
      const members: RoleMembers = { users: [], roles: [] };

      try {
        const all = await this.cmd(c, 'admin', { usersInfo: { forAllDBs: true } });
        members.users = ((all['users'] as Raw[]) ?? [])
          .filter((u) =>
            ((u?.roles ?? []) as Raw[]).some((r) => roleKey(mapRoleRef(r)) === targetKey)
          )
          .map((u) => ({ user: String(u.user), db: String(u.db) }));
      } catch (error) {
        // Users stay empty without admin privilege; a stop is rethrown.
        if (signal.aborted) throw error;
      }

      const seenRoles = new Set<string>();
      for (const rdb of new Set([args.db, 'admin'])) {
        try {
          const res = await this.cmd(c, rdb, { rolesInfo: 1, showBuiltinRoles: false });
          for (const r of (res['roles'] as Raw[]) ?? []) {
            const direct = ((r?.roles ?? []) as Raw[]).map(mapRoleRef);
            if (direct.some((dr) => roleKey(dr) === targetKey)) {
              const ref = { role: String(r.role), db: String(r.db) };
              if (!seenRoles.has(roleKey(ref))) {
                seenRoles.add(roleKey(ref));
                members.roles.push(ref);
              }
            }
          }
        } catch (error) {
          // Ignore a per-database enumeration failure, but not a stop.
          if (signal.aborted) throw error;
        }
      }

      return members;
    });
  }
}

/** Internal pure helpers exposed for unit tests only. */
export const __usersServiceTesting = {
  toRoleElem,
  normalizeResource,
  resourceKey,
  roleKey,
  diffRoles,
  diffPrivileges,
  validateRoleScope,
  deriveCapability,
  mapUser,
  mapRole
};
