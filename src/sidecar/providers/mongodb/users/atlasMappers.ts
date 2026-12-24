import { atlasActionToMongo, mongoActionToAtlas } from '@shared/atlas';
import type {
  AtlasAwsIamType,
  AtlasLabel,
  AtlasLdapAuthType,
  AtlasOidcAuthType,
  AtlasUserScope,
  AtlasX509Type,
  MongoPrivilege,
  MongoRole,
  MongoUser,
  ResourceSpec
} from '@shared/types';

/**
 * Pure DTO mapping between the Atlas Admin API wire shapes and Monghoul's shared
 * MongoUser / MongoRole DTOs. The interesting part is roles: Atlas groups a
 * custom role's privileges BY ACTION (`actions[].resources[]`) while self-hosted
 * MongoDB groups them BY RESOURCE (`privileges[].actions[]`) — so we transpose,
 * and translate action names between UPPER_SNAKE and lowerCamel.
 */

// ---- Atlas wire shapes ------------------------------------------------------

export interface AtlasDatabaseUser {
  username: string;
  databaseName: string;
  groupId?: string;
  password?: string;
  roles?: Array<{ roleName: string; databaseName: string; collectionName?: string }>;
  scopes?: AtlasUserScope[];
  labels?: AtlasLabel[];
  deleteAfterDate?: string;
  description?: string;
  x509Type?: string;
  awsIAMType?: string;
  oidcAuthType?: string;
  ldapAuthType?: string;
}

export interface AtlasResource {
  cluster?: boolean;
  db?: string;
  collection?: string;
}

export interface AtlasCustomRole {
  roleName: string;
  actions?: Array<{ action: string; resources: AtlasResource[] }>;
  inheritedRoles?: Array<{ role: string; db: string }>;
}

export function atlasUserToMongoUser(u: AtlasDatabaseUser): MongoUser {
  return {
    _id: `${u.databaseName}.${u.username}`,
    user: u.username,
    db: u.databaseName,
    mechanisms: [], // Atlas does not return SCRAM mechanisms
    roles: (u.roles ?? []).map((r) => ({ role: r.roleName, db: r.databaseName })),
    scopes: u.scopes,
    deleteAfterDate: u.deleteAfterDate,
    description: u.description,
    labels: u.labels,
    x509Type: u.x509Type as AtlasX509Type | undefined,
    awsIAMType: u.awsIAMType as AtlasAwsIamType | undefined,
    oidcAuthType: u.oidcAuthType as AtlasOidcAuthType | undefined,
    ldapAuthType: u.ldapAuthType as AtlasLdapAuthType | undefined
  };
}

// ---- Roles ------------------------------------------------------------------

function resourceKey(spec: ResourceSpec): string {
  if ('cluster' in spec) return 'cluster';
  if ('anyResource' in spec) return 'anyResource';
  return `db:${spec.db}\0${spec.collection}`;
}

function atlasResourceToSpec(r: AtlasResource): ResourceSpec {
  if (r.cluster) return { cluster: true };
  return { db: r.db ?? '', collection: r.collection ?? '' };
}

function specToAtlasResource(spec: ResourceSpec): AtlasResource {
  if ('cluster' in spec) return { cluster: true };
  // Atlas has no `anyResource`; the closest supported target is cluster-wide.
  if ('anyResource' in spec) return { cluster: true };
  const res: AtlasResource = { db: spec.db };
  if (spec.collection) res.collection = spec.collection;
  return res;
}

/** Atlas `actions[{action, resources}]` → self-hosted `privileges[{resource, actions}]`. */
export function transposeAtlasActionsToPrivileges(
  actions: Array<{ action: string; resources: AtlasResource[] }>
): MongoPrivilege[] {
  const byResource = new Map<string, MongoPrivilege>();
  for (const entry of actions) {
    const mongoAction = atlasActionToMongo(entry.action);
    for (const res of entry.resources ?? []) {
      const spec = atlasResourceToSpec(res);
      const key = resourceKey(spec);
      let priv = byResource.get(key);
      if (!priv) {
        priv = { resource: spec, actions: [] };
        byResource.set(key, priv);
      }
      if (!priv.actions.includes(mongoAction)) priv.actions.push(mongoAction);
    }
  }
  return [...byResource.values()];
}

/** Self-hosted `privileges[{resource, actions}]` → Atlas `actions[{action, resources}]`. */
export function transposePrivilegesToAtlasActions(
  privileges: MongoPrivilege[]
): Array<{ action: string; resources: AtlasResource[] }> {
  const byAction = new Map<string, { action: string; resources: AtlasResource[] }>();
  for (const priv of privileges) {
    const res = specToAtlasResource(priv.resource);
    for (const action of priv.actions) {
      const atlasAction = mongoActionToAtlas(action);
      let entry = byAction.get(atlasAction);
      if (!entry) {
        entry = { action: atlasAction, resources: [] };
        byAction.set(atlasAction, entry);
      }
      entry.resources.push(res);
    }
  }
  return [...byAction.values()];
}

export function atlasRoleToMongoRole(r: AtlasCustomRole): MongoRole {
  // Atlas custom roles are project-scoped (no owning db). Synthesize `admin` so
  // the `<db>.<role>` identity model used across the UI stays consistent.
  const inherited = (r.inheritedRoles ?? []).map((ir) => ({ role: ir.role, db: ir.db }));
  const privileges = transposeAtlasActionsToPrivileges(r.actions ?? []);
  return {
    role: r.roleName,
    db: 'admin',
    isBuiltin: false,
    roles: inherited,
    inheritedRoles: inherited,
    privileges,
    inheritedPrivileges: privileges
  };
}

export function atlasBuiltinRoleToMongoRole(roleName: string): MongoRole {
  return { role: roleName, db: 'admin', isBuiltin: true, roles: [], inheritedRoles: [] };
}
