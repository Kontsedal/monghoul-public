/**
 * Database users and roles, for the User Management tab.
 *
 * The capability probe is the thing worth having fixtures for. `UserMgmtMode` has five values and
 * each one renders a materially different screen — full CRUD, a self-only view, an Atlas cluster
 * managed through the Admin API, an Atlas cluster without credentials that can only read, and a
 * server with access control switched off entirely. Four of those five are states you cannot
 * reach without a matching server, which is exactly why they need a story.
 */

import type { MongoRole, MongoUser, RoleMembers, UserMgmtCapability } from '@shared/types';
import { READ_ANALYTICS, READ_WRITE_SHOP, RESTORE_PRIVILEGES } from './userPrivileges';

const BASE: UserMgmtCapability = {
  mode: 'full',
  isAtlas: false,
  authEnabled: true,
  canManageUsers: true,
  canManageRoles: true,
  canViewOtherUsers: true,
  serverType: 'self-hosted',
  connectedUser: { user: 'app_user', db: 'admin' }
};

export const CAPABILITY_FULL: UserMgmtCapability = BASE;

export const CAPABILITY_SELF_ONLY: UserMgmtCapability = {
  ...BASE,
  mode: 'self-only',
  canManageUsers: false,
  canManageRoles: false,
  canViewOtherUsers: false,
  message: 'The connected user lacks the viewUser privilege, so only its own account is visible.'
};

export const CAPABILITY_ATLAS_MANAGED: UserMgmtCapability = {
  ...BASE,
  mode: 'atlas-managed',
  isAtlas: true,
  serverType: 'atlas',
  atlasProjectId: '66b12f4e8a91c40de4b0a9f3',
  atlasClusterName: 'shop-prod'
};

export const CAPABILITY_ATLAS_READONLY: UserMgmtCapability = {
  ...BASE,
  mode: 'atlas-readonly',
  isAtlas: true,
  serverType: 'atlas',
  canManageUsers: false,
  canManageRoles: false,
  message: 'Atlas blocks user commands over the database connection. Add API keys to manage users.'
};

export const CAPABILITY_AUTH_DISABLED: UserMgmtCapability = {
  ...BASE,
  mode: 'auth-disabled',
  authEnabled: false,
  connectedUser: null,
  message: 'This server runs without access control. Anyone who can reach it has full access.'
};

export const USERS: MongoUser[] = [
  {
    _id: 'admin.app_user',
    userId: '7f2e1a94-3c58-4b21-9d07-8e6a15c2b430',
    user: 'app_user',
    db: 'admin',
    mechanisms: ['SCRAM-SHA-256'],
    roles: [
      { role: 'readWrite', db: 'shop' },
      { role: 'read', db: 'analytics' }
    ]
  },
  {
    _id: 'admin.reporting',
    user: 'reporting',
    db: 'admin',
    mechanisms: ['SCRAM-SHA-256'],
    roles: [{ role: 'analyticsReader', db: 'admin' }],
    // A user restricted by source address — the badge for it only appears when one exists.
    authenticationRestrictions: [{ clientSource: ['10.4.19.0/24'] }]
  },
  {
    _id: 'shop.checkout_api',
    user: 'checkout_api',
    db: 'shop',
    mechanisms: ['SCRAM-SHA-1', 'SCRAM-SHA-256'],
    roles: [{ role: 'readWrite', db: 'shop' }],
    customData: { owner: 'payments-team', rotatedAt: '2026-07-01' }
  },
  {
    _id: 'admin.backup_agent',
    user: 'backup_agent',
    db: 'admin',
    mechanisms: ['SCRAM-SHA-256'],
    roles: [
      { role: 'backup', db: 'admin' },
      { role: 'restore', db: 'admin' }
    ]
  },
  /*
   * The row that carries the top risk tier AND the truncation.
   *
   * Six roles against a table that prints four, with `root` deliberately LAST in the array: a
   * slice of the server's order would hide the grant worth seeing inside a neutral `+2`.
   * `byRiskDescending` is what makes it the first chip, and this row is the only place a
   * screenshot can show that.
   */
  {
    _id: 'admin.platform_admin',
    user: 'platform_admin',
    db: 'admin',
    mechanisms: ['SCRAM-SHA-256'],
    roles: [
      { role: 'read', db: 'analytics' },
      { role: 'read', db: 'logs' },
      { role: 'clusterMonitor', db: 'admin' },
      { role: 'readWrite', db: 'shop' },
      { role: 'legacyMigrator', db: 'admin' },
      { role: 'root', db: 'admin' }
    ]
  }
];

/** The single-user read, which carries the flattened privileges the detail pane renders. */
export const USER_DETAIL: MongoUser = {
  ...(USERS[0] as MongoUser),
  inheritedRoles: [
    { role: 'readWrite', db: 'shop' },
    { role: 'read', db: 'analytics' }
  ],
  inheritedPrivileges: [
    {
      resource: { db: 'shop', collection: '' },
      actions: ['find', 'insert', 'update', 'remove', 'createIndex', 'listIndexes']
    },
    { resource: { db: 'analytics', collection: '' }, actions: ['find', 'listIndexes'] },
    { resource: { cluster: true }, actions: ['listDatabases'] }
  ]
};

/**
 * The roles, with the privileges the SINGLE-role read carries.
 *
 * `ROLES_LIST` below is what the LIST read answers with, and the difference between the two is
 * the contract, not a shortcut — see its comment.
 */
export const ROLES: MongoRole[] = [
  {
    role: 'analyticsReader',
    db: 'admin',
    isBuiltin: false,
    roles: [{ role: 'read', db: 'analytics' }],
    inheritedRoles: [{ role: 'read', db: 'analytics' }],
    privileges: [
      { resource: { db: 'analytics', collection: 'events' }, actions: ['find'] },
      { resource: { db: 'analytics', collection: 'daily_metrics' }, actions: ['find'] }
    ],
    /* Its own two grants plus everything `read@analytics` brings, which is what MongoDB returns
       as the effective set. Three resource groups, 22 actions, and only two of them direct — so
       this is the role that exercises the direct-against-inherited marking. */
    inheritedPrivileges: [
      ...READ_ANALYTICS,
      { resource: { db: 'analytics', collection: 'events' }, actions: ['find'] },
      { resource: { db: 'analytics', collection: 'daily_metrics' }, actions: ['find'] }
    ]
  },
  {
    role: 'shopOperator',
    db: 'shop',
    isBuiltin: false,
    roles: [{ role: 'readWrite', db: 'shop' }],
    inheritedRoles: [{ role: 'readWrite', db: 'shop' }],
    privileges: [{ resource: { db: 'shop', collection: 'orders' }, actions: ['find', 'update'] }],
    /* 48 actions over three groups: `readWrite@shop`'s 46 plus its own two on `orders`. */
    inheritedPrivileges: [
      ...READ_WRITE_SHOP,
      { resource: { db: 'shop', collection: 'orders' }, actions: ['find', 'update'] }
    ]
  },
  { role: 'read', db: 'shop', isBuiltin: true, roles: [], inheritedRoles: [] },
  { role: 'readWrite', db: 'shop', isBuiltin: true, roles: [], inheritedRoles: [] },
  { role: 'dbAdmin', db: 'shop', isBuiltin: true, roles: [], inheritedRoles: [] },
  { role: 'backup', db: 'admin', isBuiltin: true, roles: [], inheritedRoles: [] },
  {
    role: 'restore',
    db: 'admin',
    isBuiltin: true,
    roles: [],
    inheritedRoles: [],
    /* The heavy case, and the only one in this list: 17 resource groups and 125 actions, as the
       server returns them. */
    privileges: RESTORE_PRIVILEGES,
    inheritedPrivileges: RESTORE_PRIVILEGES
  }
];

/**
 * What `users.listRoles` answers with: no privileges. `usersService.listRoles` sends `rolesInfo`
 * without `showPrivileges`, so MongoDB omits `privileges` and `inheritedPrivileges` (verified on a
 * server), and the roles table grades such a custom role `grants unknown` on purpose. Atlas
 * differs: `atlasRoleToMongoRole` builds privileges from the role's `actions`. Hence two exports.
 */
export const ROLES_LIST: MongoRole[] = ROLES.map(
  ({ privileges: _p, inheritedPrivileges: _i, ...rest }) => rest
);

/**
 * Who holds each role, keyed by `db.role`.
 *
 * One static answer for every role put `shop.shopOperator` in its OWN `Held by` list, which is
 * a shape no server can return: a role cannot inherit itself. `fixtures/index.ts` reads this by
 * key so each role answers for itself.
 */
export const ROLE_MEMBERS_BY_KEY: Record<string, RoleMembers> = {
  'admin.analyticsReader': {
    users: [{ user: 'reporting', db: 'admin' }],
    roles: []
  },
  'shop.shopOperator': {
    users: [],
    roles: []
  },
  'shop.readWrite': {
    users: [
      { user: 'app_user', db: 'admin' },
      { user: 'checkout_api', db: 'shop' },
      { user: 'platform_admin', db: 'admin' }
    ],
    roles: [{ role: 'shopOperator', db: 'shop' }]
  },
  'admin.backup': {
    users: [{ user: 'backup_agent', db: 'admin' }],
    roles: []
  },
  'admin.restore': {
    users: [{ user: 'backup_agent', db: 'admin' }],
    roles: []
  }
};

/** A role nothing references, which is its own state and the one most roles are in. */
export const NO_ROLE_MEMBERS: RoleMembers = { users: [], roles: [] };

/** No Atlas Admin API credentials configured — the state most connections are in. */
export const ATLAS_CONFIG_UNSET = { configured: false as const };

export const ATLAS_CONFIG_SET = {
  configured: true as const,
  authType: 'service-account' as const,
  projectId: '66b12f4e8a91c40de4b0a9f3',
  clusterName: 'shop-prod',
  secretExpiresAt: '2026-10-04T00:00:00.000Z'
};
