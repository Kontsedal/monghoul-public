import { describe, expect, it } from 'bun:test';
import {
  atlasRoleToMongoRole,
  atlasUserToMongoUser,
  transposeAtlasActionsToPrivileges,
  transposePrivilegesToAtlasActions
} from '@sidecar/providers/mongodb/users/atlasMappers';

describe('atlasUserToMongoUser', () => {
  it('maps identity, roles, and Atlas extras', () => {
    const user = atlasUserToMongoUser({
      username: 'joe',
      databaseName: 'admin',
      roles: [{ roleName: 'readWrite', databaseName: 'app' }],
      scopes: [{ name: 'C0', type: 'CLUSTER' }],
      description: 'service account',
      x509Type: 'MANAGED'
    });
    expect(user).toMatchObject({
      _id: 'admin.joe',
      user: 'joe',
      db: 'admin',
      mechanisms: [],
      roles: [{ role: 'readWrite', db: 'app' }],
      scopes: [{ name: 'C0', type: 'CLUSTER' }],
      description: 'service account',
      x509Type: 'MANAGED'
    });
  });
});

describe('atlasRoleToMongoRole', () => {
  it('transposes actions→privileges, lowercases action names, synthesizes admin db', () => {
    const role = atlasRoleToMongoRole({
      roleName: 'appRole',
      actions: [{ action: 'FIND', resources: [{ db: 'app', collection: 'c' }] }],
      inheritedRoles: [{ role: 'read', db: 'app' }]
    });
    expect(role).toEqual({
      role: 'appRole',
      db: 'admin',
      isBuiltin: false,
      roles: [{ role: 'read', db: 'app' }],
      inheritedRoles: [{ role: 'read', db: 'app' }],
      privileges: [{ resource: { db: 'app', collection: 'c' }, actions: ['find'] }],
      inheritedPrivileges: [{ resource: { db: 'app', collection: 'c' }, actions: ['find'] }]
    });
  });
});

describe('privilege ↔ action transposition', () => {
  it('round-trips resource-grouped privileges through action-grouped Atlas form', () => {
    const privileges = [
      { resource: { db: 'app', collection: '' }, actions: ['find', 'insert'] },
      { resource: { cluster: true } as const, actions: ['killop'] }
    ];
    const atlas = transposePrivilegesToAtlasActions(privileges);
    // Grouped by action, with UPPER_SNAKE names (incl. the KILL_OP irregular).
    expect(atlas).toEqual([
      { action: 'FIND', resources: [{ db: 'app' }] },
      { action: 'INSERT', resources: [{ db: 'app' }] },
      { action: 'KILL_OP', resources: [{ cluster: true }] }
    ]);
    // And back to resource-grouped privileges (collection '' normalized).
    expect(transposeAtlasActionsToPrivileges(atlas)).toEqual([
      { resource: { db: 'app', collection: '' }, actions: ['find', 'insert'] },
      { resource: { cluster: true }, actions: ['killop'] }
    ]);
  });
});
