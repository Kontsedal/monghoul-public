/**
 * The script API's surface: the driver methods a script may call, by class. The worker's
 * stand-ins and the sidecar's allow-list read the same lists. A name outside them is not a method
 * of the script API: the worker answers `undefined` for it, and the sidecar refuses it.
 *
 * The lists are written out, not read off the driver's classes, so the script's worker never loads
 * the driver. `scriptSurface.unit.test.ts` holds that each name is a method of driver 7.9.
 */

/** The shell helpers `dbProxyShell.ts` adds to `Db`. */
const DB_SHELL_HELPERS: ReadonlySet<string> = new Set([
  'adminCommand',
  'getCollection',
  'getCollectionInfos',
  'getCollectionNames',
  'getName',
  'getSiblingDB',
  'runCommand',
  'version'
]);

export const COLLECTION_METHODS: ReadonlySet<string> = new Set([
  'aggregate',
  'bulkWrite',
  'count',
  'countDocuments',
  'createIndex',
  'createIndexes',
  'createSearchIndex',
  'createSearchIndexes',
  'deleteMany',
  'deleteOne',
  'distinct',
  'drop',
  'dropIndex',
  'dropIndexes',
  'dropSearchIndex',
  'estimatedDocumentCount',
  'find',
  'findOne',
  'findOneAndDelete',
  'findOneAndReplace',
  'findOneAndUpdate',
  'indexExists',
  'indexInformation',
  'indexes',
  'initializeOrderedBulkOp',
  'initializeUnorderedBulkOp',
  'insertMany',
  'insertOne',
  'isCapped',
  'listIndexes',
  'listSearchIndexes',
  'options',
  'rename',
  'replaceOne',
  'updateMany',
  'updateOne',
  'updateSearchIndex',
  'watch'
]);

/** `Db`'s own methods, which `scriptSurface.unit.test.ts` checks against the driver. */
export const DB_DRIVER_METHODS: ReadonlySet<string> = new Set([
  'admin',
  'aggregate',
  'collection',
  'collections',
  'command',
  'createCollection',
  'createIndex',
  'dropCollection',
  'dropDatabase',
  'indexInformation',
  'listCollections',
  'profilingLevel',
  'removeUser',
  'renameCollection',
  'runCursorCommand',
  'setProfilingLevel',
  'stats',
  'watch'
]);

export const DB_METHODS: ReadonlySet<string> = new Set([...DB_DRIVER_METHODS, ...DB_SHELL_HELPERS]);

export const ADMIN_METHODS: ReadonlySet<string> = new Set([
  'buildInfo',
  'command',
  'listDatabases',
  'ping',
  'removeUser',
  'replSetGetStatus',
  'serverInfo',
  'serverStatus',
  'validateCollection'
]);

/** What `bulk.find(selector)` returns, and the calls it chains. */
export const BULK_FIND_METHODS: ReadonlySet<string> = new Set([
  'update',
  'updateOne',
  'replaceOne',
  'upsert',
  'delete',
  'deleteOne',
  'remove',
  'removeOne',
  'collation',
  'arrayFilters',
  'hint'
]);

/** The methods that answer a cursor or a change stream at once, with no await. */
export const COLLECTION_CURSOR_FACTORIES: ReadonlySet<string> = new Set([
  'find',
  'aggregate',
  'listIndexes',
  'listSearchIndexes',
  'watch'
]);
export const DB_CURSOR_FACTORIES: ReadonlySet<string> = new Set([
  'aggregate',
  'listCollections',
  'watch',
  'runCursorCommand'
]);
export const BULK_FACTORIES: ReadonlySet<string> = new Set([
  'initializeOrderedBulkOp',
  'initializeUnorderedBulkOp'
]);

/** A cursor's methods that change it and answer it, with no await. */
export const CURSOR_CHAIN_METHODS: ReadonlySet<string> = new Set([
  'filter',
  'hint',
  'min',
  'max',
  'returnKey',
  'showRecordId',
  'addQueryModifier',
  'comment',
  'maxAwaitTimeMS',
  'maxTimeMS',
  'project',
  'sort',
  'allowDiskUse',
  'collation',
  'limit',
  'skip',
  'batchSize',
  'withReadPreference',
  'withReadConcern',
  'addCursorFlag',
  'rewind',
  'geoNear',
  'group',
  'match',
  'out',
  'lookup',
  'redact',
  'unwind',
  'addStage',
  'map'
]);

/** A cursor's awaited methods that run in the sidecar. `forEach` and the iterator use `batch`. */
export const CURSOR_CALLS: ReadonlySet<string> = new Set([
  'next',
  'tryNext',
  'hasNext',
  'toArray',
  'close',
  'explain',
  'count'
]);
