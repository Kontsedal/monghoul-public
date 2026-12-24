/**
 * Real MongoDB privilege sets for the Roles detail, read off a running server with `db.runCommand({
 * rolesInfo: { role, db }, showPrivileges: true })`. The size of the lists is the point: `read`
 * grants 20 actions, `readWrite` 46, `dbOwner` 82, `clusterAdmin` 194 and `root` 482 across 25
 * resource groups, which is why the detail groups by resource.
 */
import type { MongoPrivilege } from '@shared/types';

/** `read` on `analytics`: 2 resource groups, 20 actions. */
export const READ_ANALYTICS: MongoPrivilege[] = [
  {
    resource: { db: 'analytics', collection: '' },
    actions: [
      'changeStream',
      'collStats',
      'dbHash',
      'dbStats',
      'find',
      'killCursors',
      'listCollections',
      'listIndexes',
      'listSearchIndexes',
      'planCacheRead'
    ]
  },
  {
    resource: { db: 'analytics', collection: 'system.js' },
    actions: [
      'changeStream',
      'collStats',
      'dbHash',
      'dbStats',
      'find',
      'killCursors',
      'listCollections',
      'listIndexes',
      'listSearchIndexes',
      'planCacheRead'
    ]
  }
];

/** `readWrite` on `shop`: 2 resource groups, 46 actions. */
export const READ_WRITE_SHOP: MongoPrivilege[] = [
  {
    resource: { db: 'shop', collection: '' },
    actions: [
      'changeStream',
      'collStats',
      'compactStructuredEncryptionData',
      'convertToCapped',
      'createCollection',
      'createIndex',
      'createSearchIndexes',
      'dbHash',
      'dbStats',
      'dropCollection',
      'dropIndex',
      'dropSearchIndex',
      'find',
      'insert',
      'killCursors',
      'listCollections',
      'listIndexes',
      'listSearchIndexes',
      'updateSearchIndex',
      'planCacheRead',
      'remove',
      'renameCollectionSameDB',
      'update'
    ]
  },
  {
    resource: { db: 'shop', collection: 'system.js' },
    actions: [
      'changeStream',
      'collStats',
      'compactStructuredEncryptionData',
      'convertToCapped',
      'createCollection',
      'createIndex',
      'createSearchIndexes',
      'dbHash',
      'dbStats',
      'dropCollection',
      'dropIndex',
      'dropSearchIndex',
      'find',
      'insert',
      'killCursors',
      'listCollections',
      'listIndexes',
      'listSearchIndexes',
      'updateSearchIndex',
      'planCacheRead',
      'remove',
      'renameCollectionSameDB',
      'update'
    ]
  }
];

/**
 * `restore`, the heaviest role in the fixture list: 17 resource groups, 125 actions.
 *
 * It inherits nothing, so its direct and effective sets are one list. That is what makes it the
 * right heavy case: the grouping and the action count are exercised without the
 * direct-against-inherited marking also being in play.
 */
export const RESTORE_PRIVILEGES: MongoPrivilege[] = [
  {
    resource: { cluster: true },
    actions: [
      'bypassWriteBlockingMode',
      'forceUUID',
      'getParameter',
      'setUserWriteBlockMode',
      'useUUID',
      'applyOps'
    ]
  },
  {
    resource: { db: 'local', collection: '' },
    actions: [
      'bypassDocumentValidation',
      'collMod',
      'convertToCapped',
      'createCollection',
      'createIndex',
      'createSearchIndexes',
      'dropCollection',
      'insert',
      'updateSearchIndex'
    ]
  },
  {
    resource: { db: 'config', collection: '' },
    actions: [
      'bypassDocumentValidation',
      'collMod',
      'convertToCapped',
      'createCollection',
      'createIndex',
      'createSearchIndexes',
      'dropCollection',
      'insert',
      'updateSearchIndex'
    ]
  },
  {
    resource: { db: '', collection: '' },
    actions: [
      'bypassDocumentValidation',
      'collMod',
      'convertToCapped',
      'createCollection',
      'createIndex',
      'createSearchIndexes',
      'dropCollection',
      'insert',
      'updateSearchIndex'
    ]
  },
  {
    resource: { db: 'local', collection: 'system.replset' },
    actions: [
      'bypassDocumentValidation',
      'collMod',
      'convertToCapped',
      'createCollection',
      'createIndex',
      'createSearchIndexes',
      'dropCollection',
      'insert',
      'updateSearchIndex'
    ]
  },
  {
    resource: { db: 'local', collection: 'replset.election' },
    actions: [
      'bypassDocumentValidation',
      'collMod',
      'convertToCapped',
      'createCollection',
      'createIndex',
      'createSearchIndexes',
      'dropCollection',
      'insert',
      'updateSearchIndex'
    ]
  },
  {
    resource: { db: 'local', collection: 'replset.minvalid' },
    actions: [
      'bypassDocumentValidation',
      'collMod',
      'convertToCapped',
      'createCollection',
      'createIndex',
      'createSearchIndexes',
      'dropCollection',
      'insert',
      'updateSearchIndex'
    ]
  },
  {
    resource: { anyResource: true },
    actions: ['listCollections']
  },
  {
    resource: { db: '', collection: '' },
    actions: [
      'bypassDocumentValidation',
      'changeCustomData',
      'changePassword',
      'collMod',
      'convertToCapped',
      'createCollection',
      'createIndex',
      'createRole',
      'createSearchIndexes',
      'createUser',
      'dropCollection',
      'dropRole',
      'dropUser',
      'grantRole',
      'insert',
      'updateSearchIndex',
      'revokeRole',
      'setAuthenticationRestriction',
      'viewRole',
      'viewUser'
    ]
  },
  {
    resource: { db: '', collection: 'system.js' },
    actions: [
      'bypassDocumentValidation',
      'collMod',
      'convertToCapped',
      'createCollection',
      'createIndex',
      'createSearchIndexes',
      'dropCollection',
      'insert',
      'updateSearchIndex'
    ]
  },
  {
    resource: { db: 'admin', collection: 'tempusers' },
    actions: ['find']
  },
  {
    resource: { db: 'admin', collection: 'temproles' },
    actions: ['find']
  },
  {
    resource: { db: 'admin', collection: 'system.backup_users' },
    actions: [
      'bypassDocumentValidation',
      'collMod',
      'convertToCapped',
      'createCollection',
      'createIndex',
      'createSearchIndexes',
      'dropCollection',
      'insert',
      'updateSearchIndex'
    ]
  },
  {
    resource: { db: 'admin', collection: 'system.version' },
    actions: [
      'bypassDocumentValidation',
      'collMod',
      'convertToCapped',
      'createCollection',
      'createIndex',
      'createSearchIndexes',
      'dropCollection',
      'find',
      'insert',
      'updateSearchIndex'
    ]
  },
  {
    resource: { db: '', collection: 'system.users' },
    actions: [
      'bypassDocumentValidation',
      'collMod',
      'convertToCapped',
      'createCollection',
      'createIndex',
      'createSearchIndexes',
      'dropCollection',
      'find',
      'insert',
      'updateSearchIndex',
      'remove',
      'update'
    ]
  },
  {
    resource: { db: 'admin', collection: 'system.roles' },
    actions: ['createIndex']
  },
  {
    resource: { db: '', collection: 'system.views' },
    actions: ['dropCollection']
  }
];
