import type { MongoPrivilege, RoleRef } from '@shared/types';

/**
 * What a role lets its holder do. A role chip is coloured by risk, so `backup` and `readWrite@shop`
 * do not look like `read@analytics`, graded the way the app grades AI tool risk (`MCPRiskClass`).
 * Three tiers, `read`, `write` and `admin`: a fourth for "destructive" or "every database" would
 * give one colour two meanings, and reach is a separate field (`allDatabases`) stated in the chip's
 * title. The line between `write` and `admin` is whether the role can grant privileges or
 * administer the deployment.
 */
export type RoleRisk = 'unknown' | 'read' | 'write' | 'admin';

export interface RoleAssessment {
  risk: RoleRisk;
  /** True when the grant reaches every database, not just the one it is qualified by. */
  allDatabases: boolean;
  /** One sentence naming what the holder can do, for the chip's `title`. */
  summary: string;
}

/** Reads data and cannot change it. `backup` is here on purpose — see `allDatabases`. */
const READ_ROLES = new Set(['read', 'readAnyDatabase', 'clusterMonitor', 'backup']);

/** Changes data or schema, and cannot grant anyone else the ability to. */
const WRITE_ROLES = new Set([
  'readWrite',
  'readWriteAnyDatabase',
  'restore',
  'dbAdmin',
  'dbAdminAnyDatabase'
]);

/**
 * Grants privileges, or administers the server.
 *
 * `dbOwner`, `userAdmin` and `userAdminAnyDatabase` are here because MongoDB's own documentation
 * calls them indirect superuser access: a holder can grant themselves anything else. The three
 * cluster roles are here because administering the deployment is administering it — and
 * `enableSharding` is here as the deliberate over-flag, since changing a database's topology is
 * closer to running the cluster than to writing a document, and on a security screen the safe
 * direction to be wrong in is the loud one.
 */
const ADMIN_ROLES = new Set([
  'root',
  '__system',
  'dbOwner',
  'userAdmin',
  'userAdminAnyDatabase',
  'clusterAdmin',
  'clusterManager',
  'hostManager',
  'enableSharding'
]);

/**
 * Roles whose reach is the whole deployment regardless of the database they are qualified by.
 *
 * Note what is NOT here: a database name of `admin`. `read@admin` is read on one database that
 * happens to be called admin, and treating the qualifier as the signal would flag it as
 * deployment-wide while missing `readAnyDatabase@admin`, which genuinely is.
 */
const CLUSTER_WIDE = new Set([
  'root',
  '__system',
  'backup',
  'restore',
  'clusterAdmin',
  'clusterManager',
  'clusterMonitor',
  'hostManager'
]);

/** Actions that hand out access. Holding any of them is `admin` whatever else the role does. */
const ADMIN_ACTIONS = new Set([
  'createUser',
  'dropUser',
  'createRole',
  'dropRole',
  'grantRole',
  'revokeRole',
  'grantPrivilegesToRole',
  'revokePrivilegesFromRole',
  'changePassword',
  'changeCustomData',
  'setParameter',
  'shutdown',
  'addShard',
  'removeShard',
  'enableSharding',
  'replSetConfigure',
  'replSetStateChange',
  'setFeatureCompatibilityVersion'
]);

/** Actions that change data or schema. */
const WRITE_ACTIONS = new Set([
  'insert',
  'update',
  'remove',
  'createCollection',
  'dropCollection',
  'renameCollectionSameDB',
  'createIndex',
  'dropIndex',
  'dropDatabase',
  'convertToCapped',
  'emptycapped',
  'compact',
  'bypassDocumentValidation',
  'collMod',
  'reIndex'
]);

const SUMMARY: Record<Exclude<RoleRisk, 'unknown'>, { one: string; all: string }> = {
  read: { one: 'Reads data', all: 'Reads every database' },
  write: { one: 'Changes data', all: 'Changes every database' },
  admin: { one: 'Controls access', all: 'Controls access across the deployment' }
};

/**
 * Whether one privilege's resource reaches past a single database.
 *
 * `ResourceSpec` is a three-arm union (`shared/types.ts:281-284`), and the empty-string form is
 * the one worth naming: MongoDB spells "every database" as `{ db: '', collection: '' }`, so a
 * grant that looks like it names nothing in fact names everything.
 */
function isDeploymentWide(resource: MongoPrivilege['resource']): boolean {
  if ('anyResource' in resource) return resource.anyResource;
  if ('cluster' in resource) return resource.cluster;
  return resource.db === '';
}

function describe(risk: RoleRisk, allDatabases: boolean, role: string): string {
  if (risk === 'unknown') return `${role} — a custom role; grants not loaded`;
  const phrase = allDatabases ? SUMMARY[risk].all : SUMMARY[risk].one;
  return `${phrase} — ${role}`;
}

/**
 * Grade one role reference.
 *
 * `privileges` is optional **and its absence is not "no privileges"** — `MongoRole.privileges` and
 * `inheritedPrivileges` are "present only with `showPrivileges`" (`shared/types.ts:358-361`), so a
 * custom role in the table has none until its detail pane is opened. A custom role with nothing
 * loaded is therefore `unknown` and draws a neutral chip with no icon: inferring `read` from an
 * empty array would tell a user that a role they cannot see the grants of is harmless, which is
 * the one wrong answer this function must not give.
 */
export function classifyMongoRole(ref: RoleRef, privileges?: MongoPrivilege[]): RoleAssessment {
  const { role } = ref;
  const allDatabases = CLUSTER_WIDE.has(role) || role.endsWith('AnyDatabase');

  if (ADMIN_ROLES.has(role)) {
    return { risk: 'admin', allDatabases, summary: describe('admin', allDatabases, role) };
  }
  if (WRITE_ROLES.has(role)) {
    return { risk: 'write', allDatabases, summary: describe('write', allDatabases, role) };
  }
  if (READ_ROLES.has(role)) {
    return { risk: 'read', allDatabases, summary: describe('read', allDatabases, role) };
  }

  // A custom role. Only its loaded privileges can say anything, and the widest action wins.
  if (privileges && privileges.length > 0) {
    const actions = new Set(privileges.flatMap((p) => p.actions));
    const reach = allDatabases || privileges.some((p) => isDeploymentWide(p.resource));

    for (const a of actions) {
      if (ADMIN_ACTIONS.has(a)) {
        return { risk: 'admin', allDatabases: reach, summary: describe('admin', reach, role) };
      }
    }
    for (const a of actions) {
      if (WRITE_ACTIONS.has(a)) {
        return { risk: 'write', allDatabases: reach, summary: describe('write', reach, role) };
      }
    }
    return { risk: 'read', allDatabases: reach, summary: describe('read', reach, role) };
  }

  return { risk: 'unknown', allDatabases, summary: describe('unknown', allDatabases, role) };
}

/**
 * Loudest first. `unknown` sits above `read` deliberately — a role whose grants nobody has
 * loaded is a worse thing to hide than one known to be read-only.
 */
const RISK_RANK: Record<RoleRisk, number> = { admin: 3, write: 2, unknown: 1, read: 0 };

export function riskRank(risk: RoleRisk): number {
  return RISK_RANK[risk];
}

/**
 * Order a user's roles so the ones that matter survive being truncated.
 *
 * The users table prints four chips and rolls the rest into `+N`. Slicing the server's order would
 * leave a `root` grant in fifth place **invisible** on the screen whose job is to show it. Sorting
 * is stable, so roles of equal risk keep the order MongoDB returned them in.
 */
export function byRiskDescending(roles: RoleRef[]): RoleRef[] {
  return [...roles].sort(
    (a, b) => riskRank(classifyMongoRole(b).risk) - riskRank(classifyMongoRole(a).risk)
  );
}

/** The loudest risk among a set of roles — for a chip that stands in for several. */
export function highestRisk(roles: RoleRef[]): RoleRisk {
  let worst: RoleRisk = 'read';
  for (const r of roles) {
    const { risk } = classifyMongoRole(r);
    if (RISK_RANK[risk] > RISK_RANK[worst]) worst = risk;
  }
  return worst;
}
