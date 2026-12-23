/**
 * The privilege actions a custom role can grant, grouped as in the MongoDB manual
 * (reference/privilege-actions). The role builder renders whatever groups appear here, and the
 * server validates against them.
 *
 * The action set depends on the server version (this reflects MongoDB 7.0 and 8.0). An action a
 * server reports but this file does not list still shows in the roles that use it. It only cannot
 * be picked from the grid.
 */

export interface PrivilegeActionGroup {
  /** Section header in the picker. */
  group: string;
  /** Exact MongoDB action identifiers. */
  actions: string[];
}

export const PRIVILEGE_ACTION_CATALOG: PrivilegeActionGroup[] = [
  {
    group: 'Query and Write',
    actions: ['find', 'insert', 'remove', 'update', 'bypassDocumentValidation', 'useUUID']
  },
  {
    group: 'Database Management',
    actions: [
      'changeCustomData',
      'changeOwnCustomData',
      'changeOwnPassword',
      'changePassword',
      'createCollection',
      'createIndex',
      'createRole',
      'createUser',
      'dropCollection',
      'dropRole',
      'dropUser',
      'enableProfiler',
      'grantRole',
      'killCursors',
      'killAnyCursor',
      'planCacheIndexFilter',
      'querySettings',
      'revokeRole',
      'setAuthenticationRestriction',
      'setFeatureCompatibilityVersion',
      'unlock',
      'viewRole',
      'viewUser'
    ]
  },
  {
    group: 'Diagnostic',
    actions: [
      'collStats',
      'connPoolStats',
      'dbHash',
      'dbStats',
      'getCmdLineOpts',
      'getLog',
      'indexStats',
      'listClusterCatalog',
      'listDatabases',
      'listCollections',
      'listIndexes',
      'queryStatsRead',
      'queryStatsReadTransformed',
      'serverStatus',
      'validate',
      'top'
    ]
  },
  {
    group: 'Change Stream',
    actions: ['changeStream']
  },
  {
    group: 'Server Administration',
    actions: [
      'applicationMessage',
      'bypassWriteBlockingMode',
      'bypassDefaultMaxTimeMS',
      'closeAllDatabases',
      'collMod',
      'compact',
      'compactStructuredEncryptionData',
      'connPoolSync',
      'convertToCapped',
      'dropConnections',
      'dropDatabase',
      'dropIndex',
      'forceUUID',
      'fsync',
      'getDefaultRWConcern',
      'getParameter',
      'hostInfo',
      'oidReset',
      'logRotate',
      'reIndex',
      'renameCollectionSameDB',
      'rotateCertificates',
      'setDefaultRWConcern',
      'setParameter',
      'setUserWriteBlockMode',
      'shutdown',
      'touch'
    ]
  },
  {
    group: 'Replication',
    actions: [
      'appendOplogNote',
      'replSetConfigure',
      'replSetGetConfig',
      'replSetGetStatus',
      'replSetHeartbeat',
      'replSetStateChange',
      'resync'
    ]
  },
  {
    group: 'Sharding',
    actions: [
      'addShard',
      'analyzeShardKey',
      'checkMetadataConsistency',
      'clearJumboFlag',
      'enableSharding',
      'refineCollectionShardKey',
      'moveCollection',
      'reshardCollection',
      'rewriteCollection',
      'unshardCollection',
      'flushRouterConfig',
      'getClusterParameter',
      'getShardMap',
      'listShards',
      'moveChunk',
      'removeShard',
      'shardedDataDistribution',
      'shardingState',
      'splitChunk',
      'transitionFromDedicatedConfigServer',
      'transitionToDedicatedConfigServer'
    ]
  },
  {
    group: 'Sessions',
    actions: ['impersonate', 'listSessions', 'killAnySession']
  },
  {
    group: 'Search Index',
    actions: ['createSearchIndexes', 'dropSearchIndex', 'listSearchIndexes', 'updateSearchIndex']
  },
  {
    group: 'Deployment Management',
    actions: [
      'authSchemaUpgrade',
      'cleanupOrphaned',
      'cpuProfiler',
      'inprog',
      'invalidateUserCache',
      'killop',
      'planCacheRead',
      'planCacheWrite'
    ]
  },
  {
    // Dangerous or internal: the picker collapses this group by default.
    group: 'Internal',
    actions: ['anyAction', 'internal', 'applyOps']
  }
];
