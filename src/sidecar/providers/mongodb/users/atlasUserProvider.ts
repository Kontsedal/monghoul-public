import { ATLAS_BUILTIN_ROLES } from '@shared/atlas';
import type {
  MongoPrivilege,
  MongoRole,
  MongoUser,
  RoleMembers,
  RoleRef,
  UserMgmtCapability
} from '@shared/types';
import { TRPCError } from '@trpc/server';
import { type AtlasApiClient, AtlasApiError } from '../atlas/atlasApiClient';
import type { AtlasProbeResult } from '../atlas/atlasProbe';
import {
  type AtlasCustomRole,
  type AtlasDatabaseUser,
  atlasBuiltinRoleToMongoRole,
  atlasRoleToMongoRole,
  atlasUserToMongoUser,
  transposePrivilegesToAtlasActions
} from './atlasMappers';
import type { CreateRoleInput, CreateUserInput, UpdateUserProfileArgs } from './usersService';

const ATLAS_BUILTIN_ROLE_SET = new Set<string>([
  ...ATLAS_BUILTIN_ROLES.projectWide,
  ...ATLAS_BUILTIN_ROLES.perDatabase
]);

function isNotFound(err: unknown): boolean {
  return err instanceof AtlasApiError && err.status === 404;
}

function buildUserBody(input: CreateUserInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    username: input.username,
    databaseName: input.db,
    roles: input.roles.map((r) => ({ roleName: r.role, databaseName: r.db }))
  };
  if (input.db !== '$external' && input.password) body['password'] = input.password;
  if (input.scopes?.length) body['scopes'] = input.scopes;
  if (input.deleteAfterDate) body['deleteAfterDate'] = input.deleteAfterDate;
  if (input.description) body['description'] = input.description;
  if (input.labels?.length) body['labels'] = input.labels;
  if (input.x509Type && input.x509Type !== 'NONE') body['x509Type'] = input.x509Type;
  if (input.awsIAMType && input.awsIAMType !== 'NONE') body['awsIAMType'] = input.awsIAMType;
  if (input.oidcAuthType && input.oidcAuthType !== 'NONE')
    body['oidcAuthType'] = input.oidcAuthType;
  if (input.ldapAuthType && input.ldapAuthType !== 'NONE')
    body['ldapAuthType'] = input.ldapAuthType;
  return body;
}

/**
 * Atlas Administration API implementation of the user/role operations that
 * UsersService exposes. Bound to a single connection's project; the dispatcher
 * in UsersService picks this over the self-hosted `db.command` path when a
 * connection has Atlas credentials configured.
 */
export class AtlasUserProvider {
  private readonly client: AtlasApiClient;
  private readonly projectId: string;

  constructor(client: AtlasApiClient, projectId: string) {
    this.client = client;
    this.projectId = projectId;
  }

  private get base(): string {
    return `/groups/${this.projectId}`;
  }

  private userPath(db: string, user: string): string {
    return `${this.base}/databaseUsers/${encodeURIComponent(db)}/${encodeURIComponent(user)}`;
  }

  private rolePath(role: string): string {
    return `${this.base}/customDBRoles/roles/${encodeURIComponent(role)}`;
  }

  async listUsers(_opts?: { db?: string; forAllDBs?: boolean }): Promise<MongoUser[]> {
    const users = await this.client.list<AtlasDatabaseUser>(`${this.base}/databaseUsers`);
    return users.map(atlasUserToMongoUser);
  }

  async getUser(args: {
    user: string;
    db: string;
    showPrivileges?: boolean;
  }): Promise<MongoUser | null> {
    try {
      const user = await this.client.request<AtlasDatabaseUser>(this.userPath(args.db, args.user));
      return atlasUserToMongoUser(user);
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async createUser(input: CreateUserInput): Promise<void> {
    await this.client.request(`${this.base}/databaseUsers`, {
      method: 'POST',
      body: buildUserBody(input)
    });
  }

  async updateUserProfile(args: UpdateUserProfileArgs): Promise<void> {
    const body: Record<string, unknown> = {};
    if (args.scopes !== undefined) body['scopes'] = args.scopes;
    if (args.description !== undefined) body['description'] = args.description;
    if (args.labels !== undefined) body['labels'] = args.labels;
    if (args.deleteAfterDate !== undefined) body['deleteAfterDate'] = args.deleteAfterDate;
    if (Object.keys(body).length === 0) return;
    await this.client.request(this.userPath(args.db, args.user), { method: 'PATCH', body });
  }

  async changePassword(args: { user: string; db: string; password: string }): Promise<void> {
    if (args.db === '$external') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message:
          'External ($external) users authenticate via x.509/AWS/LDAP/OIDC and have no password.'
      });
    }
    await this.client.request(this.userPath(args.db, args.user), {
      method: 'PATCH',
      body: { password: args.password }
    });
  }

  async dropUser(args: {
    user: string;
    db: string;
    confirmLastUserAdmin?: boolean;
  }): Promise<void> {
    await this.client.request(this.userPath(args.db, args.user), { method: 'DELETE' });
  }

  async setUserRoles(args: { user: string; db: string; desiredRoles: RoleRef[] }): Promise<void> {
    await this.client.request(this.userPath(args.db, args.user), {
      method: 'PATCH',
      body: { roles: args.desiredRoles.map((r) => ({ roleName: r.role, databaseName: r.db })) }
    });
  }

  async listRoles(opts: { db?: string; showBuiltin?: boolean } = {}): Promise<MongoRole[]> {
    const custom = await this.client.list<AtlasCustomRole>(`${this.base}/customDBRoles/roles`);
    const roles = custom.map(atlasRoleToMongoRole);
    if (!opts.showBuiltin) return roles;
    const builtins = [...ATLAS_BUILTIN_ROLES.projectWide, ...ATLAS_BUILTIN_ROLES.perDatabase].map(
      atlasBuiltinRoleToMongoRole
    );
    return [...builtins, ...roles];
  }

  async getRole(args: {
    role: string;
    db: string;
    showPrivileges?: boolean;
  }): Promise<MongoRole | null> {
    if (ATLAS_BUILTIN_ROLE_SET.has(args.role)) return atlasBuiltinRoleToMongoRole(args.role);
    const role = await this.fetchCustomRole(args.role);
    return role ? atlasRoleToMongoRole(role) : null;
  }

  async createRole(input: CreateRoleInput): Promise<void> {
    await this.client.request(`${this.base}/customDBRoles/roles`, {
      method: 'POST',
      body: {
        roleName: input.role,
        actions: transposePrivilegesToAtlasActions(input.privileges),
        inheritedRoles: input.roles.map((r) => ({ role: r.role, db: r.db }))
      }
    });
  }

  async setRolePrivileges(args: {
    role: string;
    db: string;
    desiredPrivileges: MongoPrivilege[];
  }): Promise<void> {
    // PATCH replaces the whole role, so preserve the current inheritedRoles.
    const existing = await this.fetchCustomRole(args.role);
    await this.client.request(this.rolePath(args.role), {
      method: 'PATCH',
      body: {
        actions: transposePrivilegesToAtlasActions(args.desiredPrivileges),
        inheritedRoles: existing?.inheritedRoles ?? []
      }
    });
  }

  async setRoleInheritedRoles(args: {
    role: string;
    db: string;
    desiredRoles: RoleRef[];
  }): Promise<void> {
    const existing = await this.fetchCustomRole(args.role);
    await this.client.request(this.rolePath(args.role), {
      method: 'PATCH',
      body: {
        actions: existing?.actions ?? [],
        inheritedRoles: args.desiredRoles.map((r) => ({ role: r.role, db: r.db }))
      }
    });
  }

  async dropRole(args: { role: string; db: string }): Promise<void> {
    await this.client.request(this.rolePath(args.role), { method: 'DELETE' });
  }

  async getRoleMembers(args: { role: string; db: string }): Promise<RoleMembers> {
    const [users, roles] = await Promise.all([
      this.client.list<AtlasDatabaseUser>(`${this.base}/databaseUsers`),
      this.client.list<AtlasCustomRole>(`${this.base}/customDBRoles/roles`)
    ]);
    return {
      users: users
        .filter((u) => (u.roles ?? []).some((r) => r.roleName === args.role))
        .map((u) => ({ user: u.username, db: u.databaseName })),
      roles: roles
        .filter((r) => (r.inheritedRoles ?? []).some((ir) => ir.role === args.role))
        .map((r) => ({ role: r.roleName, db: 'admin' }))
    };
  }

  private async fetchCustomRole(role: string): Promise<AtlasCustomRole | null> {
    try {
      return await this.client.request<AtlasCustomRole>(this.rolePath(role));
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }
}

/**
 * Turn an AtlasProbe result into the user-mgmt capability descriptor:
 * working credentials → `atlas-managed` (full CRUD via the API); otherwise
 * `atlas-readonly` with a "connect keys" call to action or the probe's error.
 */
export function deriveAtlasCapability(probe: AtlasProbeResult): UserMgmtCapability {
  const base = {
    isAtlas: true,
    serverType: 'atlas' as const,
    connectedUser: null,
    authEnabled: true
  };
  if (probe.ok) {
    return {
      ...base,
      mode: 'atlas-managed',
      canManageUsers: true,
      canManageRoles: true,
      canViewOtherUsers: true,
      atlasProjectId: probe.projectId,
      atlasClusterName: probe.clusterName
    };
  }
  return {
    ...base,
    mode: 'atlas-readonly',
    canManageUsers: false,
    canManageRoles: false,
    canViewOtherUsers: false,
    atlasProjectId: probe.projectId,
    message: probe.configured
      ? probe.message
      : 'This is a MongoDB Atlas cluster. Connect Atlas API keys to manage database users and roles here, or manage them in the Atlas console.'
  };
}
